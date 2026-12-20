'use strict';
/**
 * ETUS Sétif — Central Server (all lines + staff) — v2.0.0
 * Plain Node.js http, no external dependencies.
 * Storage: JSON file (DATA_FILE env, default ./data.json), atomic writes.
 * Auth: header  x-central-code  must equal env CENTRAL_CODE (default "101", local test only).
 * Port: env PORT, default 3000.
 *
 * Backward compatible with the v14 subsidiary app (line 101):
 * /health, POST /api/heartbeat, POST/GET /api/sheets,
 * GET /api/sheets/:id and GET /api/devices keep their v14 shapes;
 * devices/sheets sent without a line are treated as line "101".
 * New in v2: GET /api/lines, GET/POST /api/staff,
 * POST /api/staff/delete, GET /api/buses?line=...
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const CENTRAL_CODE = process.env.CENTRAL_CODE || '101';
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.env.DATA_FILE)
  : path.join(__dirname, 'data.json');
const MAX_BODY = 2 * 1024 * 1024; // 2 MB (staff photos travel as base64)
const MAX_PHOTO_CHARS = 400 * 1024; // ~400 KB of base64 characters

// Verified ETUS Sétif lines. Empty from/to = termini not yet confirmed.
const LINES = [
  { ref: '101', from: 'حي الأبراج', to: 'محطة نقل المسافرين' },
  { ref: '103', from: 'المحطة البرية', to: 'حي الهضاب' },
  { ref: '104', from: '', to: '' },
  { ref: '105', from: '', to: '' },
  { ref: '106A', from: '', to: '' },
  { ref: '106B', from: '', to: '' },
  { ref: '107', from: 'سطيف', to: 'قجال' },
  { ref: '108', from: 'محطة المسافرين', to: 'شوف لكداد' },
  { ref: '109', from: 'سطيف', to: 'عين أرنات' },
];
const LINE_REFS = new Set(LINES.map((l) => l.ref));
const STAFF_ROLES = ['سائق', 'قابض'];

// ---------- storage ----------
let db = { devices: {}, sheets: {}, staff: {} };

function loadDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      db.devices = (parsed.devices && typeof parsed.devices === 'object') ? parsed.devices : {};
      db.sheets = (parsed.sheets && typeof parsed.sheets === 'object') ? parsed.sheets : {};
      // Old (v1/v14-era) data.json has no staff key: default to {}.
      db.staff = (parsed.staff && typeof parsed.staff === 'object') ? parsed.staff : {};
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error('Warning: could not read data file, starting empty:', e.message);
    }
    db = { devices: {}, sheets: {}, staff: {} };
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

// A line ref is valid only if it is one of the known LINES refs.
// Anything else (absent, wrong type, unknown) falls back to "101",
// which is what the v14 subsidiary app implicitly is.
function normalizeLine(v) {
  const ref = (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
  return LINE_REFS.has(ref) ? ref : '101';
}
function isValidLine(v) {
  return (typeof v === 'string' || typeof v === 'number') && LINE_REFS.has(String(v).trim());
}
function deviceLine(device) { return normalizeLine(device && device.line); }
function sheetLine(record) {
  if (record && isValidLine(record.line)) return String(record.line).trim();
  const s = (record && record.sheet) || {};
  return normalizeLine(s.line);
}

function generateId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + crypto.randomBytes(8).toString('hex');
}

// Normalized staff object as returned by GET /api/staff.
function staffView(record) {
  return {
    id: record.id,
    name: record.name || '',
    surname: record.surname || '',
    role: record.role,
    line: normalizeLine(record.line),
    bus: record.bus != null ? record.bus : null,
    photo: typeof record.photo === 'string' ? record.photo : null,
    updatedAt: record.updatedAt || null,
  };
}

function sortStaff(list) {
  const roleRank = (r) => {
    const i = STAFF_ROLES.indexOf(r);
    return i === -1 ? STAFF_ROLES.length : i;
  };
  return list.sort((a, b) => {
    const byRole = roleRank(a.role) - roleRank(b.role);
    if (byRole !== 0) return byRole;
    const byName = String(a.name || '').localeCompare(String(b.name || ''), 'ar');
    if (byName !== 0) return byName;
    return String(a.surname || '').localeCompare(String(b.surname || ''), 'ar');
  });
}

function sortedDevices() {
  return Object.values(db.devices)
    .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
}

// Summary fields lifted from the sheet, plus the full sheet object.
function sheetSummary(record) {
  const s = record.sheet || {};
  return {
    id: s.id,
    deviceCode: record.deviceCode,
    bus: record.bus,
    line: sheetLine(record),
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
      return sendJson(res, 200, { ok: true, service: 'line101-central-server', version: '2.0.0' });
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
        const previous = db.devices[body.deviceCode] || {};
        const device = {
          deviceCode: body.deviceCode,
          bus: body.bus != null ? body.bus : null,
          // v14 sends no line: valid line else "101".
          line: normalizeLine(body.line),
          // Optional crew names: store when sent, keep previous otherwise.
          collector: isNonEmptyString(body.collector)
            ? body.collector.trim()
            : (previous.collector != null ? previous.collector : null),
          driver: isNonEmptyString(body.driver)
            ? body.driver.trim()
            : (previous.driver != null ? previous.driver : null),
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

      // GET /api/lines
      if (method === 'GET' && pathname === '/api/lines') {
        const lines = LINES.map((l) => ({
          ref: l.ref,
          from: l.from,
          to: l.to,
          busCount: Object.values(db.devices)
            .filter((d) => deviceLine(d) === l.ref).length,
          staffCount: Object.values(db.staff)
            .filter((s) => normalizeLine(s.line) === l.ref).length,
        }));
        return sendJson(res, 200, { lines });
      }

      // GET /api/staff?line=101  (no line param = all staff)
      if (method === 'GET' && pathname === '/api/staff') {
        const lineParam = url.searchParams.get('line');
        let records = Object.values(db.staff).map(staffView);
        if (lineParam != null && lineParam !== '') {
          records = records.filter((s) => s.line === lineParam.trim());
        }
        return sendJson(res, 200, { staff: sortStaff(records) });
      }

      // POST /api/staff  (upsert)
      if (method === 'POST' && pathname === '/api/staff') {
        const body = await readBody(req);
        if (!isNonEmptyString(body.name)) {
          return sendJson(res, 400, { error: 'name required' });
        }
        if (!STAFF_ROLES.includes(body.role)) {
          return sendJson(res, 400, { error: 'role must be سائق or قابض' });
        }
        if (!isValidLine(body.line)) {
          return sendJson(res, 400, { error: 'line must be one of ' + [...LINE_REFS].join(', ') });
        }
        const id = isNonEmptyString(String(body.id || '')) ? String(body.id).trim() : generateId();
        const existing = db.staff[id] || null;

        // photo: base64 string or null. Absent on update = keep existing;
        // explicit null = remove the photo.
        let photo;
        if (Object.prototype.hasOwnProperty.call(body, 'photo')) {
          if (body.photo == null) {
            photo = null;
          } else if (typeof body.photo !== 'string') {
            return sendJson(res, 400, { error: 'photo must be a base64 string or null' });
          } else if (body.photo.length > MAX_PHOTO_CHARS) {
            return sendJson(res, 413, { error: 'photo too large (max ~400KB base64)' });
          } else {
            photo = body.photo;
          }
        } else {
          photo = existing && typeof existing.photo === 'string' ? existing.photo : null;
        }

        const record = {
          id,
          name: body.name.trim(),
          surname: isNonEmptyString(body.surname)
            ? body.surname.trim()
            : (body.surname === '' ? '' : (existing ? existing.surname || '' : '')),
          role: body.role,
          line: String(body.line).trim(),
          bus: body.bus != null && String(body.bus).trim() !== ''
            ? String(body.bus).trim()
            : (body.bus === null || body.bus === ''
              ? null
              : (existing && existing.bus != null ? existing.bus : null)),
          photo,
          updatedAt: nowIso(),
        };
        db.staff[id] = record;
        await saveDb();
        return sendJson(res, 200, { ok: true, id });
      }

      // POST /api/staff/delete
      if (method === 'POST' && pathname === '/api/staff/delete') {
        const body = await readBody(req);
        if (!isNonEmptyString(String(body.id || ''))) {
          return sendJson(res, 400, { error: 'id required' });
        }
        delete db.staff[String(body.id).trim()];
        await saveDb();
        return sendJson(res, 200, { ok: true });
      }

      // GET /api/buses?line=101  (line defaults to 101)
      if (method === 'GET' && pathname === '/api/buses') {
        const lineParam = url.searchParams.get('line');
        const line = lineParam != null && lineParam !== ''
          ? lineParam.trim()
          : '101';
        const buses = sortedDevices().filter((d) => deviceLine(d) === line);
        return sendJson(res, 200, { buses });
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
          // v14 sends no line: body.line, else sheet.line, else "101".
          line: isValidLine(body.line)
            ? String(body.line).trim()
            : normalizeLine(sheet.line),
          receivedAt: nowIso(),
          sheet: sheet,
        };
        await saveDb();
        return sendJson(res, 200, { ok: true, id });
      }

      // GET /api/devices
      if (method === 'GET' && pathname === '/api/devices') {
        return sendJson(res, 200, { devices: sortedDevices() });
      }

      // GET /api/sheets?q=...&line=101
      if (method === 'GET' && pathname === '/api/sheets') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const lineParam = url.searchParams.get('line');
        let records = Object.values(db.sheets);
        if (lineParam != null && lineParam !== '') {
          records = records.filter((r) => sheetLine(r) === lineParam.trim());
        }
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
          line: sheetLine(record),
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
  console.log(`line101-central-server v2.0.0 (all lines + staff) listening on port ${PORT}`);
  console.log(`data file: ${DATA_FILE}`);
  if (!process.env.CENTRAL_CODE) {
    console.log('WARNING: CENTRAL_CODE not set, using default "101" (local test only). Set a secret CENTRAL_CODE in production.');
  }
});
