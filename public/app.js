'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = { me: null, view: 'home', config: null, conversation: null, events: null, call: null };
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3600); }
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', 'x-vibeconnect': '1', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo deu errado. Tente de novo.');
  return data;
}
const initials = name => (name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const avatarHtml = (p, small = false) => p?.avatar
  ? `<img class="avatar ${small ? 'small' : ''}" src="${p.avatar}" alt="Foto de ${esc(p.displayName)}">`
  : `<div class="avatar ${small ? 'small' : ''}" aria-hidden="true">${esc(initials(p?.displayName))}</div>`;
const icon = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const fmtTime = iso => iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

// ---------- tema / PWA ----------
function applyTheme(t) { document.documentElement.dataset.theme = t; localStorage.setItem('vc-theme', t); $('#btn-theme').innerHTML = icon(t === 'dark' ? 'sun' : 'moon'); }
applyTheme(localStorage.getItem('vc-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#btn-theme').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
addEventListener('offline', () => toast('Você está offline. Algumas ações vão esperar a conexão voltar.'));
addEventListener('online', () => toast('Conexão de volta.'));

// ---------- modal ----------
function modal(html) {
  $('#modal-root').innerHTML = `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  $('.modal-back').addEventListener('click', e => { if (e.target.classList.contains('modal-back')) closeModal(); });
  $('.modal [data-close]')?.addEventListener('click', closeModal);
}
const closeModal = () => { $('#modal-root').innerHTML = ''; };
const LEGAL = {
  termos: `<h2>Termos de Uso (minuta)</h2><p class="muted">Versão 2026-12-23-v1 · minuta pendente de revisão jurídica — não é documento final de produção.</p>
  <p>O VibeConnect é uma plataforma social <strong>apenas para maiores de 18 anos</strong>. Ao usar, você declara ter 18+ e concorda em: tratar pessoas com respeito; não assediar, ameaçar, fraudar ou se passar por outra pessoa; não publicar conteúdo ilegal, exploração de menores ou spam; não compartilhar dados pessoais de terceiros.</p>
  <p>Você pode bloquear e denunciar qualquer pessoa. Contas que violarem estas regras podem ser suspensas. Chamadas não são gravadas por padrão. Recursos pagos, se lançados, terão preços e condições exibidos antes da compra; segurança essencial (bloqueio/denúncia) nunca fica atrás de paywall.</p>`,
  privacidade: `<h2>Privacidade e LGPD (minuta)</h2><p class="muted">Minuta pendente de revisão jurídica e de confirmação do controlador, contato e prazos de retenção.</p>
  <p>Coletamos: e-mail e senha (com hash), perfil que você preencher, mensagens e metadados de chamadas necessários para operar o serviço. Não exibimos seu e-mail, data de nascimento nem localização precisa na descoberta. Fotos ficam visíveis conforme suas configurações de visibilidade.</p>
  <p>Você pode editar seu perfil, ocultar-se da descoberta e excluir sua conta em Perfil → Configurações. Para direitos de acesso/correção/exclusão, use os canais oficiais quando publicados. Não anunciamos criptografia de ponta a ponta do chat; chamadas WebRTC usam transporte criptografado (DTLS-SRTP).</p>`,
  comunidade: `<h2>Diretrizes da comunidade</h2><p>Respeito primeiro: consentimento importa em toda conversa e chamada. Não insista após um “não”, não envie conteúdo íntimo sem consentimento, não peça dinheiro nem dados bancários. Denuncie e bloqueie quem violar — a moderação analisa denúncias registradas no sistema.</p>`
};
function showLegal(kind) { modal(`${LEGAL[kind]}<button class="btn block" data-close>Entendi</button>`); }

// ---------- autenticação ----------
function renderAuth(mode = 'login', note = '') {
  $('#topbar').hidden = true; $('#bottomnav').hidden = true;
  const resetToken = new URLSearchParams(location.search).get('reset');
  if (resetToken) mode = 'reset';
  const inviteOnly = state.config?.inviteOnly !== false;
  const tsKey = state.config?.turnstileSiteKey || '';
  window.__tsToken = '';
  $('#main').innerHTML = `
  <section class="hero">
  <div class="wordmark"><span class="logo">v<i>.</i></span><strong>vibe<em>connect</em></strong></div>
  <p class="eyebrow">${inviteOnly ? 'Beta fechado · só com convite · 18+' : 'Aberto para novos membros · 18+'}</p>
  <h1>Gente de verdade,<br><em>conversa</em> de verdade.</h1>
  <p>Sem perfil fake, sem robô fingindo interesse. Você descobre pessoas, a curtida é mútua, e aí sim abre o chat e a chamada de voz ou vídeo.</p></section>
  <section class="card auth-card">
    ${note ? `<div class="error" role="alert">${esc(note)}</div>` : ''}<div id="auth-error"></div>
    ${mode === 'login' ? `<h2>Entrar</h2><form id="f-login">
      <label for="email">E-mail</label><input id="email" type="email" autocomplete="email" required>
      <label for="password">Senha</label><input id="password" type="password" autocomplete="current-password" required>
      <button class="btn block">Entrar</button></form>
      <p class="muted">Ainda não tem conta? <button class="link" id="go-register">${inviteOnly ? 'Criar conta com convite' : 'Criar conta grátis'}</button><br>
      <button class="link" id="go-forgot">Esqueci minha senha</button></p>`
    : mode === 'register' ? `<h2>Criar conta</h2><form id="f-register">
      <label for="name">Como quer ser chamado(a)?</label><input id="name" maxlength="60" autocomplete="name" required>
      <label for="email">E-mail</label><input id="email" type="email" autocomplete="email" required>
      <label for="password">Senha (mín. 8 caracteres)</label><input id="password" type="password" autocomplete="new-password" minlength="8" required>
      ${inviteOnly ? `<label for="invite">Código de convite (beta fechado)</label><input id="invite" placeholder="VIBE-XXXXXXXX" value="${esc(new URLSearchParams(location.search).get('convite') || '')}" autocomplete="off">` : ''}
      <label for="city">Cidade (opcional)</label><input id="city" maxlength="60" placeholder="Ex.: São Paulo">
      <label for="interests">Interesses (separados por vírgula)</label><input id="interests" placeholder="música, cinema, viagens">
      <label class="check"><input id="adult" type="checkbox" required><span>Declaro que tenho <strong>18 anos ou mais</strong>.</span></label>
      <label class="check"><input id="terms" type="checkbox" required><span>Aceito os <button type="button" class="link" data-legal="termos">Termos</button>, a <button type="button" class="link" data-legal="privacidade">Privacidade</button> e as <button type="button" class="link" data-legal="comunidade">Diretrizes</button>.</span></label>
      <label class="check"><input id="discovery" type="checkbox" checked><span>Quero aparecer na descoberta para outras pessoas.</span></label>
      ${tsKey ? '<div id="turnstile-box" style="margin-top:16px"></div>' : ''}
      <button class="btn block">Criar minha conta</button></form>
      <p class="muted">Já tem conta? <button class="link" id="go-login">Entrar</button></p>`
    : mode === 'forgot' ? `<h2>Recuperar senha</h2><form id="f-forgot">
      <label for="email">Seu e-mail</label><input id="email" type="email" required>
      <button class="btn block">Enviar instruções</button></form><div id="forgot-result"></div>
      <p><button class="link" id="go-login">Voltar para entrar</button></p>`
    : `<h2>Nova senha</h2><form id="f-reset">
      <label for="token">Código de recuperação</label><input id="token" value="${esc(resetToken || '')}" required>
      <label for="password">Nova senha (mín. 8)</label><input id="password" type="password" minlength="8" required>
      <button class="btn block">Salvar nova senha</button></form>`}
  </section>`;
  document.querySelectorAll('[data-legal]').forEach(b => b.onclick = () => showLegal(b.dataset.legal));
  if (mode === 'register' && tsKey) {
    const renderTs = () => window.turnstile?.render('#turnstile-box',
      { sitekey: tsKey, callback: t => { window.__tsToken = t; }, 'expired-callback': () => { window.__tsToken = ''; } });
    if (window.turnstile) renderTs();
    else { const sc = document.createElement('script');
      sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      sc.async = true; sc.onload = renderTs; document.head.appendChild(sc); }
  }
  const go = (id, m) => { const el = $(id); if (el) el.onclick = () => renderAuth(m); };
  go('#go-register', 'register'); go('#go-login', 'login'); go('#go-forgot', 'forgot');
  const fail = e => { $('#auth-error').innerHTML = `<div class="error" role="alert">${esc(e.message)}</div>`; };
  $('#f-login')?.addEventListener('submit', async e => { e.preventDefault();
    try { state.me = await api('/api/auth/login', { method: 'POST', body: { email: $('#email').value, password: $('#password').value } }); enterApp(); } catch (err) { fail(err); } });
  $('#f-register')?.addEventListener('submit', async e => { e.preventDefault();
    try { state.me = await api('/api/auth/register', { method: 'POST', body: { displayName: $('#name').value, email: $('#email').value, password: $('#password').value,
      city: $('#city').value, interests: $('#interests').value.split(',').map(s => s.trim()).filter(Boolean),
      adult: $('#adult').checked, terms: $('#terms').checked, discoveryOptIn: $('#discovery').checked, inviteCode: $('#invite')?.value || '', turnstileToken: window.__tsToken || '' } });
      toast('Conta criada. Complete seu perfil para aparecer na descoberta.'); enterApp('profile'); } catch (err) { fail(err); } });
  $('#f-forgot')?.addEventListener('submit', async e => { e.preventDefault();
    try { const r = await api('/api/auth/forgot', { method: 'POST', body: { email: $('#email').value } });
      $('#forgot-result').innerHTML = `<div class="card"><p>${esc(r.message)}</p>${r.devToken ? `<p class="muted">${esc(r.devNote)}</p><p>Código (dev): <code>${esc(r.devToken)}</code></p><button class="btn" id="go-reset">Usar código</button>` : ''}</div>`;
      $('#go-reset')?.addEventListener('click', () => { history.replaceState({}, '', '/?reset=' + encodeURIComponent(r.devToken)); renderAuth('reset'); });
    } catch (err) { fail(err); } });
  $('#f-reset')?.addEventListener('submit', async e => { e.preventDefault();
    try { await api('/api/auth/reset', { method: 'POST', body: { token: $('#token').value, password: $('#password').value } });
      history.replaceState({}, '', '/'); renderAuth('login'); toast('Senha alterada. Faça login.'); } catch (err) { fail(err); } });
}

// ---------- app shell ----------
function enterApp(view = 'home') {
  const pay = new URLSearchParams(location.search).get('pagamento');
  if (pay) { history.replaceState({}, '', '/');
    setTimeout(() => toast(pay === 'ok' ? 'Pagamento aprovado! As moedas entram em instantes — confira em Perfil → Carteira.'
      : pay === 'pendente' ? 'Pagamento pendente. Assim que confirmar, as moedas entram na carteira.'
      : 'Pagamento não concluído. Nenhuma cobrança foi feita.'), 600);
    view = 'profile'; }
  $('#topbar').hidden = false; $('#bottomnav').hidden = false;
  document.querySelectorAll('#bottomnav button').forEach(b => b.onclick = () => show(b.dataset.view));
  connectEvents(); refreshBadges(); checkPendingCall();
  show(view);
}
async function show(view) {
  state.view = view; state.conversation = null;
  document.querySelectorAll('#bottomnav button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('#main').innerHTML = '<div class="loading"><div class="spinner"></div><p>Carregando…</p></div>';
  try { await ({ home: viewHome, discover: viewDiscover, chats: viewChats, calls: viewCalls, profile: viewProfile }[view] || viewHome)(); }
  catch (e) { $('#main').innerHTML = `<div class="card"><h2>Ops</h2><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Tentar de novo</button></div>`; }
}
async function refreshBadges() {
  try { const [n, c, w] = await Promise.all([api('/api/notifications'), api('/api/conversations'), api('/api/wallet').catch(() => null)]);
    const nb = $('#notif-badge'); nb.hidden = !n.unread; nb.textContent = n.unread;
    const unread = c.conversations.reduce((a, x) => a + x.unread, 0);
    const cb = $('#chat-badge'); cb.hidden = !unread; cb.textContent = unread;
    if (w) { $('#coins-balance').textContent = w.enabled || w.balance ? `${w.balance} moedas` : 'Moedas';
      $('#btn-coins').hidden = !w.enabled && !w.balance; }
  } catch {}
}

async function openBuyCoins() {
  let w; try { w = await api('/api/wallet'); } catch (e) { return toast(e.message); }
  if (!w.enabled) return toast('Loja de moedas em breve.');
  const fmt = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  modal(`<h2>Comprar moedas</h2>
    <p class="muted">Saldo atual: <strong>${w.balance} moedas</strong>. Sem curtida mútua: conversa 5 moedas, áudio 2/min, vídeo 5/min. Com mútua, tudo grátis.</p>
    <div class="wallet-packages">${w.packages.map(pkg =>
      `<button class="btn secondary wallet-pack" data-buy-popup="${pkg.id}"><strong>${pkg.coins} moedas</strong><span>${fmt(pkg.amountCents)}</span></button>`).join('')}</div>
    <p class="muted">Toque num pacote para pagar com Pix aqui mesmo, ou <button class="linklike" id="buy-card-popup">pagar com cartão</button>.</p>
    <p class="muted">Pagamento via Mercado Pago. Moedas são para uso no app, sem saque.</p>
    <button class="btn block" data-close>Fechar</button>`);
  document.querySelectorAll('[data-buy-popup]').forEach(b => b.onclick = async () => {
    try { const r = await api('/api/wallet/checkout', { method: 'POST', body: { packageId: b.dataset.buyPopup, method: 'pix' } });
      showPix(r.pix, r.orderId); } catch (e) { toast(e.message); } });
  $('#buy-card-popup').onclick = () => {
    modal(`<h2>Pagar com cartão</h2><p class="muted">Escolha o pacote — o pagamento abre no Mercado Pago.</p>
      ${w.packages.map(pkg => `<button class="btn secondary block" data-buy-card-popup="${pkg.id}">${pkg.coins} moedas · ${fmt(pkg.amountCents)}</button>`).join('')}
      <button class="btn block" data-close>Cancelar</button>`);
    document.querySelectorAll('[data-buy-card-popup]').forEach(b => b.onclick = async () => {
      try { const r = await api('/api/wallet/checkout', { method: 'POST', body: { packageId: b.dataset.buyCardPopup } });
        location.href = r.checkoutUrl; } catch (e) { toast(e.message); } });
  };
}
$('#btn-coins').onclick = openBuyCoins;
$('#btn-notifications').onclick = async () => {
  const { notifications } = await api('/api/notifications');
  modal(`<h2>Notificações</h2>${notifications.length ? notifications.map(n => `<div class="card"><strong>${esc(n.title)}</strong><p>${esc(n.body)}</p><small class="muted">${fmtTime(n.at)}${n.read ? '' : ' · nova'}</small></div>`).join('') : '<p class="empty">Nenhuma notificação ainda.</p>'}
  <button class="btn block" data-close>Fechar</button>`);
  await api('/api/notifications/read', { method: 'POST', body: {} }); refreshBadges();
};
function openPhotoViewer(photos, start = 0) {
  let i = start, scale = 1, tx = 0, ty = 0;
  const el = document.createElement('div'); el.className = 'photo-viewer';
  el.innerHTML = `<button class="pv-close" aria-label="Fechar">×</button>
    ${photos.length > 1 ? '<button class="pv-prev" aria-label="Anterior">‹</button><button class="pv-next" aria-label="Próxima">›</button>' : ''}
    <img alt="Foto ampliada">
    <div class="pv-bar"><button class="pv-zoom">Ampliar</button><span class="pv-count"></span></div>`;
  document.body.appendChild(el);
  const img = el.querySelector('img'), count = el.querySelector('.pv-count'), zoomBtn = el.querySelector('.pv-zoom');
  const render = () => { img.src = photos[i]; count.textContent = `${i + 1}/${photos.length}`;
    img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`;
    zoomBtn.textContent = scale > 1 ? 'Reduzir' : 'Ampliar'; };
  const setScale = v => { scale = v; if (scale === 1) { tx = ty = 0; } render(); };
  zoomBtn.onclick = () => setScale(scale > 1 ? 1 : 2.2);
  img.ondblclick = () => setScale(scale > 1 ? 1 : 2.2);
  let lastTap = 0;
  img.addEventListener('touchend', e => { const now = Date.now();
    if (now - lastTap < 300) { e.preventDefault(); setScale(scale > 1 ? 1 : 2.2); } lastTap = now; });
  let drag = null;
  img.addEventListener('pointerdown', e => { if (scale > 1) drag = { x: e.clientX - tx, y: e.clientY - ty }; });
  img.addEventListener('pointermove', e => { if (drag) { tx = e.clientX - drag.x; ty = e.clientY - drag.y; render(); } });
  img.addEventListener('pointerup', () => drag = null);
  el.querySelector('.pv-close').onclick = () => el.remove();
  el.onclick = e => { if (e.target === el) el.remove(); };
  const prev = el.querySelector('.pv-prev'), next = el.querySelector('.pv-next');
  if (prev) prev.onclick = () => { i = (i - 1 + photos.length) % photos.length; setScale(1); };
  if (next) next.onclick = () => { i = (i + 1) % photos.length; setScale(1); };
  render();
}
function personCard(p) {
  const photos = p.photos?.length ? p.photos : (p.avatar ? [p.avatar] : []);
  return `<article class="card person">${avatarHtml(p)}
    ${photos.length > 1 ? `<div class="thumbs">${photos.map((ph, i) => `<button class="thumb ${i === 0 ? 'on' : ''}" data-photo="${esc(ph)}" aria-label="Foto ${i + 1} de ${esc(p.displayName)}"><img src="${esc(ph)}" alt=""></button>`).join('')}</div>` : ''}
    <h3>${esc(p.displayName)} <span class="dot ${p.online ? 'on' : ''}" title="${p.online ? 'Online agora' : 'Offline'}"></span></h3>
    <p class="meta">${esc([p.city, p.state].filter(Boolean).join(' · ') || 'Brasil')} · ${{ available: 'Disponível', busy: 'Ocupado(a)', away: 'Ausente' }[p.availability] || ''}</p>
    ${p.bio ? `<p class="bio">${esc(p.bio)}</p>` : ''}
    <div class="chips">${p.interests.map(i => `<span class="chip">${esc(i)}</span>`).join('')}</div>
    ${p.mutual ? '<span class="mutual-tag">Conexão mútua — já podem conversar</span>' : p.likesMe ? '<p class="muted">Curtiu você — curta de volta para conversar.</p>' : ''}
    <div class="actions">
      <button class="btn" data-act="like" data-id="${p.id}">${icon('heart')}${p.liked ? 'Curtido' : 'Curtir'}</button>
      <button class="btn secondary" data-act="favorite" data-id="${p.id}">${icon('star')}${p.favorite ? 'Favorito' : 'Favoritar'}</button>
      ${!p.mutual ? `<button class="btn secondary" data-act="superlike" data-id="${p.id}">Super curtida · 10 moedas</button>` : ''}
      <button class="btn secondary" data-act="chat" data-id="${p.id}">${icon('chat')}Chat</button>
      <button class="btn secondary" data-act="audio" data-id="${p.id}">${icon('phone')}Voz</button>
      <button class="btn secondary" data-act="video" data-id="${p.id}">${icon('video')}Vídeo</button>
      <button class="btn secondary" data-act="more" data-id="${p.id}" data-name="${esc(p.displayName)}">•••</button>
    </div></article>`;
}
function bindPersonActions(people, rerender) {
  document.querySelectorAll('[data-photo]').forEach(t => t.onclick = () => {
    const card = t.closest('.person'); const main = card?.querySelector('img.avatar');
    if (main) main.src = t.dataset.photo;
    card?.querySelectorAll('.thumb').forEach(x => x.classList.toggle('on', x === t));
  });
  document.querySelectorAll('.person img.avatar').forEach(img => {
    img.style.cursor = 'zoom-in'; img.title = 'Toque para ampliar';
    img.onclick = () => {
      const card = img.closest('.person');
      const thumbs = [...card.querySelectorAll('[data-photo]')];
      const photos = thumbs.length ? thumbs.map(t => t.dataset.photo) : [img.src];
      const idx = Math.max(0, photos.indexOf(img.src));
      openPhotoViewer(photos, idx);
    };
  });
  const byId = Object.fromEntries(people.map(p => [p.id, p]));
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
    const p = byId[b.dataset.id]; const act = b.dataset.act;
    try {
      if (act === 'like' || act === 'favorite') {
        const active = act === 'like' ? !p.liked : !p.favorite;
        const r = await api(`/api/people/${p.id}/${act}`, { method: 'POST', body: { active } });
        toast(act === 'like' && r.mutual ? `Conexão mútua com ${p.displayName}. Chat e chamadas liberados.` : active ? 'Feito!' : 'Removido.');
        rerender();
      } else if (act === 'superlike') {
        const r = await api('/api/wallet/spend', { method: 'POST', body: { kind: 'superlike', targetId: p.id } });
        toast(r.mutual ? 'Super curtida enviada — e é mútua! Chat liberado.' : `Super curtida enviada. Saldo: ${r.balance} moedas.`);
        rerender();
      } else if ((act === 'chat' || act === 'audio' || act === 'video') && !p.mutual
          && (p.viewerBalance || 0) < { chat: 5, audio: 2, video: 5 }[act]) {
        // sem mútua e sem saldo suficiente: oferece comprar moedas
        modal(`<h2>Libere chat e chamadas</h2>
          <p>Com curtida mútua é grátis. Sem mútua: abrir conversa custa <strong>5 moedas</strong>, áudio <strong>2 moedas/min</strong> e vídeo <strong>5 moedas/min</strong>. Seu saldo: ${p.viewerBalance || 0} moedas.</p>
          <button class="btn block" id="m-buy-coins">Comprar moedas</button>
          <button class="btn secondary block" data-close>Agora não</button>`);
        $('#m-buy-coins').onclick = () => openBuyCoins();
      } else if (act === 'chat') openChatWith(p);
      else if (act === 'audio' || act === 'video') startCall(p, act);
      else if (act === 'more') modal(`<h2>${esc(p.displayName)}</h2>
        <button class="btn secondary block" id="m-report">${icon('flag')}Denunciar</button>
        <button class="btn danger block" id="m-block">${icon('ban')}Bloquear</button>
        <button class="btn block" data-close>Cancelar</button>`);
      $('#m-block')?.addEventListener('click', async () => { await api(`/api/people/${p.id}/block`, { method: 'POST', body: { active: true } }); closeModal(); toast(`${p.displayName} bloqueado(a). Vocês não verão um ao outro.`); rerender(); });
      $('#m-report')?.addEventListener('click', () => {
        modal(`<h2>Denunciar ${esc(p.displayName)}</h2><label for="rep-reason">Motivo</label>
        <select id="rep-reason"><option>Assédio ou desrespeito</option><option>Conteúdo íntimo sem consentimento</option><option>Fraude ou golpe</option><option>Perfil falso</option><option>Menor de idade (suspeita)</option><option>Spam</option><option>Outro</option></select>
        <label for="rep-details">Detalhes (opcional)</label><textarea id="rep-details" maxlength="1000" rows="4"></textarea>
        <button class="btn block" id="rep-send">Enviar denúncia</button><button class="btn secondary block" data-close>Cancelar</button>`);
        $('#rep-send').onclick = async () => { const r = await api(`/api/people/${p.id}/report`, { method: 'POST', body: { reason: $('#rep-reason').value, details: $('#rep-details').value } }); closeModal(); toast(r.message); };
      });
    } catch (e) { toast(e.message); }
  });
}
async function viewHome() {
  const [{ connections }, disc] = await Promise.all([api('/api/connections'), api('/api/discovery')]);
  const name = state.me.profile.displayName.split(' ')[0];
  $('#main').innerHTML = `<section class="home-head"><h1>Olá, ${esc(name)}.</h1>
    <p>${connections.length ? `Você tem ${connections.length} ${connections.length === 1 ? 'conexão' : 'conexões'}.` : 'Curta pessoas em Descobrir — quando a curtida for mútua, chat e chamadas são liberados.'}</p></section>
    ${connections.length ? `<h2>Suas conexões</h2><div class="grid">${connections.map(personCard).join('')}</div>` : ''}
    <h2>Para você conhecer</h2>
    ${disc.people.length ? `<div class="grid">${disc.people.slice(0, 6).map(personCard).join('')}</div>`
      : '<div class="card empty">Ainda não há outras pessoas visíveis por aqui.<br>Convide amigos para criar conta e aparecerem na descoberta — sem usuários fictícios.</div>'}`;
  bindPersonActions([...connections, ...disc.people], () => show('home'));
}
async function viewDiscover() {
  $('#main').innerHTML = `<h1>Descobrir</h1><div class="card"><div class="filters">
    <input id="f-q" placeholder="Buscar nome, bio, cidade…" aria-label="Buscar">
    <input id="f-interest" placeholder="Interesse (ex.: música)" aria-label="Interesse">
    <input id="f-city" placeholder="Cidade" aria-label="Cidade">
    <select id="f-avail" aria-label="Disponibilidade"><option value="">Qualquer disponibilidade</option><option value="available">Disponível</option><option value="busy">Ocupado(a)</option><option value="away">Ausente</option></select>
    </div><button class="btn block" id="f-go">Buscar pessoas reais</button></div><div id="disc-results"></div>`;
  const load = async () => {
    const qs = new URLSearchParams({ q: $('#f-q').value, interest: $('#f-interest').value, city: $('#f-city').value, availability: $('#f-avail').value });
    const { people, total } = await api('/api/discovery?' + qs);
    $('#disc-results').innerHTML = people.length
      ? `<p class="muted">${total} ${total === 1 ? 'pessoa encontrada' : 'pessoas encontradas'} (interesses em comum primeiro)</p><div class="grid">${people.map(personCard).join('')}</div>`
      : '<div class="card empty">Ninguém encontrado com esses filtros. Tente ampliar a busca.</div>';
    bindPersonActions(people, load);
  };
  $('#f-go').onclick = load; await load();
}
async function viewChats() {
  const { conversations } = await api('/api/conversations');
  $('#main').innerHTML = `<h1>Conversas</h1>${conversations.length ? conversations.map(c => `
    <button class="list-item" data-conv="${c.id}">${avatarHtml(c.person, true)}
    <span class="grow"><strong>${esc(c.person.displayName)}</strong> <span class="dot ${c.person.online ? 'on' : ''}"></span><br>
    <span class="muted truncate">${c.lastMessage ? esc((c.lastMessage.mine ? 'Você: ' : '') + c.lastMessage.body) : 'Vocês ainda não conversaram. Diga oi.'}</span></span>
    ${c.unread ? `<span class="badge" style="position:static">${c.unread}</span>` : ''}</button>`).join('')
    : '<div class="card empty">Nenhuma conversa ainda.<br>Quando você e outra pessoa se curtirem, a conversa aparece aqui.</div>'}`;
  document.querySelectorAll('[data-conv]').forEach(b => b.onclick = () => {
    const c = conversations.find(x => x.id === b.dataset.conv); openChat(c.id, c.person);
  });
}
async function openChatWith(person) {
  try {
    const r = await api('/api/conversations', { method: 'POST', body: { to: person.id } });
    openChat(r.conversationId, person);
  } catch (e) { toast(e.message); }
}
async function openChat(convId, person) {
  state.conversation = convId;
  $('#main').innerHTML = `<button class="link" id="chat-back">← Conversas</button>
    <div class="card"><div class="row">${avatarHtml(person, true)}<div class="grow"><strong>${esc(person.displayName)}</strong><br>
    <span class="muted" id="chat-status">${person.online ? 'Online agora' : 'Offline'}</span></div>
    <button class="btn secondary" id="chat-audio" aria-label="Chamada de voz">${icon('phone')}</button><button class="btn secondary" id="chat-video" aria-label="Chamada de vídeo">${icon('video')}</button></div>
    <div class="messages" id="msgs" aria-live="polite"></div>
    <form class="composer" id="composer"><input id="msg-input" maxlength="2000" placeholder="Escreva uma mensagem…" autocomplete="off" aria-label="Mensagem">
    <button class="btn">Enviar</button></form></div>`;
  $('#chat-back').onclick = () => show('chats');
  $('#chat-audio').onclick = () => startCall(person, 'audio');
  $('#chat-video').onclick = () => startCall(person, 'video');
  const box = $('#msgs');
  const renderMsg = m => { box.insertAdjacentHTML('beforeend',
    `<div class="msg ${m.mine ? 'mine' : ''}" data-mid="${m.id}">${esc(m.body)}<small>${fmtTime(m.at)}${m.mine && m.readAt ? ' · lida ✓✓' : ''}</small></div>`);
    box.scrollTop = box.scrollHeight; };
  const { messages } = await api(`/api/conversations/${convId}/messages`);
  messages.forEach(renderMsg);
  if (!messages.length) box.innerHTML = '<p class="empty">Nenhuma mensagem ainda. Comece com algo simples — um oi e um assunto em comum funcionam.</p>';
  await api(`/api/conversations/${convId}/read`, { method: 'POST', body: {} }); refreshBadges();
  let typingTimer;
  $('#msg-input').addEventListener('input', () => { clearTimeout(typingTimer);
    typingTimer = setTimeout(() => api(`/api/conversations/${convId}/typing`, { method: 'POST', body: {} }).catch(() => {}), 400); });
  $('#composer').onsubmit = async e => { e.preventDefault();
    const input = $('#msg-input'); const text = input.value.trim(); if (!text) return; input.value = '';
    try { const { message } = await api(`/api/conversations/${convId}/messages`, { method: 'POST', body: { body: text, nonce: crypto.randomUUID() } });
      box.querySelector('.empty')?.remove(); renderMsg(message);
    } catch (err) { toast(err.message); input.value = text; } };
  state.onMessage = data => { if (data.conversationId === convId && !box.querySelector(`[data-mid="${data.message.id}"]`)) {
    box.querySelector('.empty')?.remove(); renderMsg(data.message);
    api(`/api/conversations/${convId}/read`, { method: 'POST', body: {} }).catch(() => {}); } };
  state.onTyping = data => { if (data.conversationId === convId) { $('#chat-status').textContent = 'digitando…';
    setTimeout(() => { const el = $('#chat-status'); if (el) el.textContent = person.online ? 'Online agora' : 'Offline'; }, 3500); } };
}
async function viewCalls() {
  const { calls } = await api('/api/calls/history');
  const label = { ringing: 'Chamando', accepted: 'Aceita', connecting: 'Conectando', connected: 'Concluída', ended: 'Encerrada', rejected: 'Recusada', cancelled: 'Cancelada', missed: 'Perdida' };
  $('#main').innerHTML = `<h1>Chamadas</h1>${calls.length ? calls.map(c => `<div class="list-item">${avatarHtml(c.person, true)}
    <span class="grow"><strong>${esc(c.person?.displayName || 'Pessoa')}</strong><br><span class="muted">
    ${c.outgoing ? '↗ Efetuada' : '↙ Recebida'} · ${c.kind === 'video' ? 'Vídeo' : 'Voz'} · ${label[c.status] || c.status}
    ${c.durationSec ? ` · ${Math.floor(c.durationSec / 60)}min ${c.durationSec % 60}s` : ''}<br>${fmtTime(c.createdAt)}</span></span>
    ${c.person ? `<button class="btn secondary" data-call-again="${c.person.id}" data-kind="${c.kind}">Ligar</button>` : ''}</div>`).join('')
    : '<div class="card empty">Nenhuma chamada ainda.<br>Chamadas de voz e vídeo ficam disponíveis com suas conexões mútuas.</div>'}`;
  document.querySelectorAll('[data-call-again]').forEach(b => b.onclick = async () => {
    const { connections } = await api('/api/connections');
    const p = connections.find(x => x.id === b.dataset.callAgain);
    if (p) startCall(p, b.dataset.kind); else toast('Essa pessoa não é mais sua conexão mútua.');
  });
}

