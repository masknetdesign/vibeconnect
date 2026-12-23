# DEPLOYMENT
## Local/beta fechado
```bash
cp .env.example .env   # ajuste PORT/HOST/ADMIN_EMAIL
PORT=3000 HOST=127.0.0.1 ADMIN_EMAIL=voce@email.com node server.js
```
Banco SQLite em `data/vibeconnect.db` (backup = copiar o arquivo com o servidor parado ou via `.backup` do sqlite3).

## Produção (NO-GO até os gates do STATUS.md)
1. Servidor HTTPS (reverse proxy Caddy/Nginx com TLS) apontando para o Node; `NODE_ENV=production`.
2. TURN (Coturn) com credenciais temporárias; preencher `TURN_*` apenas como etapa intermediária.
3. E-mail transacional + confirmação de cadastro ativada.
4. Backups automáticos + restauração testada; monitoramento de `/api/health`.
5. Homologação WebRTC E01–E21 em staging com 2 aparelhos/redes; revisão jurídica; autorização final de Oseas.
Nunca publicar, cobrar ou contratar serviço pago sem autorização explícita.
