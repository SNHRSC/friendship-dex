// Friendship Dex — DIT Boot Camp
// Node.js 18+  |  Express + SQLite (better-sqlite3)
require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const QRCode = require('qrcode');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------- config
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const SSO = {
  url: process.env.SSO_URL || 'https://bigw.daikinthai.com:7443/api/ditia/login',
  userField: process.env.SSO_USER_FIELD || 'username',
  passField: process.env.SSO_PASS_FIELD || 'password',
  bodyType: (process.env.SSO_BODY_TYPE || 'json').toLowerCase(), // json | form
  idPaths: (process.env.SSO_ID_PATHS || 'empId,employeeId,emp_id,EmpID,username,userName,user.empId,user.username,data.empId,data.employeeId,data.username,data.user.empId')
    .split(',').map(s => s.trim()).filter(Boolean),
  namePaths: (process.env.SSO_NAME_PATHS || 'name,fullName,displayName,user.name,data.name,data.fullName,data.displayName')
    .split(',').map(s => s.trim()).filter(Boolean),
  successPath: process.env.SSO_SUCCESS_PATH || '', // e.g. "success" or "status" (truthy / "ok" / "success" = pass)
  insecureTLS: /^(1|true|yes)$/i.test(process.env.SSO_INSECURE_TLS || ''),
  mock: /^(1|true|yes)$/i.test(process.env.SSO_MOCK || ''),
  debug: /^(1|true|yes)$/i.test(process.env.SSO_DEBUG || ''),
};
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const SESSION_HOURS = Number(process.env.SESSION_HOURS || 72);

let SECRET = process.env.SESSION_SECRET;
if (!SECRET) {
  const f = path.join(DATA_DIR, '.secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'));
  SECRET = fs.readFileSync(f, 'utf8').trim();
}