async function walletCardHtml() {
  let w; try { w = await api('/api/wallet'); } catch { return ''; }
  if (!w.enabled && !w.balance) return '';
  const fmt = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const perk = k => w.perks.find(x => x.kind === k);
  return `<div class="card" id="wallet"><h2>Carteira</h2>
    <p><strong>${w.balance} moedas</strong></p>
    ${w.enabled ? '<button class="btn block" id="wallet-buy">Comprar moedas</button>' : ''}
    ${w.enabled ? `<div class="wallet-packages">${w.packages.map(pkg =>
      `<button class="btn secondary wallet-pack" data-buy="${pkg.id}"><strong>${pkg.coins} moedas</strong><span>${fmt(pkg.amountCents)}</span></button>`).join('')}</div>
    <p class="muted">Toque num pacote para pagar com Pix aqui mesmo, ou <button class="linklike" id="buy-card">pagar com cartão</button>.</p>
    <p class="muted">Pagamento via Mercado Pago (Pix ou cartão). Moedas são para uso no app, sem saque.</p>
    <div class="wallet-spend">
      <button class="btn secondary" data-spend="boost" ${perk('boost') ? 'disabled' : ''}>${perk('boost') ? 'Destaque ativo' : `Destacar perfil 24h · ${w.costs.boost} moedas`}</button>
      <button class="btn secondary" data-spend="reveal">${perk('reveal') ? 'Ver quem me curtiu' : `Ver quem me curtiu · ${w.costs.reveal} moedas`}</button>
    </div>` : '<p class="muted">Loja de moedas em breve.</p>'}
    ${w.ledger.length ? `<h3>Extrato</h3>${w.ledger.slice(0, 8).map(l =>
      `<div class="row"><span class="grow">${esc({ purchase: 'Compra de moedas', refund: 'Estorno', boost: 'Destaque 24h', superlike: 'Super curtida', reveal: 'Ver quem curtiu', chat_unlock: 'Abrir conversa', call_audio: 'Chamada de áudio (min)', call_video: 'Chamada de vídeo (min)' }[l.kind] || l.kind)}</span><span>${l.delta > 0 ? '+' : ''}${l.delta}</span></div>`).join('')}` : ''}
  </div>`;
}

