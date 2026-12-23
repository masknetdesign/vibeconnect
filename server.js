// VibeConnect MVP — backend zero-dependências (Node >=22, node:sqlite)
// Decisão documentada em ARCHITECTURE.md: roda local/staging sem custo nem credenciais;
// produção deve migrar para Postgres/Supabase + TURN + e-mail transacional (BLOCKED sem credenciais).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DATABASE_PATH || path.join(root, 'data', 'vibeconnect.db');
const TERMS_VERSION = '2026-12-23-v1';
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
export const db = new DatabaseSync(DB_PATH);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,pass TEXT NOT NULL,salt TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'user',status TEXT NOT NULL DEFAULT 'active',adult_at TEXT,terms_version TEXT,terms_at TEXT,
 created_at TEXT NOT NULL,last_seen_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS profiles(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,display_name TEXT NOT NULL,
 bio TEXT DEFAULT '',city TEXT DEFAULT '',state TEXT DEFAULT '',language TEXT DEFAULT 'pt-BR',interests TEXT DEFAULT '[]',
 availability TEXT DEFAULT 'available',visible INTEGER DEFAULT 1,discovery_opt_in INTEGER DEFAULT 1,avatar_data TEXT,updated_at TEXT);
CREATE TABLE IF NOT EXISTS likes(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS favorites(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS blocks(from_id TEXT,to_id TEXT,created_at TEXT,PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,reporter_id TEXT,reported_id TEXT,reason TEXT,details TEXT,status TEXT DEFAULT 'open',created_at TEXT,reviewed_by TEXT,reviewed_at TEXT);
CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,user_low TEXT,user_high TEXT,created_at TEXT,last_message_at TEXT,UNIQUE(user_low,user_high));
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,conversation_id TEXT,sender_id TEXT,body TEXT,nonce TEXT,created_at TEXT,read_at TEXT,UNIQUE(sender_id,nonce));
CREATE TABLE IF NOT EXISTS typing(conversation_id TEXT,user_id TEXT,expires_at TEXT,PRIMARY KEY(conversation_id,user_id));
CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT,type TEXT,title TEXT,body TEXT,data TEXT,read_at TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,caller_id TEXT,callee_id TEXT,kind TEXT,status TEXT,generation INTEGER DEFAULT 1,
 created_at TEXT,answered_at TEXT,ended_at TEXT,end_reason TEXT,expires_at TEXT);
CREATE TABLE IF NOT EXISTS call_signals(id INTEGER PRIMARY KEY AUTOINCREMENT,call_id TEXT,sender_id TEXT,type TEXT,payload TEXT,
 generation INTEGER,client_id TEXT,created_at TEXT,UNIQUE(sender_id,client_id));
CREATE TABLE IF NOT EXISTS password_resets(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at TEXT,used_at TEXT);
CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY,code_hash TEXT UNIQUE NOT NULL,label TEXT,created_by TEXT,
 max_uses INTEGER DEFAULT 1,uses INTEGER DEFAULT 0,expires_at TEXT,revoked_at TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,actor_id TEXT,action TEXT,target_id TEXT,details TEXT,created_at TEXT);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id,created_at);
