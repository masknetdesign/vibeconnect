# TEST_REPORT — 2026-12-23

Comandos executados neste ambiente (Node v24.22.1):
- `npm run check` → PASS (sintaxe server.js + public/app.js)
- `npm test` → **7/7 PASS** (integração HTTP real + SQLite temporário, sem mocks de regra)
- Smoke: servidor sobe, `/api/health` 200, `/`, `/app.js`, `/sw.js` 200

## Cobertura dos testes automatizados
1. Health e shell público — PASS
2. Cadastro exige 18+ e termos; login errado 401; anônimo bloqueado (401) — PASS
3. Descoberta exclui a si mesmo; chat só após mútua; mensagem idempotente por nonce; recibo de leitura; terceiro não lê conversa (404) — PASS
4. Chamada: sem mútua 403; ocupado 409; chamador não aceita a própria 403; sinais ordenados/idempotentes; terceiro não lê sinais; geração obsoleta 409; encerrar idempotente; histórico — PASS
5. Denúncia registrada; usuário comum sem admin 403; admin resolve denúncia; bloqueio bilateral some da descoberta e impede chamada; desbloqueio — PASS
6. Recuperação de senha (token dev) e exclusão de conta com senha — PASS
7. Perfil invisível sai da descoberta; notificações geradas — PASS

## NOT RUN / BLOCKED (não marcar como PASS)
- E01–E21 de mídia WebRTC (áudio/vídeo bidirecional, mute, câmera, frames, interrupção real e recuperação sucessiva em 2 dispositivos/redes, TURN relay forçado): **BLOCKED** neste ambiente (sem 2 aparelhos/redes nem TURN). Procedimento: subir em HTTPS staging com TURN, 2 contas mútuas, chamada de vídeo, cortar Wi-Fi/dados 2× na mesma chamada e verificar retorno de áudio+vídeo por ≥30s após cada corte, mesma identidade de chamada e sem chamadas residuais no histórico.
- E2E Playwright, acessibilidade automatizada, carga, backup/restore: NOT RUN (próximos marcos).
- Confirmação de e-mail e push: BLOCKED (sem provedor/credenciais).