function showPix(pix, orderId) {
  modal(`<h2>Pagar com Pix</h2>
    ${pix.qrImage ? `<img alt="QR Code Pix" style="display:block;margin:12px auto;max-width:240px;width:100%" src="data:image/png;base64,${pix.qrImage}">` : ''}
    <p class="muted">Escaneie o QR Code ou copie o código abaixo. Vale por ${pix.expiresInMinutes} minutos. Assim que o Pix confirmar, as moedas entram na carteira automaticamente.</p>
    <label>Código Pix copia e cola<textarea id="pix-code" rows="4" readonly>${esc(pix.qrCode)}</textarea></label>
    <button class="btn block" id="pix-copy">Copiar código Pix</button>
    <button class="btn secondary block" data-close>Fechar</button>`);
  $('#pix-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(pix.qrCode); toast('Código Pix copiado.'); }
    catch { $('#pix-code').select(); document.execCommand('copy'); toast('Código Pix copiado.'); } };
  const before = null; let tries = 0;
  const iv = setInterval(async () => {
    if (++tries > 60 || !$('#pix-code')) return clearInterval(iv);
    try { const w = await api('/api/wallet');
      // só confirma quando o crédito DESTE pedido entrar (ref = orderId)
      if (w.ledger.some(l => l.kind === 'purchase' && l.ref === orderId)) {
        clearInterval(iv); closeModal(); toast(`Pagamento confirmado! Saldo: ${w.balance} moedas.`); show('profile'); } } catch {}
  }, 5000);
}

