/*
 * Emerald Bao Vinh VR360 - API backend (Node + Express + MySQL). API only: it serves no page.
 * The frontend (tour + /admin page) is a separate static site that talks to this API.
 *
 * Public
 *   GET  /api/health                        { ok, db }   (deployment check)
 *   GET  /hi                                connection test: "hello đã kết nối thành công"
 *   GET  /api/polygons/visibility           { hidden: { "<polygon id>": true|false } }   (read by the tour)
 *   GET  /api/units                         { units: { "LK07-06": { eyebrow, model, landArea, floorArea, buildArea, status } } }
 *                                           popup info edited on /admin (only edited units; others = config.js)
 * Admin (header  Authorization: Bearer <token>)
 *   POST /api/admin/login   {password}      -> { token, expiresAt }
 *   GET  /api/admin/me                      -> { ok: true }
 *   GET  /api/admin/visibility              -> { hidden: {...}, updated: { id: { at, by } } }
 *   PUT  /api/admin/visibility  {changes: { "<polygon id>": true|false }}    (true = hidden)
 *   GET  /api/admin/units                   -> { units, updated }
 *   PUT  /api/admin/units/:code  { eyebrow, model, landArea, floorArea, buildArea, status, statusLink }
 *                                           status 'link' = "Xem tại đây" -> statusLink (http/https)
 *   DELETE /api/admin/units/:code           back to the config.js values
 *
 * Deployment does not depend on the port:
 *   - PORT comes from the environment (hosting panels, PM2, iisnode, Passenger set it); .env only fills it in when unset.
 *     It may also be a pipe / socket path.
 *   - The usual setup: the web server that serves the tour forwards <tour folder>/api/ to this process
 *     (see deploy/). The browser then calls the API on the tour's own domain and never sees the port, and
 *     the admin origin is the same host -> allowed without configuration.
 *   - The API also answers when a proxy keeps a path prefix (/ebv/api/... is treated as /api/...).
 *
 * Settings: .env (see .env.example). The polygon list (ids + default state) is data/polygons.json,
 * made from the tour's config.js with  npm run sync-polygons -- "<path to config.js>".
 */
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');

const HERE = __dirname;
const ENV_FILE = path.join(HERE, '.env');
const PORT_FROM_HOST = process.env.PORT !== undefined && process.env.PORT !== '';   // set by the hosting / PM2 before .env
// values already in the environment (set by the hosting) win over .env
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const express = require('express');
const mysql = require('mysql2/promise');

const rawPort = String(process.env.PORT || '3423').trim();
const PORT = /^\d+$/.test(rawPort) ? Number(rawPort) : rawPort;   // number, or a pipe / socket path
if (typeof PORT === 'number' && (PORT < 1 || PORT > 65535)) {
  console.error(`PORT=${rawPort} không hợp lệ: cổng phải từ 1 đến 65535 (sửa PORT trong .env)`);
  process.exit(1);
}
const HOST = (process.env.HOST || '').trim();                       // '' = all interfaces; 127.0.0.1 behind a local proxy
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const SESSION_HOURS = Number(process.env.SESSION_HOURS || 12);
// other origins (scheme://host[:port]) allowed to call the admin API, e.g. when the tour is on another domain
const ALLOWED_ORIGINS = String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/$/, '').toLowerCase()).filter(Boolean);
// pages opened on this machine (Live Server 127.0.0.1:5500, python http.server, ...) are allowed unless ALLOW_LOCAL_ORIGINS=0
const ALLOW_LOCAL = process.env.ALLOW_LOCAL_ORIGINS !== '0';

