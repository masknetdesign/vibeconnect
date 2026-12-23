// Testa o Worker da Cloudflare com um adaptador D1 sobre node:sqlite
// (mesma interface prepare/bind/first/all/run; SQL real da migration).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../cloudflare/worker.js';

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(fs.readFileSync(new URL('../cloudflare/migrations/0001_init.sql', import.meta.url), 'utf8'));
const DB = {
  prepare(sql) {
    return {
      _args: [],
      bind(...args) { this._args = args; return this; },
      async first() { return sqlite.prepare(sql).get(...this._args) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this._args) }; },
      async run() {
        const info = sqlite.prepare(sql).run(...this._args);
        return { meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
      }
    };
  }
};
const env = { DB, INVITE_ONLY: '1', ADMIN_EMAIL: 'admin@vibe.test',
  ASSETS: { fetch: async () => new Response('shell') } };

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await worker.fetch(new Request('https://vibeconnect.workers.dev' + path, {
      method, headers: { 'content-type': 'application/json', 'x-vibeconnect': '1', cookie },
      body: body ? JSON.stringify(body) : undefined }), env);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
}
const reg = (c, email, name, extra = {}) => c('POST', '/api/auth/register',
  { email, password: 'senha-forte-123', displayName: name, adult: true, terms: true, city: 'São Paulo', interests: ['música'], ...extra });

let admin, ana, bob, anaId, bobId;
before(async () => {
  admin = client();
  // Bootstrap: primeiro cadastro com o ADMIN_EMAIL entra sem convite (banco vazio).
  const a = await reg(admin, 'admin@vibe.test', 'Admin');
  assert.equal(a.status, 201);
  assert.equal(a.data.role, 'admin');
});

test('health/config sem TURN configurado = só STUN, sem vazar segredo', async () => {
  const h = await client()('GET', '/api/health');
  assert.equal(h.data.runtime, 'cloudflare-workers');
  assert.equal(h.data.inviteOnly, true);
  const cfg = await admin('GET', '/api/config');
  assert.equal(cfg.data.turnConfigured, false);
  assert.ok(cfg.data.iceServers.every(s => String(s.urls).startsWith('stun:')));
});
test('beta fechado: sem convite 403, com convite entra, reuso 403', async () => {
  ana = client();
  assert.equal((await reg(ana, 'ana@vibe.test', 'Ana')).status, 403);
  const inv = await admin('POST', '/api/admin/invites', { label: 'Ana' });
  assert.equal(inv.status, 201);
  const ok = await reg(ana, 'ana@vibe.test', 'Ana', { inviteCode: inv.data.invite.code });
  assert.equal(ok.status, 201); anaId = ok.data.id;
  assert.equal((await reg(client(), 'x@vibe.test', 'Xuxa', { inviteCode: inv.data.invite.code })).status, 403);
  const inv2 = await admin('POST', '/api/admin/invites', { label: 'Bob' });
  bob = client();
  const ok2 = await reg(bob, 'bob@vibe.test', 'Bob', { inviteCode: inv2.data.invite.code });
  assert.equal(ok2.status, 201); bobId = ok2.data.id;
});
test('descoberta, mútua, chat idempotente e isolamento', async () => {
  const disc = await ana('GET', '/api/discovery');
  assert.ok(disc.data.people.some(p => p.id === bobId));
  assert.ok(!disc.data.people.some(p => p.id === anaId));
  await ana('POST', `/api/people/${bobId}/like`, { active: true });
  const mut = await bob('POST', `/api/people/${anaId}/like`, { active: true });
  assert.equal(mut.data.mutual, true);
  const convs = (await ana('GET', '/api/conversations')).data.conversations;
  assert.equal(convs.length, 1);
  const cid = convs[0].id;
  assert.equal((await ana('POST', `/api/conversations/${cid}/messages`, { body: 'Oi!', nonce: 'n1' })).status, 201);
  const dup = await ana('POST', `/api/conversations/${cid}/messages`, { body: 'Oi!', nonce: 'n1' });
  assert.equal(dup.data.deduplicated, true);
  const msgs = await bob('GET', `/api/conversations/${cid}/messages`);
  assert.equal(msgs.data.messages.length, 1);
  assert.equal((await client()('GET', `/api/conversations/${cid}/messages`)).status, 401);
  globalThis.__cid = cid;
});
test('chamada: sinalização autorizada, geração obsoleta, fim idempotente', async () => {
  const created = await ana('POST', '/api/calls', { to: bobId, kind: 'video' });
  assert.equal(created.status, 201);
  const callId = created.data.call.id;
  const pending = await bob('GET', '/api/calls/pending');
  assert.equal(pending.data.call.id, callId);
  assert.equal((await bob('POST', `/api/calls/${callId}/accept`, {})).data.call.status, 'accepted');
  await ana('POST', `/api/calls/${callId}/signals`, { type: 'offer', payload: { type: 'offer', sdp: 'x' }, generation: 2, clientId: 's1' });
  assert.equal((await bob('POST', `/api/calls/${callId}/signals`,
    { type: 'answer', payload: {}, generation: 1, clientId: 's2' })).status, 409);
  const got = await bob('GET', `/api/calls/${callId}/signals?after=0`);
  assert.equal(got.data.signals.length, 1);
  assert.equal((await bob('POST', `/api/calls/${callId}/end`, {})).data.call.status, 'ended');
  assert.equal((await bob('POST', `/api/calls/${callId}/end`, {})).data.deduplicated, true);
});
test('login com PBKDF2, bloqueio bilateral e admin', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/auth/login', { email: 'ana@vibe.test', password: 'errada' })).status, 401);
  assert.equal((await c('POST', '/api/auth/login', { email: 'ana@vibe.test', password: 'senha-forte-123' })).status, 200);
  await ana('POST', `/api/people/${bobId}/block`, { active: true });
  assert.ok(!(await bob('GET', '/api/discovery')).data.people.some(p => p.id === anaId));
  assert.equal((await bob('POST', '/api/calls', { to: anaId, kind: 'audio' })).status, 403);
  await ana('POST', `/api/people/${bobId}/block`, { active: false });
  assert.equal((await ana('GET', '/api/admin/overview')).status, 403);
  assert.ok((await admin('GET', '/api/admin/overview')).data.users >= 3);
});