function bindWallet() {
  $('#wallet-buy')?.addEventListener('click', openBuyCoins);
  document.querySelectorAll('[data-buy]').forEach(b => b.onclick = async () => {
    try { const r = await api('/api/wallet/checkout', { method: 'POST', body: { packageId: b.dataset.buy, method: 'pix' } });
      showPix(r.pix, r.orderId); } catch (e) { toast(e.message); } });
  $('#buy-card')?.addEventListener('click', () => {
    modal(`<h2>Pagar com cartão</h2><p class="muted">Escolha o pacote — o pagamento abre no Mercado Pago.</p>
      ${['p50|50 moedas · R$ 4,90', 'p150|150 moedas · R$ 12,90', 'p400|400 moedas · R$ 29,90'].map(x => {
        const [id, label] = x.split('|');
        return `<button class="btn secondary block" data-buy-card="${id}">${label}</button>`; }).join('')}
      <button class="btn block" data-close>Cancelar</button>`);
    document.querySelectorAll('[data-buy-card]').forEach(b => b.onclick = async () => {
      try { const r = await api('/api/wallet/checkout', { method: 'POST', body: { packageId: b.dataset.buyCard } });
        location.href = r.checkoutUrl; } catch (e) { toast(e.message); } });
  });
  document.querySelectorAll('[data-spend]').forEach(b => b.onclick = async () => {
    try {
      if (b.dataset.spend === 'reveal') {
        try { const r = await api('/api/wallet/likes-me'); return showLikesMe(r.people); } catch {}
      }
      const r = await api('/api/wallet/spend', { method: 'POST', body: { kind: b.dataset.spend } });
      toast(`Feito! Saldo: ${r.balance} moedas.`);
      if (b.dataset.spend === 'reveal') { const r2 = await api('/api/wallet/likes-me'); showLikesMe(r2.people); }
      else show('profile');
    } catch (e) { toast(e.message); } });
}
function showLikesMe(people) {
  modal(`<h2>Quem te curtiu</h2>${people.length
    ? people.map(p => `<div class="row">${avatarHtml(p, true)}<span class="grow">${esc(p.displayName)}${p.mutual ? ' · conexão mútua' : ''}</span></div>`).join('')
    : '<p class="muted">Ninguém ainda. Seu destaque pode ajudar.</p>'}
    <button class="btn block" data-close>Fechar</button>`);
}

