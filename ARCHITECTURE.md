# Arquitetura — VibeConnect

## Decisão principal (e por quê)
O Prompt Mestre sugere React+Vite+Supabase+FastAPI. Neste ambiente não há credenciais Supabase/TURN nem hospedagem autorizada. Para entregar **software funcional e testável agora**, sem custo e sem fingir integração, o MVP usa:

- **Backend:** Node.js 22+ puro (`node:http`), zero dependências — sem supply-chain, roda em qualquer VPS/container.
- **Banco:** SQLite nativo (`node:sqlite`, WAL, FKs) com o modelo lógico do Prompt (users, profiles, likes, favorites, blocks, reports, conversations, messages, typing, calls, call_signals, notifications, audit, sessions, password_resets). Migração para Postgres/Supabase: schema é relacional padrão; trocar a camada `db` e ativar RLS equivalente às checagens hoje feitas no servidor (toda rota valida participação/bloqueio/elegibilidade no backend — nunca só na UI).
- **Frontend:** SPA vanilla JS + CSS (design system próprio, temas claro/escuro, mobile-first, navegação inferior/superior lateral no desktop), PWA com service worker que **nunca** cacheia `/api`.
- **Tempo real:** SSE autenticado (`/api/events`) para mensagens, digitação, leitura, notificações, chamada recebida e sinais WebRTC; polling de sinais (2s) como fallback durante a chamada.
- **WebRTC:** `RTCPeerConnection`, STUN público; TURN via variáveis de ambiente (`TURN_URLS/USERNAME/CREDENTIAL`) — em produção usar credenciais temporárias, nunca segredo permanente no bundle (hoje o cliente recebe via `/api/config` autenticado por sessão; trocar por emissão temporária por chamada no gate de produção).

## Regras de negócio no servidor
- Social só para conta ativa, 18+ declarado e termos da versão atual aceitos.
- Descoberta exclui: si mesmo, invisíveis, sem opt-in, suspensos e bloqueios bilaterais.
- Chat e chamadas só após **curtida mútua**; bloqueio encerra chamada ativa e impede novas interações.
- Mensagens idempotentes por `(sender, nonce)`; sinais idempotentes por `(sender, clientId)`, ordenados por `seq`, com geração monotônica (sinal de geração antiga = 409).
- Chamada: `ringing → accepted → connected → ended` (+ `rejected/cancelled/missed`); expira em 45s; ocupado se qualquer lado já estiver em chamada; transições idempotentes; `connected` só quando o cliente confirma mídia, não só ICE.

## Recuperação WebRTC (lição do E20)
Orçamento de ICE restart **por incidente** (máx. 6, backoff 1→15s), zerado apenas após 30s de mídia estável — duas interrupções consecutivas não compartilham o mesmo orçamento esgotado. Quem recebe é *polite* (glare), candidatos ICE enfileirados até `remoteDescription`, chamador re-oferta com `iceRestart` e geração+1; receptor pede restart via sinal. Limpeza total: tracks paradas, timers/listeners removidos, peer fechado.

## Limites honestos
SQLite e SSE em processo servem MVP/beta pequeno; escala exige Postgres, fila/pub-sub e TURN. Sem provedor de e-mail, confirmação de cadastro não é exigida e a recuperação devolve token apenas fora de produção (marcado `devToken`). Push/background de chamada: **não** implementado nem prometido.