if (ADMIN_PASSWORD.length < 8) throw new Error('ADMIN_PASSWORD (>= 8 chars) is missing in .env');
if (SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET (>= 32 chars) is missing in .env');

// ---------------------------------------------------------------- database (MySQL over SSL, unless DB_SSL=0)
// DB_SSL=0: plain connection, only for a database on a private network (e.g. Railway: mysql.railway.internal)
// DB_SSL=no-verify: encrypted, certificate not checked (a server with a self-signed certificate, e.g. Railway's public proxy)
const DB_SSL_MODE = String(process.env.DB_SSL || '').trim().toLowerCase();
const DB_SSL = !/^(0|false|off|no)$/.test(DB_SSL_MODE);
const DB_SSL_VERIFY = DB_SSL_MODE !== 'no-verify';
const caFile = path.resolve(HERE, process.env.DB_SSL_CA || 'ca.pem');
let ssl;   // undefined = no SSL
if (DB_SSL) {
  ssl = { rejectUnauthorized: DB_SSL_VERIFY };
  if (DB_SSL_VERIFY && fs.existsSync(caFile)) ssl.ca = fs.readFileSync(caFile);
  if (process.env.DB_SSL_SERVERNAME) ssl.servername = process.env.DB_SSL_SERVERNAME;
}
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  ssl,
  waitForConnections: true,
  connectionLimit: 5,
  connectTimeout: 15000,
  timezone: 'Z',
});

async function migrate() {
  await pool.query(`CREATE TABLE IF NOT EXISTS polygon_visibility (
      polygon_id VARCHAR(64) NOT NULL PRIMARY KEY,
      hidden TINYINT(1) NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      updated_by VARCHAR(64) NULL
    ) CHARACTER SET utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS polygon_visibility_log (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      polygon_id VARCHAR(64) NOT NULL,
      hidden TINYINT(1) NOT NULL,
      changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      changed_by VARCHAR(64) NULL,
      KEY idx_polygon (polygon_id)
    ) CHARACTER SET utf8mb4`);
  // unit popup info edited on /admin (overrides the values of the tour's config.js; no row = config.js value)
  await pool.query(`CREATE TABLE IF NOT EXISTS unit_info (
      unit_code VARCHAR(32) NOT NULL PRIMARY KEY,
      eyebrow VARCHAR(64) NOT NULL DEFAULT '',
      model VARCHAR(32) NOT NULL DEFAULT '',
      land_area VARCHAR(16) NOT NULL DEFAULT '',
      floor_area VARCHAR(16) NOT NULL DEFAULT '',
      build_area VARCHAR(16) NOT NULL DEFAULT '',
      status VARCHAR(16) NOT NULL DEFAULT '',
      status_link VARCHAR(500) NOT NULL DEFAULT '',
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      updated_by VARCHAR(64) NULL
    ) CHARACTER SET utf8mb4`);
  // 2026-12-14: status "link" = "Xem tại đây" -> status_link (column added to tables made before)
  const [linkCol] = await pool.query("SHOW COLUMNS FROM unit_info LIKE 'status_link'");
  if (!linkCol.length) await pool.query("ALTER TABLE unit_info ADD COLUMN status_link VARCHAR(500) NOT NULL DEFAULT '' AFTER status");
  await pool.query(`CREATE TABLE IF NOT EXISTS unit_info_log (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      unit_code VARCHAR(32) NOT NULL,
      action VARCHAR(8) NOT NULL,
      data TEXT NULL,
      changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      changed_by VARCHAR(64) NULL,
      KEY idx_unit (unit_code)
    ) CHARACTER SET utf8mb4`);
}