async function viewProfile() {
  const me = await api('/api/me'); state.me = me; const p = me.profile;
  const { favorites, blocked } = await api('/api/connections');
  const walletHtml = await walletCardHtml();
  $('#main').innerHTML = `<h1>Meu perfil</h1><div class="card">${avatarHtml(p)}
    <h2>${esc(p.displayName)}</h2><p class="muted">${esc(me.email)}${me.role !== 'user' ? ` · ${esc(me.role)}` : ''}</p>
    <div class="thumbs big">${(p.photos || []).map((ph, i) => `<span class="thumb-wrap"><img src="${esc(ph)}" alt="Foto ${i + 1}">${i === 0 ? '<small>principal</small>' : ''}<button class="thumb-x" data-photo-remove="${i}" aria-label="Remover foto ${i + 1}">×</button></span>`).join('')}</div>
    <p class="muted">${(p.photos || []).length}/6 fotos · a primeira é a principal</p>
    ${(p.photos || []).length < 6 ? `<label class="btn secondary" style="display:inline-block">${icon('camera')}Adicionar fotos<input id="avatar-file" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></label>` : ''}</div>
  <form class="card" id="f-profile"><h2>Editar perfil</h2>
    <label>Nome de exibição<input id="p-name" value="${esc(p.displayName)}" maxlength="60" required></label>
    <label>Bio<textarea id="p-bio" maxlength="500" rows="3" placeholder="Conte um pouco sobre você…">${esc(p.bio)}</textarea></label>
    <label>Cidade<input id="p-city" value="${esc(p.city)}" maxlength="60"></label>
    <label>Estado<input id="p-state" value="${esc(p.state)}" maxlength="30"></label>
    <label>Interesses (vírgula)<input id="p-interests" value="${esc(p.interests.join(', '))}"></label>
    <label>Disponibilidade<select id="p-avail">
      <option value="available" ${p.availability === 'available' ? 'selected' : ''}>Disponível</option>
      <option value="busy" ${p.availability === 'busy' ? 'selected' : ''}>Ocupado(a)</option>
      <option value="away" ${p.availability === 'away' ? 'selected' : ''}>Ausente</option></select></label>
    <label class="check"><input type="checkbox" id="p-visible" ${p.visible ? 'checked' : ''}><span>Perfil visível</span></label>
    <label class="check"><input type="checkbox" id="p-discovery" ${p.discoveryOptIn ? 'checked' : ''}><span>Aparecer na descoberta</span></label>
    <button class="btn block">Salvar perfil</button></form>
  ${walletHtml}
  ${favorites.length ? `<h2>Favoritos</h2><div class="grid">${favorites.map(personCard).join('')}</div>` : ''}
  ${blocked.length ? `<div class="card"><h2>Bloqueados</h2>${blocked.map(b => `<div class="row">${avatarHtml(b, true)}<span class="grow">${esc(b.displayName)}</span><button class="btn secondary" data-unblock="${b.id}">Desbloquear</button></div>`).join('')}</div>` : ''}
  <div class="card"><h2>Configurações e privacidade</h2>
    <button class="btn secondary block" id="s-password">Alterar senha</button>
    <button class="btn secondary block" data-legal="termos">Termos de Uso</button>
    <button class="btn secondary block" data-legal="privacidade">Privacidade e LGPD</button>
    <button class="btn secondary block" data-legal="comunidade">Diretrizes da comunidade</button>
    ${me.role !== 'user' ? `<button class="btn block" id="s-admin">${icon('shield')}Painel de moderação</button>` : ''}
    <button class="btn secondary block" id="s-logout">Sair da conta</button>
    <button class="btn danger block" id="s-delete">Excluir minha conta</button>
    <p class="muted">Ajuda: bloqueio e denúncia estão no botão “•••” de cada perfil. Chamadas não são gravadas.</p></div>`;
  bindPersonActions(favorites, () => show('profile'));
  bindWallet();
  document.querySelectorAll('[data-legal]').forEach(b => b.onclick = () => showLegal(b.dataset.legal));
  document.querySelectorAll('[data-unblock]').forEach(b => b.onclick = async () => {
    await api(`/api/people/${b.dataset.unblock}/block`, { method: 'POST', body: { active: false } }); toast('Desbloqueado(a).'); show('profile'); });
  $('#f-profile').onsubmit = async e => { e.preventDefault();
    await api('/api/me', { method: 'PUT', body: { displayName: $('#p-name').value, bio: $('#p-bio').value, city: $('#p-city').value,
      state: $('#p-state').value, interests: $('#p-interests').value.split(',').map(s => s.trim()).filter(Boolean),
      availability: $('#p-avail').value, visible: $('#p-visible').checked, discoveryOptIn: $('#p-discovery').checked } });
    toast('Perfil salvo.'); show('profile'); };
  const resizePhoto = async file => {
    const img = new Image(); img.src = URL.createObjectURL(file); await img.decode();
    const canvas = document.createElement('canvas'); const size = Math.min(img.width, img.height);
    canvas.width = canvas.height = 512;
    canvas.getContext('2d').drawImage(img, (img.width - size) / 2, (img.height - size) / 2, size, size, 0, 0, 512, 512);
    return canvas.toDataURL('image/jpeg', 0.82);
  };
  $('#avatar-file')?.addEventListener('change', async e => {
    const files = [...e.target.files].slice(0, 6 - (p.photos || []).length); if (!files.length) return;
    const novas = []; for (const f of files) novas.push(await resizePhoto(f));
    await api('/api/me', { method: 'PUT', body: { photos: [...(p.photos || []), ...novas] } });
    toast(novas.length > 1 ? 'Fotos adicionadas!' : 'Foto adicionada!'); show('profile'); });
  document.querySelectorAll('.thumbs.big .thumb-wrap img').forEach((img, i) => {
    img.style.cursor = 'zoom-in'; img.onclick = () => openPhotoViewer(p.photos || [], i); });
  document.querySelectorAll('[data-photo-remove]').forEach(b => b.onclick = async () => {
    const photos = (p.photos || []).filter((_, i) => i !== Number(b.dataset.photoRemove));
    await api('/api/me', { method: 'PUT', body: { photos } }); toast('Foto removida.'); show('profile'); });
  $('#s-logout').onclick = async () => { await api('/api/auth/logout', { method: 'POST', body: {} }); clearInterval(state.pollTimer); state.me = null; renderAuth(); };
  $('#s-password').onclick = () => { modal(`<h2>Alterar senha</h2>
    <label>Senha atual<input id="pw-cur" type="password"></label><label>Nova senha<input id="pw-next" type="password" minlength="8"></label>
    <button class="btn block" id="pw-go">Salvar</button><button class="btn secondary block" data-close>Cancelar</button>`);
    $('#pw-go').onclick = async () => { try { await api('/api/me/password', { method: 'POST', body: { current: $('#pw-cur').value, next: $('#pw-next').value } }); closeModal(); toast('Senha alterada.'); } catch (err) { toast(err.message); } }; };
  $('#s-delete').onclick = () => { modal(`<h2>Excluir conta</h2><p>Isso apaga seu perfil, conexões e mensagens enviadas. <strong>Não dá para desfazer.</strong></p>
    <label>Confirme sua senha<input id="del-pw" type="password"></label>
    <button class="btn danger block" id="del-go">Excluir definitivamente</button><button class="btn secondary block" data-close>Cancelar</button>`);
    $('#del-go').onclick = async () => { try { await api('/api/me', { method: 'DELETE', body: { password: $('#del-pw').value } }); closeModal(); state.me = null; renderAuth('login'); toast('Conta excluída. Sentiremos sua falta.'); } catch (err) { toast(err.message); } }; };
  $('#s-admin')?.addEventListener('click', viewAdmin);
}
async function viewAdmin() {
  const [ov, { reports }, { users }] = await Promise.all([api('/api/admin/overview'), api('/api/admin/reports'), api('/api/admin/users')]);
  $('#main').innerHTML = `<button class="link" id="adm-back">← Perfil</button><h1>Moderação</h1>
  <div class="grid">${[['Usuários', ov.users], ['Ativos', ov.activeUsers], ['Mensagens', ov.messages], ['Chamadas', ov.calls], ['Denúncias abertas', ov.openReports]]
    .map(([k, v]) => `<div class="card"><h2>${v}</h2><p class="muted">${k}</p></div>`).join('')}</div>
  <div class="card"><h2>Denúncias</h2>${reports.length ? `<table><tr><th>Quando</th><th>De → Para</th><th>Motivo</th><th>Status</th><th></th></tr>
    ${reports.map(r => `<tr><td>${fmtTime(r.created_at)}</td><td>${esc(r.reporter || '?')} → ${esc(r.reported || '?')}</td>
    <td>${esc(r.reason)}${r.details ? `<br><span class="muted">${esc(r.details)}</span>` : ''}</td><td>${esc(r.status)}</td>
    <td>${r.status === 'open' ? `<button class="btn secondary" data-resolve="${r.id}">Resolver</button>
    <button class="btn danger" data-suspend="${r.reported_id}">Suspender denunciado</button>` : ''}</td></tr>`).join('')}</table>`
    : '<p class="empty">Nenhuma denúncia.</p>'}</div>
  <div class="card"><h2>Convites do beta fechado</h2>
  <p class="muted">Gere um código por convidado (uso único, expira em 14 dias). O código aparece uma única vez — copie e envie para a pessoa.</p>
  <div class="row"><input id="inv-label" class="grow" placeholder="Para quem é? (ex.: Maria)" maxlength="80">
  <button class="btn" id="inv-create">Gerar convite</button></div><div id="inv-result"></div>
  <div id="inv-list"></div></div>
  <div class="card"><h2>Usuários recentes</h2><table><tr><th>Nome</th><th>E-mail</th><th>Papel</th><th>Status</th><th></th></tr>
  ${users.map(u => `<tr><td>${esc(u.display_name || '')}</td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${esc(u.status)}</td>
  <td>${u.role !== 'admin' ? (u.status === 'active' ? `<button class="btn danger" data-suspend="${u.id}">Suspender</button>` : `<button class="btn secondary" data-activate="${u.id}">Reativar</button>`) : ''}
  <button class="btn secondary" data-resetpw="${u.id}">Nova senha temp.</button></td></tr>`).join('')}</table>
  <p class="muted">Ações de moderação são registradas em trilha de auditoria. Sem acesso ao conteúdo de conversas privadas.</p></div>`;
  $('#adm-back').onclick = () => show('profile');
  const loadInvites = async () => { const { invites, inviteOnly } = await api('/api/admin/invites');
    $('#inv-list').innerHTML = (inviteOnly ? '' : '<p class="error">Atenção: INVITE_ONLY desligado no servidor — cadastro aberto.</p>') +
      (invites.length ? `<table><tr><th>Para</th><th>Usos</th><th>Expira</th><th>Status</th><th></th></tr>${invites.map(i =>
      `<tr><td>${esc(i.label || '—')}</td><td>${i.uses}/${i.max_uses}</td><td>${fmtTime(i.expires_at)}</td>
       <td>${i.revoked_at ? 'revogado' : i.uses >= i.max_uses ? 'usado' : 'ativo'}</td>
       <td>${!i.revoked_at && i.uses < i.max_uses ? `<button class="btn danger" data-revoke="${i.id}">Revogar</button>` : ''}</td></tr>`).join('')}</table>`
      : '<p class="empty">Nenhum convite gerado ainda.</p>');
    document.querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => { await api(`/api/admin/invites/${b.dataset.revoke}/revoke`, { method: 'POST', body: {} }); loadInvites(); }); };
  loadInvites().catch(() => {});
  $('#inv-create').onclick = async () => { const { invite } = await api('/api/admin/invites', { method: 'POST', body: { label: $('#inv-label').value } });
    $('#inv-result').innerHTML = `<div class="card"><p>Convite para <strong>${esc(invite.label || 'convidado')}</strong> — copie agora, ele não aparece de novo:</p>
    <p style="font-size:22px"><code>${esc(invite.code)}</code></p>
    <button class="btn secondary" id="inv-copy">Copiar código</button></div>`;
    $('#inv-copy').onclick = () => { navigator.clipboard?.writeText(invite.code); toast('Código copiado!'); };
    loadInvites(); };
  document.querySelectorAll('[data-resolve]').forEach(b => b.onclick = async () => { await api(`/api/admin/reports/${b.dataset.resolve}/resolve`, { method: 'POST', body: {} }); viewAdmin(); });
  document.querySelectorAll('[data-suspend]').forEach(b => b.onclick = async () => { await api(`/api/admin/users/${b.dataset.suspend}/suspend`, { method: 'POST', body: {} }); toast('Conta suspensa.'); viewAdmin(); });
  document.querySelectorAll('[data-resetpw]').forEach(b => b.onclick = async () => {
    const r = await api(`/api/admin/users/${b.dataset.resetpw}/reset-password`, { method: 'POST', body: {} });
    modal(`<h2>Senha temporária</h2><p style="font-size:20px"><code>${esc(r.temporaryPassword)}</code></p><p class="muted">${esc(r.note)}</p><button class="btn block" data-close>Entendi</button>`); });
  document.querySelectorAll('[data-activate]').forEach(b => b.onclick = async () => { await api(`/api/admin/users/${b.dataset.activate}/activate`, { method: 'POST', body: {} }); viewAdmin(); });
}