// ---------------------------------------------------------------- database
const db = new Database(path.join(DATA_DIR, 'friendship.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS participants (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  emp_id      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT NOT NULL,
  nickname    TEXT DEFAULT '',
  dept        TEXT DEFAULT '',
  team        TEXT DEFAULT '',
  bio         TEXT DEFAULT '',
  hobby       TEXT DEFAULT '',
  contact     TEXT DEFAULT '',
  photo       TEXT DEFAULT '',
  is_admin    INTEGER DEFAULT 0,
  is_player   INTEGER DEFAULT 1,
  qr_token    TEXT NOT NULL UNIQUE,
  last_login  TEXT,
  created_at  TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS friendships (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  collector_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  friend_id    INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  created_at   TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(collector_id, friend_id)
);
CREATE INDEX IF NOT EXISTS idx_f_collector ON friendships(collector_id);
CREATE INDEX IF NOT EXISTS idx_f_friend ON friendships(friend_id);
`);

const TOKEN_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newToken() {
  for (;;) {
    const b = crypto.randomBytes(8);
    let t = '';
    for (let i = 0; i < 8; i++) t += TOKEN_CHARS[b[i] % TOKEN_CHARS.length];
    if (!db.prepare('SELECT 1 FROM participants WHERE qr_token=?').get(t)) return t;
  }
}

const P_FIELDS = ['emp_id', 'name', 'nickname', 'dept', 'team', 'bio', 'hobby', 'contact', 'is_admin', 'is_player'];
function upsertParticipant(p) {
  const clean = {};
  for (const k of P_FIELDS) if (p[k] !== undefined) clean[k] = typeof p[k] === 'string' ? p[k].trim() : p[k];
  if (clean.is_admin !== undefined) clean.is_admin = truthy(clean.is_admin) ? 1 : 0;
  if (clean.is_player !== undefined) clean.is_player = truthy(clean.is_player) ? 1 : 0;
  const existing = clean.emp_id && db.prepare('SELECT * FROM participants WHERE emp_id=?').get(clean.emp_id);
  if (existing) {
    const keys = Object.keys(clean).filter(k => k !== 'emp_id');
    if (keys.length) db.prepare(`UPDATE participants SET ${keys.map(k => k + '=@' + k).join(',')} WHERE id=@id`).run({ ...clean, id: existing.id });
    return { id: existing.id, created: false };
  }
  if (!clean.emp_id || !clean.name) throw new Error('ต้องมี emp_id และ name');
  const row = { nickname: '', dept: '', team: '', bio: '', hobby: '', contact: '', is_admin: 0, is_player: 1, ...clean, qr_token: newToken() };
  const r = db.prepare(`INSERT INTO participants (emp_id,name,nickname,dept,team,bio,hobby,contact,is_admin,is_player,qr_token)
    VALUES (@emp_id,@name,@nickname,@dept,@team,@bio,@hobby,@contact,@is_admin,@is_player,@qr_token)`).run(row);
  return { id: r.lastInsertRowid, created: true };
}
function truthy(v) { return v === true || v === 1 || /^(1|true|yes|y|admin|x|✓)$/i.test(String(v || '').trim()); }

// ---------------------------------------------------------------- session
function sign(v) { return crypto.createHmac('sha256', SECRET).update(v).digest('base64url'); }
function makeSession(id) {
  const v = `${id}.${Date.now() + SESSION_HOURS * 3600e3}`;
  return `${Buffer.from(v).toString('base64url')}.${sign(v)}`;
}
function readSession(tok) {
  if (!tok) return null;
  const [b, s] = tok.split('.');
  if (!b || !s) return null;
  const v = Buffer.from(b, 'base64url').toString();
  const good = sign(v);
  if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null;
  const [id, exp] = v.split('.').map(Number);
  if (!id || Date.now() > exp) return null;
  return id;
}

// ---------------------------------------------------------------- SSO
function getPath(obj, p) {
  return p.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}
function postSSO(username, password) {
  return new Promise((resolve, reject) => {
    const u = new URL(SSO.url);
    const payload = { [SSO.userField]: username, [SSO.passField]: password };
    const body = SSO.bodyType === 'form' ? new URLSearchParams(payload).toString() : JSON.stringify(payload);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(u, {
      method: 'POST',
      timeout: 15000,
      rejectUnauthorized: !SSO.insecureTLS,
      headers: {
        'Content-Type': SSO.bodyType === 'form' ? 'application/x-www-form-urlencoded' : 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Accept: 'application/json',
      },
    }, res => {
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text: data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('SSO timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
async function ssoLogin(username, password) {
  if (SSO.mock) {
    // โหมดทดสอบ: รหัสผ่าน = "1234" ทุกคน
    if (password !== (process.env.SSO_MOCK_PASSWORD || '1234')) return { ok: false };
    return { ok: true, id: username, name: '' };
  }
  const r = await postSSO(username, password);
  if (SSO.debug) console.log('[SSO]', r.status, r.text.slice(0, 500));
  if (r.status < 200 || r.status >= 300) return { ok: false };
  const j = r.json;
  if (SSO.successPath) {
    const s = j ? getPath(j, SSO.successPath) : undefined;
    if (!(s === true || s === 1 || /^(true|ok|success|1|y)$/i.test(String(s)))) return { ok: false };
  } else if (j && (j.success === false || j.status === false || /^(fail|error|failed)$/i.test(String(j.status || '')))) {
    return { ok: false };
  }
  let id = '';
  for (const p of SSO.idPaths) { const v = j && getPath(j, p); if (v !== undefined && v !== null && String(v).trim()) { id = String(v).trim(); break; } }
  let name = '';
  for (const p of SSO.namePaths) { const v = j && getPath(j, p); if (v) { name = String(v); break; } }
  return { ok: true, id: id || username, name };
}

// ---------------------------------------------------------------- app
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '2mb' }));
app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '5mb' }));
app.use(cookieParser());

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, f, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${(path.extname(f.originalname) || '.jpg').toLowerCase()}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, f, cb) => cb(null, /^image\//.test(f.mimetype)),
});

function auth(req, res, next) {
  const id = readSession(req.cookies.fs_sess);
  const me = id && db.prepare('SELECT * FROM participants WHERE id=?').get(id);
  if (!me) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
  req.me = me;
  next();
}
function admin(req, res, next) {
  auth(req, res, () => (req.me.is_admin ? next() : res.status(403).json({ error: 'สำหรับผู้ดูแลเท่านั้น' })));
}
const pub = p => p && ({ id: p.id, name: p.name, nickname: p.nickname, dept: p.dept, team: p.team, bio: p.bio, hobby: p.hobby, contact: p.contact, photo: p.photo });
const baseUrl = req => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const countPlayers = () => db.prepare('SELECT COUNT(*) c FROM participants WHERE is_player=1').get().c;

// ---- auth
const loginAttempts = new Map();
app.post('/api/login', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!username || !password) return res.status(400).json({ error: 'กรอกชื่อผู้ใช้และรหัสผ่าน' });
  const key = req.ip + '|' + username.toLowerCase();
  const a = loginAttempts.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 10 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 8) return res.status(429).json({ error: 'ลองหลายครั้งเกินไป รอสักครู่แล้วลองใหม่' });
  let r;
  try { r = await ssoLogin(username, password); } catch (e) {
    console.error('[SSO error]', e.message);
    return res.status(502).json({ error: 'เชื่อมต่อระบบ SSO ไม่ได้ (' + e.message + ')' });
  }
  if (!r.ok) { a.n++; loginAttempts.set(key, a); return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }); }
  loginAttempts.delete(key);

  const find = v => db.prepare('SELECT * FROM participants WHERE emp_id=?').get(v);
  let me = find(r.id) || find(username);
  if (!me && (ADMIN_IDS.includes(r.id.toLowerCase()) || ADMIN_IDS.includes(username.toLowerCase()))) {
    upsertParticipant({ emp_id: r.id, name: r.name || username, is_admin: 1, is_player: 0 });
    me = find(r.id);
  }
  if (!me) return res.status(403).json({ error: `เข้าสู่ระบบสำเร็จ แต่ไม่พบรหัส "${r.id}" ในรายชื่อผู้เข้าร่วม — ติดต่อทีมงาน` });
  if (ADMIN_IDS.includes(me.emp_id.toLowerCase()) && !me.is_admin) db.prepare('UPDATE participants SET is_admin=1 WHERE id=?').run(me.id);
  db.prepare("UPDATE participants SET last_login=datetime('now','localtime') WHERE id=?").run(me.id);
  res.cookie('fs_sess', makeSession(me.id), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_HOURS * 3600e3 });
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.clearCookie('fs_sess'); res.json({ ok: true }); });

// ---- me
app.get('/api/me', auth, (req, res) => {
  const me = req.me;
  const collected = db.prepare('SELECT COUNT(*) c FROM friendships f JOIN participants p ON p.id=f.friend_id WHERE f.collector_id=? AND p.is_player=1').get(me.id).c;
  const total = countPlayers() - (me.is_player ? 1 : 0);
  res.json({ ...pub(me), emp_id: me.emp_id, is_admin: !!me.is_admin, is_player: !!me.is_player, qr_token: me.qr_token, collected, total });
});
app.put('/api/me', auth, (req, res) => {
  const b = req.body || {};
  const v = k => String(b[k] ?? req.me[k] ?? '').slice(0, k === 'bio' ? 300 : 100);
  db.prepare('UPDATE participants SET nickname=?, bio=?, hobby=?, contact=? WHERE id=?').run(v('nickname'), v('bio'), v('hobby'), v('contact'), req.me.id);
  res.json({ ok: true });
});
app.post('/api/me/photo', auth, upload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'ไฟล์รูปไม่ถูกต้อง' });
  setPhoto(req.me, req.file.filename);
  res.json({ ok: true, photo: '/uploads/' + req.file.filename });
});
function setPhoto(p, filename) {
  if (p.photo && p.photo.startsWith('/uploads/')) fs.rm(path.join(UPLOAD_DIR, path.basename(p.photo)), () => {});
  db.prepare('UPDATE participants SET photo=? WHERE id=?').run('/uploads/' + filename, p.id);
}
app.get('/api/me/qr.svg', auth, async (req, res) => {
  const svg = await QRCode.toString(`${baseUrl(req)}/s/${req.me.qr_token}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b2545', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
});