// ---------------------------------------------------------------- unit info (data/units.json = editable unit codes)
const UNITS_FILE = path.join(HERE, 'data', 'units.json');
let unitCache = { mtime: 0, codes: new Set() };
function unitCodes() {
  const st = fs.statSync(UNITS_FILE);
  if (st.mtimeMs !== unitCache.mtime) {
    unitCache = { mtime: st.mtimeMs, codes: new Set(JSON.parse(fs.readFileSync(UNITS_FILE, 'utf8')).units.map((u) => u.code)) };
  }
  return unitCache.codes;
}
// 'link' = the tour shows "Xem tại đây" linking to statusLink
const UNIT_STATUSES = ['', 'available', 'reserved', 'deposited', 'sold', 'link'];
function httpUrl(s) {
  try { const u = new URL(s); return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname; } catch (e) { return false; }
}
const AREA_RE = /^\d{1,6}([.,]\d{1,2})?$/;
// body -> clean record, or an error message
function cleanUnit(b) {
  if (!b || typeof b !== 'object') return 'thiếu dữ liệu';
  const s = (k, max) => {
    const v = b[k] == null ? '' : b[k];
    if (typeof v !== 'string') throw new Error(`${k} phải là chữ`);
    const t = v.trim().replace(/\s+/g, ' ');
    if (t.length > max) throw new Error(`${k} dài quá ${max} ký tự`);
    return t;
  };
  try {
    const u = { eyebrow: s('eyebrow', 64), model: s('model', 32), landArea: s('landArea', 16), floorArea: s('floorArea', 16), buildArea: s('buildArea', 16), status: s('status', 16), statusLink: s('statusLink', 500) };
    for (const [k, label] of [['landArea', 'Diện tích lô đất'], ['floorArea', 'Tổng diện tích sàn'], ['buildArea', 'Diện tích xây dựng']]) {
      if (u[k] && !AREA_RE.test(u[k])) return `${label} phải là số, ví dụ 106,50`;
      u[k] = u[k].replace('.', ',');
    }
    if (!UNIT_STATUSES.includes(u.status)) return 'Tình trạng giao dịch không hợp lệ';
    if (u.status === 'link') {
      if (!u.statusLink) return 'Nhập link cho "Xem tại đây"';
      if (/\s/.test(u.statusLink) || !httpUrl(u.statusLink)) return 'Link phải bắt đầu bằng http:// hoặc https://';
    } else {
      u.statusLink = '';
    }
    return u;
  } catch (e) { return e.message; }
}
const rowToUnit = (r) => ({ eyebrow: r.eyebrow, model: r.model, landArea: r.land_area, floorArea: r.floor_area, buildArea: r.build_area, status: r.status, statusLink: r.status_link || '' });
async function readUnits(withMeta) {
  const [rows] = await pool.query('SELECT * FROM unit_info');
  const units = {}, updated = {};
  for (const r of rows) {
    units[r.unit_code] = rowToUnit(r);
    if (withMeta) updated[r.unit_code] = { at: r.updated_at, by: r.updated_by };
  }
  return withMeta ? { units, updated } : { units };
}

// ---------------------------------------------------------------- polygon list (data/polygons.json)
const POLY_FILE = path.join(HERE, 'data', 'polygons.json');
let polyCache = { mtime: 0, list: [] };
function polygons() {
  const st = fs.statSync(POLY_FILE);
  if (st.mtimeMs !== polyCache.mtime) {
    const list = JSON.parse(fs.readFileSync(POLY_FILE, 'utf8')).polygons;
    polyCache = { mtime: st.mtimeMs, list };
  }
  return polyCache.list;
}
async function seed() {
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM polygon_visibility');
  if (n > 0) return 0;
  const rows = polygons().map((p) => [p.id, p.hidden ? 1 : 0, 'seed:polygons.json']);
  if (rows.length) await pool.query('INSERT INTO polygon_visibility (polygon_id, hidden, updated_by) VALUES ?', [rows]);
  return rows.length;
}
async function readVisibility(withMeta) {
  const [rows] = await pool.query('SELECT polygon_id, hidden, updated_at, updated_by FROM polygon_visibility');
  const byId = new Map(rows.map((r) => [r.polygon_id, r]));
  const hidden = {}, updated = {};
  for (const p of polygons()) {
    const r = byId.get(p.id);
    hidden[p.id] = r ? r.hidden === 1 : !!p.hidden;
    if (withMeta && r) updated[p.id] = { at: r.updated_at, by: r.updated_by };
  }
  return withMeta ? { hidden, updated } : { hidden };
}