// ---------- eventos em tempo real (SSE) ----------
function connectEvents() {
  // Tempo real por polling curto (funciona igual na VPS e na Cloudflare/Workers,
  // onde SSE longo não é o modelo). Evolução: Durable Objects + WebSocket.
  clearInterval(state.pollTimer);
  let firstPoll = true; const seenNotifs = new Set();
  const poll = async () => {
    if (!state.me) return;
    try {
      const { notifications, unread } = await api('/api/notifications');
      for (const n of notifications) {
        if (!seenNotifs.has(n.id)) {
          seenNotifs.add(n.id);
          if (!firstPoll && !n.read) {
            if (n.type === 'message' && state.conversation !== n.data?.conversationId) toast('Nova mensagem recebida.');
            else if (n.type !== 'message' && n.type !== 'call') toast(`${n.title} — ${n.body}`);
          }
        }
      }
      const nb = $('#notif-badge'); if (nb) { nb.hidden = !unread; nb.textContent = unread; }
      if (state.conversation) {
        const data = await api(`/api/conversations/${state.conversation}/messages`);
        for (const message of data.messages) state.onMessage?.({ conversationId: state.conversation, message });
        if (data.typing) state.onTyping?.({ conversationId: state.conversation });
        openChatRefreshRead();
      }
      if (!state.call) await checkPendingCall();
      firstPoll = false;
    } catch {}
  };
  poll();
  state.pollTimer = setInterval(poll, 3500);
}
function openChatRefreshRead() { document.querySelectorAll('.msg.mine small').forEach(s => { if (!s.textContent.includes('lida')) s.textContent += ' · lida ✓✓'; }); }
async function checkPendingCall() {
  try { const { call } = await api('/api/calls/pending'); if (call && !state.call) showIncomingCall(call, call.from); } catch {}
}