CREATE INDEX IF NOT EXISTS idx_sig_call ON call_signals(call_id,id);
CREATE INDEX IF NOT EXISTS idx_notif ON notifications(user_id,created_at);
`);
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hashPass = (p, salt) => crypto.scryptSync(p, salt, 64).toString('hex');
const sse = new Map(); // userId -> Set<res>
function emit(userId, event, data) {
  for (const res of sse.get(userId) || []) { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch {} }
}
function notify(userId, type, title, body, data = {}) {
  const n = { id: id(), user_id: userId, type, title, body, data: JSON.stringify(data), created_at: now() };
  db.prepare('INSERT INTO notifications VALUES(?,?,?,?,?,?,NULL,?)').run(n.id, userId, type, title, body, n.data, n.created_at);
  emit(userId, 'notification', { ...n, data });
}
const rate = new Map();
function rateLimited(key, max = 120, windowMs = 60000) {
  const t = Date.now(), arr = (rate.get(key) || []).filter(x => t - x < windowMs);
  arr.push(t); rate.set(key, arr); return arr.length > max;
}
function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}
const err = (res, code, message) => send(res, code, { error: message });
async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 900_000) throw new Error('payload_too_large'); chunks.push(c); }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=').map(decodeURIComponent)).filter(a => a[0]));
}
function currentUser(req) {
  const token = cookies(req).vc_session; if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).get(sha(token), now());
  return row || null;
}
function requireUser(req, res) {
  const u = currentUser(req);
  if (!u) { err(res, 401, 'Faça login para continuar.'); return null; }
  if (u.status !== 'active') { err(res, 403, 'Conta suspensa. Fale com o suporte.'); return null; }
  if (!u.adult_at || u.terms_version !== TERMS_VERSION) { err(res, 403, 'Confirme maioridade e aceite os termos atuais.'); return null; }
  db.prepare('UPDATE users SET last_seen_at=? WHERE id=?').run(now(), u.id);
  return u;
}
function publicProfile(row, viewerId) {
  if (!row) return null;
  const liked = viewerId ? !!db.prepare('SELECT 1 FROM likes WHERE from_id=? AND to_id=?').get(viewerId, row.user_id) : false;
  const likesMe = viewerId ? !!db.prepare('SELECT 1 FROM likes WHERE from_id=? AND to_id=?').get(row.user_id, viewerId) : false;
  const fav = viewerId ? !!db.prepare('SELECT 1 FROM favorites WHERE from_id=? AND to_id=?').get(viewerId, row.user_id) : false;
  const online = row.last_seen_at && (Date.now() - Date.parse(row.last_seen_at) < 120000);
  return { id: row.user_id, displayName: row.display_name, bio: row.bio, city: row.city, state: row.state,
    language: row.language, interests: JSON.parse(row.interests || '[]'), availability: row.availability,
    visible: !!row.visible, discoveryOptIn: !!row.discovery_opt_in, avatar: row.avatar_data || null,
    online: !!online, liked, likesMe, mutual: liked && likesMe, favorite: fav };
}
const profileOf = uid => db.prepare('SELECT p.*,u.last_seen_at FROM profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=?').get(uid);
const blockedEither = (a, b) => !!db.prepare('SELECT 1 FROM blocks WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)').get(a, b, b, a);
const mutual = (a, b) => !!db.prepare('SELECT 1 FROM likes WHERE from_id=? AND to_id=?').get(a, b) && !!db.prepare('SELECT 1 FROM likes WHERE from_id=? AND to_id=?').get(b, a);
function convFor(a, b, create = false) {
  const [lo, hi] = [a, b].sort();
  let c = db.prepare('SELECT * FROM conversations WHERE user_low=? AND user_high=?').get(lo, hi);
  if (!c && create) { c = { id: id(), user_low: lo, user_high: hi, created_at: now(), last_message_at: null };
    db.prepare('INSERT INTO conversations VALUES(?,?,?,?,NULL)').run(c.id, lo, hi, c.created_at); }
  return c;
}
function expireCalls() {
  const stale = db.prepare("SELECT * FROM calls WHERE status='ringing' AND expires_at<?").all(now());
  for (const c of stale) { db.prepare("UPDATE calls SET status='missed',ended_at=?,end_reason='expired' WHERE id=?").run(now(), c.id);
    emit(c.caller_id, 'call', { id: c.id, status: 'missed' }); emit(c.callee_id, 'call', { id: c.id, status: 'missed' }); }
}
setInterval(expireCalls, 5000).unref?.();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serveStatic(req, res, pathname) {
  let file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^[\w./-]+$/.test(file) || file.includes('..')) return err(res, 404, 'Não encontrado');
  const full = path.join(root, 'public', file);
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    // SPA fallback apenas para rotas de tela (sem extensão)
    if (!path.extname(file)) file = 'index.html'; else return err(res, 404, 'Não encontrado');
  }
  const target = path.join(root, 'public', file);
  res.writeHead(200, { 'content-type': MIME[path.extname(target)] || 'application/octet-stream',
    'cache-control': file === 'sw.js' ? 'no-store' : 'public, max-age=300',
    'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  fs.createReadStream(target).pipe(res);
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost'); const p = url.pathname; const m = req.method;
  try {
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);
    if (rateLimited(req.socket.remoteAddress + p.split('/')[2], p.includes('/auth/') ? 30 : 240)) return err(res, 429, 'Muitas tentativas. Aguarde um minuto.');
    // CSRF: mutações exigem header próprio (cookie SameSite=Lax + header = defesa em profundidade)
    if (m !== 'GET' && req.headers['x-vibeconnect'] !== '1') return err(res, 403, 'Requisição inválida.');
    const body = m === 'GET' ? {} : await readBody(req).catch(() => { throw Object.assign(new Error('JSON inválido ou grande demais'), { code: 400 }); });

    if (p === '/api/health' && m === 'GET') return send(res, 200, { ok: true, app: 'VibeConnect', version: '0.1.0', time: now(),
      turnConfigured: !!(process.env.TURN_URLS), emailConfigured: false, inviteOnly: process.env.INVITE_ONLY === '1', termsVersion: TERMS_VERSION });
    if (p === '/api/config' && m === 'GET') {
      const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
      // TURN só para usuário logado, com credencial temporária (TURN REST API):
      // username = expiração unix, credential = HMAC-SHA1(TURN_SECRET, username).
      // O segredo nunca vai ao cliente. Sem TURN_SECRET, cai p/ usuário/senha fixos (só beta).
      if (process.env.TURN_URLS && currentUser(req)) {
        if (process.env.TURN_SECRET) {
          const username = String(Math.floor(Date.now() / 1000) + 3600);
          const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
          iceServers.push({ urls: process.env.TURN_URLS.split(','), username, credential });
        } else if (process.env.TURN_USERNAME) {
          iceServers.push({ urls: process.env.TURN_URLS.split(','), username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL || '' });
        }
      }
      return send(res, 200, { termsVersion: TERMS_VERSION, iceServers, turnConfigured: !!process.env.TURN_URLS, inviteOnly: process.env.INVITE_ONLY === '1' });
    }
    // ---------- AUTH ----------
    if (p === '/api/auth/register' && m === 'POST') {
      const email = String(body.email || '').trim().toLowerCase(), pass = String(body.password || ''), name = String(body.displayName || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err(res, 400, 'E-mail inválido.');
      if (pass.length < 8) return err(res, 400, 'A senha precisa de pelo menos 8 caracteres.');
      if (name.length < 2 || name.length > 60) return err(res, 400, 'Informe um nome de exibição válido.');
      if (body.adult !== true) return err(res, 400, 'O VibeConnect é apenas para maiores de 18 anos.');
      if (body.terms !== true) return err(res, 400, 'Aceite os Termos e a Política de Privacidade.');
      if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return err(res, 409, 'Este e-mail já tem conta. Faça login.');
      let invite = null;
      const bootstrapAdmin = process.env.ADMIN_EMAIL && email === process.env.ADMIN_EMAIL.toLowerCase()
        && !db.prepare('SELECT 1 FROM users LIMIT 1').get();
      if (process.env.INVITE_ONLY === '1' && !bootstrapAdmin) {
        const code = String(body.inviteCode || '').trim().toUpperCase();
        invite = code && db.prepare('SELECT * FROM invites WHERE code_hash=? AND revoked_at IS NULL').get(sha(code));
        if (!invite || invite.uses >= invite.max_uses || (invite.expires_at && invite.expires_at < now()))
          return err(res, 403, 'O VibeConnect está em beta fechado: você precisa de um código de convite válido.');
      }
      const uid = id(), salt = crypto.randomBytes(16).toString('hex');
      const role = process.env.ADMIN_EMAIL && email === process.env.ADMIN_EMAIL.toLowerCase() ? 'admin' : 'user';
      db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(uid, email, hashPass(pass, salt), salt, role, 'active', now(), TERMS_VERSION, now(), now(), now());
      const interests = Array.isArray(body.interests) ? body.interests.map(String).slice(0, 12) : [];
      db.prepare('INSERT INTO profiles(user_id,display_name,bio,city,state,language,interests,availability,visible,discovery_opt_in,avatar_data,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?)')
        .run(uid, name, '', String(body.city || '').slice(0, 60), String(body.state || '').slice(0, 30), 'pt-BR', JSON.stringify(interests), 'available', 1, body.discoveryOptIn === false ? 0 : 1, now());
      if (invite) db.prepare('UPDATE invites SET uses=uses+1 WHERE id=?').run(invite.id);
      return startSession(res, uid, 201);
    }
    if (p === '/api/auth/login' && m === 'POST') {
      const email = String(body.email || '').trim().toLowerCase();
      const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      const ok = u && crypto.timingSafeEqual(Buffer.from(hashPass(String(body.password || ''), u.salt)), Buffer.from(u.pass));
      if (!ok) return err(res, 401, 'E-mail ou senha incorretos.');
      if (u.status !== 'active') return err(res, 403, 'Conta suspensa. Fale com o suporte.');
      return startSession(res, u.id, 200);
    }
    if (p === '/api/auth/logout' && m === 'POST') {
      const t = cookies(req).vc_session; if (t) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
      return send(res, 200, { ok: true }, { 'set-cookie': 'vc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }
    if (p === '/api/auth/forgot' && m === 'POST') {
      const u = db.prepare('SELECT * FROM users WHERE email=?').get(String(body.email || '').trim().toLowerCase());
      let devToken;
      if (u) { devToken = crypto.randomBytes(24).toString('hex');
        db.prepare('INSERT INTO password_resets VALUES(?,?,?,NULL)').run(sha(devToken), u.id, new Date(Date.now() + 3600e3).toISOString()); }
      // Sem provedor de e-mail configurado não fingimos envio: em dev o token volta p/ teste local.
      return send(res, 200, { ok: true, message: 'Se o e-mail existir, você receberá instruções de recuperação.',
        ...(process.env.NODE_ENV !== 'production' && devToken ? { devToken, devNote: 'Somente desenvolvimento: configure e-mail transacional para produção.' } : {}) });
    }
    if (p === '/api/auth/reset' && m === 'POST') {
      const r = db.prepare('SELECT * FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at>?').get(sha(String(body.token || '')), now());
      if (!r) return err(res, 400, 'Link inválido ou expirado.');
      if (String(body.password || '').length < 8) return err(res, 400, 'A senha precisa de pelo menos 8 caracteres.');
      const salt = crypto.randomBytes(16).toString('hex');
      db.prepare('UPDATE users SET pass=?,salt=? WHERE id=?').run(hashPass(body.password, salt), salt, r.user_id);
      db.prepare('UPDATE password_resets SET used_at=? WHERE token_hash=?').run(now(), sha(String(body.token)));
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(r.user_id);
      return send(res, 200, { ok: true });
    }
    // rotas autenticadas abaixo
    const me = requireUser(req, res); if (!me) return;
    if (p === '/api/me' && m === 'GET') return send(res, 200, { id: me.id, email: me.email, role: me.role, profile: publicProfile(profileOf(me.id), me.id) });
    if (p === '/api/me' && m === 'PUT') {
      const cur = profileOf(me.id);
      const interests = Array.isArray(body.interests) ? body.interests.map(s => String(s).slice(0, 30)).slice(0, 12) : JSON.parse(cur.interests);
      let avatar = cur.avatar_data;
      if (body.avatar !== undefined) {
        if (body.avatar === null || body.avatar === '') avatar = null;
        else if (typeof body.avatar === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(body.avatar) && body.avatar.length < 700000) avatar = body.avatar;
        else return err(res, 400, 'Foto inválida: use PNG/JPG/WebP de até ~500 KB.');
      }
      db.prepare(`UPDATE profiles SET display_name=?,bio=?,city=?,state=?,language=?,interests=?,availability=?,visible=?,discovery_opt_in=?,avatar_data=?,updated_at=? WHERE user_id=?`)
        .run(String(body.displayName || cur.display_name).slice(0, 60), String(body.bio ?? cur.bio).slice(0, 500),
          String(body.city ?? cur.city).slice(0, 60), String(body.state ?? cur.state).slice(0, 30),
          String(body.language || cur.language).slice(0, 20), JSON.stringify(interests),
          ['available', 'busy', 'away'].includes(body.availability) ? body.availability : cur.availability,
          body.visible === undefined ? cur.visible : (body.visible ? 1 : 0),
          body.discoveryOptIn === undefined ? cur.discovery_opt_in : (body.discoveryOptIn ? 1 : 0), avatar, now(), me.id);
      return send(res, 200, { profile: publicProfile(profileOf(me.id), me.id) });
    }
    if (p === '/api/me/password' && m === 'POST') {
      if (hashPass(String(body.current || ''), me.salt) !== me.pass) return err(res, 401, 'Senha atual incorreta.');
      if (String(body.next || '').length < 8) return err(res, 400, 'A nova senha precisa de pelo menos 8 caracteres.');
      const salt = crypto.randomBytes(16).toString('hex');
      db.prepare('UPDATE users SET pass=?,salt=? WHERE id=?').run(hashPass(body.next, salt), salt, me.id);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/me' && m === 'DELETE') {
      if (hashPass(String(body.password || ''), me.salt) !== me.pass) return err(res, 401, 'Confirme sua senha para excluir a conta.');
      db.exec('BEGIN'); try {
        for (const t of ['likes', 'favorites', 'blocks']) db.prepare(`DELETE FROM ${t} WHERE from_id=? OR to_id=?`).run(me.id, me.id);
        db.prepare('DELETE FROM messages WHERE sender_id=?').run(me.id);
        db.prepare('DELETE FROM conversations WHERE user_low=? OR user_high=?').run(me.id, me.id);
        db.prepare('DELETE FROM notifications WHERE user_id=?').run(me.id);
        db.prepare('DELETE FROM users WHERE id=?').run(me.id); db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return send(res, 200, { ok: true }, { 'set-cookie': 'vc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }
    // ---------- DISCOVERY / SOCIAL ----------
    if (p === '/api/discovery' && m === 'GET') {
      const q = (url.searchParams.get('q') || '').toLowerCase(), interest = (url.searchParams.get('interest') || '').toLowerCase();
      const city = (url.searchParams.get('city') || '').toLowerCase(), avail = url.searchParams.get('availability') || '';
      const page = Math.max(1, Number(url.searchParams.get('page') || 1)), per = 20;
      let rows = db.prepare(`SELECT p.*,u.last_seen_at FROM profiles p JOIN users u ON u.id=p.user_id
        WHERE p.user_id<>? AND p.visible=1 AND p.discovery_opt_in=1 AND u.status='active' AND u.adult_at IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.from_id=? AND b.to_id=p.user_id) OR (b.from_id=p.user_id AND b.to_id=?))
        ORDER BY u.last_seen_at DESC`).all(me.id, me.id, me.id);
      const myInterests = JSON.parse(profileOf(me.id).interests || '[]').map(s => s.toLowerCase());
      rows = rows.filter(r => (!q || (r.display_name + ' ' + r.bio + ' ' + r.city).toLowerCase().includes(q))
        && (!interest || JSON.parse(r.interests).some(i => i.toLowerCase().includes(interest)))
        && (!city || r.city.toLowerCase().includes(city)) && (!avail || r.availability === avail));
      // recomendação transparente: interesses em comum primeiro
      rows.sort((a, b) => JSON.parse(b.interests).filter(i => myInterests.includes(i.toLowerCase())).length
        - JSON.parse(a.interests).filter(i => myInterests.includes(i.toLowerCase())).length);
      const total = rows.length;
      return send(res, 200, { page, total, people: rows.slice((page - 1) * per, page * per).map(r => publicProfile(r, me.id)) });
    }
    const social = p.match(/^\/api\/people\/([\w-]+)\/(like|favorite|block|report)$/);
    if (social && m === 'POST') {
      const [, target, action] = social;
      if (target === me.id) return err(res, 400, 'Você não pode fazer isso consigo mesmo.');
      if (!profileOf(target)) return err(res, 404, 'Pessoa não encontrada.');
      if (action === 'report') {
        const reason = String(body.reason || '').slice(0, 80); if (!reason) return err(res, 400, 'Informe o motivo da denúncia.');
        db.prepare('INSERT INTO reports(id,reporter_id,reported_id,reason,details,created_at) VALUES(?,?,?,?,?,?)')
          .run(id(), me.id, target, reason, String(body.details || '').slice(0, 1000), now());
        return send(res, 201, { ok: true, message: 'Denúncia registrada. Nossa moderação vai analisar.' });
      }
      if (action !== 'block' && blockedEither(me.id, target)) return err(res, 403, 'Interação indisponível (bloqueio ativo).');
      const table = { like: 'likes', favorite: 'favorites', block: 'blocks' }[action];
      if (body.active === false) { db.prepare(`DELETE FROM ${table} WHERE from_id=? AND to_id=?`).run(me.id, target); return send(res, 200, { ok: true, active: false }); }
      db.prepare(`INSERT OR IGNORE INTO ${table} VALUES(?,?,?)`).run(me.id, target, now());
      if (action === 'like') {
        if (mutual(me.id, target)) { convFor(me.id, target, true);
          notify(target, 'connection', 'Nova conexão 💜', `${profileOf(me.id).display_name} e você se curtiram. Já podem conversar!`, { userId: me.id });
          notify(me.id, 'connection', 'Nova conexão 💜', `Você e ${profileOf(target).display_name} se curtiram. Já podem conversar!`, { userId: target });
        } else notify(target, 'like', 'Alguém curtiu você', `${profileOf(me.id).display_name} curtiu seu perfil.`, { userId: me.id });
      }
      if (action === 'block') { // encerra chamada ativa entre os dois
        db.prepare("UPDATE calls SET status='ended',ended_at=?,end_reason='blocked' WHERE status IN('ringing','accepted','connecting','connected') AND ((caller_id=? AND callee_id=?) OR (caller_id=? AND callee_id=?))").run(now(), me.id, target, target, me.id);
      }
      return send(res, 200, { ok: true, active: true, mutual: action === 'like' ? mutual(me.id, target) : undefined });
    }
    if (p === '/api/connections' && m === 'GET') {
      const rows = db.prepare(`SELECT p.*,u.last_seen_at FROM profiles p JOIN users u ON u.id=p.user_id
        WHERE EXISTS(SELECT 1 FROM likes a WHERE a.from_id=? AND a.to_id=p.user_id)
        AND EXISTS(SELECT 1 FROM likes b WHERE b.from_id=p.user_id AND b.to_id=?)
        AND NOT EXISTS(SELECT 1 FROM blocks bl WHERE (bl.from_id=? AND bl.to_id=p.user_id) OR (bl.from_id=p.user_id AND bl.to_id=?))`).all(me.id, me.id, me.id, me.id);
      const favs = db.prepare('SELECT to_id FROM favorites WHERE from_id=?').all(me.id).map(r => publicProfile(profileOf(r.to_id), me.id)).filter(Boolean);
      const blocked = db.prepare('SELECT to_id FROM blocks WHERE from_id=?').all(me.id).map(r => publicProfile(profileOf(r.to_id), me.id)).filter(Boolean);
      return send(res, 200, { connections: rows.map(r => publicProfile(r, me.id)), favorites: favs, blocked });
    }
    // ---------- CHAT ----------
    if (p === '/api/conversations' && m === 'GET') {
      const rows = db.prepare('SELECT * FROM conversations WHERE user_low=? OR user_high=? ORDER BY COALESCE(last_message_at,created_at) DESC').all(me.id, me.id);
      return send(res, 200, { conversations: rows.map(c => {
        const other = c.user_low === me.id ? c.user_high : c.user_low;
        const last = db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1').get(c.id);
        const unread = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL').get(c.id, me.id).n;
        return { id: c.id, person: publicProfile(profileOf(other), me.id), lastMessage: last ? { body: last.body, at: last.created_at, mine: last.sender_id === me.id } : null, unread };
      }).filter(c => c.person && !blockedEither(me.id, c.person.id)) });
    }
    const chatMatch = p.match(/^\/api\/conversations\/([\w-]+)\/(messages|read|typing)$/);
    if (chatMatch) {
      const [, cid, action] = chatMatch;
      const c = db.prepare('SELECT * FROM conversations WHERE id=? AND (user_low=? OR user_high=?)').get(cid, me.id, me.id);
      if (!c) return err(res, 404, 'Conversa não encontrada.');
      const other = c.user_low === me.id ? c.user_high : c.user_low;
      if (action === 'messages' && m === 'GET') {
        const before = url.searchParams.get('before') || '9999';
        const rows = db.prepare('SELECT * FROM messages WHERE conversation_id=? AND created_at<? ORDER BY created_at DESC LIMIT 50').all(cid, before).reverse();
        return send(res, 200, { messages: rows.map(r => ({ id: r.id, mine: r.sender_id === me.id, body: r.body, at: r.created_at, readAt: r.read_at })) });
      }
      if (blockedEither(me.id, other)) return err(res, 403, 'Conversa indisponível (bloqueio ativo).');
      if (action === 'messages' && m === 'POST') {
        const text = String(body.body || '').trim(); const nonce = String(body.nonce || id()).slice(0, 80);
        if (!text || text.length > 2000) return err(res, 400, 'Mensagem vazia ou longa demais (máx. 2000 caracteres).');
        const existing = db.prepare('SELECT * FROM messages WHERE sender_id=? AND nonce=?').get(me.id, nonce);
        if (existing) return send(res, 200, { message: { id: existing.id, mine: true, body: existing.body, at: existing.created_at }, deduplicated: true });
        const msg = { id: id(), at: now() };
        db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,NULL)').run(msg.id, cid, me.id, text, nonce, msg.at);
        db.prepare('UPDATE conversations SET last_message_at=? WHERE id=?').run(msg.at, cid);
        emit(other, 'message', { conversationId: cid, message: { id: msg.id, mine: false, body: text, at: msg.at } });
        notify(other, 'message', profileOf(me.id).display_name, 'Você recebeu uma nova mensagem.', { conversationId: cid });
        return send(res, 201, { message: { id: msg.id, mine: true, body: text, at: msg.at } });
      }
      if (action === 'read' && m === 'POST') {
        db.prepare('UPDATE messages SET read_at=? WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL').run(now(), cid, me.id);
        emit(other, 'read', { conversationId: cid, at: now() }); return send(res, 200, { ok: true });
      }
      if (action === 'typing' && m === 'POST') {
        db.prepare('INSERT OR REPLACE INTO typing VALUES(?,?,?)').run(cid, me.id, new Date(Date.now() + 4000).toISOString());
        emit(other, 'typing', { conversationId: cid }); return send(res, 200, { ok: true });
      }
    }
    // ---------- CALLS / WebRTC signaling ----------
    if (p === '/api/calls' && m === 'POST') {
      expireCalls();
      const target = String(body.to || ''), kind = body.kind === 'video' ? 'video' : 'audio';
      if (!profileOf(target) || target === me.id) return err(res, 404, 'Pessoa não encontrada.');
      if (blockedEither(me.id, target)) return err(res, 403, 'Chamada indisponível (bloqueio ativo).');
      if (!mutual(me.id, target)) return err(res, 403, 'Vocês precisam se curtir mutuamente antes de chamar.');
      const busy = db.prepare("SELECT 1 FROM calls WHERE status IN('ringing','accepted','connecting','connected') AND (caller_id IN(?,?) OR callee_id IN(?,?))").get(me.id, target, me.id, target);
      if (busy) return err(res, 409, 'Um de vocês já está em chamada.');
      const call = { id: id(), caller_id: me.id, callee_id: target, kind, status: 'ringing', generation: 1, created_at: now(), expires_at: new Date(Date.now() + 45000).toISOString() };
      db.prepare('INSERT INTO calls(id,caller_id,callee_id,kind,status,generation,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(call.id, me.id, target, kind, 'ringing', 1, call.created_at, call.expires_at);
      emit(target, 'incoming-call', { call: pubCall(call, me.id), from: publicProfile(profileOf(me.id), target) });
      notify(target, 'call', 'Chamada recebida', `${profileOf(me.id).display_name} está te chamando (${kind === 'video' ? 'vídeo' : 'voz'}).`, { callId: call.id });
      return send(res, 201, { call: pubCall(call, me.id) });
    }
    if (p === '/api/calls/history' && m === 'GET') {
      expireCalls();
      const rows = db.prepare('SELECT * FROM calls WHERE caller_id=? OR callee_id=? ORDER BY created_at DESC LIMIT 50').all(me.id, me.id);
      return send(res, 200, { calls: rows.map(c => ({ ...pubCall(c, me.id), person: publicProfile(profileOf(c.caller_id === me.id ? c.callee_id : c.caller_id), me.id),
        durationSec: c.answered_at && c.ended_at ? Math.max(0, Math.round((Date.parse(c.ended_at) - Date.parse(c.answered_at)) / 1000)) : 0 })) });
    }
    if (p === '/api/calls/pending' && m === 'GET') {
      expireCalls();
      const c = db.prepare("SELECT * FROM calls WHERE callee_id=? AND status='ringing' ORDER BY created_at DESC LIMIT 1").get(me.id);
      return send(res, 200, { call: c ? { ...pubCall(c, me.id), from: publicProfile(profileOf(c.caller_id), me.id) } : null });
    }
    const callMatch = p.match(/^\/api\/calls\/([\w-]+)\/(accept|reject|cancel|end|signals)$/);
    if (callMatch) {
      const [, cid, action] = callMatch;
      const c = db.prepare('SELECT * FROM calls WHERE id=? AND (caller_id=? OR callee_id=?)').get(cid, me.id, me.id);
      if (!c) return err(res, 404, 'Chamada não encontrada.');
      const other = c.caller_id === me.id ? c.callee_id : c.caller_id;
      if (action === 'signals' && m === 'GET') {
        const after = Number(url.searchParams.get('after') || 0);
        const rows = db.prepare('SELECT * FROM call_signals WHERE call_id=? AND sender_id<>? AND id>? ORDER BY id LIMIT 100').all(cid, me.id, after);
        return send(res, 200, { call: pubCall(c, me.id), signals: rows.map(r => ({ seq: r.id, type: r.type, payload: JSON.parse(r.payload), generation: r.generation, at: r.created_at })) });
      }
      if (action === 'signals' && m === 'POST') {
        if (['ended', 'rejected', 'missed', 'cancelled'].includes(c.status)) return err(res, 409, 'Chamada já encerrada.');
        if (blockedEither(me.id, other)) return err(res, 403, 'Chamada indisponível (bloqueio ativo).');
        const type = String(body.type || '');
        if (!['offer', 'answer', 'ice', 'restart', 'bye'].includes(type)) return err(res, 400, 'Tipo de sinal inválido.');
        const gen = Number(body.generation || c.generation);
        if (gen < c.generation) return err(res, 409, 'Sinal obsoleto (geração antiga).');
        const payload = JSON.stringify(body.payload ?? null);
        if (payload.length > 60000) return err(res, 413, 'Sinal grande demais.');
        const clientId = String(body.clientId || id()).slice(0, 80);
        const dup = db.prepare('SELECT id FROM call_signals WHERE sender_id=? AND client_id=?').get(me.id, clientId);
        if (dup) return send(res, 200, { ok: true, seq: dup.id, deduplicated: true });
        if (gen > c.generation) db.prepare('UPDATE calls SET generation=? WHERE id=?').run(gen, cid);
        const info = db.prepare('INSERT INTO call_signals(call_id,sender_id,type,payload,generation,client_id,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(cid, me.id, type, payload, gen, clientId, now());
        emit(other, 'signal', { callId: cid, seq: Number(info.lastInsertRowid), type, payload: body.payload ?? null, generation: gen });
        return send(res, 201, { ok: true, seq: Number(info.lastInsertRowid) });
      }
      if (m !== 'POST') return err(res, 405, 'Método não permitido');
      // transições idempotentes
      const transitions = { accept: { from: ['ringing'], to: 'accepted', who: 'callee' }, reject: { from: ['ringing'], to: 'rejected', who: 'callee' },
        cancel: { from: ['ringing'], to: 'cancelled', who: 'caller' }, end: { from: ['ringing', 'accepted', 'connecting', 'connected'], to: 'ended', who: 'any' } };
      const t = transitions[action];
      if (t.who === 'callee' && c.callee_id !== me.id) return err(res, 403, 'Só quem recebe pode fazer isso.');
      if (t.who === 'caller' && c.caller_id !== me.id) return err(res, 403, 'Só quem chamou pode cancelar.');
      if (c.status === t.to) return send(res, 200, { call: pubCall(c, me.id), deduplicated: true });
      if (!t.from.includes(c.status)) return err(res, 409, `Chamada está "${c.status}" e não pode ir para "${t.to}".`);
      db.prepare('UPDATE calls SET status=?,answered_at=CASE WHEN ?=\'accepted\' THEN ? ELSE answered_at END,ended_at=CASE WHEN ? IN(\'rejected\',\'cancelled\',\'ended\') THEN ? ELSE ended_at END,end_reason=? WHERE id=?')
        .run(t.to, t.to, now(), t.to, now(), action, cid);
      const updated = db.prepare('SELECT * FROM calls WHERE id=?').get(cid);
      emit(other, 'call', { id: cid, status: t.to }); emit(me.id, 'call', { id: cid, status: t.to });
      return send(res, 200, { call: pubCall(updated, me.id) });
    }
    if (p === '/api/calls/connected' && m === 'POST') { // cliente confirma mídia (não só ICE)
      const c = db.prepare('SELECT * FROM calls WHERE id=? AND (caller_id=? OR callee_id=?)').get(String(body.callId || ''), me.id, me.id);
      if (!c) return err(res, 404, 'Chamada não encontrada.');
      if (['accepted', 'connecting'].includes(c.status)) db.prepare("UPDATE calls SET status='connected' WHERE id=?").run(c.id);
      return send(res, 200, { ok: true });
    }
    // ---------- NOTIFICATIONS / SSE ----------
    if (p === '/api/notifications' && m === 'GET') {
      const rows = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50').all(me.id);
      const unread = db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(me.id).n;
      return send(res, 200, { unread, notifications: rows.map(r => ({ id: r.id, type: r.type, title: r.title, body: r.body, data: JSON.parse(r.data || '{}'), read: !!r.read_at, at: r.created_at })) });
    }
    if (p === '/api/notifications/read' && m === 'POST') { db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(now(), me.id); return send(res, 200, { ok: true }); }
    if (p === '/api/events' && m === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: ready\ndata: {}\n\n`);
      if (!sse.has(me.id)) sse.set(me.id, new Set());
      sse.get(me.id).add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); db.prepare('UPDATE users SET last_seen_at=? WHERE id=?').run(now(), me.id); } catch {} }, 25000);
      req.on('close', () => { clearInterval(ping); sse.get(me.id)?.delete(res); });
      return;
    }
    // ---------- ADMIN ----------
    if (p.startsWith('/api/admin/')) {
      if (!['admin', 'moderator'].includes(me.role)) return err(res, 403, 'Acesso administrativo negado.');
      if (p === '/api/admin/overview' && m === 'GET') {
        const n = q => db.prepare(q).get().n;
        return send(res, 200, { users: n('SELECT COUNT(*) n FROM users'), activeUsers: n("SELECT COUNT(*) n FROM users WHERE status='active'"),
          messages: n('SELECT COUNT(*) n FROM messages'), calls: n('SELECT COUNT(*) n FROM calls'),
          openReports: n("SELECT COUNT(*) n FROM reports WHERE status='open'") });
      }
      if (p === '/api/admin/reports' && m === 'GET') {
        const rows = db.prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT 100').all();
        return send(res, 200, { reports: rows.map(r => ({ ...r, reporter: profileOf(r.reporter_id)?.display_name, reported: profileOf(r.reported_id)?.display_name })) });
      }
      const adm = p.match(/^\/api\/admin\/(reports|users)\/([\w-]+)\/(resolve|suspend|activate)$/);
      if (adm && m === 'POST') {
        const [, kind, target, action] = adm;
        if (kind === 'reports' && action === 'resolve') db.prepare("UPDATE reports SET status='resolved',reviewed_by=?,reviewed_at=? WHERE id=?").run(me.id, now(), target);
        if (kind === 'users' && me.role !== 'admin') return err(res, 403, 'Só admin pode suspender contas.');
        if (kind === 'users' && action === 'suspend') db.prepare("UPDATE users SET status='suspended' WHERE id=? AND role<>'admin'").run(target);
        if (kind === 'users' && action === 'activate') db.prepare("UPDATE users SET status='active' WHERE id=?").run(target);
        db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)').run(id(), me.id, `${kind}.${action}`, target, String(body.note || '').slice(0, 500), now());
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/invites' && m === 'GET') {
        const rows = db.prepare('SELECT id,label,max_uses,uses,expires_at,revoked_at,created_at FROM invites ORDER BY created_at DESC LIMIT 100').all();
        return send(res, 200, { invites: rows, inviteOnly: process.env.INVITE_ONLY === '1' });
      }
      if (p === '/api/admin/invites' && m === 'POST') {
        if (me.role !== 'admin') return err(res, 403, 'Só admin gera convites.');
        const code = 'VIBE-' + crypto.randomBytes(4).toString('hex').toUpperCase();
        const days = Math.min(90, Math.max(1, Number(body.expiresDays || 14)));
        const inv = { id: id(), label: String(body.label || '').slice(0, 80),
          maxUses: Math.min(50, Math.max(1, Number(body.maxUses || 1))),
          expiresAt: new Date(Date.now() + days * 86400e3).toISOString() };
        db.prepare('INSERT INTO invites VALUES(?,?,?,?,?,0,?,NULL,?)').run(inv.id, sha(code), inv.label, me.id, inv.maxUses, inv.expiresAt, now());
        db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)').run(id(), me.id, 'invites.create', inv.id, inv.label, now());
        // código em claro só nesta resposta; no banco fica apenas o hash
        return send(res, 201, { invite: { ...inv, code } });
      }
      const invMatch = p.match(/^\/api\/admin\/invites\/([\w-]+)\/revoke$/);
      if (invMatch && m === 'POST') {
        if (me.role !== 'admin') return err(res, 403, 'Só admin revoga convites.');
        db.prepare('UPDATE invites SET revoked_at=? WHERE id=?').run(now(), invMatch[1]);
        db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)').run(id(), me.id, 'invites.revoke', invMatch[1], '', now());
        return send(res, 200, { ok: true });
      }
      const resetMatch = p.match(/^\/api\/admin\/users\/([\w-]+)\/reset-password$/);
      if (resetMatch && m === 'POST') {
        if (me.role !== 'admin') return err(res, 403, 'Só admin redefine senhas.');
        const temp = 'Vibe-' + crypto.randomBytes(6).toString('hex');
        const salt = crypto.randomBytes(16).toString('hex');
        const info = db.prepare('UPDATE users SET pass=?,salt=? WHERE id=?').run(hashPass(temp, salt), salt, resetMatch[1]);
        if (!info.changes) return err(res, 404, 'Usuário não encontrado.');
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(resetMatch[1]);
        db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)').run(id(), me.id, 'users.reset-password', resetMatch[1], '', now());
        return send(res, 200, { temporaryPassword: temp, note: 'Mostrada uma única vez. Envie por canal seguro e peça para trocar em Perfil.' });
      }
      if (p === '/api/admin/users' && m === 'GET') {
        const rows = db.prepare('SELECT u.id,u.email,u.role,u.status,u.created_at,p.display_name FROM users u LEFT JOIN profiles p ON p.user_id=u.id ORDER BY u.created_at DESC LIMIT 100').all();
        return send(res, 200, { users: rows });
      }
    }
    return err(res, 404, 'Rota não encontrada.');
  } catch (e) {
    console.error('[vibeconnect]', e.message);
    if (!res.headersSent) err(res, e.code || 500, e.code ? e.message : 'Erro interno. Tente de novo.');
  }
  function startSession(res2, uid, code) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(token), uid, new Date(Date.now() + 30 * 86400e3).toISOString());
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(uid);
    return send(res2, code, { id: uid, email: u.email, role: u.role, profile: publicProfile(profileOf(uid), uid) },
      { 'set-cookie': `vc_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}` });
  }
  function pubCall(c, viewer) {
    return { id: c.id, kind: c.kind, status: c.status, generation: c.generation, outgoing: c.caller_id === viewer,
      peerId: c.caller_id === viewer ? c.callee_id : c.caller_id, createdAt: c.created_at, answeredAt: c.answered_at, endedAt: c.ended_at, endReason: c.end_reason };
  }
});
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`VibeConnect em http://${HOST}:${PORT} (banco: ${DB_PATH})`));
}