// ---- dex
app.get('/api/dex', auth, (req, res) => {
  const rows = db.prepare(`SELECT p.*, f.created_at AS caught_at FROM participants p
    LEFT JOIN friendships f ON f.friend_id=p.id AND f.collector_id=?
    WHERE p.is_player=1 ORDER BY p.team, p.id`).all(req.me.id);
  res.json(rows.map((p, i) => ({ ...p, i })).filter(p => p.id !== req.me.id).map(p => (i => p.caught_at
    ? { no: i + 1, collected: true, caught_at: p.caught_at, ...pub(p) }
    : { no: i + 1, collected: false, id: p.id, team: p.team, photo: p.photo })(p.i)));
});
app.get('/api/friend/:id', auth, (req, res) => {
  const id = Number(req.params.id);
  const p = db.prepare('SELECT * FROM participants WHERE id=?').get(id);
  if (!p) return res.status(404).json({ error: 'ไม่พบ' });
  const f = db.prepare('SELECT created_at FROM friendships WHERE collector_id=? AND friend_id=?').get(req.me.id, id);
  if (!f && id !== req.me.id && !req.me.is_admin) return res.status(403).json({ error: 'ยังไม่ได้สแกนเพื่อนคนนี้' });
  res.json({ ...pub(p), caught_at: f && f.created_at });
});
app.post('/api/collect', auth, (req, res) => {
  let t = String(req.body.token || '').trim();
  const m = t.match(/\/s\/([A-Za-z0-9]+)/); if (m) t = m[1];
  t = t.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const p = t && db.prepare('SELECT * FROM participants WHERE qr_token=?').get(t);
  if (!p) return res.status(404).json({ error: 'QR code ไม่ถูกต้อง' });
  if (p.id === req.me.id) return res.status(400).json({ error: 'นี่คือ QR ของคุณเอง 😄 ไปสแกนของเพื่อนนะ' });
  if (!p.is_player) return res.status(400).json({ error: 'QR นี้ไม่ใช่ของผู้เข้าร่วม' });
  const r = db.prepare('INSERT OR IGNORE INTO friendships (collector_id, friend_id) VALUES (?,?)').run(req.me.id, p.id);
  const collected = db.prepare('SELECT COUNT(*) c FROM friendships f JOIN participants p ON p.id=f.friend_id WHERE f.collector_id=? AND p.is_player=1').get(req.me.id).c;
  res.json({ ok: true, isNew: r.changes > 0, friend: pub(p), collected, total: countPlayers() - (req.me.is_player ? 1 : 0) });
});
app.get('/s/:token', (req, res) => res.redirect('/#/collect/' + encodeURIComponent(req.params.token)));