// ---------------------------------------------------------------- admin token (HMAC signed, stateless)
const sign = (payload) => crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
function makeToken() {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const payload = `admin.${exp}`;
  return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(exp).toISOString() };
}
function validToken(tok) {
  const parts = String(tok || '').split('.');
  if (parts.length !== 3) return false;
  const a = Buffer.from(sign(`${parts[0]}.${parts[1]}`)), b = Buffer.from(parts[2]);
  return a.length === b.length && crypto.timingSafeEqual(a, b) && Number(parts[1]) > Date.now();
}
function requireAdmin(req, res, next) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (m && validToken(m[1])) return next();
  res.status(401).json({ error: 'Chưa đăng nhập hoặc phiên đã hết hạn' });
}
function passwordOk(pw) {
  const a = crypto.createHash('sha256').update(String(pw || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const failures = new Map();   // ip -> timestamps of wrong passwords (8 per 15 minutes)
function tooManyFailures(ip) {
  const now = Date.now(), list = (failures.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  failures.set(ip, list);
  return list.length >= 8;
}

// ---------------------------------------------------------------- origins
const isLocalOrigin = (o) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(o);
function requestHost(req) {
  // the host the browser used: a reverse proxy passes it as X-Forwarded-Host (or keeps Host)
  return String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
}
function originAllowed(req, origin) {
  let host = '';
  try { host = new URL(origin).host.toLowerCase(); } catch (e) { return false; }
  return host === requestHost(req)                       // the tour's own domain, through the proxy
    || ALLOWED_ORIGINS.includes(origin) || ALLOWED_ORIGINS.includes('*')
    || (ALLOW_LOCAL && isLocalOrigin(origin));
}

// ---------------------------------------------------------------- app
const app = express();
app.disable('x-powered-by');
// client IP for the login lockout: trust X-Forwarded-For only from a proxy on this machine unless TRUST_PROXY says otherwise
const tp = String(process.env.TRUST_PROXY || '').trim();
app.set('trust proxy', tp === '' ? 'loopback' : tp === '0' ? false : /^\d+$/.test(tp) ? Number(tp) : tp);

// however the proxy / hosting mounts the app, serve it as /api/...:
//   it keeps a prefix   /ebv/api/health -> /api/health
//   it strips /api      /health         -> /api/health   (only / is answered outside /api)
app.use((req, res, next) => {
  const i = req.url.indexOf('/api/');
  if (i > 0) req.url = req.url.slice(i);
  else if (i < 0 && req.url !== '/' && !req.url.startsWith('/?')) req.url = '/api' + req.url;
  next();
});
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store'); next(); });

// CORS: the public endpoints are open to any origin (read only); the admin API only to allowed origins
const PUBLIC = new Set(['/polygons/visibility', '/units', '/health', '/hi']);
app.use('/api', (req, res, next) => {
  const origin = String(req.headers.origin || '').replace(/\/$/, '').toLowerCase();
  const isPublic = PUBLIC.has(req.path);
  if (isPublic) res.setHeader('Access-Control-Allow-Origin', '*');
  else if (origin) {
    // the origin is echoed even when it is not allowed, so the admin page can read and show the 403 reason below
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!isPublic && origin && origin !== 'null' && !originAllowed(req, origin)) {
    return res.status(403).json({ error: `Trang admin ở ${req.headers.origin} chưa được phép gọi API: thêm địa chỉ này vào ALLOWED_ORIGINS trong .env của backend rồi chạy lại backend` });
  }
  next();
});
app.use(express.json({ limit: '200kb' }));

app.get('/', (req, res) => res.json({ service: 'ebv-vr360-api', ok: true }));
// connection test: /hi (also /api/hi and <tour folder>/api/hi through the web server)
app.get('/api/hi', (req, res) => {
  console.log(`[${new Date().toLocaleString('vi-VN')}] /hi từ ${String(req.ip || req.socket.remoteAddress).replace(/^::ffff:/, '')}`);
  res.type('text/plain; charset=utf-8').send('hello đã kết nối thành công');
});
app.get('/api/health', async (req, res) => {
  let db = false;
  try { await pool.query('SELECT 1'); db = true; } catch (e) { console.error('health', e.message); }
  res.status(db ? 200 : 503).json({ ok: db, db, service: 'ebv-vr360-api', time: new Date().toISOString() });
});

app.get('/api/polygons/visibility', async (req, res) => {
  try { res.json(await readVisibility(false)); }
  catch (e) { console.error('visibility', e.message); res.status(503).json({ error: 'database unavailable' }); }
});

app.post('/api/admin/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || '?';
  if (tooManyFailures(ip)) return res.status(429).json({ error: 'Sai mật khẩu quá nhiều lần, thử lại sau 15 phút' });
  if (!passwordOk(req.body && req.body.password)) {
    failures.get(ip).push(Date.now());
    return res.status(401).json({ error: 'Sai mật khẩu' });
  }
  failures.delete(ip);
  res.json(makeToken());
});
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));
app.get('/api/admin/visibility', requireAdmin, async (req, res) => {
  try { res.json(await readVisibility(true)); }
  catch (e) { console.error('admin visibility', e.message); res.status(503).json({ error: 'Không kết nối được cơ sở dữ liệu' }); }
});
app.put('/api/admin/visibility', requireAdmin, async (req, res) => {
  const changes = req.body && req.body.changes;
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return res.status(400).json({ error: 'changes missing' });
  const known = new Set(polygons().map((p) => p.id));
  const rows = [];
  for (const [id, hidden] of Object.entries(changes)) {
    if (!known.has(id) || typeof hidden !== 'boolean') return res.status(400).json({ error: `invalid change: ${id}` });
    rows.push([id, hidden ? 1 : 0, 'admin']);
  }
  if (!rows.length) return res.json({ ok: true, saved: 0 });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('INSERT INTO polygon_visibility (polygon_id, hidden, updated_by) VALUES ? ' +
      'ON DUPLICATE KEY UPDATE hidden = VALUES(hidden), updated_by = VALUES(updated_by)', [rows]);
    await conn.query('INSERT INTO polygon_visibility_log (polygon_id, hidden, changed_by) VALUES ?', [rows]);
    await conn.commit();
    res.json({ ok: true, saved: rows.length });
  } catch (e) {
    await conn.rollback().catch(() => {});
    console.error('save', e.message);
    res.status(503).json({ error: 'Không lưu được vào cơ sở dữ liệu' });
  } finally {
    conn.release();
  }
});

