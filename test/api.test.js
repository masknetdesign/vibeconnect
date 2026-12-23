// Testes de integração reais (HTTP + SQLite temporário). Sem mocks de regra de negócio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vc-test-')), 'test.db');
process.env.ADMIN_EMAIL = 'admin@vibe.test';
const { server } = await import('../server.js');
let base;
before(async () => { await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());

function client() {
  let cookie = '';
  return async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-vibeconnect': '1', cookie },
      body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
}
const reg = (c, email, name, extra = {}) => c('POST', '/api/auth/register',
  { email, password: 'senha-forte-123', displayName: name, adult: true, terms: true, city: 'São Paulo', interests: ['música'], ...extra });

test('health e shell público', async () => {
  const r = await fetch(base + '/api/health'); assert.equal(r.status, 200);
  assert.equal((await r.json()).app, 'VibeConnect');
  const home = await fetch(base + '/'); assert.match(await home.text(), /VibeConnect/);
});
test('cadastro exige 18+ e termos; login/logout e isolamento', async () => {
  const a = client();
  assert.equal((await reg(a, 'menor@vibe.test', 'Menor', { adult: false })).status, 400);
  assert.equal((await reg(a, 'semtermos@vibe.test', 'Sem', { terms: false })).status, 400);
  const ok = await reg(a, 'ana@vibe.test', 'Ana'); assert.equal(ok.status, 201);
  assert.equal((await a('GET', '/api/me')).data.profile.displayName, 'Ana');
  const anon = client(); assert.equal((await anon('GET', '/api/me')).status, 401);
  assert.equal((await anon('GET', '/api/discovery')).status, 401);
  assert.equal((await client()('POST', '/api/auth/login', { email: 'ana@vibe.test', password: 'errada' })).status, 401);
});
test('descoberta, curtida mútua, chat idempotente e leitura', async () => {
  const ana = client(), bob = client();
  await ana('POST', '/api/auth/login', { email: 'ana@vibe.test', password: 'senha-forte-123' });
  const bobReg = await reg(bob, 'bob@vibe.test', 'Bob'); const bobId = bobReg.data.id;
  const anaId = (await ana('GET', '/api/me')).data.id;
  let disc = await ana('GET', '/api/discovery'); assert.ok(disc.data.people.some(p => p.id === bobId));
  assert.ok(!disc.data.people.some(p => p.id === anaId), 'não mostra a si mesmo');
  // chat antes da mútua: nenhuma conversa
  assert.equal((await ana('GET', '/api/conversations')).data.conversations.length, 0);
  await ana('POST', `/api/people/${bobId}/like`, { active: true });
  const mutualRes = await bob('POST', `/api/people/${anaId}/like`, { active: true });
  assert.equal(mutualRes.data.mutual, true);
  const convs = (await ana('GET', '/api/conversations')).data.conversations;
  assert.equal(convs.length, 1);
  const cid = convs[0].id;
  const m1 = await ana('POST', `/api/conversations/${cid}/messages`, { body: 'Oi, Bob!', nonce: 'n-1' });
  assert.equal(m1.status, 201);
  const dup = await ana('POST', `/api/conversations/${cid}/messages`, { body: 'Oi, Bob!', nonce: 'n-1' });
  assert.equal(dup.data.deduplicated, true, 'nonce evita duplicata');
  const bobMsgs = await bob('GET', `/api/conversations/${cid}/messages`);
  assert.equal(bobMsgs.data.messages.length, 1);
  await bob('POST', `/api/conversations/${cid}/read`, {});
  const anaMsgs = await ana('GET', `/api/conversations/${cid}/messages`);
  assert.ok(anaMsgs.data.messages[0].readAt, 'recibo de leitura');
  // terceiro não acessa a conversa
  const eve = client(); await reg(eve, 'eve@vibe.test', 'Eve');
  assert.equal((await eve('GET', `/api/conversations/${cid}/messages`)).status, 404);
  globalThis.__ctx = { ana, bob, anaId, bobId, cid };
});
test('chamada: autorização, sinais ordenados/idempotentes, ciclo de vida', async () => {
  const { ana, bob, anaId, bobId } = globalThis.__ctx;
  const eve = client(); await eve('POST', '/api/auth/login', { email: 'eve@vibe.test', password: 'senha-forte-123' });
  assert.equal((await eve('POST', '/api/calls', { to: anaId, kind: 'audio' })).status, 403, 'sem mútua não chama');
  const created = await ana('POST', '/api/calls', { to: bobId, kind: 'video' });
  assert.equal(created.status, 201); const callId = created.data.call.id;
  assert.equal((await ana('POST', '/api/calls', { to: bobId, kind: 'audio' })).status, 409, 'ocupado');
  assert.equal((await ana('POST', `/api/calls/${callId}/accept`, {})).status, 403, 'chamador não aceita a própria');
  assert.equal((await bob('POST', `/api/calls/${callId}/accept`, {})).data.call.status, 'accepted');
  const offer = await ana('POST', `/api/calls/${callId}/signals`, { type: 'offer', payload: { type: 'offer', sdp: 'x' }, generation: 1, clientId: 's1' });
  assert.equal(offer.status, 201);
  const dup = await ana('POST', `/api/calls/${callId}/signals`, { type: 'offer', payload: { type: 'offer', sdp: 'x' }, generation: 1, clientId: 's1' });
  assert.equal(dup.data.deduplicated, true);
  const got = await bob('GET', `/api/calls/${callId}/signals?after=0`);
  assert.equal(got.data.signals.length, 1); assert.equal(got.data.signals[0].type, 'offer');
  assert.equal((await eve('GET', `/api/calls/${callId}/signals?after=0`)).status, 404, 'terceiro não lê sinais');
  // geração obsoleta rejeitada após restart (gen 2)
  await ana('POST', `/api/calls/${callId}/signals`, { type: 'offer', payload: { type: 'offer', sdp: 'y' }, generation: 2, clientId: 's2' });
  assert.equal((await bob('POST', `/api/calls/${callId}/signals`, { type: 'answer', payload: {}, generation: 1, clientId: 's3' })).status, 409);
  assert.equal((await bob('POST', `/api/calls/${callId}/end`, {})).data.call.status, 'ended');
  assert.equal((await bob('POST', `/api/calls/${callId}/end`, {})).data.deduplicated, true, 'encerrar é idempotente');
  const hist = await ana('GET', '/api/calls/history'); assert.ok(hist.data.calls.some(c => c.id === callId));
});
test('bloqueio bilateral some da descoberta e impede interação; denúncia e admin', async () => {
  const { ana, bob, anaId, bobId } = globalThis.__ctx;
  const rep = await ana('POST', `/api/people/${bobId}/report`, { reason: 'Spam', details: 'teste' });
  assert.equal(rep.status, 201);
  assert.equal((await ana('GET', '/api/admin/overview')).status, 403, 'usuário comum não é admin');
  const admin = client(); const adm = await reg(admin, 'admin@vibe.test', 'Admin');
  assert.equal(adm.data.role, 'admin');
  const ov = await admin('GET', '/api/admin/overview'); assert.ok(ov.data.openReports >= 1);
  const reports = await admin('GET', '/api/admin/reports');
  const report = reports.data.reports[0];
  assert.equal((await admin('POST', `/api/admin/reports/${report.id}/resolve`, {})).status, 200);
  await ana('POST', `/api/people/${bobId}/block`, { active: true });
  const disc = await bob('GET', '/api/discovery');
  assert.ok(!disc.data.people.some(p => p.id === anaId), 'bloqueado não vê quem bloqueou');
  assert.equal((await bob('POST', '/api/calls', { to: anaId, kind: 'audio' })).status, 403);
  await ana('POST', `/api/people/${bobId}/block`, { active: false });
});
test('recuperação de senha (dev) e exclusão de conta', async () => {
  const c = client(); await reg(c, 'del@vibe.test', 'Apagar');
  const forgot = await client()('POST', '/api/auth/forgot', { email: 'del@vibe.test' });
  assert.ok(forgot.data.devToken, 'token dev apenas fora de produção');
  assert.equal((await client()('POST', '/api/auth/reset', { token: forgot.data.devToken, password: 'nova-senha-456' })).status, 200);
  const c2 = client();
  assert.equal((await c2('POST', '/api/auth/login', { email: 'del@vibe.test', password: 'nova-senha-456' })).status, 200);
  assert.equal((await c2('DELETE', '/api/me', { password: 'errada' })).status, 401);
  assert.equal((await c2('DELETE', '/api/me', { password: 'nova-senha-456' })).status, 200);
  assert.equal((await client()('POST', '/api/auth/login', { email: 'del@vibe.test', password: 'nova-senha-456' })).status, 401);
});
test('perfil invisível sai da descoberta; notificações', async () => {
  const { bob, bobId } = globalThis.__ctx;
  const ana = client(); await ana('POST', '/api/auth/login', { email: 'ana@vibe.test', password: 'senha-forte-123' });
  await bob('PUT', '/api/me', { visible: false });
  assert.ok(!(await ana('GET', '/api/discovery')).data.people.some(p => p.id === bobId));
  await bob('PUT', '/api/me', { visible: true });
  const notifs = await bob('GET', '/api/notifications');
  assert.ok(notifs.data.notifications.length >= 1);
});

test('beta fechado: cadastro só com convite válido, uso único e revogação', async () => {
  process.env.INVITE_ONLY = '1';
  try {
    const semConvite = await reg(client(), 'sem@vibe.test', 'Sem Convite');
    assert.equal(semConvite.status, 403);
    const admin = client();
    await admin('POST', '/api/auth/login', { email: 'admin@vibe.test', password: 'senha-forte-123' });
    const criado = await admin('POST', '/api/admin/invites', { label: 'Convidada Teste' });
    assert.equal(criado.status, 201);
    const code = criado.data.invite.code;
    assert.match(code, /^VIBE-[0-9A-F]{8}$/);
    const comConvite = await reg(client(), 'convidada@vibe.test', 'Convidada', { inviteCode: code });
    assert.equal(comConvite.status, 201);
    const reuso = await reg(client(), 'outra@vibe.test', 'Outra', { inviteCode: code });
    assert.equal(reuso.status, 403, 'convite de uso único não reutiliza');
    const lista = await admin('GET', '/api/admin/invites');
    assert.ok(lista.data.invites.some(i => i.label === 'Convidada Teste' && i.uses === 1));
    assert.ok(!JSON.stringify(lista.data).includes(code), 'código em claro não volta na listagem');
    const c2 = await admin('POST', '/api/admin/invites', { label: 'Revogar' });
    await admin('POST', `/api/admin/invites/${c2.data.invite.id}/revoke`, {});
    const revogado = await reg(client(), 'rev@vibe.test', 'Rev', { inviteCode: c2.data.invite.code });
    assert.equal(revogado.status, 403);
  } finally { delete process.env.INVITE_ONLY; }
});