// ---- admin
app.get('/api/admin/participants', admin, (req, res) => {
  const total = countPlayers();
  const rows = db.prepare(`SELECT p.*,
      (SELECT COUNT(*) FROM friendships f JOIN participants q ON q.id=f.friend_id WHERE f.collector_id=p.id AND q.is_player=1) AS collected,
      (SELECT COUNT(*) FROM friendships f WHERE f.friend_id=p.id) AS collected_by
    FROM participants p ORDER BY p.is_player DESC, p.team, p.id`).all();
  res.json(rows.map(p => ({ ...p, total: total - (p.is_player ? 1 : 0) })));
});
app.post('/api/admin/participants', admin, (req, res) => {
  try {
    if (db.prepare('SELECT 1 FROM participants WHERE emp_id=?').get(String(req.body.emp_id || '').trim()))
      return res.status(409).json({ error: 'มีรหัสพนักงานนี้แล้ว' });
    res.json(upsertParticipant(req.body));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/admin/participants/:id', admin, (req, res) => {
  const p = db.prepare('SELECT * FROM participants WHERE id=?').get(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'ไม่พบ' });
  const b = { ...req.body };
  if (b.emp_id && b.emp_id.trim().toLowerCase() !== p.emp_id.toLowerCase()) {
    if (db.prepare('SELECT 1 FROM participants WHERE emp_id=? AND id<>?').get(b.emp_id.trim(), p.id)) return res.status(409).json({ error: 'รหัสพนักงานซ้ำ' });
    db.prepare('UPDATE participants SET emp_id=? WHERE id=?').run(b.emp_id.trim(), p.id);
  }
  b.emp_id = (b.emp_id || p.emp_id).trim();
  if (p.id === req.me.id) b.is_admin = 1; // ห้ามถอดสิทธิ์ตัวเอง
  upsertParticipant(b);
  res.json({ ok: true });
});
app.delete('/api/admin/participants/:id', admin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.me.id) return res.status(400).json({ error: 'ลบบัญชีตัวเองไม่ได้' });
  db.prepare('DELETE FROM participants WHERE id=?').run(id);
  res.json({ ok: true });
});
app.post('/api/admin/participants/:id/photo', admin, upload.single('photo'), (req, res) => {
  const p = db.prepare('SELECT * FROM participants WHERE id=?').get(Number(req.params.id));
  if (!p || !req.file) return res.status(400).json({ error: 'ไม่สำเร็จ' });
  setPhoto(p, req.file.filename);
  res.json({ ok: true });
});
app.post('/api/admin/participants/:id/reset-qr', admin, (req, res) => {
  db.prepare('UPDATE participants SET qr_token=? WHERE id=?').run(newToken(), Number(req.params.id));
  res.json({ ok: true });
});
app.get('/api/admin/participants/:id/dex', admin, (req, res) => {
  res.json(db.prepare(`SELECT p.id, p.name, p.nickname, p.team, f.created_at, f.id AS fid FROM friendships f
    JOIN participants p ON p.id=f.friend_id WHERE f.collector_id=? ORDER BY f.created_at DESC`).all(Number(req.params.id)));
});
app.delete('/api/admin/friendships/:id', admin, (req, res) => {
  db.prepare('DELETE FROM friendships WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
});

function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
const HEADER_MAP = {
  emp_id: ['emp_id', 'empid', 'employee_id', 'id', 'รหัส', 'รหัสพนักงาน', 'username', 'user'],
  name: ['name', 'fullname', 'full_name', 'ชื่อ', 'ชื่อ-สกุล', 'ชื่อ-นามสกุล', 'ชื่อนามสกุล'],
  nickname: ['nickname', 'nick', 'ชื่อเล่น'],
  dept: ['dept', 'department', 'แผนก', 'ฝ่าย', 'หน่วยงาน'],
  team: ['team', 'group', 'ทีม', 'กลุ่ม'],
  bio: ['bio', 'about', 'แนะนำตัว'],
  hobby: ['hobby', 'งานอดิเรก'],
  contact: ['contact', 'line', 'ig', 'ช่องทางติดต่อ'],
  is_admin: ['is_admin', 'admin', 'แอดมิน'],
  is_player: ['is_player', 'player', 'ผู้เล่น'],
};
app.post('/api/admin/import', admin, (req, res) => {
  const rows = parseCSV(typeof req.body === 'string' ? req.body : String(req.body.csv || ''));
  if (rows.length < 2) return res.status(400).json({ error: 'ไม่พบข้อมูล (แถวแรกต้องเป็นหัวคอลัมน์)' });
  const head = rows[0].map(h => h.trim().toLowerCase());
  const col = {};
  for (const [k, names] of Object.entries(HEADER_MAP)) { const i = head.findIndex(h => names.includes(h)); if (i >= 0) col[k] = i; }
  if (col.emp_id === undefined || col.name === undefined) return res.status(400).json({ error: 'ต้องมีคอลัมน์ emp_id และ name' });
  let created = 0, updated = 0; const errors = [];
  db.transaction(() => {
    rows.slice(1).forEach((r, n) => {
      const p = {}; for (const [k, i] of Object.entries(col)) if (r[i] !== undefined && r[i].trim() !== '') p[k] = r[i];
      try { const x = upsertParticipant(p); x.created ? created++ : updated++; } catch (e) { errors.push(`แถว ${n + 2}: ${e.message}`); }
    });
  })();
  res.json({ created, updated, errors });
});

app.get('/api/admin/stats', admin, (req, res) => {
  const players = db.prepare('SELECT COUNT(*) c FROM participants WHERE is_player=1').get().c;
  const pairs = db.prepare(`SELECT COUNT(*) c FROM friendships f JOIN participants a ON a.id=f.collector_id JOIN participants b ON b.id=f.friend_id WHERE a.is_player=1 AND b.is_player=1`).get().c;
  const loggedIn = db.prepare('SELECT COUNT(*) c FROM participants WHERE is_player=1 AND last_login IS NOT NULL').get().c;
  const per = db.prepare(`SELECT p.id, p.name, p.nickname, p.team, p.photo, p.last_login,
      (SELECT COUNT(*) FROM friendships f JOIN participants q ON q.id=f.friend_id WHERE f.collector_id=p.id AND q.is_player=1) AS collected,
      (SELECT COUNT(*) FROM friendships f WHERE f.friend_id=p.id) AS collected_by
    FROM participants p WHERE p.is_player=1`).all();
  const max = Math.max(players - 1, 1);
  const complete = per.filter(p => p.collected >= players - 1 && players > 1).length;
  const teams = {};
  for (const p of per) {
    const t = p.team || '(ไม่ระบุทีม)';
    teams[t] ||= { team: t, members: 0, sum: 0 };
    teams[t].members++; teams[t].sum += p.collected;
  }
  const teamList = Object.values(teams).map(t => ({ ...t, avgPct: Math.round((t.sum / t.members / max) * 1000) / 10 })).sort((a, b) => b.avgPct - a.avgPct);
  const recent = db.prepare(`SELECT f.created_at, a.name a_name, a.nickname a_nick, b.name b_name, b.nickname b_nick
    FROM friendships f JOIN participants a ON a.id=f.collector_id JOIN participants b ON b.id=f.friend_id
    ORDER BY f.id DESC LIMIT 25`).all();
  const timeline = db.prepare(`SELECT substr(created_at,1,13) h, COUNT(*) c FROM friendships GROUP BY h ORDER BY h DESC LIMIT 48`).all().reverse();
  const crossTeam = db.prepare(`SELECT COUNT(*) c FROM friendships f JOIN participants a ON a.id=f.collector_id JOIN participants b ON b.id=f.friend_id
    WHERE a.is_player=1 AND b.is_player=1 AND a.team<>'' AND b.team<>'' AND a.team<>b.team`).get().c;
  res.json({
    players, pairs, loggedIn, complete, crossTeam,
    avgPct: players > 1 ? Math.round((pairs / players / max) * 1000) / 10 : 0,
    leaderboard: [...per].sort((a, b) => b.collected - a.collected || a.name.localeCompare(b.name)).map(p => ({ ...p, pct: Math.round(p.collected / max * 1000) / 10 })),
    popular: [...per].sort((a, b) => b.collected_by - a.collected_by).slice(0, 10),
    lonely: per.filter(p => p.collected_by === 0 || p.collected === 0).map(p => ({ ...p })),
    neverLoggedIn: per.filter(p => !p.last_login).map(p => ({ id: p.id, name: p.name, nickname: p.nickname, team: p.team })),
    teams: teamList, recent, timeline,
  });
});

app.get('/api/admin/export.csv', admin, (req, res) => {
  const total = countPlayers();
  const rows = db.prepare(`SELECT p.emp_id, p.name, p.nickname, p.dept, p.team, p.last_login,
      (SELECT COUNT(*) FROM friendships f JOIN participants q ON q.id=f.friend_id WHERE f.collector_id=p.id AND q.is_player=1) AS collected,
      (SELECT COUNT(*) FROM friendships f WHERE f.friend_id=p.id) AS collected_by
    FROM participants p WHERE p.is_player=1 ORDER BY collected DESC`).all();
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['emp_id', 'name', 'nickname', 'dept', 'team', 'collected', 'total', 'percent', 'collected_by', 'last_login'].join(',')];
  for (const r of rows) lines.push([r.emp_id, r.name, r.nickname, r.dept, r.team, r.collected, total - 1, total > 1 ? (r.collected / (total - 1) * 100).toFixed(1) : 0, r.collected_by, r.last_login].map(esc).join(','));
  res.type('text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="friendship-dex-report.csv"').send('﻿' + lines.join('\r\n'));
});
app.get('/api/admin/export-pairs.csv', admin, (req, res) => {
  const rows = db.prepare(`SELECT f.created_at, a.emp_id a_id, a.name a_name, b.emp_id b_id, b.name b_name FROM friendships f
    JOIN participants a ON a.id=f.collector_id JOIN participants b ON b.id=f.friend_id ORDER BY f.id`).all();
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['scanned_at,collector_emp_id,collector_name,friend_emp_id,friend_name', ...rows.map(r => [r.created_at, r.a_id, r.a_name, r.b_id, r.b_name].map(esc).join(','))];
  res.type('text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="friendship-scans.csv"').send('﻿' + lines.join('\r\n'));
});