// ---- unit popup info
app.get('/api/units', async (req, res) => {
  try { res.json(await readUnits(false)); }
  catch (e) { console.error('units', e.message); res.status(503).json({ error: 'database unavailable' }); }
});
app.get('/api/admin/units', requireAdmin, async (req, res) => {
  try { res.json(await readUnits(true)); }
  catch (e) { console.error('admin units', e.message); res.status(503).json({ error: 'Không kết nối được cơ sở dữ liệu' }); }
});
app.put('/api/admin/units/:code', requireAdmin, async (req, res) => {
  const code = req.params.code;
  if (!unitCodes().has(code)) return res.status(404).json({ error: `Không có căn ${code}` });
  const u = cleanUnit(req.body);
  if (typeof u === 'string') return res.status(400).json({ error: u });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('INSERT INTO unit_info (unit_code, eyebrow, model, land_area, floor_area, build_area, status, status_link, updated_by) VALUES (?) ' +
      'ON DUPLICATE KEY UPDATE eyebrow = VALUES(eyebrow), model = VALUES(model), land_area = VALUES(land_area), ' +
      'floor_area = VALUES(floor_area), build_area = VALUES(build_area), status = VALUES(status), status_link = VALUES(status_link), ' +
      'updated_by = VALUES(updated_by)',
    [[code, u.eyebrow, u.model, u.landArea, u.floorArea, u.buildArea, u.status, u.statusLink, 'admin']]);
    await conn.query('INSERT INTO unit_info_log (unit_code, action, data, changed_by) VALUES (?, ?, ?, ?)', [code, 'save', JSON.stringify(u), 'admin']);
    await conn.commit();
    res.json({ ok: true, code, unit: u });
  } catch (e) {
    await conn.rollback().catch(() => {});
    console.error('save unit', e.message);
    res.status(503).json({ error: 'Không lưu được vào cơ sở dữ liệu' });
  } finally {
    conn.release();
  }
});
// back to the values of config.js
app.delete('/api/admin/units/:code', requireAdmin, async (req, res) => {
  const code = req.params.code;
  if (!unitCodes().has(code)) return res.status(404).json({ error: `Không có căn ${code}` });
  try {
    const [r] = await pool.query('DELETE FROM unit_info WHERE unit_code = ?', [code]);
    if (r.affectedRows) await pool.query('INSERT INTO unit_info_log (unit_code, action, data, changed_by) VALUES (?, ?, NULL, ?)', [code, 'reset', 'admin']);
    res.json({ ok: true, code, reset: r.affectedRows > 0 });
  } catch (e) {
    console.error('reset unit', e.message);
    res.status(503).json({ error: 'Không lưu được vào cơ sở dữ liệu' });
  }
});