// ---------- WebRTC ----------
/* Recuperação sucessiva (lição do E20): orçamento de restart por INCIDENTE,
   não global da chamada; o orçamento só zera após 30s de mídia estável.
   Geração monotônica; ICE enfileirado até remoteDescription; glare: quem
   recebe é "polite" e aceita a nova oferta do chamador. */
class CallSession {
  constructor(call, person, localStream) {
    this.call = call; this.person = person; this.localStream = localStream;
    this.outgoing = call.outgoing; this.polite = !call.outgoing;
    this.generation = call.generation || 1; this.iceQueue = []; this.lastSeq = 0;
    this.restartAttempts = 0; this.stableSince = null; this.ended = false; this.makingOffer = false;
    this.pc = new RTCPeerConnection({ iceServers: state.config?.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }] });
    localStream.getTracks().forEach(t => this.pc.addTrack(t, localStream));
    this.pc.ontrack = e => { const v = $('#remote-video'); if (v && v.srcObject !== e.streams[0]) { v.srcObject = e.streams[0]; v.play().catch(() => {}); } this.markMedia(); };
    this.pc.onicecandidate = e => { if (e.candidate) this.sendSignal('ice', e.candidate.toJSON()); };
    this.pc.onconnectionstatechange = () => this.onConnState();
    this.pc.oniceconnectionstatechange = () => { if (['disconnected', 'failed'].includes(this.pc.iceConnectionState)) this.scheduleRecovery(); };
    this.pollTimer = setInterval(() => this.pollSignals(), 2000);
    this.statsTimer = setInterval(() => this.updateStats(), 2000);
  }
  setStatus(text) { const el = $('#call-status'); if (el) el.textContent = text; }
  async sendSignal(type, payload) {
    try { await api(`/api/calls/${this.call.id}/signals`, { method: 'POST',
      body: { type, payload, generation: this.generation, clientId: crypto.randomUUID() } }); } catch {}
  }
  async makeOffer(restart = false) {
    if (this.makingOffer || this.ended) return; this.makingOffer = true;
    try { const offer = await this.pc.createOffer(restart ? { iceRestart: true } : {});
      await this.pc.setLocalDescription(offer);
      await this.sendSignal('offer', this.pc.localDescription.toJSON());
    } catch (e) { console.warn('offer', e); } finally { this.makingOffer = false; }
  }
  async onSignal(sig) {
    if (sig.callId && sig.callId !== this.call.id) return;
    if (sig.seq) this.lastSeq = Math.max(this.lastSeq, sig.seq);
    if (sig.generation && sig.generation < this.generation && sig.type !== 'ice') return; // obsoleto
    if (sig.generation) this.generation = Math.max(this.generation, sig.generation);
    try {
      if (sig.type === 'offer') { stopRing();
        const collision = this.makingOffer || this.pc.signalingState !== 'stable';
        if (collision && !this.polite) return; // glare: chamador ignora, receptor aceita
        if (collision) await this.pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        await this.pc.setRemoteDescription(sig.payload);
        for (const c of this.iceQueue.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        await this.sendSignal('answer', this.pc.localDescription.toJSON());
        this.setStatus('Conectando…');
      } else if (sig.type === 'answer') { stopRing();
        if (this.pc.signalingState === 'have-local-offer') {
          await this.pc.setRemoteDescription(sig.payload);
          for (const c of this.iceQueue.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
        }
      } else if (sig.type === 'ice') {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(sig.payload).catch(() => {});
        else this.iceQueue.push(sig.payload);
      } else if (sig.type === 'restart') {
        if (this.outgoing) { this.generation++; await this.makeOffer(true); }
      } else if (sig.type === 'bye') this.finish('Chamada encerrada');
    } catch (e) { console.warn('signal', sig.type, e); }
  }
  async pollSignals() {
    if (this.ended) return;
    try { const { signals, call } = await api(`/api/calls/${this.call.id}/signals?after=${this.lastSeq}`);
      this.call.status = call.status; // sem isso o cliente fica 'ringing' e desligar manda cancel recusado
      for (const s of signals) await this.onSignal({ ...s, callId: this.call.id });
      if (['accepted', 'connected'].includes(call.status) && this.outgoing) { stopRing(); if (this.pc.connectionState !== 'connected') this.setStatus('Aceita! Conectando…'); }
      if (['ended', 'rejected', 'cancelled', 'missed'].includes(call.status)) this.finish('Chamada encerrada');
    } catch {}
  }
  onConnState() {
    const s = this.pc.connectionState;
    if (s === 'connected') { stopRing(); this.setStatus('Conectado'); this.markMedia();
      api('/api/calls/connected', { method: 'POST', body: { callId: this.call.id } }).catch(() => {}); }
    else if (s === 'connecting') this.setStatus('Conectando…');
    else if (s === 'disconnected') { this.setStatus('Conexão instável — tentando recuperar…'); this.scheduleRecovery(); }
    else if (s === 'failed') { this.setStatus('Reconectando…'); this.scheduleRecovery(true); }
    else if (s === 'closed') this.finish('Chamada encerrada');
  }
  markMedia() { // mídia estável por 30s zera o orçamento do próximo incidente
    if (this.stableSince) return; this.stableSince = Date.now();
    this.stableTimer = setTimeout(() => { this.restartAttempts = 0; }, 30000);
  }
  scheduleRecovery(immediate = false) {
    if (this.ended || this.recoveryTimer) return;
    clearTimeout(this.stableTimer); this.stableSince = null;
    const MAX = 6; // por incidente — duas interrupções seguidas têm orçamentos separados após estabilidade
    if (this.restartAttempts >= MAX) { this.setStatus('Não foi possível conectar. A rede de um dos aparelhos pode estar bloqueando a chamada direta — tentem no Wi-Fi.'); return; }
    const delay = immediate ? 500 : Math.min(15000, 1000 * 2 ** this.restartAttempts);
    this.recoveryTimer = setTimeout(async () => {
      this.recoveryTimer = null;
      if (this.ended || this.pc.connectionState === 'connected') return;
      this.restartAttempts++;
      this.setStatus(`Recuperando conexão (tentativa ${this.restartAttempts})…`);
      if (this.outgoing) { this.generation++; await this.makeOffer(true); }
      else await this.sendSignal('restart', { attempt: this.restartAttempts });
      this.scheduleRecovery(); // continua com backoff até conectar ou esgotar o incidente
    }, delay);
  }
  async updateStats() {
    const el = $('#call-stats'); if (!el || this.ended) return;
    try { const stats = await this.pc.getStats(); let rtt = null, bytes = 0, lost = 0, relay = false;
      stats.forEach(r => { if (r.type === 'candidate-pair' && r.state === 'succeeded') rtt = r.currentRoundTripTime;
        if (r.type === 'inbound-rtp') { bytes += r.bytesReceived || 0; lost += r.packetsLost || 0; }
        if (r.type === 'local-candidate' && r.candidateType === 'relay') relay = true; });
      const kbps = this.lastBytes ? Math.round((bytes - this.lastBytes) * 8 / 2000) : 0; this.lastBytes = bytes;
      el.textContent = `${relay ? 'Via TURN (relay)' : 'Conexão direta/STUN'}${rtt != null ? ` · ${Math.round(rtt * 1000)} ms` : ''}${kbps ? ` · ${kbps} kbps` : ''}${lost ? ` · pacotes perdidos: ${lost}` : ''}`;
      if (bytes > 0 && this.pc.connectionState === 'connected') this.markMedia();
    } catch {}
  }
  onRemoteStatus(status) {
    if (status === 'accepted' && this.outgoing) { this.setStatus('Aceita! Conectando…'); stopRing(); }
    if (['rejected', 'cancelled', 'missed', 'ended'].includes(status)) this.finish(
      { rejected: 'Chamada recusada', cancelled: 'Chamada cancelada', missed: 'Sem resposta', ended: 'Chamada encerrada' }[status]);
  }
  async hangup(action = 'end') {
    if (this.ended) return;
    // Encerra no servidor primeiro; o 'bye' é só aviso ao outro lado.
    // (Antes, se o bye falhasse, o encerramento nunca acontecia e a
    // próxima chamada batia em 409 'já está em chamada'.)
    try { await this.sendSignal('bye', null); } catch {}
    try { await api(`/api/calls/${this.call.id}/${action}`, { method: 'POST', body: {} }); } catch {}
    this.finish('Chamada encerrada');
  }
  finish(message) {
    if (this.ended) return; this.ended = true; stopRing();
    clearInterval(this.pollTimer); clearInterval(this.statsTimer);
    clearTimeout(this.recoveryTimer); clearTimeout(this.stableTimer);
    this.localStream?.getTracks().forEach(t => t.stop());
    try { this.pc.close(); } catch {}
    $('#call-root').innerHTML = ''; if (state.call === this) state.call = null;
    toast(message); if (state.view === 'calls') show('calls');
  }
}
let ringCtx = null, ringTimer = null;
function startRing(incoming) {
  stopRing();
  try { const ctx = new (window.AudioContext || window.webkitAudioContext)(); ringCtx = ctx;
    const beep = () => { if (ringCtx !== ctx || ctx.state === 'closed') return;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = incoming ? 880 : 440; g.gain.value = 0.05; o.connect(g).connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.35); };
    beep(); ringTimer = setInterval(beep, incoming ? 1600 : 3000);
  } catch {}
}
function stopRing() { clearInterval(ringTimer); ringTimer = null; ringCtx?.close().catch(() => {}); ringCtx = null; }
async function getMedia(kind) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador não suporta chamadas (WebRTC). Use HTTPS ou localhost.');
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true },
    video: kind === 'video' ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } : false });
}
function renderCallScreen(person, kind, status, incoming = false) {
  $('#call-root').innerHTML = `<div class="call-screen" role="dialog" aria-label="Chamada com ${esc(person.displayName)}">
    <video class="remote" id="remote-video" autoplay playsinline></video>
    ${kind === 'video' ? '<video class="local" id="local-video" autoplay playsinline muted></video>' : ''}
    <div class="call-head">${avatarHtml(person)}<h2>${esc(person.displayName)}</h2>
    <p id="call-status">${esc(status)}</p></div>
    <p class="call-stats" id="call-stats"></p>
    <div class="call-controls">
      ${incoming ? `<button class="call-btn accept" id="c-accept" aria-label="Aceitar">${icon('phone')}</button>
      <button class="call-btn end" id="c-reject" aria-label="Recusar">${icon('x')}</button>`
      : `<button class="call-btn" id="c-mute" aria-label="Silenciar microfone">${icon('mic')}</button>
      ${kind === 'video' ? `<button class="call-btn" id="c-camera" aria-label="Ligar/desligar câmera">${icon('video')}</button>
      <button class="call-btn" id="c-flip" aria-label="Trocar câmera">${icon('flip')}</button>
      <button class="call-btn" id="c-pip" aria-label="Picture in picture">${icon('pip')}</button>` : ''}
      <button class="call-btn" id="c-full" aria-label="Tela cheia">${icon('full')}</button>
      <button class="call-btn end" id="c-end" aria-label="Encerrar chamada">${icon('phone')}</button>`}
    </div></div>`;
}
function bindCallControls(session) {
  const stream = session.localStream;
  const local = $('#local-video'); if (local) local.srcObject = stream;
  $('#c-end').onclick = () => session.hangup(session.call.status === 'ringing' && session.outgoing ? 'cancel' : 'end');
  $('#c-mute').onclick = e => { const t = stream.getAudioTracks()[0]; if (t) { t.enabled = !t.enabled;
    e.currentTarget.classList.toggle('off', !t.enabled); e.currentTarget.innerHTML = icon(t.enabled ? 'mic' : 'mic-off'); } };
  $('#c-camera')?.addEventListener('click', e => { const t = stream.getVideoTracks()[0]; if (t) { t.enabled = !t.enabled;
    e.currentTarget.classList.toggle('off', !t.enabled); } });
  $('#c-flip')?.addEventListener('click', async () => {
    try { const facing = session.facing === 'environment' ? 'user' : 'environment'; session.facing = facing;
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } });
      const track = fresh.getVideoTracks()[0];
      const sender = session.pc.getSenders().find(s => s.track?.kind === 'video');
      await sender.replaceTrack(track);
      stream.getVideoTracks().forEach(t => { t.stop(); stream.removeTrack(t); }); stream.addTrack(track);
      const local2 = $('#local-video'); if (local2) local2.srcObject = stream;
    } catch { toast('Não foi possível trocar de câmera neste aparelho.'); } });
  $('#c-pip')?.addEventListener('click', async () => { try { await $('#remote-video').requestPictureInPicture(); } catch { toast('PiP não disponível aqui.'); } });
  $('#c-full').onclick = () => { const el = $('.call-screen'); document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen?.().catch(() => {}); };
}
async function startCall(person, kind) {
  if (state.call) return toast('Você já está em uma chamada.');
  let stream;
  try { stream = await getMedia(kind); }
  catch (e) { return toast(e.name === 'NotAllowedError' ? 'Permissão de microfone/câmera negada. Libere nas configurações do navegador.' : e.message); }
  try {
    const { call } = await api('/api/calls', { method: 'POST', body: { to: person.id, kind } });
    renderCallScreen(person, kind, `Chamando ${person.displayName}…`);
    const session = new CallSession(call, person, stream); state.call = session;
    bindCallControls(session); startRing(false);
    await session.makeOffer();
    setTimeout(() => { if (!session.ended && session.pc.connectionState !== 'connected' && call.status === 'ringing') session.setStatus('Ainda chamando…'); }, 20000);
  } catch (e) { stream.getTracks().forEach(t => t.stop()); toast(e.message); }
}
function showIncomingCall(call, person) {
  if (state.call || !person) return;
  renderCallScreen(person, call.kind, `Chamada de ${call.kind === 'video' ? 'vídeo' : 'voz'} recebida`, true);
  startRing(true);
  const timeout = setTimeout(() => { if (!state.call) { stopRing(); $('#call-root').innerHTML = ''; toast('Chamada perdida'); } }, 45000);
  $('#c-reject').onclick = async () => { clearTimeout(timeout); stopRing(); $('#call-root').innerHTML = '';
    await api(`/api/calls/${call.id}/reject`, { method: 'POST', body: {} }).catch(() => {}); };
  $('#c-accept').onclick = async () => {
    clearTimeout(timeout); stopRing();
    let stream;
    try { stream = await getMedia(call.kind); }
    catch (e) { toast(e.name === 'NotAllowedError' ? 'Permissão negada — chamada não atendida.' : e.message);
      await api(`/api/calls/${call.id}/reject`, { method: 'POST', body: {} }).catch(() => {}); $('#call-root').innerHTML = ''; return; }
    try {
      const { call: accepted } = await api(`/api/calls/${call.id}/accept`, { method: 'POST', body: {} });
      renderCallScreen(person, call.kind, 'Conectando…');
      const session = new CallSession({ ...accepted, outgoing: false }, person, stream); state.call = session;
      bindCallControls(session);
      await session.pollSignals(); // pega a oferta já enviada pelo chamador
    } catch (e) { stream.getTracks().forEach(t => t.stop()); $('#call-root').innerHTML = ''; toast(e.message); }
  };
}

// ---------- boot ----------
(async () => {
  try { state.config = await api('/api/config'); } catch {}
  try { state.me = await api('/api/me'); enterApp(); }
  catch { renderAuth(); }
})();