// printable QR badges
app.get('/admin/badges', admin, async (req, res) => {
  const rows = db.prepare('SELECT * FROM participants WHERE is_player=1 ORDER BY team, id').all();
  const base = baseUrl(req);
  const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cards = await Promise.all(rows.map(async p => {
    const svg = await QRCode.toString(`${base}/s/${p.qr_token}`, { type: 'svg', margin: 0, color: { dark: '#0b2545' } });
    return `<div class="b"><div class="q">${svg}</div><div class="n">${esc(p.nickname || p.name)}</div><div class="f">${esc(p.name)}</div><div class="t">${esc(p.team)}</div><div class="c">${p.qr_token}</div></div>`;
  }));
  res.send(`<!doctype html><meta charset="utf-8"><title>QR Badges</title>
<style>body{font-family:'Sarabun','Noto Sans Thai',sans-serif;margin:16px}.g{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.b{border:1.5px dashed #94a3b8;border-radius:10px;padding:12px;text-align:center;break-inside:avoid}.q svg{width:120px;height:120px}
.n{font-size:20px;font-weight:700;margin-top:6px}.f{font-size:12px;color:#475569}.t{font-size:12px;color:#0284c7}.c{font-family:monospace;font-size:11px;color:#64748b;letter-spacing:2px}
@media print{button{display:none}}</style><button onclick="print()">🖨️ พิมพ์</button><div class="g">${cards.join('')}</div>`);
});

// ---- static
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));
app.get('/vendor/html5-qrcode.min.js', (req, res) => res.sendFile(require.resolve('html5-qrcode/html5-qrcode.min.js')));
app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log(`Friendship Dex → http://localhost:${PORT}`);
  if (SSO.mock) console.log('⚠️  SSO_MOCK=true : ทุกบัญชีใช้รหัสผ่าน', process.env.SSO_MOCK_PASSWORD || '1234');
  if (!ADMIN_IDS.length) console.log('⚠️  ยังไม่ได้ตั้ง ADMIN_IDS ใน .env');
});