app.use((req, res) => res.status(404).json({ error: 'not found' }));
app.use((err, req, res, next) => {   // e.g. malformed JSON body
  res.status(err.status || 500).json({ error: err.status === 400 ? 'invalid request' : 'server error' });
});

// ---------------------------------------------------------------- start-up report (printed on every start; npm run deploy-info)
const PUBLIC_URL = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const LINE = '='.repeat(72);
const row = (k, v) => console.log(`  ${k.padEnd(17)} ${v}`);
const isSet = (s) => (s ? 'đã đặt' : 'CHƯA ĐẶT');

function printConfig() {
  let polyCount = '?';
  try { polyCount = polygons().length; } catch (e) { polyCount = `LỖI: ${e.message}`; }
  console.log(LINE);
  console.log(' EMERALD BAO VINH VR360 - API BACKEND');
  console.log(LINE);
  row('Server', `${os.hostname()} (${os.type()} ${os.release()}), Node ${process.version}, PID ${process.pid}`);
  row('Thư mục', HERE);
  row('File cấu hình', fs.existsSync(ENV_FILE) ? ENV_FILE : 'không có .env (chỉ dùng biến môi trường)');
  console.log('--- Cấu hình');
  row('PORT', `${PORT}  (${PORT_FROM_HOST ? 'do server / hosting / PM2 cấp' : 'lấy từ .env'})`);
  row('HOST', HOST || 'mọi địa chỉ của máy (0.0.0.0)');
  row('PUBLIC_URL', PUBLIC_URL || '(chưa đặt - chỉ dùng để in log)');
  row('CSDL', `${process.env.DB_USER}@${process.env.DB_HOST}:${process.env.DB_PORT || 3306} / ${process.env.DB_NAME}`);
  row('DB_SSL', !DB_SSL ? 'TẮT (DB_SSL=0: chỉ dùng khi CSDL ở mạng nội bộ)'
    : !DB_SSL_VERIFY ? 'bật, KHÔNG kiểm tra chứng chỉ (DB_SSL=no-verify)'
    : `bật, CA ${path.relative(HERE, caFile) || caFile} (${fs.existsSync(caFile) ? 'có file' : 'KHÔNG THẤY FILE'})`);
  row('DB_PASSWORD', isSet(process.env.DB_PASSWORD));
  row('ADMIN_PASSWORD', isSet(ADMIN_PASSWORD));
  row('SESSION_SECRET', isSet(SESSION_SECRET));
  row('SESSION_HOURS', `${SESSION_HOURS} giờ`);
  row('ALLOWED_ORIGINS', ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join(', ') : '(trống: admin chỉ gọi từ cùng tên miền với tour)');
  row('ALLOW_LOCAL', ALLOW_LOCAL ? 'bật (localhost / 127.0.0.1 được gọi admin)' : 'tắt');
  row('TRUST_PROXY', tp === '' ? 'loopback (mặc định: tin web server trên cùng máy)' : tp);
  let unitCount = '?';
  try { unitCount = unitCodes().size; } catch (e) { unitCount = `LỖI: ${e.message}`; }
  row('Danh sách căn', `data/polygons.json: ${polyCount} polygon · data/units.json: ${unitCount} căn sửa được`);
}

async function printDb() {
  console.log('--- Cơ sở dữ liệu');
  try {
    await migrate();
    const seeded = await seed();
    const v = await readVisibility(false);
    const shown = Object.values(v.hidden).filter((h) => !h).length;
    row('Kết nối', `thành công${seeded ? `, đã tạo ${seeded} dòng đầu` : ''}`);
    row('Trạng thái', `${shown} căn hiện, ${Object.keys(v.hidden).length - shown} căn ẩn`);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM unit_info');
    row('Thông tin căn', n ? `${n} căn đã sửa trên admin (còn lại theo config.js)` : 'chưa sửa căn nào (đúng theo config.js)');
    return true;
  } catch (e) {
    row('Kết nối', `LỖI ${e.code || ''} ${e.message}`);
    return false;
  }
}

