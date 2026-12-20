'use strict';
/**
 * ETUS Sétif — Line 101 Central Server
 * Plain Node.js http, no external dependencies.
 * Storage: JSON file (DATA_FILE env, default ./data.json), atomic writes.
 * Auth: header  x-central-code  must equal env CENTRAL_CODE (default "101", local test only).
 * Port: env PORT, default 3000.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const CENTRAL_CODE = process.env.CENTRAL_CODE || '101';
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, 'data.json');
const MAX_BODY = 1024 * 1024; // ~1 MB

// ---------- storage ----------
let db = { devices: {}, sheets: {} };

function loadDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      db.devices = (parsed.devices && typeof parsed.devices === 'object') ? parsed.devices : {};
      db.sheets = (parsed.sheets && typeof parsed.sheets === 'object') ? parsed.sheets : {};
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error('Warning: could not read data file, starting empty:', e.message);
    }
    db = { devices: {}, sheets: {} };
  }
}

let writeChain = Promise.resolve();
function saveDb() {
  // Serialize writes; each write is atomic (tmp file + rename).
  const snapshot = JSON.stringify(db, null, 2);
  writeChain = writeChain.then(() => new Promise((resolve) => {
    const tmp = DATA_FILE + '.tmp.' + process.pid;
    fs.mkdir(path.dirname(DATA_FILE), { recursive: true }, (mkErr) => {
      if (mkErr) { console.error('mkdir failed:', mkErr.message); return resolve(); }
      fs.writeFile(tmp, snapshot, 'utf8', (wErr) => {
        if (wErr) { console.error('write failed:', wErr.message); return resolve(); }
        fs.rename(tmp, DATA_FILE, (rErr) => {
          if (rErr) console.error('rename failed:', rErr.message);
          resolve();
        });
      });
    });
  }));
  return writeChain;
}

// ---------- helpers ----------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-central-code',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        const err = new Error('body too large');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { const err = new Error('invalid json'); err.status = 400; reject(err); }
    });
    req.on('error', reject);
  });
}

function isNonEmptyString(v) { return typeof v === 'string' && v.trim().length > 0; }
function nowIso() { return new Date().toISOString(); }

// Summary fields lifted from the sheet, plus the full sheet object.
function sheetSummary(record) {
  const s = record.sheet || {};
  return {
    id: s.id,
    deviceCode: record.deviceCode,
    bus: record.bus,
    receivedAt: record.receivedAt,
    createdAt: s.createdAt || null,
    updatedAt: s.updatedAt || null,
    date: s.date || null,
    period: s.period || null,
    collector: s.collector || null,
    driver: s.driver || null,
    bundles: Array.isArray(s.bundles) ? s.bundles : [],
    trips101: Array.isArray(s.trips101) ? s.trips101 : [],
    tripsStation: Array.isArray(s.tripsStation) ? s.tripsStation : [],
    sheet: s,
  };
}

// ---------- server ----------
loadDb();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method;

    // CORS preflight
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, x-central-code',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }

    // Health (no auth)
    if (method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && pathname === '/') {
      return sendJson(res, 200, { ok: true, service: 'line101-central-server' });
    }

    // Everything under /api/* requires the central code.
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const code = req.headers['x-central-code'];
      if (!code || code !== CENTRAL_CODE) {
        return sendJson(res, 401, { error: 'unauthorized' });
      }

      // POST /api/heartbeat
      if (method === 'POST' && pathname === '/api/heartbeat') {
        const body = await readBody(req);
        if (!isNonEmptyString(body.deviceCode)) {
          return sendJson(res, 400, { error: 'deviceCode required' });
        }
        const device = {
          deviceCode: body.deviceCode,
          bus: body.bus != null ? body.bus : null,
          direction: body.direction != null ? body.direction : null,
          nextStation: body.nextStation != null ? body.nextStation : null,
          speedKmh: typeof body.speedKmh === 'number' ? body.speedKmh : null,
          lat: typeof body.lat === 'number' ? body.lat : null,
          lon: typeof body.lon === 'number' ? body.lon : null,
          running: typeof body.running === 'boolean' ? body.running : null,
          ts: body.ts != null ? body.ts : null,
          lastSeen: nowIso(),
        };
        db.devices[device.deviceCode] = device;
        await saveDb();
        return sendJson(res, 200, { ok: true });
      }

      // POST /api/sheets
      if (method === 'POST' && pathname === '/api/sheets') {
        const body = await readBody(req);
        if (!isNonEmptyString(body.deviceCode)) {
          return sendJson(res, 400, { error: 'deviceCode required' });
        }
        const sheet = body.sheet;
        if (!sheet || typeof sheet !== 'object' || !isNonEmptyString(String(sheet.id || ''))) {
          return sendJson(res, 400, { error: 'sheet.id required' });
        }
        const id = String(sheet.id);
        db.sheets[id] = {
          deviceCode: body.deviceCode,
          bus: body.bus != null ? body.bus : null,
          receivedAt: nowIso(),
          sheet: sheet,
        };
        await saveDb();
        return sendJson(res, 200, { ok: true, id });
      }

      // GET /api/devices
      if (method === 'GET' && pathname === '/api/devices') {
        const devices = Object.values(db.devices)
          .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
        return sendJson(res, 200, { devices });
      }

      // GET /api/sheets?q=...
      if (method === 'GET' && pathname === '/api/sheets') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        let records = Object.values(db.sheets);
        if (q) {
          records = records.filter((r) => {
            const s = r.sheet || {};
            const hay = [s.collector, s.driver, s.date, s.period, r.deviceCode]
              .map((v) => (v == null ? '' : String(v).toLowerCase()));
            return hay.some((h) => h.includes(q));
          });
        }
        const sheets = records
          .map(sheetSummary)
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        return sendJson(res, 200, { sheets });
      }

      // GET /api/sheets/:id
      const detailMatch = pathname.match(/^\/api\/sheets\/(.+)$/);
      if (method === 'GET' && detailMatch) {
        const id = decodeURIComponent(detailMatch[1]);
        const record = db.sheets[id];
        if (!record) return sendJson(res, 404, { error: 'not found' });
        return sendJson(res, 200, {
          deviceCode: record.deviceCode,
          bus: record.bus,
          receivedAt: record.receivedAt,
          sheet: record.sheet,
        });
      }

      return sendJson(res, 404, { error: 'not found' });
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) {
      sendJson(res, status, { error: err.status ? err.message : 'internal error' });
    }
  }
});

server.listen(PORT, () => {
  console.log(`line101-central-server listening on port ${PORT}`);
  console.log(`data file: ${DATA_FILE}`);
  if (!process.env.CENTRAL_CODE) {
    console.log('WARNING: CENTRAL_CODE not set, using default "101" (local test only). Set a secret CENTRAL_CODE in production.');
  }
});
