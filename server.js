'use strict';
/**
 * ETUS Sétif — Central Server (all lines + staff) — v13.0.0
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
 * New in v3: heartbeat accepts collectorName, driverName, busNumber
 * (legacy collector/driver/bus still accepted and kept in sync);
 * missing/empty fields keep their previous values instead of blanking.
 * GET /api/buses and /api/buses?line=... returns those fields plus lastSeen.
 * New in v4: heartbeat accepts collectorPhone/driverPhone (aliases
 * collectorTel/driverTel, collectorPhoneNumber/driverPhoneNumber);
 * staff records gain a phone field; GET /api/search?q=... finds a
 * collector/driver by (partial, Arabic-normalized) name and reports
 * their CURRENT line/bus from the latest heartbeat naming them, merged
 * with the staff registry (photo/phone) when the name matches.
 * New in v5: collector sheets carry bundleSerials (the collector's eight
 * bundle serial numbers, exactly as written) and remainingMoney (باقي المال);
 * both are normalized, stored, and returned in sheet list/detail.
 * Older sheets without them return eight empty serials and empty money.
 * New in v5.1: collector sheets also keep collectorPhone/driverPhone
 * (sent by the subsidiary with the sheet) and return them in sheet
 * list/detail, so the central app can print them in the sheet PDF.
 * Older sheets return empty phones. No other shape changes.
 * New in v6: driver bus-condition fields — busCondition ("good"/"defect"),
 * driverNote (free text) and inspectionTime — on collector sheets and on
 * the bus heartbeat. Sheets accept them at top level or inside the sheet
 * object and return them in list/detail (and inside the sheet object);
 * heartbeats store them on the bus status, returned by /api/buses,
 * /api/devices and /api/search, so the central bus popup shows the latest
 * condition. Merge rule (both): a field ABSENT from the payload keeps its
 * stored value, so older apps never erase it; a field sent empty/null
 * clears it; an invalid non-empty busCondition keeps the stored value.
 * Old sheets/devices without the fields return empty strings.
 * New in v7: the paper FEUILLE DE ROUTE (collector) and GRAPHIQUE DE
 * ROUTE (driver) fields on collector sheets. Collector keys (inside the
 * sheet object, top level also accepted): parkExitTime, serviceStartTime,
 * serviceNumber, disabledPassengers (int), multiTripCards (int),
 * internetCapacityStart, internetCapacityEnd. Nested driverSheet object
 * (all strings): date, period, busNumber, line, kmDeparture, kmArrival,
 * departureTime, commercialKmDeparture, stopTime, driverName, anomalies,
 * chefDeParcName, gasoilLitres, commercialKmArrivalEnd. All are
 * normalized (length caps; counts are non-negative ints), stored, and
 * returned at top level and inside the sheet object in sheet list/detail.
 * Merge rule (same spirit as v6): a field ABSENT from the payload keeps
 * its stored value, so an older app never erases it — this now also
 * covers bundleSerials/remainingMoney/bus/line when omitted. A field
 * sent empty/null clears it (counts clear to 0; driverSheet:null clears
 * the whole driver sheet, while driverSheet:{} keeps every sub-field,
 * since each sub-field is absent). Invalid values (wrong type, unknown
 * count) keep the stored value. Old sheets return empty strings, 0
 * counts, and a driverSheet of empty strings. Sheet search (q) also
 * matches serviceNumber and driverSheet driverName/anomalies/busNumber
 * (Arabic spelling variants folded, as in /api/search).
 * New in v8: LE RESTE correction. LE RESTE is the bundles REMAINING at
 * the end of work, not money. Sheets accept remainingBundles (array of
 * remaining bundle serials exactly as written; a plain count or a
 * separated string is also accepted), remainingBundlesCount, cashMoney
 * (النقد, kept as written), and bundleValue/total/difference if sent
 * (aliases totalMoney/resteTotal, resteDifference). One bundle =
 * 2000 DZD and bundles value + cash should total 18000 DZD, so the
 * server recomputes bundleValue = count x 2000, total and
 * difference = total - 18000 whenever the inputs are known, and
 * returns remainingBundles/remainingBundlesCount/cashMoney/
 * bundleValue/total/difference (top level and inside the sheet) in
 * sheet list/detail; sheet search also matches the remaining serials
 * and cash. Backward compatible: old remainingMoney maps to cashMoney
 * (and remainingMoney is kept in sync with the cash for old central
 * apps); a field ABSENT from an old payload keeps its stored value, so
 * old payloads never erase the new fields; a field sent empty/null
 * clears it. Unknown remaining bundles return null (not []), so an
 * old sheet is never mistaken for "0 bundles remaining".
 * New in v9: public, read-only passenger endpoints WITHOUT the secret:
 * GET /public/lines and GET /public/buses?line=101 (line omitted = all
 * lines). Public buses are built from an explicit whitelist — only
 * {line, busNumber, lat, lon, speedKmh, direction, nextStation,
 * running, lastSeen, ageSeconds, stale} — so names, phones, sheets,
 * deviceCode and notes can never leak. Only buses with a bus number
 * and numeric lat/lon seen within the last 30 minutes are shown,
 * deduped by line+busNumber keeping the freshest heartbeat;
 * stale=true when the heartbeat is older than 120 seconds. Line 106C
 * added to LINES (termini not yet confirmed, left empty): isValidLine
 * now accepts it, so subsidiary heartbeats/sheets and staff records
 * for 106C are stored as 106C instead of falling back to the previous
 * line / "101". Everything under /api/* still requires the secret.
 * New in v9.1: line 107 termini corrected to المحطة البرية ↔
 * حي 75 مسكن (عين أرنات) (was سطيف ↔ قجال). No other shape changes.
 * New in v10: worker profiles + company documents (all under /api/*,
 * secret required; public endpoints unchanged, still no names).
 * POST /api/profile upserts a worker profile by phoneCode
 * {phoneCode, firstName, surname, phone, role:"collector"|"driver",
 * line, busNumber, photo(base64 jpeg)}; a field absent or sent empty
 * keeps its stored value (photo included), so old/partial payloads
 * never erase a profile. GET /api/profiles?q= lists profiles with
 * Arabic-normalized search like /api/search. POST /api/documents
 * creates a company document {targetType:"worker"|"line"|"bus"|"all",
 * targetPhoneCode, line, busNumber, kind:"summons"|"document"|"notice",
 * title, body, sender}; recipients are resolved from profiles at send
 * time (worker = that phoneCode even with no profile yet, line/bus =
 * matching profiles, all = every profile) and stored as deliveries
 * [{phoneCode, firstName, surname, status:"sent", deliveredAt:null,
 * readAt:null, ackAt:null}]. GET /api/documents lists them newest
 * first with deliveries. GET /api/inbox?phoneCode=X returns that
 * worker's documents (each with myStatus) and marks sent deliveries
 * delivered. POST /api/documents/ack {id, phoneCode,
 * action:"read"|"acknowledge"} stamps readAt/ackAt and status
 * ("read"/"acknowledged", idempotent). A heartbeat whose phoneCode
 * matches a profile refreshes that profile's lastSeen and, when sent,
 * its line/busNumber. Old data.json files without profiles/documents
 * load with empty collections.
 * New in v12.1 (papers-not-arriving fix): recipients are no longer
 * frozen at send time. A line/bus/all document also reaches a worker
 * whose profile registers AFTER it was sent (profile upsert and inbox
 * fetch backfill the delivery), and a worker-target document follows
 * the worker when their phoneCode changes (app uninstalled/reinstalled)
 * if the re-registered profile matches by phone number + name (or exact
 * name+surname+role when no phone). Bus matching accepts 044 == 19044
 * (suffix, >=3 digits, within the same line). A heartbeat carrying
 * phoneCode/deviceCode + worker name fields upserts the profile, so a
 * wiped server (Render ephemeral disk) re-learns workers from ordinary
 * heartbeats/sheets. POST /api/documents returns recipientCount and a
 * warning when it is 0; GET /api/inbox returns profileRegistered and
 * serverVersion so the subsidiary can show an honest Arabic status.
 * New in v13 (communication, additive only): central-initiated message
 * threads and push-to-talk voice calls. POST /api/threads and
 * POST /api/calls require actorRole:"central" (a subsidiary payload
 * carrying actorRole:"worker" and/or its phoneCode is rejected 403);
 * a worker can only REPLY inside an existing thread they participate
 * in (POST /api/threads/:id/messages with their phoneCode) and can
 * only answer/reject/leave a call the central started. Honest limit:
 * both apps share the one x-central-code secret, so this role split
 * is enforced by endpoint design + the worker app having no create
 * UI — a modified app holding the secret could forge actorRole.
 * Messages: text (<=2000 chars) or a voice note (AAC/M4A base64,
 * <=900k chars ~60s at 32kbps). Calls: ringing -> active on first
 * answer, half-duplex voice chunks (<=600k base64 chars, sequence
 * numbers, audio purged after 15 min / 5 min after the call ends),
 * ringing expires after 90s, active calls after 30 min. Recipients
 * resolve exactly like documents (worker/line/bus/all, 044==19044
 * within the line) with the same late-binding backfill and
 * recipientCount/warning. GET /api/comms/inbox?phoneCode= is the
 * worker poll (threads + ringing/active calls). This is near-live
 * push-to-talk through polling, NOT a phone call / WebRTC.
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
const VERSION = '13.0.0';
const MAX_NAME_CHARS = 80;
const MAX_BUS_NUMBER_CHARS = 20;
const MAX_PHONE_CHARS = 25;
const MAX_DRIVER_NOTE_CHARS = 1000;
const MAX_INSPECTION_TIME_CHARS = 40;
const MAX_SHEET_TIME_CHARS = 40;
const MAX_SERVICE_NUMBER_CHARS = 40;
const MAX_INTERNET_CAPACITY_CHARS = 40;
const MAX_DRIVER_SHEET_TEXT_CHARS = 40;
const MAX_ANOMALIES_CHARS = 1000;
const MAX_SHEET_COUNT = 100000;
const MAX_PHONE_CODE_CHARS = 64;
const MAX_PROFILE_PHOTO_CHARS = 1500 * 1024; // base64 jpeg, within MAX_BODY
const MAX_DOC_TITLE_CHARS = 200;
const MAX_DOC_BODY_CHARS = 10000;
const MAX_DOC_SENDER_CHARS = 80;
// v13 communication limits.
const MAX_MSG_TEXT_CHARS = 2000;
const MAX_VOICE_B64_CHARS = 900 * 1024; // voice note in a thread
const MAX_CHUNK_B64_CHARS = 600 * 1024; // one push-to-talk chunk
const MAX_THREAD_MESSAGES = 500;
const MAX_THREADS_KEPT = 200;
const MAX_CALLS_KEPT = 100;
const MAX_CALL_CHUNKS = 400;
const CALL_RING_MS = 90 * 1000;
const CALL_MAX_MS = 30 * 60 * 1000;
const CHUNK_AUDIO_TTL_MS = 15 * 60 * 1000;

// Verified ETUS Sétif lines. Empty from/to = termini not yet confirmed.
const LINES = [
  { ref: '101', from: 'حي الأبراج', to: 'محطة نقل المسافرين' },
  { ref: '103', from: 'المحطة البرية', to: 'حي الهضاب' },
  { ref: '104', from: '', to: '' },
  { ref: '105', from: '', to: '' },
  { ref: '106A', from: '', to: '' },
  { ref: '106B', from: '', to: '' },
  { ref: '106C', from: '', to: '' },
  { ref: '107', from: 'المحطة البرية', to: 'حي 75 مسكن (عين أرنات)' },
  { ref: '108', from: 'محطة المسافرين', to: 'شوف لكداد' },
  { ref: '109', from: 'سطيف', to: 'عين أرنات' },
];
const LINE_REFS = new Set(LINES.map((l) => l.ref));
const STAFF_ROLES = ['سائق', 'قابض'];

// ---------- storage ----------
let db = { devices: {}, sheets: {}, staff: {}, profiles: {}, documents: {}, routes: {}, threads: {}, calls: {} };

function loadDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      db.devices = (parsed.devices && typeof parsed.devices === 'object') ? parsed.devices : {};
      db.sheets = (parsed.sheets && typeof parsed.sheets === 'object') ? parsed.sheets : {};
      // Old (v1/v14-era) data.json has no staff key: default to {}.
      db.staff = (parsed.staff && typeof parsed.staff === 'object' && !Array.isArray(parsed.staff)) ? parsed.staff : {};
      // Pre-v10 data.json has no profiles/documents keys: default to {}.
      db.profiles = (parsed.profiles && typeof parsed.profiles === 'object' && !Array.isArray(parsed.profiles)) ? parsed.profiles : {};
      db.documents = (parsed.documents && typeof parsed.documents === 'object' && !Array.isArray(parsed.documents)) ? parsed.documents : {};
      // Pre-v11 data.json has no routes key: default to {}.
      db.routes = (parsed.routes && typeof parsed.routes === 'object' && !Array.isArray(parsed.routes)) ? parsed.routes : {};
      // Pre-v13 data.json has no threads/calls keys: default to {}.
      db.threads = (parsed.threads && typeof parsed.threads === 'object' && !Array.isArray(parsed.threads)) ? parsed.threads : {};
      db.calls = (parsed.calls && typeof parsed.calls === 'object' && !Array.isArray(parsed.calls)) ? parsed.calls : {};
    }
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error('Warning: could not read data file, starting empty:', e.message);
    }
    db = { devices: {}, sheets: {}, staff: {}, profiles: {}, documents: {}, routes: {}, threads: {}, calls: {} };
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
function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-central-code',
    ...(extraHeaders || {}),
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

// Sanitize a short text field (names, bus number): strings/numbers only,
// control characters stripped, whitespace collapsed, length-limited.
// Returns null when absent/empty/wrong type, meaning "keep previous".
function cleanShortText(v, maxChars) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const cleaned = String(v)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}
// First usable value among aliases, e.g. collectorName then legacy collector.
function firstCleanText(values, maxChars) {
  for (const v of values) {
    const cleaned = cleanShortText(v, maxChars);
    if (cleaned != null) return cleaned;
  }
  return null;
}

// Sanitize a phone number: keep digits, a leading +, spaces, dashes and
// parentheses only; length-limited; needs at least 6 digits to count.
// Returns null when absent/empty/invalid, meaning "keep previous"
// (heartbeat) — an old subsidiary app must never blank a stored phone.
function cleanPhone(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  let cleaned = String(v)
    .replace(/[^\d+\s\-()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PHONE_CHARS)
    .trim();
  // '+' only makes sense at the start.
  if (cleaned.indexOf('+') > 0) cleaned = cleaned.replace(/\+/g, '').trim();
  const digits = cleaned.replace(/\D/g, '');
  return digits.length >= 6 ? cleaned : null;
}
function firstCleanPhone(values) {
  for (const v of values) {
    const cleaned = cleanPhone(v);
    if (cleaned != null) return cleaned;
  }
  return null;
}

// ---------- driver bus-condition fields (v6) ----------
// busCondition: "good" or "defect" (case-insensitive); anything else
// normalizes to '' (no condition reported).
function normalizeBusCondition(v) {
  if (typeof v !== 'string') return '';
  const c = v.trim().toLowerCase();
  return (c === 'good' || c === 'defect') ? c : '';
}
// driverNote: free text (Arabic welcome); line breaks kept, other
// control characters stripped, length-limited.
function normalizeDriverNote(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, MAX_DRIVER_NOTE_CHARS)
    .trim();
}
// inspectionTime: kept as written (e.g. "06:30" or an ISO timestamp),
// whitespace collapsed, length-limited.
function normalizeInspectionTime(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_INSPECTION_TIME_CHARS)
    .trim();
}
const CONDITION_FIELDS = [
  ['busCondition', normalizeBusCondition],
  ['driverNote', normalizeDriverNote],
  ['inspectionTime', normalizeInspectionTime],
];
// Merge one condition field from a payload into its stored value:
// absent = keep previous (older apps must not erase it); sent
// empty/null = clear; invalid non-empty (e.g. unknown busCondition)
// = keep previous rather than storing garbage.
function mergedConditionField(source, key, previous, normalize) {
  if (!source || !Object.prototype.hasOwnProperty.call(source, key)) {
    return previous || '';
  }
  const raw = source[key];
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return '';
  return normalize(raw) || previous || '';
}
// Condition fields of a stored sheet record (record level wins, then
// inside the sheet object); old records return empty strings.
function sheetConditionFields(record) {
  const r = record || {};
  const sh = r.sheet || {};
  const out = {};
  for (const [key, normalize] of CONDITION_FIELDS) {
    out[key] = normalize(r[key]) || normalize(sh[key]);
  }
  return out;
}

// ---------- Arabic-insensitive name matching (for /api/search) ----------
// Lowercases, strips diacritics (tashkeel), tatweel and punctuation, and
// folds common letter variants: ة->ه, ى->ي, إ/أ/آ/ٱ->ا, ؤ->و, ئ->ي,
// standalone ء dropped. So "السعيد" finds "السّعيد", "فاطمه" finds "فاطمة".
function normalizeArabicName(v) {
  return String(v == null ? '' : v)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')        // Latin combining marks
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '') // tashkeel, superscript alef, tatweel
    .replace(/[\u06d6-\u06ed]/g, '')        // Quranic annotation marks
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627') // آ أ إ ٱ -> ا
    .replace(/\u0629/g, '\u0647')           // ة -> ه
    .replace(/\u0649/g, '\u064a')           // ى -> ي
    .replace(/\u0624/g, '\u0648')           // ؤ -> و
    .replace(/\u0626/g, '\u064a')           // ئ -> ي
    .replace(/\u0621/g, '')                 // ء dropped
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
// True when every query token appears (as a substring) in the candidate
// name: searching by first name, surname, both (any order) or a partial
// token all work. A query with 4+ digits also matches by phone digits.
function matchesNameQuery(queryNorm, candidateName, phone) {
  if (!queryNorm) return false;
  const cand = normalizeArabicName(candidateName);
  const tokens = queryNorm.split(' ').filter(Boolean);
  if (tokens.length > 0 && cand &&
      tokens.every((t) => cand.indexOf(t) !== -1)) return true;
  const qDigits = queryNorm.replace(/\D/g, '');
  if (qDigits.length >= 4 && phone) {
    return String(phone).replace(/\D/g, '').indexOf(qDigits) !== -1;
  }
  return false;
}
// Order-insensitive identity key for a full name ("مهشي السعيد" ==
// "السعيد مهشي"), used to dedupe a person across buses and to merge a
// bus heartbeat person with their staff-registry record (photo).
function nameIdentityKey(name) {
  const norm = normalizeArabicName(name);
  return norm ? norm.split(' ').sort().join(' ') : '';
}
function staffRoleKey(role) {
  if (role === 'قابض') return 'collector';
  if (role === 'سائق') return 'driver';
  return null;
}

// A line ref is valid only if it is one of the known LINES refs.
// Anything else (absent, wrong type, unknown) falls back to "101",
// which is what the v14 subsidiary app implicitly is.
function normalizeLine(v) {
  const ref = (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
  return LINE_REFS.has(ref) ? ref : '101';
}
function normalizeLineRef(v) {
  return (typeof v === 'string' || typeof v === 'number')
    ? String(v).trim().toUpperCase() : '';
}
function isValidLine(v) {
  return LINE_REFS.has(normalizeLineRef(v));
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
    phone: cleanPhone(record.phone),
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


// ---------- worker profiles + company documents (v10) ----------
// phoneCode is the worker's stable identity (chosen on their phone);
// it keys the profile and addresses documents to that worker.
function cleanPhoneCode(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PHONE_CODE_CHARS)
    .trim();
}
const PROFILE_ROLES = ['collector', 'driver'];
// Accept the Arabic role words too, store the canonical English key.
function normalizeProfileRole(v) {
  if (typeof v !== 'string') return '';
  const r = v.trim().toLowerCase();
  if (r === 'collector' || r === 'قابض') return 'collector';
  if (r === 'driver' || r === 'سائق') return 'driver';
  return '';
}
function profileView(record) {
  const r = record || {};
  return {
    phoneCode: cleanPhoneCode(r.phoneCode),
    firstName: cleanShortText(r.firstName, MAX_NAME_CHARS) || '',
    surname: cleanShortText(r.surname, MAX_NAME_CHARS) || '',
    phone: cleanShortText(r.phone, MAX_PHONE_CHARS) || '',
    role: normalizeProfileRole(r.role),
    line: isValidLine(r.line) ? normalizeLineRef(r.line) : '',
    busNumber: cleanShortText(r.busNumber, MAX_BUS_NUMBER_CHARS) || '',
    photo: typeof r.photo === 'string' ? r.photo : '',
    updatedAt: r.updatedAt || null,
    lastSeen: r.lastSeen || null,
  };
}
const DOCUMENT_TARGET_TYPES = ['worker', 'line', 'bus', 'all'];
const DOCUMENT_KINDS = ['summons', 'document', 'notice'];
function deliveryView(d) {
  const r = d || {};
  return {
    phoneCode: cleanPhoneCode(r.phoneCode),
    firstName: cleanShortText(r.firstName, MAX_NAME_CHARS) || '',
    surname: cleanShortText(r.surname, MAX_NAME_CHARS) || '',
    status: ['sent', 'delivered', 'read', 'acknowledged'].includes(r.status)
      ? r.status : 'sent',
    deliveredAt: r.deliveredAt || null,
    readAt: r.readAt || null,
    ackAt: r.ackAt || null,
  };
}
function documentView(record) {
  const r = record || {};
  return {
    id: r.id,
    targetType: DOCUMENT_TARGET_TYPES.includes(r.targetType) ? r.targetType : 'all',
    targetPhoneCode: cleanPhoneCode(r.targetPhoneCode),
    line: isValidLine(r.line) ? normalizeLineRef(r.line) : '',
    busNumber: cleanShortText(r.busNumber, MAX_BUS_NUMBER_CHARS) || '',
    kind: DOCUMENT_KINDS.includes(r.kind) ? r.kind : 'document',
    title: typeof r.title === 'string' ? r.title : '',
    body: typeof r.body === 'string' ? r.body : '',
    sender: typeof r.sender === 'string' ? r.sender : '',
    createdAt: r.createdAt || null,
    deliveries: Array.isArray(r.deliveries) ? r.deliveries.map(deliveryView) : [],
  };
}
// Newest first; _seq breaks ties between documents created in the
// same millisecond (it is internal and never exposed by documentView).
function sortedDocuments() {
  return Object.values(db.documents).sort((a, b) => {
    const byTime = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    if (byTime !== 0) return byTime;
    return (b._seq || 0) - (a._seq || 0);
  });
}
// Bus numbers: exact after stripping spaces/leading zeros, or one is
// the other's suffix with >=3 digits (044 == 19044, the same bus as
// written short on paper vs full in the registry). Callers always
// also require the same line, so a suffix cannot cross lines.
function normalizeBusNumber(v) {
  const t = String(v == null ? '' : v).replace(/[\s-]/g, '').toUpperCase();
  return t.replace(/^0+(?=\d)/, '');
}
function busNumbersMatch(a, b) {
  const x = normalizeBusNumber(a);
  const y = normalizeBusNumber(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // Suffix on the raw digits, leading zero kept: 044 is the last
  // three digits of 19044 (stripping zeros first would leave "44").
  const raw = (v) => String(v == null ? '' : v).replace(/[\s-]/g, '');
  const rx = raw(a);
  const ry = raw(b);
  const short = rx.length <= ry.length ? rx : ry;
  const long = rx.length <= ry.length ? ry : rx;
  return short.length >= 3 && /^\d+$/.test(short) && long.endsWith(short);
}
function profileMatchesDocument(profile, doc) {
  const pr = profileView(profile);
  if (!pr.phoneCode) return false;
  const type = DOCUMENT_TARGET_TYPES.includes(doc.targetType)
    ? doc.targetType : 'all';
  if (type === 'worker') {
    return cleanPhoneCode(doc.targetPhoneCode) === pr.phoneCode;
  }
  if (type === 'all') return true;
  const line = isValidLine(doc.line) ? normalizeLineRef(doc.line) : '';
  if (!line || pr.line !== line) return false;
  if (type === 'line') return true;
  return busNumbersMatch(pr.busNumber, doc.busNumber);
}
// Add a delivery row for this profile to every stored document it
// matches but has no row for yet (sent before the profile existed, or
// before it moved to this line/bus). Returns rows added. This is what
// rescues papers sent while the worker was unregistered/stale.
function backfillDeliveriesForProfile(profile) {
  const pr = profileView(profile);
  if (!pr.phoneCode) return 0;
  let added = 0;
  for (const doc of Object.values(db.documents)) {
    if (!Array.isArray(doc.deliveries)) doc.deliveries = [];
    if (doc.deliveries.some(
      (d) => cleanPhoneCode(d.phoneCode) === pr.phoneCode)) continue;
    if (!profileMatchesDocument(pr, doc)) continue;
    doc.deliveries.push({
      phoneCode: pr.phoneCode,
      firstName: pr.firstName || '',
      surname: pr.surname || '',
      status: 'sent',
      deliveredAt: null,
      readAt: null,
      ackAt: null,
    });
    added++;
  }
  return added;
}
function phoneDigits(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.startsWith('00213')) d = d.slice(5);
  else if (d.startsWith('213') && d.length > 9) d = d.slice(3);
  return d.replace(/^0+/, '');
}
// Same worker, new phoneCode (uninstall/reinstall regenerated it):
// match another stored profile by phone digits + a name part, or by
// exact first+surname+role when no phone is known on either side.
function sameWorkerProfile(a, b) {
  const x = profileView(a);
  const y = profileView(b);
  if (!x.phoneCode || !y.phoneCode || x.phoneCode === y.phoneCode) return false;
  const nameEq = (u, v) => u && v
    && normalizeArabicName(u) === normalizeArabicName(v);
  const px = phoneDigits(x.phone);
  const py = phoneDigits(y.phone);
  if (px && py) {
    return px === py && (nameEq(x.surname, y.surname)
      || nameEq(x.firstName, y.firstName));
  }
  // No phone on either side: exact name+role AND same line or bus,
  // so a namesake on another line never inherits the papers.
  return nameEq(x.firstName, y.firstName) && nameEq(x.surname, y.surname)
    && x.role && x.role === y.role
    && ((x.line && x.line === y.line)
      || busNumbersMatch(x.busNumber, y.busNumber));
}
// Move every delivery (and worker target) from stale codes of the
// same worker onto the current code, then drop the stale profiles so
// central never shows duplicate cards for one worker again.
function migrateStaleProfiles(current) {
  const cur = profileView(current);
  let migrated = 0;
  const staleCodes = [];
  for (const code of Object.keys(db.profiles)) {
    if (code === cur.phoneCode) continue;
    if (!sameWorkerProfile(db.profiles[code], cur)) continue;
    staleCodes.push(code);
    for (const doc of Object.values(db.documents)) {
      if (!Array.isArray(doc.deliveries)) doc.deliveries = [];
      const stale = doc.deliveries.filter(
        (d) => cleanPhoneCode(d.phoneCode) === code);
      const already = doc.deliveries.some(
        (d) => cleanPhoneCode(d.phoneCode) === cur.phoneCode);
      for (const d of stale) {
        if (already) {
          doc.deliveries.splice(doc.deliveries.indexOf(d), 1);
        } else {
          d.phoneCode = cur.phoneCode;
          if (!d.firstName) d.firstName = cur.firstName;
          if (!d.surname) d.surname = cur.surname;
          migrated++;
        }
      }
      if (cleanPhoneCode(doc.targetPhoneCode) === code) {
        doc.targetPhoneCode = cur.phoneCode;
      }
    }
    delete db.profiles[code];
  }
  // Orphan rows: a worker-target paper sent to a code whose profile
  // is already gone still carries the worker's name in its delivery;
  // if that name is this worker, the paper follows the new code.
  const nameEq = (u, v) => u && v
    && normalizeArabicName(u) === normalizeArabicName(v);
  for (const doc of Object.values(db.documents)) {
    if (!Array.isArray(doc.deliveries)) continue;
    for (const d of doc.deliveries) {
      const code = cleanPhoneCode(d.phoneCode);
      if (!code || code === cur.phoneCode || db.profiles[code]) continue;
      if (nameEq(d.firstName, cur.firstName)
          && nameEq(d.surname, cur.surname)) {
        d.phoneCode = cur.phoneCode;
        if (cleanPhoneCode(doc.targetPhoneCode) === code) {
          doc.targetPhoneCode = cur.phoneCode;
        }
        migrated++;
      }
    }
  }
  migrated += migrateCommsForProfile(cur, staleCodes);
  return migrated;
}

// ---------- communication: threads + push-to-talk calls (v13) ----------
// Only the central app starts a thread/call. The worker app identifies
// itself with actorRole:"worker" + its phoneCode and is rejected here;
// the central app sends actorRole:"central" and no phoneCode. (Shared
// secret caveat: see the v13 header note.)
function isCentralActor(body) {
  if (!body || typeof body !== 'object') return false;
  const role = typeof body.actorRole === 'string'
    ? body.actorRole.trim().toLowerCase() : '';
  if (role !== 'central') return false;
  // A payload that also claims a worker identity is not the central.
  if (cleanPhoneCode(body.phoneCode)) return false;
  return true;
}
// Same target shape/validation as documents. Returns {error} or the
// normalized {targetType,targetPhoneCode,line,busNumber,recipients}.
function resolveTarget(body) {
  const targetType = typeof body.targetType === 'string'
    ? body.targetType.trim().toLowerCase() : '';
  if (!DOCUMENT_TARGET_TYPES.includes(targetType)) {
    return { error: 'targetType must be worker, line, bus or all' };
  }
  const targetPhoneCode = cleanPhoneCode(body.targetPhoneCode);
  const line = isValidLine(body.line) ? normalizeLineRef(body.line) : '';
  const busNumber = cleanShortText(body.busNumber, MAX_BUS_NUMBER_CHARS) || '';
  if (targetType === 'worker' && !targetPhoneCode) {
    return { error: 'targetPhoneCode required for worker target' };
  }
  if ((targetType === 'line' || targetType === 'bus') && !line) {
    return { error: 'valid line required for line/bus target' };
  }
  if (targetType === 'bus' && !busNumber) {
    return { error: 'busNumber required for bus target' };
  }
  const target = { targetType, targetPhoneCode, line, busNumber };
  const allProfiles = Object.values(db.profiles).map(profileView)
    .filter((pr) => pr.phoneCode);
  let recipients;
  if (targetType === 'worker') {
    const known = allProfiles.find((pr) => pr.phoneCode === targetPhoneCode);
    recipients = [known || { phoneCode: targetPhoneCode, firstName: '', surname: '', line: '', busNumber: '', role: '' }];
  } else {
    recipients = allProfiles.filter((pr) => profileMatchesDocument(pr, target));
  }
  const seen = new Set();
  target.recipients = recipients.filter((pr) => {
    if (seen.has(pr.phoneCode)) return false;
    seen.add(pr.phoneCode);
    return true;
  });
  return target;
}
function targetLabel(t) {
  if (t.targetType === 'worker') return 'worker';
  if (t.targetType === 'line') return 'line ' + t.line;
  if (t.targetType === 'bus') return 'bus ' + t.busNumber + ' line ' + t.line;
  return 'all workers';
}
function participantOf(pr) {
  return {
    phoneCode: pr.phoneCode,
    firstName: pr.firstName || '',
    surname: pr.surname || '',
    line: pr.line || '',
    busNumber: pr.busNumber || '',
    role: pr.role || '',
  };
}
function cleanAudio(v, maxChars) {
  if (typeof v !== 'string') return '';
  const t = v.trim();
  if (!t || t.length > maxChars) return '';
  // base64 alphabet only (data: URLs are stripped by the apps).
  return /^[A-Za-z0-9+/=\s]+$/.test(t) ? t.replace(/\s+/g, '') : '';
}
function cleanDurationMs(v) {
  const n = Number(v);
  if (!isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n), 5 * 60 * 1000);
}
// One thread message from a payload: text XOR voice note.
function messageFromBody(body, senderRole, senderPhoneCode, senderName) {
  const text = normalizeSheetText(body.text, MAX_MSG_TEXT_CHARS, true);
  const audio = cleanAudio(body.audioBase64, MAX_VOICE_B64_CHARS);
  if (!text && !audio) return null;
  return {
    id: generateId(),
    senderRole, // 'central' | 'worker'
    senderPhoneCode: senderPhoneCode || '',
    senderName: senderName || '',
    kind: audio ? 'voice' : 'text',
    text: audio ? '' : text,
    audioBase64: audio,
    mime: audio ? 'audio/mp4' : '',
    durationMs: audio ? cleanDurationMs(body.durationMs) : 0,
    createdAt: nowIso(),
    deliveredTo: [],
    readBy: [],
  };
}
function messageView(m, includeAudio) {
  const r = m || {};
  return {
    id: r.id,
    senderRole: r.senderRole === 'worker' ? 'worker' : 'central',
    senderPhoneCode: cleanPhoneCode(r.senderPhoneCode),
    senderName: typeof r.senderName === 'string' ? r.senderName : '',
    kind: r.kind === 'voice' ? 'voice' : 'text',
    text: typeof r.text === 'string' ? r.text : '',
    audioBase64: includeAudio && typeof r.audioBase64 === 'string'
      ? r.audioBase64 : '',
    mime: typeof r.mime === 'string' ? r.mime : '',
    durationMs: cleanDurationMs(r.durationMs),
    createdAt: r.createdAt || null,
    readBy: Array.isArray(r.readBy) ? r.readBy : [],
  };
}
function threadParticipants(thread) {
  return Array.isArray(thread.participants) ? thread.participants : [];
}
function threadView(thread, opts) {
  const o = opts || {};
  const messages = Array.isArray(thread.messages) ? thread.messages : [];
  const last = messages.length ? messages[messages.length - 1] : null;
  let unread = 0;
  for (const m of messages) {
    if (o.forPhoneCode) {
      if (m.senderRole === 'central'
          && !(m.readBy || []).includes(o.forPhoneCode)) unread++;
    } else if (m.senderRole === 'worker'
        && !(m.readBy || []).includes('central')) unread++;
  }
  const view = {
    id: thread.id,
    targetType: thread.targetType,
    targetPhoneCode: cleanPhoneCode(thread.targetPhoneCode),
    line: thread.line || '',
    busNumber: thread.busNumber || '',
    title: typeof thread.title === 'string' ? thread.title : '',
    sender: typeof thread.sender === 'string' ? thread.sender : '',
    createdAt: thread.createdAt || null,
    updatedAt: thread.updatedAt || thread.createdAt || null,
    participants: threadParticipants(thread).map(participantOf),
    recipientCount: threadParticipants(thread).length,
    messageCount: messages.length,
    unreadCount: unread,
    lastMessage: last ? messageView(last, false) : null,
  };
  if (o.withMessages) {
    view.messages = messages.map((m) => messageView(m, true));
  }
  return view;
}
function sortedThreads() {
  return Object.values(db.threads).sort((a, b) => {
    const byTime = String(b.updatedAt || b.createdAt || '')
      .localeCompare(String(a.updatedAt || a.createdAt || ''));
    if (byTime !== 0) return byTime;
    return (b._seq || 0) - (a._seq || 0);
  });
}
const CALL_STATUSES = ['ringing', 'active', 'ended', 'rejected', 'missed'];
function callParticipants(call) {
  return Array.isArray(call.participants) ? call.participants : [];
}
function callView(call, opts) {
  const o = opts || {};
  const view = {
    id: call.id,
    targetType: call.targetType,
    targetPhoneCode: cleanPhoneCode(call.targetPhoneCode),
    line: call.line || '',
    busNumber: call.busNumber || '',
    sender: typeof call.sender === 'string' ? call.sender : '',
    status: CALL_STATUSES.includes(call.status) ? call.status : 'ended',
    createdAt: call.createdAt || null,
    answeredAt: call.answeredAt || null,
    endedAt: call.endedAt || null,
    endReason: typeof call.endReason === 'string' ? call.endReason : '',
    participants: callParticipants(call).map((pt) => ({
      ...participantOf(pt),
      state: ['ringing', 'answered', 'rejected', 'left'].includes(pt.state)
        ? pt.state : 'ringing',
      answeredAt: pt.answeredAt || null,
    })),
    recipientCount: callParticipants(call).length,
    nextSeq: call.nextSeq || 1,
  };
  if (o.chunksAfter != null) {
    view.chunks = (Array.isArray(call.chunks) ? call.chunks : [])
      .filter((c) => c.seq > o.chunksAfter && c.from !== o.excludeFrom)
      .map((c) => ({
        seq: c.seq,
        from: c.from,
        fromName: c.fromName || '',
        audioBase64: typeof c.audioBase64 === 'string' ? c.audioBase64 : '',
        mime: c.mime || 'audio/mp4',
        durationMs: cleanDurationMs(c.durationMs),
        createdAt: c.createdAt || null,
      }));
  }
  return view;
}
function sortedCalls() {
  return Object.values(db.calls).sort((a, b) => {
    const byTime = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    if (byTime !== 0) return byTime;
    return (b._seq || 0) - (a._seq || 0);
  });
}
// Lazy expiry/TTL, run on every comms access: ringing calls nobody
// answered become 'missed', over-long calls end, old chunk audio is
// purged (metadata/seq stay so polling never replays), and stored
// threads/calls are capped so data.json cannot grow without bound.
function cleanupComms() {
  const now = Date.now();
  let changed = false;
  for (const call of Object.values(db.calls)) {
    const created = Date.parse(call.createdAt || '') || now;
    if (call.status === 'ringing' && now - created > CALL_RING_MS) {
      call.status = 'missed';
      call.endedAt = nowIso();
      call.endReason = 'no-answer';
      changed = true;
    }
    if (call.status === 'active') {
      const answered = Date.parse(call.answeredAt || '') || created;
      if (now - answered > CALL_MAX_MS) {
        call.status = 'ended';
        call.endedAt = nowIso();
        call.endReason = 'max-duration';
        changed = true;
      }
    }
    if (Array.isArray(call.chunks)) {
      const endedAt = Date.parse(call.endedAt || '') || 0;
      for (const c of call.chunks) {
        if (!c.audioBase64) continue;
        const at = Date.parse(c.createdAt || '') || now;
        if (now - at > CHUNK_AUDIO_TTL_MS
            || (endedAt && now - endedAt > 5 * 60 * 1000)) {
          c.audioBase64 = '';
          changed = true;
        }
      }
      if (call.chunks.length > MAX_CALL_CHUNKS) {
        call.chunks = call.chunks.slice(-MAX_CALL_CHUNKS);
        changed = true;
      }
    }
  }
  // Voice notes in threads: audio purged after 30 days (text stays),
  // so data.json cannot grow without bound on the ephemeral disk.
  for (const t of Object.values(db.threads)) {
    for (const m of t.messages || []) {
      if (m.kind === 'voice' && m.audioBase64) {
        const at = Date.parse(m.createdAt || '') || now;
        if (now - at > 30 * 24 * 60 * 60 * 1000) {
          m.audioBase64 = '';
          changed = true;
        }
      }
    }
  }
  const threads = sortedThreads();
  for (const t of threads.slice(MAX_THREADS_KEPT)) {
    delete db.threads[t.id];
    changed = true;
  }
  const calls = sortedCalls();
  for (const c of calls.slice(MAX_CALLS_KEPT)) {
    if (c.status === 'ringing' || c.status === 'active') continue;
    delete db.calls[c.id];
    changed = true;
  }
  return changed;
}
// Late binding like papers: a line/bus/all thread (and a still
// ringing/active call) also reaches a worker whose profile registers
// after it was created.
function backfillCommsForProfile(profile) {
  const pr = profileView(profile);
  if (!pr.phoneCode) return 0;
  let added = 0;
  for (const thread of Object.values(db.threads)) {
    if (!Array.isArray(thread.participants)) thread.participants = [];
    if (thread.participants.some(
      (pt) => cleanPhoneCode(pt.phoneCode) === pr.phoneCode)) continue;
    if (!profileMatchesDocument(pr, thread)) continue;
    thread.participants.push(participantOf(pr));
    added++;
  }
  cleanupComms();
  for (const call of Object.values(db.calls)) {
    if (call.status !== 'ringing' && call.status !== 'active') continue;
    if (!Array.isArray(call.participants)) call.participants = [];
    if (call.participants.some(
      (pt) => cleanPhoneCode(pt.phoneCode) === pr.phoneCode)) continue;
    if (!profileMatchesDocument(pr, call)) continue;
    call.participants.push({ ...participantOf(pr), state: 'ringing', answeredAt: null });
    added++;
  }
  return added;
}
// A regenerated phoneCode (reinstall) keeps its threads/calls: move
// participant rows + worker target from stale codes of the same worker.
function migrateCommsForProfile(current, staleCodes) {
  const cur = profileView(current);
  let moved = 0;
  const moveIn = (record) => {
    if (!Array.isArray(record.participants)) record.participants = [];
    for (const code of staleCodes) {
      const already = record.participants.some(
        (pt) => cleanPhoneCode(pt.phoneCode) === cur.phoneCode);
      for (const pt of record.participants) {
        if (cleanPhoneCode(pt.phoneCode) !== code) continue;
        if (already) pt.phoneCode = '';
        else {
          pt.phoneCode = cur.phoneCode;
          if (!pt.firstName) pt.firstName = cur.firstName;
          if (!pt.surname) pt.surname = cur.surname;
          moved++;
        }
      }
      record.participants = record.participants.filter(
        (pt) => cleanPhoneCode(pt.phoneCode));
      if (cleanPhoneCode(record.targetPhoneCode) === code) {
        record.targetPhoneCode = cur.phoneCode;
      }
    }
  };
  for (const t of Object.values(db.threads)) moveIn(t);
  for (const c of Object.values(db.calls)) moveIn(c);
  return moved;
}
function nextSeqOf(collection) {
  return Object.values(collection)
    .reduce((max, d) => Math.max(max, d._seq || 0), 0) + 1;
}
function recipientWarning(count, what) {
  return count === 0
    ? 'no registered worker matches this target yet; the ' + what
      + ' is stored and will reach the worker when their profile '
      + 'registers from the subsidiary app'
    : null;
}

// Heartbeat/sheet -> profile: the subsidiary sends deviceCode (its
// phoneCode) plus its own worker name fields. Upsert the profile from
// non-empty fields only, so a wiped server re-learns the worker from
// ordinary traffic and line/bus stay current. A heartbeat with no
// worker name at all only refreshes lastSeen of a known profile.
function upsertProfileFromTraffic(body, line, busNumber, lastSeen) {
  const code = cleanPhoneCode(body.phoneCode || body.deviceCode
    || body.workerPhoneCode);
  if (!code) return null;
  const firstName = firstCleanText(
    [body.workerFirstName, body.profileFirstName], MAX_NAME_CHARS);
  const surname = firstCleanText(
    [body.workerSurname, body.profileSurname], MAX_NAME_CHARS);
  const existing = db.profiles[code] ? profileView(db.profiles[code]) : null;
  if (!existing && !firstName && !surname) return null;
  const role = normalizeProfileRole(body.workerRole || body.profileRole)
    || (existing ? existing.role : '');
  const phone = firstCleanText(
    [body.workerPhone, body.profilePhone], MAX_PHONE_CHARS);
  const profile = {
    phoneCode: code,
    firstName: firstName || (existing ? existing.firstName : ''),
    surname: surname || (existing ? existing.surname : ''),
    phone: phone || (existing ? existing.phone : ''),
    role,
    line: isValidLine(line) ? normalizeLineRef(line)
      : (existing ? existing.line : ''),
    busNumber: cleanShortText(busNumber, MAX_BUS_NUMBER_CHARS)
      || (existing ? existing.busNumber : ''),
    photo: existing ? existing.photo : '',
    updatedAt: existing ? existing.updatedAt : lastSeen,
    lastSeen,
  };
  db.profiles[code] = profile;
  migrateStaleProfiles(profile);
  backfillDeliveriesForProfile(profile);
  backfillCommsForProfile(profile);
  return profile;
}
function touchProfilesFromHeartbeat(body, device) {
  upsertProfileFromTraffic(body, body.line,
    firstCleanText([body.busNumber, body.bus], MAX_BUS_NUMBER_CHARS),
    device.lastSeen);
  // Legacy collector/driver phone codes, if a future app sends them.
  const codes = [body.collectorPhoneCode, body.driverPhoneCode]
    .map(cleanPhoneCode).filter(Boolean);
  for (const code of [...new Set(codes)]) {
    const profile = db.profiles[code];
    if (!profile) continue;
    profile.lastSeen = device.lastSeen;
    if (isValidLine(body.line)) profile.line = normalizeLineRef(body.line);
    const busNumber = firstCleanText(
      [body.busNumber, body.bus], MAX_BUS_NUMBER_CHARS);
    if (busNumber) profile.busNumber = busNumber;
  }
}

function sortedDevices() {
  return Object.values(db.devices)
    .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')));
}

// Bus/device as returned by GET /api/buses and GET /api/devices.
// Guarantees the v3 fields (collectorName, driverName, busNumber, line,
// lastSeen) even for records stored by v2/v14, deriving them from the
// legacy collector/driver/bus fields; legacy aliases stay in sync.
function busView(device) {
  const d = device || {};
  const collectorName = firstCleanText([d.collectorName, d.collector], MAX_NAME_CHARS);
  const driverName = firstCleanText([d.driverName, d.driver], MAX_NAME_CHARS);
  const busNumber = firstCleanText([d.busNumber, d.bus], MAX_BUS_NUMBER_CHARS);
  const collectorPhone = firstCleanPhone(
    [d.collectorPhone, d.collectorTel, d.collectorPhoneNumber]);
  const driverPhone = firstCleanPhone(
    [d.driverPhone, d.driverTel, d.driverPhoneNumber]);
  return {
    ...d,
    bus: busNumber,
    busNumber,
    collector: collectorName,
    collectorName,
    driver: driverName,
    driverName,
    collectorPhone,
    driverPhone,
    busCondition: normalizeBusCondition(d.busCondition),
    driverNote: normalizeDriverNote(d.driverNote),
    inspectionTime: normalizeInspectionTime(d.inspectionTime),
    line: deviceLine(d),
    lastSeen: d.lastSeen || null,
  };
}

// ---------- public passenger view (v9, no secret) ----------
// Built field-by-field from a whitelist: NEVER spread a device record
// here, or names/phones/deviceCode/notes would leak to passengers.
const PUBLIC_STALE_AFTER_SECONDS = 120;
const PUBLIC_MAX_AGE_SECONDS = 30 * 60;
// direction/nextStation: keep a finite number as sent, clean and cap a
// string, anything else (object/array/bool) becomes null.
function publicScalar(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return cleanShortText(v, 80);
}
// Public buses, optionally for one line (null = all lines). Only buses
// with a bus number (the primary reference passengers see), numeric
// in-range lat/lon and a parseable lastSeen within the last 30 minutes;
// deduped by line+busNumber keeping the freshest eligible heartbeat
// (two phones reporting the same bus show once). Sorted by line order
// in LINES, then bus number.
function publicBuses(lineFilter, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const byKey = new Map(); // line\0busNumber -> { lastSeenMs, bus }
  for (const device of Object.values(db.devices)) {
    const d = device || {};
    const line = deviceLine(d);
    if (lineFilter && line !== lineFilter) continue;
    const busNumber = firstCleanText([d.busNumber, d.bus], MAX_BUS_NUMBER_CHARS);
    if (!busNumber) continue;
    if (typeof d.lat !== 'number' || !Number.isFinite(d.lat)
        || d.lat < -90 || d.lat > 90) continue;
    if (typeof d.lon !== 'number' || !Number.isFinite(d.lon)
        || d.lon < -180 || d.lon > 180) continue;
    const lastSeenMs = Date.parse(d.lastSeen);
    if (!Number.isFinite(lastSeenMs)) continue;
    const ageSeconds = Math.max(0, Math.floor((now - lastSeenMs) / 1000));
    if (ageSeconds > PUBLIC_MAX_AGE_SECONDS) continue;
    const key = line + '\u0000' + busNumber;
    const existing = byKey.get(key);
    if (existing && existing.lastSeenMs >= lastSeenMs) continue;
    byKey.set(key, {
      lastSeenMs,
      bus: {
        line,
        busNumber,
        lat: d.lat,
        lon: d.lon,
        speedKmh: (typeof d.speedKmh === 'number'
          && Number.isFinite(d.speedKmh) && d.speedKmh >= 0)
          ? d.speedKmh : null,
        direction: publicScalar(d.direction),
        nextStation: publicScalar(d.nextStation),
        running: typeof d.running === 'boolean' ? d.running : null,
        lastSeen: d.lastSeen,
        ageSeconds,
        stale: ageSeconds > PUBLIC_STALE_AFTER_SECONDS,
      },
    });
  }
  const lineRank = (ref) => {
    const i = LINES.findIndex((l) => l.ref === ref);
    return i === -1 ? LINES.length : i;
  };
  return [...byKey.values()]
    .map((entry) => entry.bus)
    .sort((a, b) => {
      const byLine = lineRank(a.line) - lineRank(b.line);
      if (byLine !== 0) return byLine;
      return String(a.busNumber).localeCompare(
        String(b.busNumber), undefined, { numeric: true });
    });
}

// The collector's eight bundle serials, exactly as written (letters+digits).
function normalizeBundleSerials(v) {
  const out = ['', '', '', '', '', '', '', ''];
  if (Array.isArray(v)) {
    for (let i = 0; i < 8 && i < v.length; i++) {
      out[i] = v[i] == null ? '' : String(v[i]).trim().slice(0, 40);
    }
  }
  return out;
}

// Remaining money (باقي المال): kept as written, string form.
// v8: this legacy field is really the CASH (النقد); it maps to
// cashMoney and is kept in sync with it for old central apps.
function normalizeRemainingMoney(v) {
  if (v == null) return '';
  return String(v).trim().slice(0, 40);
}

// ---------- LE RESTE correction (v8) ----------
// LE RESTE = bundles remaining at end of work. Bundle = 2000 DZD,
// bundles value + cash should = 18000 DZD.
const BUNDLE_VALUE_DZD = 2000;
const EXPECTED_TOTAL_DZD = 18000;
const MAX_REMAINING_BUNDLES = 64;

// Parse a money value: number, or string like "4 000 DA" / "4000 دج".
// Returns a finite number or null when unusable.
function parseMoneyValue(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let t = v.trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/دج/g, ' ')
    .replace(/\b(da|dzd|dinars?)\b/gi, ' ')
    .replace(/[\s\u00A0\u202F_']/g, '');
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^[+-]?\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.');
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
// Cash (النقد): kept as written, string form, like remainingMoney.
// Returns null for a wrong type (meaning: keep previous).
function normalizeCashMoney(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  return String(v).trim().slice(0, 40);
}
// Remaining bundles input -> { serials, count } or null when invalid.
// Array = serials exactly as written (objects with .serial accepted),
// count = array length (empty array = explicitly 0 remaining).
// Number / numeric string = count only. Other string = serials
// separated by commas/spaces.
function normalizeRemainingBundles(v) {
  if (Array.isArray(v)) {
    const serials = [];
    for (const item of v.slice(0, MAX_REMAINING_BUNDLES)) {
      let serial = '';
      if (item && typeof item === 'object') {
        serial = String(item.serial != null ? item.serial
          : (item.number != null ? item.number : '')).trim();
      } else if (item != null) {
        serial = String(item).trim();
      }
      if (serial) serials.push(serial.slice(0, 40));
    }
    return { serials, count: Math.min(v.length, MAX_REMAINING_BUNDLES) };
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    return { serials: null, count: Math.max(0, Math.round(v)) };
  }
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return { serials: null, count: null }; // sent empty = clear
    if (/^\d+$/.test(t)) return { serials: null, count: parseInt(t, 10) };
    const serials = t.split(/[,،;\s]+/).filter(Boolean)
      .slice(0, MAX_REMAINING_BUNDLES).map((x) => x.slice(0, 40));
    return { serials, count: serials.length };
  }
  return null;
}
function normalizeResteCount(v) {
  const n = parseMoneyValue(v);
  return n == null ? null : Math.max(0, Math.round(n));
}
// All v8 LE RESTE fields of a stored record, derived consistently:
// inside-sheet wins over record level; old records (only
// remainingMoney) map it to cashMoney with remainingBundles null.
function resteFields(record) {
  const r = record || {};
  const sh = r.sheet || {};
  const pick = (key) => (Object.prototype.hasOwnProperty.call(sh, key)
    ? sh[key] : r[key]);
  let serials = null;
  let count = null;
  const rb = pick('remainingBundles');
  if (rb != null) {
    const norm = normalizeRemainingBundles(rb);
    if (norm) { serials = norm.serials; count = norm.count; }
  }
  const countField = normalizeResteCount(pick('remainingBundlesCount'));
  if (countField != null && (count == null || countField > count)) {
    count = countField;
  }
  let cashMoney = normalizeCashMoney(pick('cashMoney'));
  if (cashMoney == null || cashMoney === '') {
    cashMoney = normalizeRemainingMoney(pick('remainingMoney'));
  }
  const cash = parseMoneyValue(cashMoney);
  let bundleValue = parseMoneyValue(pick('bundleValue'));
  if (count != null) {
    bundleValue = count * BUNDLE_VALUE_DZD;
  } else if (bundleValue != null && bundleValue >= 0) {
    count = Math.round(bundleValue / BUNDLE_VALUE_DZD);
  }
  let total = parseMoneyValue(pick('total'));
  if (total == null) total = parseMoneyValue(pick('totalMoney'));
  if (bundleValue != null && cash != null) total = bundleValue + cash;
  let difference = parseMoneyValue(pick('difference'));
  if (total != null) difference = total - EXPECTED_TOTAL_DZD;
  return {
    remainingBundles: serials,
    remainingBundlesCount: count,
    cashMoney,
    bundleValue,
    total,
    totalMoney: total,
    difference,
    remainingMoney: cashMoney,
  };
}
// First source (sheet, then body) carrying any of the alias keys.
function resteFieldSource(body, sheet, keys) {
  for (const key of keys) {
    if (sheet && Object.prototype.hasOwnProperty.call(sheet, key)) {
      return { source: sheet, key };
    }
  }
  for (const key of keys) {
    if (body && Object.prototype.hasOwnProperty.call(body, key)) {
      return { source: body, key };
    }
  }
  return null;
}
// Merge the v8 fields from a POST payload over the previous record.
// Absent = keep previous (old payload never erases new fields);
// sent empty/null = clear; invalid type = keep previous.
// Legacy remainingMoney (without cashMoney) maps to cashMoney.
function mergedResteFields(body, sheet, prevRecord) {
  const prev = resteFields(prevRecord);
  let serials = prev.remainingBundles;
  let count = prev.remainingBundlesCount;
  const rbHit = resteFieldSource(body, sheet,
    ['remainingBundles', 'remainingBundleSerials']);
  if (rbHit) {
    const raw = rbHit.source[rbHit.key];
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
      serials = null; count = null;
    } else {
      const norm = normalizeRemainingBundles(raw);
      if (norm) {
        if (norm.serials != null) serials = norm.serials;
        count = norm.count;
        if (norm.serials == null && norm.count != null
            && Array.isArray(serials) && serials.length > norm.count) {
          serials = serials.slice(0, norm.count);
        }
      }
    }
  }
  const countHit = resteFieldSource(body, sheet,
    ['remainingBundlesCount', 'remainingBundleCount']);
  if (countHit) {
    const raw = countHit.source[countHit.key];
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
      count = null;
    } else {
      const c = normalizeResteCount(raw);
      if (c != null) count = c;
    }
  }
  let cashMoney = prev.cashMoney;
  const cashHit = resteFieldSource(body, sheet, ['cashMoney', 'cash']);
  const legacyHit = resteFieldSource(body, sheet, ['remainingMoney']);
  if (cashHit) {
    const raw = cashHit.source[cashHit.key];
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
      cashMoney = '';
    } else {
      const norm = normalizeCashMoney(raw);
      if (norm != null) cashMoney = norm;
    }
  } else if (legacyHit) {
    // Old payload: remainingMoney is the cash.
    cashMoney = normalizeRemainingMoney(legacyHit.source[legacyHit.key]);
  }
  const moneyField = (keys, previous) => {
    const hit = resteFieldSource(body, sheet, keys);
    if (!hit) return previous;
    const raw = hit.source[hit.key];
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) {
      return null;
    }
    const n = parseMoneyValue(raw);
    return n == null ? previous : n;
  };
  let bundleValue = moneyField(
    ['bundleValue', 'remainingBundlesValue', 'bundlesValue'],
    prev.bundleValue);
  let total = moneyField(['total', 'totalMoney', 'resteTotal'], prev.total);
  let difference = moneyField(
    ['difference', 'resteDifference', 'totalDifference'], prev.difference);
  // Recompute from the known inputs: bundle 2000, expected total 18000.
  const cash = parseMoneyValue(cashMoney);
  if (count != null) {
    bundleValue = count * BUNDLE_VALUE_DZD;
  } else if (bundleValue != null && bundleValue >= 0) {
    count = Math.round(bundleValue / BUNDLE_VALUE_DZD);
  }
  if (bundleValue != null && cash != null) total = bundleValue + cash;
  if (total != null) difference = total - EXPECTED_TOTAL_DZD;
  return {
    remainingBundles: serials,
    remainingBundlesCount: count,
    cashMoney,
    bundleValue,
    total,
    totalMoney: total,
    difference,
    remainingMoney: cashMoney,
  };
}

// ---------- FEUILLE DE ROUTE + GRAPHIQUE DE ROUTE fields (v7) ----------
// Collector string fields with their length caps. Times, the service
// number and the internet capacities are kept exactly as written
// (string form), like remainingMoney.
const COLLECTOR_STRING_FIELDS = [
  ['parkExitTime', MAX_SHEET_TIME_CHARS],
  ['serviceStartTime', MAX_SHEET_TIME_CHARS],
  ['serviceNumber', MAX_SERVICE_NUMBER_CHARS],
  ['internetCapacityStart', MAX_INTERNET_CAPACITY_CHARS],
  ['internetCapacityEnd', MAX_INTERNET_CAPACITY_CHARS],
];
// Collector count fields: non-negative integers.
const COLLECTOR_COUNT_FIELDS = ['disabledPassengers', 'multiTripCards'];
// Nested driverSheet fields (all strings): [key, maxChars, multiline].
// anomalies is free text and keeps its line breaks, like driverNote.
const DRIVER_SHEET_FIELDS = [
  ['date', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['period', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['busNumber', MAX_BUS_NUMBER_CHARS, false],
  ['line', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['kmDeparture', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['kmArrival', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['departureTime', MAX_SHEET_TIME_CHARS, false],
  ['commercialKmDeparture', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['stopTime', MAX_SHEET_TIME_CHARS, false],
  ['driverName', MAX_NAME_CHARS, false],
  ['anomalies', MAX_ANOMALIES_CHARS, true],
  ['chefDeParcName', MAX_NAME_CHARS, false],
  ['gasoilLitres', MAX_DRIVER_SHEET_TEXT_CHARS, false],
  ['commercialKmArrivalEnd', MAX_DRIVER_SHEET_TEXT_CHARS, false],
];

function normalizeSheetText(v, maxChars, multiline) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  let out = String(v);
  if (multiline) {
    out = out.replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ');
  } else {
    out = out.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ');
  }
  return out.trim().slice(0, maxChars).trim();
}
// Parse a count: numbers and numeric strings (Arabic-Indic digits too).
// Returns a non-negative int capped at MAX_SHEET_COUNT, or null when the
// value is not a usable number at all (wrong type / non-numeric text).
function parseSheetCount(v) {
  let n = null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    n = v;
  } else if (typeof v === 'string') {
    const ascii = v.trim()
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
    if (/^[+-]?\d+(\.\d+)?$/.test(ascii)) n = Number(ascii);
  }
  if (n == null) return null;
  return Math.min(MAX_SHEET_COUNT, Math.max(0, Math.trunc(n)));
}
function normalizeSheetCount(v) {
  const n = parseSheetCount(v);
  return n == null ? 0 : n;
}
function emptyDriverSheet() {
  const out = {};
  for (const [key] of DRIVER_SHEET_FIELDS) out[key] = '';
  return out;
}
// driverSheet of a stored/old record: every key present, empty strings
// for anything missing or of the wrong type; unknown keys dropped.
function normalizeDriverSheet(v) {
  const out = emptyDriverSheet();
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [key, maxChars, multiline] of DRIVER_SHEET_FIELDS) {
      out[key] = normalizeSheetText(v[key], maxChars, multiline);
    }
  }
  return out;
}
// Which object carries a field: inside the sheet wins over top level
// (the sheet object is the contract; top level is accepted as a courtesy).
function sheetFieldSource(body, sheet, key) {
  if (sheet && Object.prototype.hasOwnProperty.call(sheet, key)) return sheet;
  if (body && Object.prototype.hasOwnProperty.call(body, key)) return body;
  return null;
}
// Merge one v7 string field: absent = keep previous (older app must not
// erase it); sent empty/null = clear; wrong type = keep previous.
function mergedSheetText(body, sheet, key, previous, maxChars, multiline) {
  const source = sheetFieldSource(body, sheet, key);
  if (!source) return previous || '';
  const raw = source[key];
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return '';
  if (typeof raw !== 'string' && typeof raw !== 'number') return previous || '';
  return normalizeSheetText(raw, maxChars, multiline);
}
// Merge one v7 count field: absent = keep previous; sent empty/null =
// clear to 0; unusable value = keep previous.
function mergedSheetCount(body, sheet, key, previous) {
  const source = sheetFieldSource(body, sheet, key);
  if (!source) return normalizeSheetCount(previous);
  const raw = source[key];
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return 0;
  const n = parseSheetCount(raw);
  return n == null ? normalizeSheetCount(previous) : n;
}
// Merge the nested driverSheet: absent = keep the whole previous sheet;
// null = clear it all; a non-object = keep previous; an object merges
// per sub-field (absent sub-field keeps, empty sub-field clears).
function mergedDriverSheet(body, sheet, previous) {
  const source = sheetFieldSource(body, sheet, 'driverSheet');
  if (!source) return normalizeDriverSheet(previous);
  const raw = source.driverSheet;
  if (raw == null) return emptyDriverSheet();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return normalizeDriverSheet(previous);
  }
  const prev = normalizeDriverSheet(previous);
  const out = {};
  for (const [key, maxChars, multiline] of DRIVER_SHEET_FIELDS) {
    out[key] = mergedSheetText(null, raw, key, prev[key], maxChars, multiline);
  }
  return out;
}
// All v7 fields of a stored sheet record (inside-sheet wins over record
// level); old records return empty strings / 0 counts / empty driverSheet.
function sheetV7Fields(record) {
  const r = record || {};
  const sh = r.sheet || {};
  const pick = (key) => (Object.prototype.hasOwnProperty.call(sh, key) ? sh[key] : r[key]);
  const out = {};
  for (const [key, maxChars] of COLLECTOR_STRING_FIELDS) {
    out[key] = normalizeSheetText(pick(key), maxChars, false);
  }
  for (const key of COLLECTOR_COUNT_FIELDS) {
    out[key] = normalizeSheetCount(pick(key));
  }
  out.driverSheet = normalizeDriverSheet(pick('driverSheet'));
  return out;
}

// Summary fields lifted from the sheet, plus the full sheet object.
function sheetSummary(record) {
  const s = record.sheet || {};
  const condition = sheetConditionFields(record);
  const v7 = sheetV7Fields(record);
  const reste = resteFields(record);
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
    collectorPhone: record.collectorPhone || s.collectorPhone || '',
    driverPhone: record.driverPhone || s.driverPhone || '', 
    bundleSerials: normalizeBundleSerials(s.bundleSerials),
    ...reste,
    ...v7,
    ...condition,
    bundles: Array.isArray(s.bundles) ? s.bundles : [],
    trips101: Array.isArray(s.trips101) ? s.trips101 : [],
    tripsStation: Array.isArray(s.tripsStation) ? s.tripsStation : [],
    sheet: { ...s, ...reste, ...v7, ...condition },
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
      return sendJson(res, 200, { ok: true, service: 'line101-central-server', version: VERSION });
    }
    if (method === 'GET' && pathname === '/') {
      return sendJson(res, 200, { ok: true, service: 'line101-central-server', version: VERSION });
    }

    // Public passenger endpoints (v9): read-only, NO secret required.
    // Responses come only from the publicBuses whitelist / LINES, so no
    // names, phones, sheets, deviceCode or notes are ever exposed.
    // GET /public/lines — every line, with the count of buses currently
    // visible to passengers on it (same rules as /public/buses).
    if (method === 'GET' && pathname === '/public/lines') {
      const counts = {};
      for (const bus of publicBuses(null)) {
        counts[bus.line] = (counts[bus.line] || 0) + 1;
      }
      const lines = LINES.map((l) => ({
        ref: l.ref,
        from: l.from,
        to: l.to,
        busCount: counts[l.ref] || 0,
      }));
      return sendJson(res, 200, { lines }, { 'Cache-Control': 'no-store' });
    }
    // GET /public/buses?line=101 — line omitted/empty = all lines.
    // An unknown line simply matches no buses (same convention as the
    // /api list filters), it is not an error.
    if (method === 'GET' && pathname === '/public/buses') {
      const lineParam = url.searchParams.get('line');
      const line = lineParam != null && lineParam.trim() !== ''
        ? lineParam.trim()
        : null;
      return sendJson(res, 200, { buses: publicBuses(line) },
        { 'Cache-Control': 'no-store' });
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
        const previous = busView(db.devices[body.deviceCode] || {});
        // v3 names, legacy aliases accepted; missing/empty keeps previous
        // (v14 subsidiary sends none of these and must not blank them).
        const collectorName = firstCleanText(
          [body.collectorName, body.collector], MAX_NAME_CHARS) || previous.collectorName;
        const driverName = firstCleanText(
          [body.driverName, body.driver], MAX_NAME_CHARS) || previous.driverName;
        const busNumber = firstCleanText(
          [body.busNumber, body.bus], MAX_BUS_NUMBER_CHARS) || previous.busNumber;
        // v4 phones; aliases accepted; missing/empty/invalid keeps previous.
        const collectorPhone = firstCleanPhone(
          [body.collectorPhone, body.collectorTel, body.collectorPhoneNumber])
          || previous.collectorPhone;
        const driverPhone = firstCleanPhone(
          [body.driverPhone, body.driverTel, body.driverPhoneNumber])
          || previous.driverPhone;
        // v6 bus condition; absent keeps previous (old heartbeat),
        // sent empty clears, invalid busCondition keeps previous.
        const busCondition = mergedConditionField(
          body, 'busCondition', previous.busCondition, normalizeBusCondition);
        const driverNote = mergedConditionField(
          body, 'driverNote', previous.driverNote, normalizeDriverNote);
        const inspectionTime = mergedConditionField(
          body, 'inspectionTime', previous.inspectionTime, normalizeInspectionTime);
        const device = {
          deviceCode: body.deviceCode,
          bus: busNumber,
          busNumber,
          // Valid line when sent; missing/invalid keeps previous,
          // and a brand-new v14 device (no line ever) defaults to "101".
          line: isValidLine(body.line)
            ? normalizeLineRef(body.line)
            : (previous.line || '101'),
          collector: collectorName,
          collectorName,
          driver: driverName,
          driverName,
          collectorPhone,
          driverPhone,
          busCondition,
          driverNote,
          inspectionTime,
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
        // v10: a matching worker profile follows the heartbeat.
        touchProfilesFromHeartbeat(body, device);
        await saveDb();
        return sendJson(res, 200, { ok: true });
      }


      // POST /api/profile  (v10, upsert by phoneCode)
      // A field absent or sent empty keeps its stored value — photo
      // included — so an old/partial payload never erases a profile.
      if (method === 'POST' && pathname === '/api/profile') {
        const body = await readBody(req);
        const phoneCode = cleanPhoneCode(body.phoneCode);
        if (!phoneCode) {
          return sendJson(res, 400, { error: 'phoneCode required' });
        }
        const existing = profileView(db.profiles[phoneCode] || { phoneCode });
        let role = existing.role;
        if (body.role != null && String(body.role).trim() !== '') {
          role = normalizeProfileRole(body.role);
          if (!role) {
            return sendJson(res, 400, { error: 'role must be collector or driver' });
          }
        }
        let line = existing.line;
        if (body.line != null && String(body.line).trim() !== '') {
          if (!isValidLine(body.line)) {
            return sendJson(res, 400, { error: 'line must be one of ' + [...LINE_REFS].join(', ') });
          }
          line = normalizeLineRef(body.line);
        }
        let photo = existing.photo;
        if (body.photo != null && String(body.photo).trim() !== '') {
          if (typeof body.photo !== 'string') {
            return sendJson(res, 400, { error: 'photo must be a base64 string' });
          }
          if (body.photo.length > MAX_PROFILE_PHOTO_CHARS) {
            return sendJson(res, 413, { error: 'photo too large' });
          }
          photo = body.photo.trim();
        }
        const now = nowIso();
        const profile = {
          phoneCode,
          firstName: cleanShortText(body.firstName, MAX_NAME_CHARS) || existing.firstName,
          surname: cleanShortText(body.surname, MAX_NAME_CHARS) || existing.surname,
          phone: cleanShortText(body.phone, MAX_PHONE_CHARS) || existing.phone,
          role,
          line,
          busNumber: cleanShortText(body.busNumber, MAX_BUS_NUMBER_CHARS) || existing.busNumber,
          photo,
          updatedAt: now,
          lastSeen: now,
        };
        db.profiles[phoneCode] = profile;
        // v12.1: follow the worker across a regenerated phoneCode and
        // deliver papers sent before this profile (re)registered.
        const migrated = migrateStaleProfiles(profile);
        const backfilled = backfillDeliveriesForProfile(profile);
  backfillCommsForProfile(profile);
        await saveDb();
        return sendJson(res, 200, {
          ok: true, profile: profileView(profile),
          migratedDeliveries: migrated, backfilledDocuments: backfilled,
          serverVersion: VERSION,
        });
      }

      // GET /api/profiles?q=...  (v10; no q = all profiles)
      // Arabic-normalized search like /api/search (name tokens in any
      // order, ة/ه and ي/ى folded, phone digits), plus phoneCode /
      // line / busNumber / role matching.
      if (method === 'GET' && pathname === '/api/profiles') {
        const q = (url.searchParams.get('q') || '').trim();
        const queryNorm = normalizeArabicName(q);
        let profiles = Object.values(db.profiles).map(profileView)
          .filter((pr) => pr.phoneCode);
        if (queryNorm) {
          const tokens = queryNorm.split(' ').filter(Boolean);
          profiles = profiles.filter((pr) => {
            if (matchesNameQuery(queryNorm,
              (pr.firstName + ' ' + pr.surname).trim(), pr.phone)) return true;
            const hay = normalizeArabicName(
              [pr.phoneCode, pr.line, pr.busNumber, pr.role, pr.phone].join(' '));
            return tokens.every((t) => hay.indexOf(t) !== -1);
          });
        }
        profiles.sort((a, b) => {
          const bySurname = a.surname.localeCompare(b.surname, 'ar');
          if (bySurname !== 0) return bySurname;
          return a.firstName.localeCompare(b.firstName, 'ar');
        });
        return sendJson(res, 200, { profiles });
      }

      // POST /api/documents  (v10, create + resolve recipients)
      if (method === 'POST' && pathname === '/api/documents') {
        const body = await readBody(req);
        const targetType = typeof body.targetType === 'string'
          ? body.targetType.trim().toLowerCase() : '';
        if (!DOCUMENT_TARGET_TYPES.includes(targetType)) {
          return sendJson(res, 400, { error: 'targetType must be worker, line, bus or all' });
        }
        const kind = body.kind == null || String(body.kind).trim() === ''
          ? 'document' : ({'استدعاء':'summons','وثيقة':'document','إشعار':'notice','اشعار':'notice'}[String(body.kind).trim()] || String(body.kind).trim().toLowerCase());
        if (!DOCUMENT_KINDS.includes(kind)) {
          return sendJson(res, 400, { error: 'kind must be summons, document or notice' });
        }
        const targetPhoneCode = cleanPhoneCode(body.targetPhoneCode);
        const line = isValidLine(body.line) ? normalizeLineRef(body.line) : '';
        const busNumber = cleanShortText(body.busNumber, MAX_BUS_NUMBER_CHARS) || '';
        if (targetType === 'worker' && !targetPhoneCode) {
          return sendJson(res, 400, { error: 'targetPhoneCode required for worker target' });
        }
        if ((targetType === 'line' || targetType === 'bus') && !line) {
          return sendJson(res, 400, { error: 'valid line required for line/bus target' });
        }
        if (targetType === 'bus' && !busNumber) {
          return sendJson(res, 400, { error: 'busNumber required for bus target' });
        }
        const allProfiles = Object.values(db.profiles).map(profileView)
          .filter((pr) => pr.phoneCode);
        let recipients;
        if (targetType === 'worker') {
          // That phoneCode even if no profile exists yet (names blank).
          const known = allProfiles.find((pr) => pr.phoneCode === targetPhoneCode);
          recipients = [known || { phoneCode: targetPhoneCode, firstName: '', surname: '' }];
        } else if (targetType === 'line') {
          recipients = allProfiles.filter((pr) => pr.line === line);
        } else if (targetType === 'bus') {
          recipients = allProfiles.filter(
            (pr) => pr.line === line && busNumbersMatch(pr.busNumber, busNumber));
        } else {
          recipients = allProfiles;
        }
        const seen = new Set();
        const deliveries = [];
        for (const pr of recipients) {
          if (seen.has(pr.phoneCode)) continue;
          seen.add(pr.phoneCode);
          deliveries.push({
            phoneCode: pr.phoneCode,
            firstName: pr.firstName || '',
            surname: pr.surname || '',
            status: 'sent',
            deliveredAt: null,
            readAt: null,
            ackAt: null,
          });
        }
        const seq = Object.values(db.documents)
          .reduce((max, d) => Math.max(max, d._seq || 0), 0) + 1;
        const document = {
          id: generateId(),
          targetType,
          targetPhoneCode,
          line,
          busNumber,
          kind,
          title: normalizeSheetText(body.title, MAX_DOC_TITLE_CHARS, false),
          body: normalizeSheetText(body.body, MAX_DOC_BODY_CHARS, true),
          sender: normalizeSheetText(body.sender, MAX_DOC_SENDER_CHARS, false),
          createdAt: nowIso(),
          deliveries,
          _seq: seq,
        };
        db.documents[document.id] = document;
        await saveDb();
        // v12.1: never a silent 0. The document is kept and will be
        // delivered when a matching profile registers (backfill), but
        // central must tell the sender nobody has it yet.
        return sendJson(res, 200, {
          ok: true,
          document: documentView(document),
          recipientCount: deliveries.length,
          warning: deliveries.length === 0
            ? 'no registered worker matches this target yet; '
              + 'the paper is stored and will arrive when the worker '
              + 'profile registers from the subsidiary app'
            : null,
          serverVersion: VERSION,
        });
      }

      // GET /api/documents  (v10, newest first, with deliveries)
      if (method === 'GET' && pathname === '/api/documents') {
        return sendJson(res, 200,
          { documents: sortedDocuments().map(documentView) });
      }

      // GET /api/inbox?phoneCode=X  (v10)
      // That worker's documents, newest first, each with myStatus /
      // myDelivery; fetching the inbox marks sent deliveries delivered.
      if (method === 'GET' && pathname === '/api/inbox') {
        const phoneCode = cleanPhoneCode(url.searchParams.get('phoneCode'));
        if (!phoneCode) {
          return sendJson(res, 400, { error: 'phoneCode required' });
        }
        const now = nowIso();
        // v12.1: papers sent before this profile registered (or to
        // its line/bus/all) join the inbox now, not never.
        const myProfile = db.profiles[phoneCode] || null;
        let changed = myProfile
          ? backfillDeliveriesForProfile(myProfile) > 0 : false;
        const documents = [];
        for (const record of sortedDocuments()) {
          const deliveries = Array.isArray(record.deliveries)
            ? record.deliveries : [];
          const mine = deliveries.find(
            (d) => cleanPhoneCode(d.phoneCode) === phoneCode);
          if (!mine) continue;
          if (mine.status === 'sent' || !mine.status) {
            mine.status = 'delivered';
            if (!mine.deliveredAt) mine.deliveredAt = now;
            changed = true;
          }
          const view = documentView(record);
          const myDelivery = deliveryView(mine);
          documents.push({ ...view, myStatus: myDelivery.status, myDelivery });
        }
        if (changed) await saveDb();
        return sendJson(res, 200, {
          documents,
          phoneCode,
          profileRegistered: !!myProfile,
          profile: myProfile ? profileView(myProfile) : null,
          serverVersion: VERSION,
        });
      }

      // POST /api/documents/ack  (v10) {id, phoneCode, action}
      // action "read" stamps readAt/status read; "acknowledge" stamps
      // ackAt (and readAt if unset)/status acknowledged. Idempotent:
      // the first timestamp of each kind is kept.
      if (method === 'POST' && pathname === '/api/documents/ack') {
        const body = await readBody(req);
        const id = body.id != null ? String(body.id).trim()
          : (body.documentId != null ? String(body.documentId).trim() : '');
        const phoneCode = cleanPhoneCode(body.phoneCode);
        const action = typeof body.action === 'string'
          ? body.action.trim().toLowerCase() : '';
        if (!id) return sendJson(res, 400, { error: 'id required' });
        if (!phoneCode) {
          return sendJson(res, 400, { error: 'phoneCode required' });
        }
        if (action !== 'read' && action !== 'acknowledge' && action !== 'ack') {
          return sendJson(res, 400, { error: 'action must be read or acknowledge' });
        }
        const record = db.documents[id];
        if (!record) return sendJson(res, 404, { error: 'not found' });
        const deliveries = Array.isArray(record.deliveries)
          ? record.deliveries : [];
        const mine = deliveries.find(
          (d) => cleanPhoneCode(d.phoneCode) === phoneCode);
        if (!mine) return sendJson(res, 404, { error: 'recipient not found' });
        const now = nowIso();
        if (!mine.deliveredAt) mine.deliveredAt = now;
        if (action === 'read') {
          if (!mine.readAt) mine.readAt = now;
          if (mine.status !== 'acknowledged') mine.status = 'read';
        } else {
          if (!mine.readAt) mine.readAt = now;
          if (!mine.ackAt) mine.ackAt = now;
          mine.status = 'acknowledged';
        }
        await saveDb();
        return sendJson(res, 200, { ok: true, document: documentView(record) });
      }


      // ---------- communication (v13): threads + push-to-talk calls ----------
      // POST /api/threads — CENTRAL ONLY creates a conversation.
      // {actorRole:"central", targetType, targetPhoneCode, line,
      //  busNumber, title, text|audioBase64, sender}
      if (method === 'POST' && pathname === '/api/threads') {
        const body = await readBody(req);
        if (!isCentralActor(body)) {
          return sendJson(res, 403, {
            error: 'only the central can start a conversation; '
              + 'workers reply inside a conversation the central opened',
          });
        }
        const target = resolveTarget(body);
        if (target.error) return sendJson(res, 400, { error: target.error });
        const sender = normalizeSheetText(body.sender, MAX_DOC_SENDER_CHARS, false)
          || 'المركز';
        const first = messageFromBody(body, 'central', '', sender);
        if (!first) {
          return sendJson(res, 400, { error: 'text or voice message required' });
        }
        cleanupComms();
        const now = nowIso();
        const thread = {
          id: generateId(),
          targetType: target.targetType,
          targetPhoneCode: target.targetPhoneCode,
          line: target.line,
          busNumber: target.busNumber,
          title: normalizeSheetText(body.title, MAX_DOC_TITLE_CHARS, false),
          sender,
          createdAt: now,
          updatedAt: now,
          participants: target.recipients.map(participantOf),
          messages: [first],
          _seq: nextSeqOf(db.threads),
        };
        db.threads[thread.id] = thread;
        cleanupComms();
        await saveDb();
        return sendJson(res, 200, {
          ok: true,
          thread: threadView(thread, { withMessages: true }),
          recipientCount: thread.participants.length,
          warning: recipientWarning(thread.participants.length, 'message'),
          serverVersion: VERSION,
        });
      }

      // GET /api/threads — central list, newest activity first.
      if (method === 'GET' && pathname === '/api/threads') {
        if (cleanupComms()) await saveDb();
        return sendJson(res, 200, {
          threads: sortedThreads().map((t) => threadView(t)),
          serverVersion: VERSION,
        });
      }

      // GET /api/comms/inbox?phoneCode=X — the worker poll: my
      // conversations (with unread counts) + calls ringing/active
      // for me. Fetching marks central messages delivered (not read).
      if (method === 'GET' && pathname === '/api/comms/inbox') {
        const phoneCode = cleanPhoneCode(url.searchParams.get('phoneCode'));
        if (!phoneCode) {
          return sendJson(res, 400, { error: 'phoneCode required' });
        }
        let changed = cleanupComms();
        const myProfile = db.profiles[phoneCode] || null;
        if (myProfile && backfillCommsForProfile(myProfile) > 0) changed = true;
        const threads = [];
        let unreadTotal = 0;
        for (const thread of sortedThreads()) {
          if (!threadParticipants(thread).some(
            (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode)) continue;
          for (const m of thread.messages || []) {
            if (m.senderRole === 'central'
                && !(m.deliveredTo || []).includes(phoneCode)) {
              m.deliveredTo = [...(m.deliveredTo || []), phoneCode];
              changed = true;
            }
          }
          const view = threadView(thread, { forPhoneCode: phoneCode });
          unreadTotal += view.unreadCount;
          threads.push(view);
        }
        const calls = sortedCalls()
          .filter((c) => (c.status === 'ringing' || c.status === 'active')
            && callParticipants(c).some(
              (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode))
          .map((c) => callView(c));
        if (changed) await saveDb();
        return sendJson(res, 200, {
          threads,
          calls,
          unreadTotal,
          phoneCode,
          profileRegistered: !!myProfile,
          serverVersion: VERSION,
        });
      }

      // GET /api/threads/:id?role=central | ?phoneCode=X
      // Opening a thread marks the other side's messages read.
      const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)$/);
      if (method === 'GET' && threadMatch) {
        const thread = db.threads[decodeURIComponent(threadMatch[1])];
        if (!thread) return sendJson(res, 404, { error: 'not found' });
        const phoneCode = cleanPhoneCode(url.searchParams.get('phoneCode'));
        const asCentral = url.searchParams.get('role') === 'central' && !phoneCode;
        if (!asCentral) {
          if (!phoneCode) {
            return sendJson(res, 400, { error: 'phoneCode required' });
          }
          if (!threadParticipants(thread).some(
            (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode)) {
            return sendJson(res, 403, { error: 'not a participant' });
          }
        }
        let changed = cleanupComms();
        for (const m of thread.messages || []) {
          if (!Array.isArray(m.readBy)) m.readBy = [];
          if (asCentral && m.senderRole === 'worker'
              && !m.readBy.includes('central')) {
            m.readBy.push('central');
            changed = true;
          }
          if (!asCentral && m.senderRole === 'central'
              && !m.readBy.includes(phoneCode)) {
            m.readBy.push(phoneCode);
            if (!(m.deliveredTo || []).includes(phoneCode)) {
              m.deliveredTo = [...(m.deliveredTo || []), phoneCode];
            }
            changed = true;
          }
        }
        if (changed) await saveDb();
        return sendJson(res, 200, {
          thread: threadView(thread, {
            withMessages: true,
            forPhoneCode: asCentral ? '' : phoneCode,
          }),
          serverVersion: VERSION,
        });
      }

      // POST /api/threads/:id/messages — central continues its own
      // thread, OR a participant worker REPLIES (the only worker
      // write). {actorRole:"central",text|audio} | {phoneCode,text|audio}
      const threadMsgMatch = pathname.match(/^\/api\/threads\/([^/]+)\/messages$/);
      if (method === 'POST' && threadMsgMatch) {
        const body = await readBody(req);
        const thread = db.threads[decodeURIComponent(threadMsgMatch[1])];
        if (!thread) return sendJson(res, 404, { error: 'not found' });
        let message;
        if (isCentralActor(body)) {
          const sender = normalizeSheetText(body.sender, MAX_DOC_SENDER_CHARS, false)
            || thread.sender || 'المركز';
          message = messageFromBody(body, 'central', '', sender);
        } else {
          const phoneCode = cleanPhoneCode(body.phoneCode);
          if (!phoneCode) {
            return sendJson(res, 403, {
              error: 'only the central can start a conversation; '
                + 'a worker reply needs its phoneCode inside an '
                + 'existing conversation',
            });
          }
          const me = threadParticipants(thread).find(
            (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode);
          if (!me) {
            return sendJson(res, 403, { error: 'not a participant' });
          }
          const name = ((me.firstName || '') + ' ' + (me.surname || '')).trim()
            || normalizeSheetText(body.senderName, MAX_NAME_CHARS, false);
          message = messageFromBody(body, 'worker', phoneCode, name);
        }
        if (!message) {
          return sendJson(res, 400, { error: 'text or voice message required' });
        }
        if (!Array.isArray(thread.messages)) thread.messages = [];
        thread.messages.push(message);
        if (thread.messages.length > MAX_THREAD_MESSAGES) {
          thread.messages = thread.messages.slice(-MAX_THREAD_MESSAGES);
        }
        thread.updatedAt = nowIso();
        await saveDb();
        return sendJson(res, 200, {
          ok: true,
          message: messageView(message, false),
          thread: threadView(thread),
          serverVersion: VERSION,
        });
      }

      // POST /api/calls — CENTRAL ONLY starts a push-to-talk call.
      // {actorRole:"central", targetType, targetPhoneCode, line,
      //  busNumber, sender} -> ringing session.
      if (method === 'POST' && pathname === '/api/calls') {
        const body = await readBody(req);
        if (!isCentralActor(body)) {
          return sendJson(res, 403, {
            error: 'only the central can start a call; '
              + 'workers answer calls the central starts',
          });
        }
        const target = resolveTarget(body);
        if (target.error) return sendJson(res, 400, { error: target.error });
        cleanupComms();
        const call = {
          id: generateId(),
          targetType: target.targetType,
          targetPhoneCode: target.targetPhoneCode,
          line: target.line,
          busNumber: target.busNumber,
          sender: normalizeSheetText(body.sender, MAX_DOC_SENDER_CHARS, false)
            || 'المركز',
          status: 'ringing',
          createdAt: nowIso(),
          answeredAt: null,
          endedAt: null,
          endReason: '',
          participants: target.recipients.map((pr) => ({
            ...participantOf(pr), state: 'ringing', answeredAt: null,
          })),
          chunks: [],
          nextSeq: 1,
          _seq: nextSeqOf(db.calls),
        };
        db.calls[call.id] = call;
        await saveDb();
        return sendJson(res, 200, {
          ok: true,
          call: callView(call),
          recipientCount: call.participants.length,
          warning: recipientWarning(call.participants.length, 'call'),
          serverVersion: VERSION,
        });
      }

      // GET /api/calls — central list (ringing/active first by time).
      if (method === 'GET' && pathname === '/api/calls') {
        if (cleanupComms()) await saveDb();
        return sendJson(res, 200, {
          calls: sortedCalls().map((c) => callView(c)),
          serverVersion: VERSION,
        });
      }

      // GET /api/calls/:id?role=central|phoneCode=X&afterSeq=N
      // Poll during a call: state + voice chunks newer than afterSeq
      // from the OTHER side (own chunks are not echoed back).
      const callMatch = pathname.match(/^\/api\/calls\/([^/]+)$/);
      if (method === 'GET' && callMatch) {
        const call = db.calls[decodeURIComponent(callMatch[1])];
        if (!call) return sendJson(res, 404, { error: 'not found' });
        const phoneCode = cleanPhoneCode(url.searchParams.get('phoneCode'));
        const asCentral = url.searchParams.get('role') === 'central' && !phoneCode;
        if (!asCentral) {
          if (!phoneCode) {
            return sendJson(res, 400, { error: 'phoneCode required' });
          }
          if (!callParticipants(call).some(
            (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode)) {
            return sendJson(res, 403, { error: 'not a participant' });
          }
        }
        if (cleanupComms()) await saveDb();
        const afterSeq = Math.max(0,
          parseInt(url.searchParams.get('afterSeq'), 10) || 0);
        return sendJson(res, 200, {
          call: callView(call, {
            chunksAfter: afterSeq,
            excludeFrom: asCentral ? 'central' : phoneCode,
          }),
          serverVersion: VERSION,
        });
      }

      // POST /api/calls/:id/answer|reject|leave {phoneCode}
      // POST /api/calls/:id/end {actorRole:"central"}
      // POST /api/calls/:id/chunk {actorRole:"central"|phoneCode,
      //                             audioBase64, durationMs}
      const callActionMatch = pathname.match(
        /^\/api\/calls\/([^/]+)\/(answer|reject|leave|end|chunk)$/);
      if (method === 'POST' && callActionMatch) {
        const body = await readBody(req);
        const call = db.calls[decodeURIComponent(callActionMatch[1])];
        if (!call) return sendJson(res, 404, { error: 'not found' });
        const action = callActionMatch[2];
        cleanupComms();
        const now = nowIso();
        if (action === 'end') {
          if (!isCentralActor(body)) {
            return sendJson(res, 403, {
              error: 'only the central ends the call; '
                + 'a worker leaves with /leave',
            });
          }
          if (call.status === 'ringing' || call.status === 'active') {
            call.status = 'ended';
            call.endedAt = now;
            call.endReason = 'central-ended';
          }
          await saveDb();
          return sendJson(res, 200, { ok: true, call: callView(call) });
        }
        if (action === 'chunk') {
          let from = '';
          let fromName = '';
          if (isCentralActor(body)) {
            from = 'central';
            fromName = call.sender || 'المركز';
          } else {
            const phoneCode = cleanPhoneCode(body.phoneCode);
            const me = callParticipants(call).find(
              (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode);
            if (!phoneCode || !me) {
              return sendJson(res, 403, { error: 'not a participant' });
            }
            if (me.state !== 'answered') {
              return sendJson(res, 409, {
                error: 'answer the call before speaking',
              });
            }
            from = phoneCode;
            fromName = ((me.firstName || '') + ' ' + (me.surname || '')).trim();
          }
          if (call.status !== 'active') {
            return sendJson(res, 409, {
              error: 'call is not active (status: ' + call.status + ')',
            });
          }
          const audio = cleanAudio(body.audioBase64, MAX_CHUNK_B64_CHARS);
          if (!audio) {
            return sendJson(res, 400, { error: 'audioBase64 required or too large' });
          }
          if (!Array.isArray(call.chunks)) call.chunks = [];
          const chunk = {
            seq: call.nextSeq || 1,
            from,
            fromName,
            audioBase64: audio,
            mime: 'audio/mp4',
            durationMs: cleanDurationMs(body.durationMs),
            createdAt: now,
          };
          call.nextSeq = chunk.seq + 1;
          call.chunks.push(chunk);
          if (call.chunks.length > MAX_CALL_CHUNKS) {
            call.chunks = call.chunks.slice(-MAX_CALL_CHUNKS);
          }
          await saveDb();
          return sendJson(res, 200, {
            ok: true, seq: chunk.seq, call: callView(call),
          });
        }
        // answer / reject / leave: participant worker only.
        const phoneCode = cleanPhoneCode(body.phoneCode);
        const me = callParticipants(call).find(
          (pt) => cleanPhoneCode(pt.phoneCode) === phoneCode);
        if (!phoneCode || !me) {
          return sendJson(res, 403, { error: 'not a participant' });
        }
        if (action === 'answer') {
          if (call.status !== 'ringing' && call.status !== 'active') {
            return sendJson(res, 409, {
              error: 'call already ' + call.status,
            });
          }
          me.state = 'answered';
          if (!me.answeredAt) me.answeredAt = now;
          if (call.status === 'ringing') {
            call.status = 'active';
            call.answeredAt = now;
          }
        } else if (action === 'reject') {
          if (me.state === 'ringing') me.state = 'rejected';
          const anyAnswered = callParticipants(call)
            .some((pt) => pt.state === 'answered');
          const anyRinging = callParticipants(call)
            .some((pt) => pt.state === 'ringing');
          if (!anyAnswered && !anyRinging
              && (call.status === 'ringing')) {
            call.status = 'rejected';
            call.endedAt = now;
            call.endReason = 'rejected';
          }
        } else { // leave
          if (me.state === 'answered' || me.state === 'ringing') {
            me.state = 'left';
          }
          const anyAnswered = callParticipants(call)
            .some((pt) => pt.state === 'answered');
          const anyRinging = callParticipants(call)
            .some((pt) => pt.state === 'ringing');
          if (!anyAnswered && !anyRinging
              && (call.status === 'ringing' || call.status === 'active')) {
            call.status = 'ended';
            call.endedAt = now;
            call.endReason = 'all-left';
          }
        }
        await saveDb();
        return sendJson(res, 200, { ok: true, call: callView(call) });
      }

      // v11: owner-assigned route polylines per line/direction.
      // GET /api/routes -> {routes:{'101':{fwd:[[lat,lon],...],rev:[...],updatedAt}}}
      if (method === 'GET' && pathname === '/api/routes') {
        return sendJson(res, 200, { routes: db.routes || {} });
      }
      // POST /api/routes {line, direction:'fwd'|'rev', points:[[lat,lon],...]}
      // Empty/short points clears that direction back to the official route.
      if (method === 'POST' && pathname === '/api/routes') {
        const body = await readBody(req);
        const line = cleanShortText(body.line, 10);
        const direction = body.direction === 'rev' ? 'rev' : 'fwd';
        if (!line || !LINE_REFS.has(line)) {
          return sendJson(res, 400, { error: 'unknown line' });
        }
        const pts = [];
        if (Array.isArray(body.points)) {
          for (const pt of body.points.slice(0, 2000)) {
            if (!Array.isArray(pt) || pt.length < 2) continue;
            if (pt[0] === null || pt[1] === null) { pts.push([null, null]); continue; }
            const lat = Number(pt[0]), lon = Number(pt[1]);
            if (!isFinite(lat) || !isFinite(lon)) continue;
            if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
            pts.push([Math.round(lat * 1e6) / 1e6, Math.round(lon * 1e6) / 1e6]);
          }
        }
        if (!db.routes) db.routes = {};
        if (!db.routes[line]) db.routes[line] = {};
        if (pts.length >= 2) db.routes[line][direction] = pts;
        else delete db.routes[line][direction];
        db.routes[line].updatedAt = nowIso();
        await saveDb();
        return sendJson(res, 200, { ok: true, routes: db.routes });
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

        // phone: absent on update = keep existing; explicit null/'' =
        // clear it; a non-empty value must look like a phone number.
        let phone;
        const phoneInput = ['phone', 'tel', 'phoneNumber']
          .find((k) => Object.prototype.hasOwnProperty.call(body, k));
        if (phoneInput === undefined) {
          phone = existing ? cleanPhone(existing.phone) : null;
        } else if (body[phoneInput] == null || String(body[phoneInput]).trim() === '') {
          phone = null;
        } else {
          phone = cleanPhone(body[phoneInput]);
          if (phone == null) {
            return sendJson(res, 400, { error: 'phone must contain at least 6 digits' });
          }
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
          phone,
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

      // GET /api/search?q=السعيد
      // Find a person by name (first name, surname, both in any order, or
      // a partial token; Arabic spelling variants are folded, see
      // normalizeArabicName). The subsidiary heartbeat is the source of
      // truth for where someone works NOW: a person named on several
      // buses is reported once, on the bus whose heartbeat is most
      // recent (current:true). Staff-registry records enrich a bus
      // result with photo/phone (source "bus+staff") or, when the person
      // is not on any bus, appear alone with their registered line/bus
      // (current:false, source "staff").
      if (method === 'GET' && pathname === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim();
        const queryNorm = normalizeArabicName(q);
        if (!queryNorm) return sendJson(res, 200, { results: [] });

        const staffRecords = Object.values(db.staff).map(staffView);
        // Staff lookup by identity key + role, for photo/phone merging.
        const staffByIdentity = new Map();
        for (const st of staffRecords) {
          const roleKey = staffRoleKey(st.role);
          const key = nameIdentityKey(st.name + ' ' + (st.surname || ''));
          if (!roleKey || !key) continue;
          const mapKey = key + '|' + roleKey;
          const prev = staffByIdentity.get(mapKey);
          if (!prev || String(st.updatedAt || '') > String(prev.updatedAt || '')) {
            staffByIdentity.set(mapKey, st);
          }
        }

        // A phone belongs to the person, not the bus: remember the most
        // recent phone seen for each person+role on ANY bus, so moving
        // to a bus whose heartbeat omits the phone does not lose it.
        const knownPhones = new Map();
        for (const device of sortedDevices()) {
          const bus = busView(device);
          const crewPhones = [
            ['collector', bus.collectorName, bus.collectorPhone],
            ['driver', bus.driverName, bus.driverPhone],
          ];
          for (const [role, name, phone] of crewPhones) {
            if (!name || !phone) continue;
            const k = nameIdentityKey(name) + '|' + role;
            if (!knownPhones.has(k)) knownPhones.set(k, phone);
          }
        }

        // Bus-derived results: devices newest-first, first sighting of a
        // person+role wins (that is their current bus).
        const results = [];
        const seenOnBus = new Set(); // identity|role already reported
        const mergedStaffIds = new Set();
        for (const device of sortedDevices()) {
          const bus = busView(device);
          const crew = [
            { role: 'collector', roleAr: 'قابض', name: bus.collectorName, phone: bus.collectorPhone },
            { role: 'driver', roleAr: 'سائق', name: bus.driverName, phone: bus.driverPhone },
          ];
          for (const person of crew) {
            if (!person.name) continue;
            const identity = nameIdentityKey(person.name);
            const dedupeKey = identity + '|' + person.role;
            if (seenOnBus.has(dedupeKey)) continue;
            seenOnBus.add(dedupeKey);
            const staffMatch = staffByIdentity.get(dedupeKey) || null;
            const phone = person.phone || knownPhones.get(dedupeKey) || (staffMatch ? staffMatch.phone : null);
            if (!matchesNameQuery(queryNorm, person.name, phone) &&
                !(staffMatch && matchesNameQuery(
                  queryNorm, staffMatch.name + ' ' + (staffMatch.surname || ''), phone))) {
              continue;
            }
            if (staffMatch) mergedStaffIds.add(staffMatch.id);
            results.push({
              name: person.name,
              role: person.role,
              roleAr: person.roleAr,
              phone: phone || null,
              line: bus.line,
              busNumber: bus.busNumber,
              direction: bus.direction != null ? bus.direction : null,
              nextStation: bus.nextStation != null ? bus.nextStation : null,
              busCondition: bus.busCondition,
              driverNote: bus.driverNote,
              inspectionTime: bus.inspectionTime,
              lastSeen: bus.lastSeen,
              updatedAt: bus.lastSeen,
              photo: staffMatch ? staffMatch.photo : null,
              staffId: staffMatch ? staffMatch.id : null,
              deviceCode: bus.deviceCode || null,
              current: true,
              source: staffMatch ? 'bus+staff' : 'bus',
            });
          }
        }

        // Staff-only results: registered but not currently on a bus
        // (or registered under a name no heartbeat uses). One per
        // person+role, most recently updated record wins.
        const staffOnly = new Map();
        for (const st of staffRecords) {
          if (mergedStaffIds.has(st.id)) continue;
          const fullName = (st.name + ' ' + (st.surname || '')).trim();
          if (!matchesNameQuery(queryNorm, fullName, st.phone)) continue;
          const roleKey = staffRoleKey(st.role);
          const dedupeKey = nameIdentityKey(fullName) + '|' + (roleKey || st.role);
          if (seenOnBus.has(dedupeKey)) continue; // already shown on their bus
          const prev = staffOnly.get(dedupeKey);
          if (prev && String(prev.updatedAt || '') >= String(st.updatedAt || '')) continue;
          staffOnly.set(dedupeKey, {
            name: fullName,
            role: roleKey || st.role,
            roleAr: st.role,
            phone: st.phone || null,
            line: st.line,
            busNumber: st.bus != null ? String(st.bus) : null,
            direction: null,
            nextStation: null,
            busCondition: '',
            driverNote: '',
            inspectionTime: '',
            lastSeen: null,
            updatedAt: st.updatedAt,
            photo: st.photo,
            staffId: st.id,
            deviceCode: null,
            current: false,
            source: 'staff',
          });
        }
        results.push(...staffOnly.values());

        // Current assignments first (newest heartbeat first), then
        // staff-only records (newest update first).
        results.sort((a, b) => {
          if (a.current !== b.current) return a.current ? -1 : 1;
          return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        });
        return sendJson(res, 200, { results: results.slice(0, 50) });
      }

      // GET /api/buses?line=101  (line defaults to 101)
      if (method === 'GET' && pathname === '/api/buses') {
        const lineParam = url.searchParams.get('line');
        const line = lineParam != null && lineParam !== ''
          ? lineParam.trim()
          : '101';
        const buses = sortedDevices()
          .filter((d) => deviceLine(d) === line)
          .map(busView);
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
        const prevSheet = db.sheets[id] || {};
        const prevInner = prevSheet.sheet || {};
        // bundleSerials: absent keeps the stored value (an older
        // payload must not erase it); sent empty clears.
        if (Object.prototype.hasOwnProperty.call(sheet, 'bundleSerials')) {
          sheet.bundleSerials = Array.isArray(sheet.bundleSerials)
            ? normalizeBundleSerials(sheet.bundleSerials)
            : normalizeBundleSerials(prevInner.bundleSerials);
        } else {
          sheet.bundleSerials = normalizeBundleSerials(prevInner.bundleSerials);
        }
        // v8 LE RESTE + cash: absent keeps previous (old payloads
        // never erase the new fields); old remainingMoney maps to
        // cashMoney. Computed bundleValue/total/difference included.
        const reste = mergedResteFields(body, sheet, prevSheet);
        Object.assign(sheet, reste);
        // v7 FEUILLE/GRAPHIQUE fields: absent keeps previous, explicit
        // empty clears (see mergedSheetText/Count/DriverSheet above).
        const prevV7 = sheetV7Fields(prevSheet);
        const v7 = {};
        for (const [key, maxChars] of COLLECTOR_STRING_FIELDS) {
          v7[key] = mergedSheetText(body, sheet, key, prevV7[key], maxChars, false);
        }
        for (const key of COLLECTOR_COUNT_FIELDS) {
          v7[key] = mergedSheetCount(body, sheet, key, prevV7[key]);
        }
        v7.driverSheet = mergedDriverSheet(body, sheet, prevV7.driverSheet);
        Object.assign(sheet, v7);
        // v6 bus condition: top level wins over inside-sheet; absent in
        // both keeps the stored value (older payload must not erase it).
        const prevCondition = sheetConditionFields(prevSheet);
        const condition = {};
        for (const [key, normalize] of CONDITION_FIELDS) {
          const source = Object.prototype.hasOwnProperty.call(body, key) ? body : sheet;
          condition[key] = mergedConditionField(
            source, key, prevCondition[key], normalize);
          sheet[key] = condition[key];
        }
        db.sheets[id] = {
          collectorPhone: firstCleanPhone(
            [body.collectorPhone, body.collectorTel, body.collectorPhoneNumber,
             sheet.collectorPhone]) || prevSheet.collectorPhone || '',
          driverPhone: firstCleanPhone(
            [body.driverPhone, body.driverTel, body.driverPhoneNumber,
             sheet.driverPhone]) || prevSheet.driverPhone || '',
          busCondition: condition.busCondition,
          driverNote: condition.driverNote,
          inspectionTime: condition.inspectionTime,
          ...reste,
          ...v7,
          deviceCode: body.deviceCode,
          // Absent bus keeps the stored one instead of blanking it.
          bus: body.bus != null ? body.bus : (prevSheet.bus != null ? prevSheet.bus : null),
          // v14 sends no line: body.line, else sheet.line, else the
          // stored line, else "101".
          line: isValidLine(body.line)
            ? String(body.line).trim()
            : (isValidLine(sheet.line)
              ? String(sheet.line).trim()
              : (isValidLine(prevSheet.line)
                ? String(prevSheet.line).trim()
                : '101')),
          receivedAt: nowIso(),
          sheet: sheet,
        };
        // v12.1: a sheet also (re)registers the worker profile, so
        // papers can reach this phone even after a server wipe.
        upsertProfileFromTraffic(body, db.sheets[id].line,
          firstCleanText([body.busNumber, body.bus], MAX_BUS_NUMBER_CHARS),
          db.sheets[id].receivedAt);
        await saveDb();
        return sendJson(res, 200, { ok: true, id });
      }

      // GET /api/devices
      if (method === 'GET' && pathname === '/api/devices') {
        return sendJson(res, 200, { devices: sortedDevices().map(busView) });
      }

      // GET /api/sheets?q=...&line=101
      if (method === 'GET' && pathname === '/api/sheets') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const qNorm = normalizeArabicName(q);
        const lineParam = url.searchParams.get('line');
        let records = Object.values(db.sheets);
        if (lineParam != null && lineParam !== '') {
          records = records.filter((r) => sheetLine(r) === lineParam.trim());
        }
        if (q) {
          records = records.filter((r) => {
            const s = r.sheet || {};
            const v7 = sheetV7Fields(r);
            const ds = v7.driverSheet;
            const reste = resteFields(r);
            const hay = [s.collector, s.driver, s.date, s.period, r.deviceCode,
              r.bus, sheetLine(r), reste.cashMoney, reste.remainingMoney,
              ...(Array.isArray(reste.remainingBundles)
                ? reste.remainingBundles : []),
              v7.serviceNumber, v7.parkExitTime, v7.serviceStartTime,
              v7.internetCapacityStart, v7.internetCapacityEnd,
              ds.driverName, ds.anomalies, ds.busNumber, ds.line,
              ds.chefDeParcName,
              ...(Array.isArray(s.bundleSerials) ? s.bundleSerials : [])]
              .map((v) => (v == null ? '' : String(v).toLowerCase()));
            if (hay.some((h) => h.includes(q))) return true;
            // Arabic spelling variants (ة/ه, ي/ى, diacritics) folded,
            // every query token must appear somewhere in the sheet.
            if (!qNorm) return false;
            const hayNorm = normalizeArabicName(hay.join(' '));
            return qNorm.split(' ').filter(Boolean)
              .every((t) => hayNorm.indexOf(t) !== -1);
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
          collectorPhone: record.collectorPhone
            || (record.sheet || {}).collectorPhone || '',
          driverPhone: record.driverPhone
            || (record.sheet || {}).driverPhone || '',
          bundleSerials: normalizeBundleSerials((record.sheet || {}).bundleSerials),
          ...resteFields(record),
          ...sheetV7Fields(record),
          ...sheetConditionFields(record),
          sheet: {
            ...(record.sheet || {}),
            ...resteFields(record),
            ...sheetV7Fields(record),
            ...sheetConditionFields(record),
          },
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
  console.log(`line101-central-server v${VERSION} (all lines incl. 106C + staff + crew names/phones + search + bus condition + feuille/graphique de route + LE RESTE/cash + public passenger /public/lines & /public/buses + worker profiles & company documents/inbox/ack + central-initiated message threads & push-to-talk voice calls) listening on port ${PORT}`);
  console.log(`data file: ${DATA_FILE}`);
  if (!process.env.CENTRAL_CODE) {
    console.log('WARNING: CENTRAL_CODE not set, using default "101" (local test only). Set a secret CENTRAL_CODE in production.');
  }
});