// the addresses this machine really answers on (not a fixed "localhost")
function machineBases(port) {
  if (typeof port !== 'number') return [`${port} (pipe/socket)`];
  const url = (h) => `http://${h.includes(':') ? `[${h}]` : h}:${port}`;
  if (HOST && HOST !== '0.0.0.0' && HOST !== '::') return [url(HOST)];
  const out = [url('localhost')];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) {
      if ((n.family === 'IPv4' || n.family === 4) && !n.internal && !n.address.startsWith('169.254.')) out.push(url(n.address));
    }
  }
  return out;
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = require('net').createServer();
    s.once('error', (e) => resolve(e.code === 'EADDRINUSE' ? false : null));
    s.once('listening', () => s.close(() => resolve(true)));
    if (HOST) s.listen(port, HOST); else s.listen(port);
  });
}

function printDeploySnippets() {
  const p = typeof PORT === 'number' ? PORT : '<PORT>';
  let prefix = '';
  try { prefix = PUBLIC_URL ? new URL(PUBLIC_URL).pathname.replace(/\/+$/, '') : ''; } catch (e) {}
  const site = PUBLIC_URL || 'https://<ten-mien>/<thu-muc-tour>';
  console.log('--- Web server: chuyển <thư mục tour>/api/ sang backend (chọn 1)');
  console.log(`  [nginx] trong server { ... } của tên miền tour:
    location ${prefix}/api/ {
        proxy_pass http://127.0.0.1:${p};
        proxy_set_header Host              $http_host;
        proxy_set_header X-Forwarded-Host  $http_host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }`);
  console.log(`  [Apache] file .htaccess trong thư mục tour (cần mod_rewrite + mod_proxy + mod_proxy_http):
    RewriteEngine On
    RewriteRule ^api/(.*)$ http://127.0.0.1:${p}/api/$1 [P,L,QSA]`);
  console.log(`  [IIS] web.config trong thư mục tour (cần URL Rewrite + ARR bật proxy): mẫu deploy/iis-web.config.example
    <action type="Rewrite" url="http://127.0.0.1:${p}/api/{R:1}" />`);
  console.log('--- Giữ backend luôn chạy');
  console.log('  npm install --omit=dev');
  console.log('  npm install -g pm2  &&  pm2 start deploy/ecosystem.config.js  &&  pm2 save');
  console.log('--- Kiểm tra sau khi deploy');
  console.log(`  ${site}/api/hi        -> hello đã kết nối thành công`);
  console.log(`  ${site}/api/health    -> {"ok":true,"db":true,...}`);
  console.log(`  ${site}/admin/        -> trang quản trị`);
  if (!HOST) console.log('  Gợi ý: đặt HOST=127.0.0.1 trong .env để cổng backend không mở ra Internet (web server vẫn gọi được).');
}

(async () => {
  const mode = process.argv.includes('--deploy-info') ? 'deploy' : process.argv.includes('--check-db') ? 'check' : 'run';
  printConfig();
  const dbOk = await printDb();
  if (mode === 'check') { await pool.end().catch(() => {}); process.exit(dbOk ? 0 : 1); }
  if (mode === 'deploy') {
    if (typeof PORT === 'number') {
      const free = await portFree(PORT);
      row('Cổng ' + PORT, free === true ? 'đang trống, backend chạy được' : free === false ? 'ĐANG BỊ DÙNG (backend đang chạy, hoặc chương trình khác)' : 'không kiểm tra được');
    }
    printDeploySnippets();
    console.log(LINE);
    await pool.end().catch(() => {});
    return;
  }
  const server = HOST && typeof PORT === 'number' ? app.listen(PORT, HOST) : app.listen(PORT);
  server.on('listening', () => {
    const a = server.address();
    console.log('--- API đang chạy tại');
    for (const b of machineBases(typeof a === 'string' ? a : a.port)) console.log(`  ${b}/api      (thử kết nối: ${b}/hi)`);
    if (PUBLIC_URL) console.log(`  ${PUBLIC_URL}/api      (công khai qua web server, thử: ${PUBLIC_URL}/api/hi)`);
    console.log(LINE);
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Cổng ${PORT} đang bị chương trình khác dùng: đổi PORT trong .env hoặc tắt chương trình đó` : e.message);
    process.exit(1);
  });
})();
