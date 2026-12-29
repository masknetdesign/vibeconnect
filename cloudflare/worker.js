// VibeConnect — Cloudflare Worker (API) + D1 + Static Assets + Realtime TURN
// Mesmas regras da versão VPS (server.js): 18+, termos, beta por convite,
// chat/chamada só após curtida mútua, bloqueio bilateral, idempotência.
// Tempo real no beta: polling curto no cliente (chat/chamada/notificações);
// Durable Objects/WebSocket é a evolução registrada no roadmap.
const TERMS_VERSION = '2026-12-23-v1';
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const enc = new TextEncoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function sha256(s) {
  const h = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return `pbkdf2$100000$${b64(salt)}$${b64(bits)}`;
}
async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: unb64(parts[2]), iterations: Number(parts[1]), hash: 'SHA-256' }, key, 256);
  const a = b64(bits), b = parts[3];
  if (a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj),
  { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const err = (status, message) => json({ error: message }, status);
const rate = new Map();
function rateLimited(key, max) {
  const t = Date.now(), arr = (rate.get(key) || []).filter(x => t - x < 60000);
  arr.push(t); rate.set(key, arr); return arr.length > max;
}
let turnCache = null; // { iceServers, expires }
async function turnIceServers(env) {
  const base = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
  // TURN genérico (qualquer provedor com credencial estática, ex.: conta gratuita
  // sem cartão): secrets TURN_URLS (separadas por vírgula), TURN_USERNAME, TURN_CREDENTIAL.
  if (env.TURN_URLS && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    const urls = String(env.TURN_URLS).split(',').map(u => u.trim()).filter(Boolean);
    if (urls.length) return { iceServers: [...base, { urls, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL }], turnConfigured: true };
  }
  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) return { iceServers: base, turnConfigured: false };
  if (turnCache && turnCache.expires > Date.now()) return { iceServers: turnCache.iceServers, turnConfigured: true };
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { authorization: `Bearer ${env.TURN_API_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: 3600 }) });
    if (!r.ok) return { iceServers: base, turnConfigured: false };
    const data = await r.json();
    const servers = data.iceServers || data.result?.iceServers || [];
    const list = (Array.isArray(servers) ? servers : [servers]).filter(x => x && x.urls);
    if (!list.length) return { iceServers: base, turnConfigured: false };
    turnCache = { iceServers: [...base, ...list], expires: Date.now() + 50 * 60000 };
    return { iceServers: turnCache.iceServers, turnConfigured: true };
  } catch { return { iceServers: base, turnConfigured: false }; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), p = url.pathname, m = request.method;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(request);
    const db = env.DB;
    const first = (sql, ...a) => db.prepare(sql).bind(...a).first();
    const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
    const run = (sql, ...a) => db.prepare(sql).bind(...a).run();
    try {
      const ip = request.headers.get('cf-connecting-ip') || 'local';
      if (rateLimited(ip + p.split('/')[2], p.includes('/auth/') ? 30 : 300)) return err(429, 'Muitas tentativas. Aguarde um minuto.');
      if (m !== 'GET' && p !== '/api/payments/mp/webhook' && request.headers.get('x-vibeconnect') !== '1') return err(403, 'Requisição inválida.');
      let body = {};
      if (m !== 'GET') {
        const text = await request.text();
        if (text.length > 900000) return err(413, 'Dados grandes demais.');
        body = text ? JSON.parse(text) : {};
      }
      const cookies = Object.fromEntries((request.headers.get('cookie') || '').split(';')
        .map(s => s.trim().split('=').map(decodeURIComponent)).filter(a => a[0]));
      const currentUser = async () => {
        if (!cookies.vc_session) return null;
        return first(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token_hash=? AND s.expires_at>?`, await sha256(cookies.vc_session), now());
      };
      const profileOf = idv => first('SELECT p.*,u.last_seen_at FROM profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=?', idv);
      const blockedEither = async (a, b) => !!(await first(
        'SELECT 1 x FROM blocks WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)', a, b, b, a));
      const mutual = async (a, b) => !!(await first('SELECT 1 x FROM likes WHERE from_id=? AND to_id=?', a, b))
        && !!(await first('SELECT 1 x FROM likes WHERE from_id=? AND to_id=?', b, a));
      async function publicProfile(row, viewerId) {
        if (!row) return null;
        const liked = viewerId ? !!(await first('SELECT 1 x FROM likes WHERE from_id=? AND to_id=?', viewerId, row.user_id)) : false;
        const likesMe = viewerId ? !!(await first('SELECT 1 x FROM likes WHERE from_id=? AND to_id=?', row.user_id, viewerId)) : false;
        const fav = viewerId ? !!(await first('SELECT 1 x FROM favorites WHERE from_id=? AND to_id=?', viewerId, row.user_id)) : false;
        return { id: row.user_id, displayName: row.display_name, bio: row.bio, city: row.city, state: row.state,
          language: row.language, interests: JSON.parse(row.interests || '[]'), availability: row.availability,
          visible: !!row.visible, discoveryOptIn: !!row.discovery_opt_in, avatar: row.avatar_data || null,
          photos: (() => { try { const ph = JSON.parse(row.photos || '[]'); return Array.isArray(ph) && ph.length ? ph : (row.avatar_data ? [row.avatar_data] : []); } catch { return row.avatar_data ? [row.avatar_data] : []; } })(),
          online: !!(row.last_seen_at && Date.now() - Date.parse(row.last_seen_at) < 180000),
          liked, likesMe, mutual: liked && likesMe, favorite: fav,
          // chat/chamada liberados por curtida mútua OU saldo de moedas
          canContact: (liked && likesMe) || (viewerId ? (await coinBalance(viewerId)) > 0 : false),
          viewerBalance: viewerId ? await coinBalance(viewerId) : 0 };
      }
      const notify = (userId, type, title, text, data = {}) =>
        run('INSERT INTO notifications VALUES(?,?,?,?,?,?,NULL,?)', uid(), userId, type, title, text, JSON.stringify(data), now());

      // ---------- MOEDAS / MERCADO PAGO ----------
      const COIN_PACKAGES = [
        { id: 'p50', coins: 50, amountCents: 490, label: '50 moedas' },
        { id: 'p150', coins: 150, amountCents: 1290, label: '150 moedas' },
        { id: 'p400', coins: 400, amountCents: 2990, label: '400 moedas' }];
      const COIN_COSTS = { boost: 30, superlike: 10, reveal: 20, chat: 5, audioMinute: 2, videoMinute: 5 };
      const coinsEnabled = () => env.COINS_ENABLED === '1' && !!env.MP_ACCESS_TOKEN;
      const balanceCache = new Map();
      const coinBalance = async userId => {
        if (!balanceCache.has(userId))
          balanceCache.set(userId, (await first('SELECT COALESCE(SUM(delta),0) n FROM coin_ledger WHERE user_id=?', userId).catch(() => null))?.n || 0);
        return balanceCache.get(userId);
      };
      async function spendCoins(userId, cost, kind, ref) {
        // débito atômico: só lança se o saldo cobre; (kind,ref) único evita gasto duplo.
        // Concorrência: se outra requisição já debitou este ref, é sucesso, não falta de saldo.
        const info = await run(`INSERT OR IGNORE INTO coin_ledger(id,user_id,delta,kind,ref,created_at)
          SELECT ?,?,?,?,?,? WHERE (SELECT COALESCE(SUM(delta),0) FROM coin_ledger WHERE user_id=?)>=?`,
          uid(), userId, -cost, kind, ref, now(), userId, cost).catch(() => null);
        if (info && info.meta && info.meta.changes) { balanceCache.delete(userId); return true; }
        if (ref) {
          const existing = await first('SELECT 1 x FROM coin_ledger WHERE kind=? AND ref=?', kind, ref).catch(() => null);
          if (existing) return true;
        }
        return false;
      }
      async function billCall(c) {
        // cobra do chamador cada minuto iniciado após o aceite; saldo insuficiente encerra
        if (!c || !c.coin_rate || !c.answered_at || ['ended','rejected','missed','cancelled'].includes(c.status)) return c;
        const fresh = await first('SELECT * FROM calls WHERE id=?', c.id).catch(() => null);
        if (fresh) c = fresh;
        if (['ended','rejected','missed','cancelled'].includes(c.status)) return c;
        const minutes = Math.max(1, Math.ceil((Date.now() - Date.parse(c.answered_at)) / 60000));
        let billed = c.billed_minutes || 0;
        while (billed < minutes) {
          const okSpend = await spendCoins(c.caller_id, c.coin_rate,
            c.kind === 'video' ? 'call_video' : 'call_audio', `call:${c.id}:${billed + 1}`);
          if (!okSpend) {
            await run("UPDATE calls SET status='ended',ended_at=?,end_reason='no_balance' WHERE id=?", now(), c.id).catch(() => {});
            return await first('SELECT * FROM calls WHERE id=?', c.id);
          }
          billed++;
          await run('UPDATE calls SET billed_minutes=? WHERE id=? AND billed_minutes<?', billed, c.id, billed).catch(() => {});
        }
        return { ...c, billed_minutes: billed };
      }
      async function mpFetch(pathname, opts = {}) {
        const base = env.MP_API_BASE || 'https://api.mercadopago.com';
        const r = await fetch(base + pathname, { ...opts,
          headers: { authorization: `Bearer ${env.MP_ACCESS_TOKEN}`, 'content-type': 'application/json', ...(opts.headers || {}) } });
        const data = await r.json().catch(() => ({}));
        return { ok: r.ok, status: r.status, data };
      }
      async function applyMpStatus(order, paymentId, pay) {
        if (pay.status === 'approved' && Math.round(Number(pay.transaction_amount) * 100) === order.amount_cents) {
          const info = await run('INSERT OR IGNORE INTO coin_ledger(id,user_id,delta,kind,ref,created_at) VALUES(?,?,?,?,?,?)',
            uid(), order.user_id, order.coins, 'purchase', order.id, now());
          await run("UPDATE coin_orders SET status='paid',mp_payment_id=?,paid_at=?,updated_at=? WHERE id=?",
            paymentId, now(), now(), order.id);
          if (info?.meta?.changes) await notify(order.user_id, 'coins', 'Moedas creditadas',
            `${order.coins} moedas entraram na sua carteira.`, { orderId: order.id }).catch(() => {});
          balanceCache.delete(order.user_id);
          return true;
        }
        if (['refunded', 'charged_back', 'cancelled'].includes(pay.status) && order.status === 'paid') {
          await run('INSERT OR IGNORE INTO coin_ledger(id,user_id,delta,kind,ref,created_at) VALUES(?,?,?,?,?,?)',
            uid(), order.user_id, -order.coins, 'refund', order.id, now());
          await run('UPDATE coin_orders SET status=?,updated_at=? WHERE id=?', pay.status, now(), order.id);
          balanceCache.delete(order.user_id);
        }
        return false;
      }
      async function fetchMpPay(paymentId, type) {
        if (type === 'order' || String(paymentId).startsWith('ORD')) {
          const { ok, data } = await mpFetch(`/v1/orders/${encodeURIComponent(paymentId)}`);
          if (!ok) return null;
          return { external_reference: data.external_reference, transaction_amount: Number(data.total_amount),
            status: data.status === 'processed' ? 'approved' : data.status };
        }
        const { ok, data } = await mpFetch(`/v1/payments/${encodeURIComponent(paymentId)}`);
        return ok ? data : null;
      }
      // Rede de segurança: se o webhook falhar, a carteira reconcilia pedidos pendentes na API do MP
      async function reconcileOrders(userId) {
        if (!env.MP_ACCESS_TOKEN) return;
        const pend = await all(`SELECT * FROM coin_orders WHERE user_id=? AND status NOT IN ('paid','failed','refunded','charged_back','cancelled')
          AND mp_payment_id IS NOT NULL AND created_at>? ORDER BY created_at DESC LIMIT 5`,
          userId, new Date(Date.now() - 86400e3).toISOString()).catch(() => []);
        for (const order of pend) {
          const pay = await fetchMpPay(order.mp_payment_id).catch(() => null);
          if (pay && String(pay.external_reference || '') === order.id)
            await applyMpStatus(order, order.mp_payment_id, pay).catch(() => {});
        }
      }
      if (p === '/api/payments/mp/webhook' && m === 'POST') {
        // 1) assinatura HMAC do Mercado Pago (x-signature: ts=...,v1=...)
        if (env.MP_WEBHOOK_SECRET) {
          const sig = request.headers.get('x-signature') || '';
          const parts = Object.fromEntries(sig.split(',').map(x => x.trim().split('=')));
          const dataId = String(body?.data?.id || url.searchParams.get('data.id') || '');
          const manifest = `id:${dataId};request-id:${request.headers.get('x-request-id') || ''};ts:${parts.ts || ''};`;
          const key = await crypto.subtle.importKey('raw', enc.encode(env.MP_WEBHOOK_SECRET),
            { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const mac = await crypto.subtle.sign('HMAC', key, enc.encode(manifest));
          const expected = [...new Uint8Array(mac)].map(x => x.toString(16).padStart(2, '0')).join('');
          if (!parts.v1 || parts.v1 !== expected) return err(401, 'Assinatura inválida.');
        }
        const paymentId = String(body?.data?.id || '');
        if (!paymentId || !env.MP_ACCESS_TOKEN) return json({ ok: true });
        const pay = await fetchMpPay(paymentId, body?.type);
        if (!pay) return json({ ok: true });
        const order = await first('SELECT * FROM coin_orders WHERE id=?', String(pay.external_reference || '')).catch(() => null);
        if (!order) return json({ ok: true });
        await applyMpStatus(order, paymentId, pay);
        return json({ ok: true });
      }
      async function startSession(userId, status) {
        const token = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
        await run('INSERT INTO sessions VALUES(?,?,?)', await sha256(token), userId,
          new Date(Date.now() + 30 * 86400e3).toISOString());
        const u = await first('SELECT * FROM users WHERE id=?', userId);
        return json({ id: userId, email: u.email, role: u.role, profile: await publicProfile(await profileOf(userId), userId) },
          status, { 'set-cookie': `vc_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}; Secure` });
      }
      const pubCall = (c, viewer) => ({ id: c.id, kind: c.kind, status: c.status, generation: c.generation,
        outgoing: c.caller_id === viewer, peerId: c.caller_id === viewer ? c.callee_id : c.caller_id,
        createdAt: c.created_at, answeredAt: c.answered_at, endedAt: c.ended_at, endReason: c.end_reason });
      async function expireCalls() {
        await run("UPDATE calls SET status='missed',ended_at=?,end_reason='expired' WHERE status='ringing' AND expires_at<?", now(), now());
        const stale = new Date(Date.now() - 90000).toISOString();
        await run(`UPDATE calls SET status='ended',ended_at=?,end_reason='stale'
          WHERE status IN('accepted','connecting','connected')
          AND COALESCE(last_activity_at,created_at)<?`, now(), stale).catch(() => {});
      }
      // --- abertura pública protegida ---
      const ipHash = () => sha256('ip:' + ip);
      async function authEvent(kind, email) {
        await run('INSERT INTO auth_events VALUES(?,?,?,?,?)', uid(), kind, await ipHash(),
          email ? await sha256('email:' + email) : null, now()).catch(() => {});
      }
      async function authCount(kind, minutes, email) {
        const since = new Date(Date.now() - minutes * 60000).toISOString();
        const row = email
          ? await first('SELECT COUNT(*) n FROM auth_events WHERE kind=? AND ip_hash=? AND email_hash=? AND created_at>?',
              kind, await ipHash(), await sha256('email:' + email), since).catch(() => null)
          : await first('SELECT COUNT(*) n FROM auth_events WHERE kind=? AND ip_hash=? AND created_at>?',
              kind, await ipHash(), since).catch(() => null);
        return row?.n || 0;
      }

      // --- e-mail transacional (Brevo, gratuito sem cartão) ---
      async function sendEmail(to, subject, text) {
        if (!env.BREVO_API_KEY || !env.EMAIL_FROM) return false;
        try {
          const r = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ sender: { name: 'VibeConnect', email: env.EMAIL_FROM },
              to: [{ email: to }], subject, textContent: text })
          });
          return r.ok;
        } catch { return false; }
      }
      async function verifyTurnstile(token) {
        if (!env.TURNSTILE_SECRET) return true; // ainda não configurado (beta)
        if (!token) return false;
        try {
          const form = new FormData();
          form.append('secret', env.TURNSTILE_SECRET);
          form.append('response', token);
          if (ip !== 'local') form.append('remoteip', ip);
          const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',
            { method: 'POST', body: form });
          const data = await r.json().catch(() => ({}));
          return data.success === true;
        } catch { return false; }
      }
      async function convFor(a, b, create = false) {
        const [lo, hi] = [a, b].sort();
        let c = await first('SELECT * FROM conversations WHERE user_low=? AND user_high=?', lo, hi);
        if (!c && create) {
          c = { id: uid(), user_low: lo, user_high: hi, created_at: now(), last_message_at: null };
          await run('INSERT INTO conversations VALUES(?,?,?,?,NULL)', c.id, lo, hi, c.created_at);
        }
        return c;
      }

      if (p === '/api/health' && m === 'GET') return json({ ok: true, app: 'VibeConnect', runtime: 'cloudflare-workers',
        version: '0.2.0', time: now(), turnConfigured: !!((env.TURN_KEY_ID && env.TURN_API_TOKEN) || (env.TURN_URLS && env.TURN_USERNAME && env.TURN_CREDENTIAL)),
        inviteOnly: env.INVITE_ONLY === '1', termsVersion: TERMS_VERSION });
      if (p === '/api/config' && m === 'GET') {
        const me0 = await currentUser();
        const turn = me0 ? await turnIceServers(env) : { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }], turnConfigured: false };
        return json({ termsVersion: TERMS_VERSION, inviteOnly: env.INVITE_ONLY === '1', turnstileSiteKey: env.TURNSTILE_SITE_KEY || null, emailConfigured: Boolean(env.BREVO_API_KEY && env.EMAIL_FROM), emailKey: Boolean(env.BREVO_API_KEY), emailFrom: Boolean(env.EMAIL_FROM), coinsEnabled: coinsEnabled(), coinsSandbox: env.MP_SANDBOX === '1',
          callBillingReady: !!(await first("SELECT 1 x FROM pragma_table_info('calls') WHERE name='coin_rate'").catch(() => null)), ...turn });
      }
      // ---------- AUTH ----------
      if (p === '/api/auth/register' && m === 'POST') {
        const email = String(body.email || '').trim().toLowerCase(), pass = String(body.password || '');
        const name = String(body.displayName || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err(400, 'E-mail inválido.');
        if (pass.length < 8) return err(400, 'A senha precisa de pelo menos 8 caracteres.');
        if (name.length < 2 || name.length > 60) return err(400, 'Informe um nome de exibição válido.');
        if (body.adult !== true) return err(400, 'O VibeConnect é apenas para maiores de 18 anos.');
        if (body.terms !== true) return err(400, 'Aceite os Termos e a Política de Privacidade.');
        if (await authCount('register', 60) >= 10)
          return err(429, 'Muitos cadastros desta rede em pouco tempo. Aguarde uma hora e tente de novo.');
        await authEvent('register', email);
        if (!(await verifyTurnstile(String(body.turnstileToken || ''))))
          return err(400, 'Confirmação anti-robô falhou. Recarregue a página e tente de novo.');
        if (await first('SELECT 1 x FROM users WHERE email=?', email)) return err(409, 'Este e-mail já tem conta. Faça login.');
        let invite = null;
        const bootstrapAdmin = env.ADMIN_EMAIL && email === String(env.ADMIN_EMAIL).toLowerCase()
          && !(await first('SELECT 1 x FROM users LIMIT 1'));
        if (env.INVITE_ONLY === '1' && !bootstrapAdmin) {
          const code = String(body.inviteCode || '').trim().toUpperCase();
          invite = code && await first('SELECT * FROM invites WHERE code_hash=? AND revoked_at IS NULL', await sha256(code));
          if (!invite || invite.uses >= invite.max_uses || (invite.expires_at && invite.expires_at < now()))
            return err(403, 'O VibeConnect está em beta fechado: você precisa de um código de convite válido.');
        }
        const idv = uid();
        const role = env.ADMIN_EMAIL && email === String(env.ADMIN_EMAIL).toLowerCase() ? 'admin' : 'user';
        await run('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?,?,?)', idv, email, await hashPassword(pass), '',
          role, 'active', now(), TERMS_VERSION, now(), now(), now());
        const interests = Array.isArray(body.interests) ? body.interests.map(String).slice(0, 12) : [];
        await run(`INSERT INTO profiles(user_id,display_name,bio,city,state,language,interests,availability,visible,discovery_opt_in,avatar_data,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?)`, idv, name, '', String(body.city || '').slice(0, 60),
          String(body.state || '').slice(0, 30), 'pt-BR', JSON.stringify(interests), 'available', 1,
          body.discoveryOptIn === false ? 0 : 1, now());
        if (invite) await run('UPDATE invites SET uses=uses+1 WHERE id=?', invite.id);
        return startSession(idv, 201);
      }
      if (p === '/api/auth/login' && m === 'POST') {
        const email = String(body.email || '').trim().toLowerCase();
        if (await authCount('login_fail', 15, email) >= 10)
          return err(429, 'Muitas tentativas de login. Aguarde 15 minutos e tente de novo.');
        const u = await first('SELECT * FROM users WHERE email=?', email);
        if (!u || !(await verifyPassword(String(body.password || ''), u.pass))) {
          await authEvent('login_fail', email);
          return err(401, 'E-mail ou senha incorretos.');
        }
        if (u.status !== 'active') return err(403, 'Conta suspensa. Fale com o suporte.');
        return startSession(u.id, 200);
      }
      if (p === '/api/auth/logout' && m === 'POST') {
        if (cookies.vc_session) await run('DELETE FROM sessions WHERE token_hash=?', await sha256(cookies.vc_session));
        return json({ ok: true }, 200, { 'set-cookie': 'vc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure' });
      }
      if (p === '/api/auth/forgot' && m === 'POST') {
        const email = String(body.email || '').trim().toLowerCase();
        const generic = 'Se este e-mail tiver conta, enviamos um link de recuperação. Confira a caixa de entrada e o spam.';
        if (!env.BREVO_API_KEY || !env.EMAIL_FROM)
          return json({ ok: true, message: 'Recuperação por e-mail ainda não ativada. Fale com o suporte para uma senha temporária.' });
        if ((await authCount('forgot', 60, email)) >= 5)
          return err(429, 'Muitos pedidos de recuperação. Aguarde uma hora e tente de novo.');
        await authEvent('forgot', email);
        const u = email ? await first('SELECT id FROM users WHERE email=? AND status=?', email, 'active') : null;
        if (u) {
          const token = uid() + uid();
          const expires = new Date(Date.now() + 60 * 60000).toISOString();
          await run('INSERT INTO password_resets VALUES(?,?,?,NULL)', await sha256(token), u.id, expires);
          const link = (env.APP_URL || new URL(request.url).origin) + '/?reset=' + encodeURIComponent(token);
          await sendEmail(email, 'Recuperação de senha — VibeConnect',
            'Olá!\n\nRecebemos um pedido para redefinir sua senha no VibeConnect.\n' +
            'Abra este link em até 1 hora para criar uma nova senha:\n' + link +
            '\n\nSe não foi você, ignore este e-mail: sua senha continua a mesma.\n\nVibeConnect');
        }
        return json({ ok: true, message: generic });
      }
      if (p === '/api/auth/reset' && m === 'POST') {
        const r = await first('SELECT * FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at>?',
          await sha256(String(body.token || '')), now());
        if (!r) return err(400, 'Link inválido ou expirado.');
        if (String(body.password || '').length < 8) return err(400, 'A senha precisa de pelo menos 8 caracteres.');
        await run('UPDATE users SET pass=? WHERE id=?', await hashPassword(body.password), r.user_id);
        await run('UPDATE password_resets SET used_at=? WHERE token_hash=?', now(), await sha256(String(body.token)));
        await run('DELETE FROM sessions WHERE user_id=?', r.user_id);
        return json({ ok: true });
      }
      const me = await currentUser();
      if (!me) return err(401, 'Faça login para continuar.');
      if (me.status !== 'active') return err(403, 'Conta suspensa. Fale com o suporte.');
      if (!me.adult_at || me.terms_version !== TERMS_VERSION) return err(403, 'Confirme maioridade e aceite os termos atuais.');
      await run('UPDATE users SET last_seen_at=? WHERE id=?', now(), me.id);

      if (p === '/api/me' && m === 'GET')
        return json({ id: me.id, email: me.email, role: me.role, profile: await publicProfile(await profileOf(me.id), me.id) });
      if (p === '/api/me' && m === 'PUT') {
        const cur = await profileOf(me.id);
        const interests = Array.isArray(body.interests) ? body.interests.map(s => String(s).slice(0, 30)).slice(0, 12) : JSON.parse(cur.interests);
        let avatar = cur.avatar_data;
        let photos = cur.photos || null;
        const validPhoto = v => typeof v === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(v) && v.length < 700000;
        if (body.photos !== undefined) {
          if (!Array.isArray(body.photos) || body.photos.length > 6 || !body.photos.every(validPhoto))
            return err(400, 'Fotos inválidas: até 6 fotos PNG/JPG/WebP de até ~500 KB cada.');
          photos = JSON.stringify(body.photos);
          avatar = body.photos[0] || null;
        } else if (body.avatar !== undefined) {
          if (body.avatar === null || body.avatar === '') { avatar = null; photos = '[]'; }
          else if (validPhoto(body.avatar)) { avatar = body.avatar; photos = JSON.stringify([body.avatar]); }
          else return err(400, 'Foto inválida: use PNG/JPG/WebP de até ~500 KB.');
        }
        await run(`UPDATE profiles SET display_name=?,bio=?,city=?,state=?,language=?,interests=?,availability=?,visible=?,discovery_opt_in=?,avatar_data=?,photos=?,updated_at=? WHERE user_id=?`,
          String(body.displayName || cur.display_name).slice(0, 60), String(body.bio ?? cur.bio).slice(0, 500),
          String(body.city ?? cur.city).slice(0, 60), String(body.state ?? cur.state).slice(0, 30),
          String(body.language || cur.language).slice(0, 20), JSON.stringify(interests),
          ['available', 'busy', 'away'].includes(body.availability) ? body.availability : cur.availability,
          body.visible === undefined ? cur.visible : (body.visible ? 1 : 0),
          body.discoveryOptIn === undefined ? cur.discovery_opt_in : (body.discoveryOptIn ? 1 : 0), avatar, photos, now(), me.id);
        return json({ profile: await publicProfile(await profileOf(me.id), me.id) });
      }
      if (p === '/api/me/password' && m === 'POST') {
        if (!(await verifyPassword(String(body.current || ''), me.pass))) return err(401, 'Senha atual incorreta.');
        if (String(body.next || '').length < 8) return err(400, 'A nova senha precisa de pelo menos 8 caracteres.');
        await run('UPDATE users SET pass=? WHERE id=?', await hashPassword(body.next), me.id);
        return json({ ok: true });
      }
      if (p === '/api/me' && m === 'DELETE') {
        if (!(await verifyPassword(String(body.password || ''), me.pass))) return err(401, 'Confirme sua senha para excluir a conta.');
        for (const t of ['likes', 'favorites', 'blocks']) await run(`DELETE FROM ${t} WHERE from_id=? OR to_id=?`, me.id, me.id);
        await run('DELETE FROM messages WHERE sender_id=?', me.id);
        await run('DELETE FROM conversations WHERE user_low=? OR user_high=?', me.id, me.id);
        await run('DELETE FROM notifications WHERE user_id=?', me.id);
        await run('DELETE FROM sessions WHERE user_id=?', me.id);
        await run('DELETE FROM profiles WHERE user_id=?', me.id);
        await run('DELETE FROM users WHERE id=?', me.id);
        return json({ ok: true }, 200, { 'set-cookie': 'vc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure' });
      }
      // ---------- DISCOVERY / SOCIAL ----------
      if (p === '/api/discovery' && m === 'GET') {
        const q = (url.searchParams.get('q') || '').toLowerCase(), interest = (url.searchParams.get('interest') || '').toLowerCase();
        const city = (url.searchParams.get('city') || '').toLowerCase(), avail = url.searchParams.get('availability') || '';
        const page = Math.max(1, Number(url.searchParams.get('page') || 1)), per = 20;
        let rows = await all(`SELECT p.*,u.last_seen_at FROM profiles p JOIN users u ON u.id=p.user_id
          WHERE p.user_id<>? AND p.visible=1 AND p.discovery_opt_in=1 AND u.status='active' AND u.adult_at IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.from_id=? AND b.to_id=p.user_id) OR (b.from_id=p.user_id AND b.to_id=?))
          ORDER BY u.last_seen_at DESC LIMIT 500`, me.id, me.id, me.id);
        const myInterests = JSON.parse((await profileOf(me.id)).interests || '[]').map(s => s.toLowerCase());
        rows = rows.filter(r => (!q || (r.display_name + ' ' + r.bio + ' ' + r.city).toLowerCase().includes(q))
          && (!interest || JSON.parse(r.interests).some(i => i.toLowerCase().includes(interest)))
          && (!city || r.city.toLowerCase().includes(city)) && (!avail || r.availability === avail));
        const boosted = new Set((await all("SELECT user_id FROM coin_perks WHERE kind='boost' AND until>?", now()).catch(() => [])).map(r => r.user_id));
        rows.sort((a, b) => (boosted.has(b.user_id) - boosted.has(a.user_id)) || JSON.parse(b.interests).filter(i => myInterests.includes(i.toLowerCase())).length
          - JSON.parse(a.interests).filter(i => myInterests.includes(i.toLowerCase())).length);
        const people = [];
        people.push(...await Promise.all(rows.slice((page - 1) * per, page * per).map(r => publicProfile(r, me.id))));
        return json({ page, total: rows.length, people });
      }
      const social = p.match(/^\/api\/people\/([\w-]+)\/(like|favorite|block|report)$/);
      if (social && m === 'POST') {
        const [, target, action] = social;
        if (target === me.id) return err(400, 'Você não pode fazer isso consigo mesmo.');
        const targetProfile = await profileOf(target);
        if (!targetProfile) return err(404, 'Pessoa não encontrada.');
        if (action === 'report') {
          const reason = String(body.reason || '').slice(0, 80);
          if (!reason) return err(400, 'Informe o motivo da denúncia.');
          await run('INSERT INTO reports(id,reporter_id,reported_id,reason,details,created_at) VALUES(?,?,?,?,?,?)',
            uid(), me.id, target, reason, String(body.details || '').slice(0, 1000), now());
          return json({ ok: true, message: 'Denúncia registrada. Nossa moderação vai analisar.' }, 201);
        }
        if (action !== 'block' && await blockedEither(me.id, target)) return err(403, 'Interação indisponível (bloqueio ativo).');
        if ((action === 'like' || action === 'favorite') && body.active !== false
          && (!targetProfile.visible || !targetProfile.discovery_opt_in))
          return err(403, 'Perfil indisponível para interação.');
        if (action === 'like' && body.active !== false) {
          const ageDays = (Date.now() - Date.parse(me.created_at || now())) / 86400e3;
          const dayAgo = new Date(Date.now() - 86400e3).toISOString();
          const likesToday = (await first('SELECT COUNT(*) n FROM likes WHERE from_id=? AND created_at>?', me.id, dayAgo))?.n || 0;
          if (ageDays < 1 && likesToday >= 50)
            return err(429, 'Conta nova tem limite diário de curtidas para evitar spam. Volte amanhã.');
        }
        const table = { like: 'likes', favorite: 'favorites', block: 'blocks' }[action];
        if (body.active === false) {
          await run(`DELETE FROM ${table} WHERE from_id=? AND to_id=?`, me.id, target);
          return json({ ok: true, active: false });
        }
        await run(`INSERT OR IGNORE INTO ${table} VALUES(?,?,?)`, me.id, target, now());
        if (action === 'like') {
          const myName = (await profileOf(me.id)).display_name;
          if (await mutual(me.id, target)) {
            await convFor(me.id, target, true);
            await notify(target, 'connection', 'Nova conexão 💜', `${myName} e você se curtiram. Já podem conversar!`, { userId: me.id });
            await notify(me.id, 'connection', 'Nova conexão 💜', `Você e ${targetProfile.display_name} se curtiram. Já podem conversar!`, { userId: target });
          } else await notify(target, 'like', 'Alguém curtiu você', `${myName} curtiu seu perfil.`, { userId: me.id });
        }
        if (action === 'block') await run(`UPDATE calls SET status='ended',ended_at=?,end_reason='blocked'
          WHERE status IN('ringing','accepted','connecting','connected')
          AND ((caller_id=? AND callee_id=?) OR (caller_id=? AND callee_id=?))`, now(), me.id, target, target, me.id);
        return json({ ok: true, active: true, mutual: action === 'like' ? await mutual(me.id, target) : undefined });
      }
      if (p === '/api/connections' && m === 'GET') {
        const rows = await all(`SELECT p.*,u.last_seen_at FROM profiles p JOIN users u ON u.id=p.user_id
          WHERE EXISTS(SELECT 1 FROM likes a WHERE a.from_id=? AND a.to_id=p.user_id)
          AND EXISTS(SELECT 1 FROM likes b WHERE b.from_id=p.user_id AND b.to_id=?)
          AND NOT EXISTS(SELECT 1 FROM blocks bl WHERE (bl.from_id=? AND bl.to_id=p.user_id) OR (bl.from_id=p.user_id AND bl.to_id=?))`,
          me.id, me.id, me.id, me.id);
        const connections = await Promise.all(rows.map(r => publicProfile(r, me.id)));
        const favRows = await all('SELECT to_id FROM favorites WHERE from_id=?', me.id);
        const favorites = [];
        for (const r of favRows) { const pr = await profileOf(r.to_id);
          if (pr && pr.visible && pr.discovery_opt_in && !(await blockedEither(me.id, r.to_id))) favorites.push(await publicProfile(pr, me.id)); }
        const blockedRows = await all('SELECT to_id FROM blocks WHERE from_id=?', me.id);
        const blocked = [];
        for (const r of blockedRows) { const pr = await profileOf(r.to_id);
          if (pr) blocked.push({ id: r.to_id, displayName: pr.display_name, bio: '', city: '', state: '', language: 'pt-BR',
            interests: [], availability: 'away', visible: false, discoveryOptIn: false, avatar: null, online: false,
            liked: false, likesMe: false, mutual: false, favorite: false }); }
        return json({ connections, favorites, blocked });
      }
      // ---------- CHAT ----------
      if (p === '/api/conversations' && m === 'POST') {
        const target = String(body.to || '');
        if (!(await profileOf(target)) || target === me.id) return err(404, 'Pessoa não encontrada.');
        if (await blockedEither(me.id, target)) return err(403, 'Conversa indisponível (bloqueio ativo).');
        if (!(await mutual(me.id, target))) {
          const existing = await convFor(me.id, target, false);
          const unlocked = existing && await first(
            "SELECT 1 x FROM coin_ledger WHERE kind='chat_unlock' AND ref IN (?,?)",
            `chat:${me.id}:${target}`, `chat:${target}:${me.id}`).catch(() => null);
          if (!unlocked) {
            if (!(await spendCoins(me.id, COIN_COSTS.chat, 'chat_unlock', `chat:${me.id}:${target}`)))
              return err(402, `Saldo insuficiente: abrir conversa sem curtida mútua custa ${COIN_COSTS.chat} moedas.`);
          }
        }
        const c = await convFor(me.id, target, true);
        return json({ conversationId: c.id });
      }
      if (p === '/api/conversations' && m === 'GET') {
        const rows = await all('SELECT * FROM conversations WHERE user_low=? OR user_high=? ORDER BY COALESCE(last_message_at,created_at) DESC', me.id, me.id);
        const conversations = [];
        for (const c of rows) {
          const other = c.user_low === me.id ? c.user_high : c.user_low;
          if (await blockedEither(me.id, other)) continue;
          const person = await publicProfile(await profileOf(other), me.id);
          if (!person) continue;
          const last = await first('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1', c.id);
          const unread = (await first('SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL', c.id, me.id)).n;
          conversations.push({ id: c.id, person, unread,
            lastMessage: last ? { body: last.body, at: last.created_at, mine: last.sender_id === me.id } : null });
        }
        return json({ conversations });
      }
      const chatMatch = p.match(/^\/api\/conversations\/([\w-]+)\/(messages|read|typing)$/);
      if (chatMatch) {
        const [, cid, action] = chatMatch;
        const c = await first('SELECT * FROM conversations WHERE id=? AND (user_low=? OR user_high=?)', cid, me.id, me.id);
        if (!c) return err(404, 'Conversa não encontrada.');
        const other = c.user_low === me.id ? c.user_high : c.user_low;
        if (action === 'messages' && m === 'GET') {
          const before = url.searchParams.get('before') || '9999';
          const rows = (await all('SELECT * FROM messages WHERE conversation_id=? AND created_at<? ORDER BY created_at DESC LIMIT 50', cid, before)).reverse();
          const typingRow = await first('SELECT 1 x FROM typing WHERE conversation_id=? AND user_id=? AND expires_at>?', cid, other, now());
          return json({ typing: !!typingRow,
            messages: rows.map(r => ({ id: r.id, mine: r.sender_id === me.id, body: r.body, at: r.created_at, readAt: r.read_at })) });
        }
        if (await blockedEither(me.id, other)) return err(403, 'Conversa indisponível (bloqueio ativo).');
        if (action === 'messages' && m === 'POST') {
          const text = String(body.body || '').trim(), nonce = String(body.nonce || uid()).slice(0, 80);
          if (!text || text.length > 2000) return err(400, 'Mensagem vazia ou longa demais (máx. 2000 caracteres).');
          const existing = await first('SELECT * FROM messages WHERE sender_id=? AND nonce=?', me.id, nonce);
          if (!existing) {
            const ageDays = (Date.now() - Date.parse(me.created_at || now())) / 86400e3;
            const hourAgo = new Date(Date.now() - 3600e3).toISOString();
            const sentHour = (await first('SELECT COUNT(*) n FROM messages WHERE sender_id=? AND created_at>?', me.id, hourAgo))?.n || 0;
            if (sentHour >= (ageDays < 7 ? 60 : 300))
              return err(429, 'Limite de mensagens por hora atingido. Aguarde um pouco.');
          }
          if (existing) return json({ message: { id: existing.id, mine: true, body: existing.body, at: existing.created_at }, deduplicated: true });
          const msg = { id: uid(), at: now() };
          await run('INSERT INTO messages VALUES(?,?,?,?,?,?,NULL)', msg.id, cid, me.id, text, nonce, msg.at);
          await run('UPDATE conversations SET last_message_at=? WHERE id=?', msg.at, cid);
          await notify(other, 'message', (await profileOf(me.id)).display_name, 'Você recebeu uma nova mensagem.', { conversationId: cid });
          return json({ message: { id: msg.id, mine: true, body: text, at: msg.at } }, 201);
        }
        if (action === 'read' && m === 'POST') {
          await run('UPDATE messages SET read_at=? WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL', now(), cid, me.id);
          return json({ ok: true });
        }
        if (action === 'typing' && m === 'POST') {
          await run('INSERT OR REPLACE INTO typing VALUES(?,?,?)', cid, me.id, new Date(Date.now() + 4000).toISOString());
          return json({ ok: true });
        }
      }
      // ---------- CALLS ----------
      if (p === '/api/calls' && m === 'POST') {
        await expireCalls();
        const target = String(body.to || ''), kind = body.kind === 'video' ? 'video' : 'audio';
        if (!(await profileOf(target)) || target === me.id) return err(404, 'Pessoa não encontrada.');
        if (await blockedEither(me.id, target)) return err(403, 'Chamada indisponível (bloqueio ativo).');
        const coinRate = (await mutual(me.id, target)) ? 0
          : kind === 'video' ? COIN_COSTS.videoMinute : COIN_COSTS.audioMinute;
        if (coinRate && (await coinBalance(me.id)) < coinRate)
          return err(402, `Saldo insuficiente: ${kind === 'video' ? 'vídeo' : 'áudio'} sem curtida mútua custa ${coinRate} moedas/min.`);
        const busy = await first(`SELECT 1 x FROM calls WHERE status IN('ringing','accepted','connecting','connected')
          AND (caller_id IN(?,?) OR callee_id IN(?,?))`, me.id, target, me.id, target);
        if (busy) return err(409, 'Um de vocês já está em chamada.');
        const call = { id: uid(), caller_id: me.id, callee_id: target, kind, status: 'ringing', generation: 1,
          created_at: now(), expires_at: new Date(Date.now() + 45000).toISOString() };
        await run('INSERT INTO calls(id,caller_id,callee_id,kind,status,generation,created_at,expires_at,last_activity_at,coin_rate,billed_minutes) VALUES(?,?,?,?,?,?,?,?,?,?,0)',
          call.id, me.id, target, kind, 'ringing', 1, call.created_at, call.expires_at, call.created_at, coinRate).catch(async () =>
          run('INSERT INTO calls(id,caller_id,callee_id,kind,status,generation,created_at,expires_at,last_activity_at) VALUES(?,?,?,?,?,?,?,?,?)',
            call.id, me.id, target, kind, 'ringing', 1, call.created_at, call.expires_at, call.created_at));
        await notify(target, 'call', 'Chamada recebida',
          `${(await profileOf(me.id)).display_name} está te chamando (${kind === 'video' ? 'vídeo' : 'voz'}).`, { callId: call.id });
        return json({ call: pubCall(call, me.id) }, 201);
      }
      if (p === '/api/calls/history' && m === 'GET') {
        await expireCalls();
        const rows = await all('SELECT * FROM calls WHERE caller_id=? OR callee_id=? ORDER BY created_at DESC LIMIT 50', me.id, me.id);
        const calls = [];
        for (const c of rows) calls.push({ ...pubCall(c, me.id),
          person: await publicProfile(await profileOf(c.caller_id === me.id ? c.callee_id : c.caller_id), me.id),
          durationSec: c.answered_at && c.ended_at ? Math.max(0, Math.round((Date.parse(c.ended_at) - Date.parse(c.answered_at)) / 1000)) : 0 });
        return json({ calls });
      }
      if (p === '/api/calls/pending' && m === 'GET') {
        await expireCalls();
        const c = await first("SELECT * FROM calls WHERE callee_id=? AND status='ringing' ORDER BY created_at DESC LIMIT 1", me.id);
        return json({ call: c ? { ...pubCall(c, me.id), from: await publicProfile(await profileOf(c.caller_id), me.id) } : null });
      }
      if (p === '/api/calls/connected' && m === 'POST') {
        const c = await first('SELECT * FROM calls WHERE id=? AND (caller_id=? OR callee_id=?)', String(body.callId || ''), me.id, me.id);
        if (!c) return err(404, 'Chamada não encontrada.');
        if (['accepted', 'connecting'].includes(c.status)) await run("UPDATE calls SET status='connected' WHERE id=?", c.id);
        const billedCall = await billCall({ ...c, status: 'connected' });
        return json({ ok: true, call: pubCall(billedCall, me.id) });
      }
      const callMatch = p.match(/^\/api\/calls\/([\w-]+)\/(accept|reject|cancel|end|signals)$/);
      if (callMatch) {
        const [, cid, action] = callMatch;
        const c = await first('SELECT * FROM calls WHERE id=? AND (caller_id=? OR callee_id=?)', cid, me.id, me.id);
        if (!c) return err(404, 'Chamada não encontrada.');
        const other = c.caller_id === me.id ? c.callee_id : c.caller_id;
        if (action === 'signals' && m === 'GET') {
          await run('UPDATE calls SET last_activity_at=? WHERE id=?', now(), cid).catch(() => {});
          const billedCall = await billCall(c);
          const after = Number(url.searchParams.get('after') || 0);
          const rows = await all('SELECT * FROM call_signals WHERE call_id=? AND sender_id<>? AND id>? ORDER BY id LIMIT 100', cid, me.id, after);
          return json({ call: pubCall(billedCall, me.id),
            signals: rows.map(r => ({ seq: r.id, type: r.type, payload: JSON.parse(r.payload), generation: r.generation, at: r.created_at })) });
        }
        if (action === 'signals' && m === 'POST') {
          if (['ended', 'rejected', 'missed', 'cancelled'].includes(c.status)) return err(409, 'Chamada já encerrada.');
          if (await blockedEither(me.id, other)) return err(403, 'Chamada indisponível (bloqueio ativo).');
          const type = String(body.type || '');
          if (!['offer', 'answer', 'ice', 'restart', 'bye'].includes(type)) return err(400, 'Tipo de sinal inválido.');
          const gen = Number(body.generation || c.generation);
          if (gen < c.generation) return err(409, 'Sinal obsoleto (geração antiga).');
          const payload = JSON.stringify(body.payload ?? null);
          if (payload.length > 60000) return err(413, 'Sinal grande demais.');
          const clientId = String(body.clientId || uid()).slice(0, 80);
          const dup = await first('SELECT id FROM call_signals WHERE sender_id=? AND client_id=?', me.id, clientId);
          if (dup) return json({ ok: true, seq: dup.id, deduplicated: true });
          if (gen > c.generation) await run('UPDATE calls SET generation=? WHERE id=?', gen, cid);
          const info = await run('INSERT INTO call_signals(call_id,sender_id,type,payload,generation,client_id,created_at) VALUES(?,?,?,?,?,?,?)',
            cid, me.id, type, payload, gen, clientId, now());
          return json({ ok: true, seq: info.meta?.last_row_id ?? null }, 201);
        }
        if (m !== 'POST') return err(405, 'Método não permitido');
        const transitions = { accept: { from: ['ringing'], to: 'accepted', who: 'callee' },
          reject: { from: ['ringing'], to: 'rejected', who: 'callee' },
          cancel: { from: ['ringing', 'accepted', 'connecting', 'connected'], to: 'cancelled', who: 'caller' },
          end: { from: ['ringing', 'accepted', 'connecting', 'connected'], to: 'ended', who: 'any' } };
        const t = transitions[action];
        if (t.who === 'callee' && c.callee_id !== me.id) return err(403, 'Só quem recebe pode fazer isso.');
        if (t.who === 'caller' && c.caller_id !== me.id) return err(403, 'Só quem chamou pode cancelar.');
        if (c.status === t.to) return json({ call: pubCall(c, me.id), deduplicated: true });
        if (!t.from.includes(c.status)) return err(409, `Chamada está "${c.status}" e não pode ir para "${t.to}".`);
        if (action === 'end') await billCall(c);
        await run(`UPDATE calls SET status=?,answered_at=CASE WHEN ?='accepted' THEN ? ELSE answered_at END,
          ended_at=CASE WHEN ? IN('rejected','cancelled','ended') THEN ? ELSE ended_at END,end_reason=? WHERE id=?`,
          t.to, t.to, now(), t.to, now(), action, cid);
        return json({ call: pubCall(await first('SELECT * FROM calls WHERE id=?', cid), me.id) });
      }

      // ---------- CARTEIRA ----------
      if (p === '/api/wallet' && m === 'GET') {
        await reconcileOrders(me.id).catch(() => {});
        const ledger = await all('SELECT delta,kind,ref,created_at FROM coin_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 30', me.id).catch(() => []);
        const perks = await all('SELECT kind,until FROM coin_perks WHERE user_id=? AND until>?', me.id, now()).catch(() => []);
        return json({ enabled: coinsEnabled(), balance: await coinBalance(me.id),
          packages: COIN_PACKAGES, costs: COIN_COSTS, ledger, perks });
      }
      if (p === '/api/wallet/checkout' && m === 'POST') {
        if (!coinsEnabled()) return err(503, 'A loja de moedas ainda não está ativa.');
        const pkg = COIN_PACKAGES.find(x => x.id === body.packageId);
        if (!pkg) return err(400, 'Pacote inválido.');
        const orderId = uid(), origin = env.APP_URL || url.origin;
        await run('INSERT INTO coin_orders(id,user_id,package_id,coins,amount_cents,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
          orderId, me.id, pkg.id, pkg.coins, pkg.amountCents, 'pending', now(), now());
        if (body.method === 'pix') {
          // Pix pela API de Orders (Checkout Transparente): aceita token de
          // teste e de produção; a API de Pagamentos antiga recusava o de teste.
          const amount = (pkg.amountCents / 100).toFixed(2);
          const { ok, data } = await mpFetch('/v1/orders', { method: 'POST',
            headers: { 'x-idempotency-key': orderId },
            body: JSON.stringify({
              type: 'online',
              external_reference: orderId,
              total_amount: amount,
              expiration_time: 'PT30M',
              payer: { email: me.email,
                // no sandbox, APRO simula aprovação automática do Pix de teste
                first_name: env.MP_SANDBOX === '1' ? 'APRO' : (await profileOf(me.id))?.display_name?.split(' ')[0] || 'Cliente' },
              transactions: { payments: [{ amount,
                payment_method: { id: 'pix', type: 'bank_transfer' } }] } }) });
          const pm = data?.transactions?.payments?.[0]?.payment_method;
          if (!ok || !pm?.qr_code) {
            await run("UPDATE coin_orders SET status='failed',updated_at=? WHERE id=?", now(), orderId);
            const detail = data?.message || data?.cause?.[0]?.description || data?.error || '';
            return err(502, `Não foi possível gerar o Pix agora.${detail ? ' Mercado Pago: ' + String(detail).slice(0, 160) : ''}`);
          }
          await run('UPDATE coin_orders SET mp_payment_id=?,updated_at=? WHERE id=?', String(data.id), now(), orderId);
          return json({ orderId, pix: { qrCode: pm.qr_code, qrImage: pm.qr_code_base64 || null,
            ticketUrl: pm.ticket_url || null, expiresInMinutes: 30 } });
        }
        const { ok, data } = await mpFetch('/checkout/preferences', { method: 'POST',
          headers: { 'x-idempotency-key': orderId },
          body: JSON.stringify({
            items: [{ id: pkg.id, title: `VibeConnect — ${pkg.label}`, quantity: 1,
              unit_price: pkg.amountCents / 100, currency_id: 'BRL' }],
            external_reference: orderId,
            notification_url: `${origin}/api/payments/mp/webhook`,
            back_urls: { success: `${origin}/?pagamento=ok`, failure: `${origin}/?pagamento=falhou`,
              pending: `${origin}/?pagamento=pendente` },
            auto_return: 'approved', statement_descriptor: 'VIBECONNECT',
            metadata: { user_id: me.id, package_id: pkg.id } }) });
        if (!ok || !data.init_point) {
          await run("UPDATE coin_orders SET status='failed',updated_at=? WHERE id=?", now(), orderId);
          return err(502, 'Não foi possível abrir o checkout agora. Tente de novo.');
        }
        await run('UPDATE coin_orders SET mp_preference_id=?,updated_at=? WHERE id=?', data.id || null, now(), orderId);
        return json({ orderId, checkoutUrl: data.sandbox_init_point && env.MP_SANDBOX === '1' ? data.sandbox_init_point : data.init_point });
      }
      if (p === '/api/wallet/spend' && m === 'POST') {
        if (!coinsEnabled()) return err(503, 'A loja de moedas ainda não está ativa.');
        const kind = String(body.kind || '');
        if (!COIN_COSTS[kind]) return err(400, 'Item inválido.');
        if (kind === 'superlike') {
          const target = String(body.targetId || '');
          if (!target || target === me.id || !(await profileOf(target))) return err(404, 'Pessoa não encontrada.');
          if (await blockedEither(me.id, target)) return err(403, 'Interação indisponível (bloqueio ativo).');
          const ref = `super:${me.id}:${target}:${new Date().toISOString().slice(0, 10)}`;
          if (!(await spendCoins(me.id, COIN_COSTS.superlike, 'superlike', ref)))
            return err(402, 'Saldo insuficiente ou super curtida já enviada hoje para essa pessoa.');
          await run('INSERT OR IGNORE INTO likes VALUES(?,?,?)', me.id, target, now());
          await run('INSERT OR REPLACE INTO super_likes VALUES(?,?,?)', me.id, target, now());
          await notify(target, 'superlike', 'Você recebeu uma super curtida',
            `${(await profileOf(me.id)).display_name} te mandou uma super curtida.`, { userId: me.id });
          return json({ ok: true, balance: await coinBalance(me.id), mutual: await mutual(me.id, target) });
        }
        const until = new Date(Date.now() + 24 * 3600e3).toISOString();
        const ref = `${kind}:${me.id}:${until.slice(0, 13)}`;
        if (!(await spendCoins(me.id, COIN_COSTS[kind], kind, ref)))
          return err(402, 'Saldo insuficiente. Compre moedas para continuar.');
        await run('INSERT OR REPLACE INTO coin_perks VALUES(?,?,?)', me.id, kind, until);
        return json({ ok: true, balance: await coinBalance(me.id), until });
      }
      if (p === '/api/wallet/likes-me' && m === 'GET') {
        const perk = await first("SELECT until FROM coin_perks WHERE user_id=? AND kind='reveal' AND until>?", me.id, now()).catch(() => null);
        if (!perk) return err(402, 'Ative "ver quem te curtiu" com moedas para revelar.');
        const rows = await all(`SELECT p.*,u.last_seen_at FROM likes l JOIN profiles p ON p.user_id=l.from_id
          JOIN users u ON u.id=p.user_id WHERE l.to_id=? AND u.status='active'
          AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.from_id=? AND b.to_id=l.from_id) OR (b.from_id=l.from_id AND b.to_id=?))
          ORDER BY l.created_at DESC LIMIT 50`, me.id, me.id, me.id);
        const people = [];
        people.push(...await Promise.all(rows.map(r => publicProfile(r, me.id))));
        return json({ people, until: perk.until });
      }
      // ---------- NOTIFICATIONS ----------
      if (p === '/api/notifications' && m === 'GET') {
        const rows = await all('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50', me.id);
        const unread = (await first('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL', me.id)).n;
        return json({ unread, notifications: rows.map(r => ({ id: r.id, type: r.type, title: r.title, body: r.body,
          data: JSON.parse(r.data || '{}'), read: !!r.read_at, at: r.created_at })) });
      }
      if (p === '/api/notifications/read' && m === 'POST') {
        await run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', now(), me.id);
        return json({ ok: true });
      }
      // ---------- ADMIN ----------
      if (p.startsWith('/api/admin/')) {
        if (!['admin', 'moderator'].includes(me.role)) return err(403, 'Acesso administrativo negado.');
        if (p === '/api/admin/overview' && m === 'GET') {
          const n = async q => (await first(q)).n;
          return json({ users: await n('SELECT COUNT(*) n FROM users'),
            activeUsers: await n("SELECT COUNT(*) n FROM users WHERE status='active'"),
            messages: await n('SELECT COUNT(*) n FROM messages'), calls: await n('SELECT COUNT(*) n FROM calls'),
            openReports: await n("SELECT COUNT(*) n FROM reports WHERE status='open'") });
        }
        if (p === '/api/admin/reports' && m === 'GET') {
          const rows = await all('SELECT * FROM reports ORDER BY created_at DESC LIMIT 100');
          const reports = [];
          for (const r of rows) reports.push({ ...r, reporter: (await profileOf(r.reporter_id))?.display_name,
            reported: (await profileOf(r.reported_id))?.display_name });
          return json({ reports });
        }
        if (p === '/api/admin/invites' && m === 'GET') {
          const invites = await all('SELECT id,label,max_uses,uses,expires_at,revoked_at,created_at FROM invites ORDER BY created_at DESC LIMIT 100');
          return json({ invites, inviteOnly: env.INVITE_ONLY === '1' });
        }
        if (p === '/api/admin/invites' && m === 'POST') {
          if (me.role !== 'admin') return err(403, 'Só admin gera convites.');
          const code = 'VIBE-' + [...crypto.getRandomValues(new Uint8Array(4))]
            .map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
          const days = Math.min(90, Math.max(1, Number(body.expiresDays || 14)));
          const inv = { id: uid(), label: String(body.label || '').slice(0, 80),
            maxUses: Math.min(50, Math.max(1, Number(body.maxUses || 1))),
            expiresAt: new Date(Date.now() + days * 86400e3).toISOString() };
          await run('INSERT INTO invites VALUES(?,?,?,?,?,0,?,NULL,?)', inv.id, await sha256(code), inv.label, me.id, inv.maxUses, inv.expiresAt, now());
          await run('INSERT INTO audit VALUES(?,?,?,?,?,?)', uid(), me.id, 'invites.create', inv.id, inv.label, now());
          return json({ invite: { ...inv, code } }, 201);
        }
        const invMatch = p.match(/^\/api\/admin\/invites\/([\w-]+)\/revoke$/);
        if (invMatch && m === 'POST') {
          if (me.role !== 'admin') return err(403, 'Só admin revoga convites.');
          await run('UPDATE invites SET revoked_at=? WHERE id=?', now(), invMatch[1]);
          await run('INSERT INTO audit VALUES(?,?,?,?,?,?)', uid(), me.id, 'invites.revoke', invMatch[1], '', now());
          return json({ ok: true });
        }
        const resetMatch = p.match(/^\/api\/admin\/users\/([\w-]+)\/reset-password$/);
        if (resetMatch && m === 'POST') {
          if (me.role !== 'admin') return err(403, 'Só admin redefine senhas.');
          const temp = 'Vibe-' + [...crypto.getRandomValues(new Uint8Array(6))]
            .map(x => x.toString(16).padStart(2, '0')).join('');
          const info = await run('UPDATE users SET pass=? WHERE id=?', await hashPassword(temp), resetMatch[1]);
          if (!info.meta?.changes) return err(404, 'Usuário não encontrado.');
          await run('DELETE FROM sessions WHERE user_id=?', resetMatch[1]);
          await run('INSERT INTO audit VALUES(?,?,?,?,?,?)', uid(), me.id, 'users.reset-password', resetMatch[1], '', now());
          return json({ temporaryPassword: temp, note: 'Mostrada uma única vez. Envie por canal seguro e peça para trocar em Perfil.' });
        }
        const adm = p.match(/^\/api\/admin\/(reports|users)\/([\w-]+)\/(resolve|suspend|activate)$/);
        if (adm && m === 'POST') {
          const [, kind, target, action] = adm;
          if (kind === 'reports' && action === 'resolve')
            await run("UPDATE reports SET status='resolved',reviewed_by=?,reviewed_at=? WHERE id=?", me.id, now(), target);
          if (kind === 'users' && me.role !== 'admin') return err(403, 'Só admin pode suspender contas.');
          if (kind === 'users' && action === 'suspend')
            await run("UPDATE users SET status='suspended' WHERE id=? AND role<>'admin'", target);
          if (kind === 'users' && action === 'activate')
            await run("UPDATE users SET status='active' WHERE id=?", target);
          await run('INSERT INTO audit VALUES(?,?,?,?,?,?)', uid(), me.id, `${kind}.${action}`, target, String(body.note || '').slice(0, 500), now());
          return json({ ok: true });
        }
        if (p === '/api/admin/users' && m === 'GET') {
          const users = await all(`SELECT u.id,u.email,u.role,u.status,u.created_at,p.display_name
            FROM users u LEFT JOIN profiles p ON p.user_id=u.id ORDER BY u.created_at DESC LIMIT 100`);
          return json({ users });
        }
      }
      return err(404, 'Rota não encontrada.');
    } catch (e) {
      console.error('[vibeconnect-worker]', e?.message);
      return err(500, 'Erro interno. Tente de novo.');
    }
  }
};
