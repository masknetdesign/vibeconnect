# VibeConnect 💜

**Conecte-se. Converse. Viva novas experiências.**

Plataforma social para adultos (18+): descoberta de pessoas, curtidas mútuas, chat em tempo real e chamadas de voz/vídeo WebRTC. MVP funcional full-stack, sem usuários fictícios.

## Rodar localmente (1 comando, sem instalar nada)
Requer Node.js 22+ (usa `node:sqlite` nativo — zero dependências).

```bash
cd vibeconnect
node server.js
# abra http://127.0.0.1:3000
```

Para testar com duas pessoas: crie duas contas (uma em janela anônima), curtam-se mutuamente em **Descobrir** e então usem Chat / 📞 Voz / 🎥 Vídeo. Chamadas exigem `localhost` ou HTTPS (regra do navegador para câmera/microfone).

Admin/moderação: defina `ADMIN_EMAIL=seu@email` **antes** de cadastrar essa conta; ela nasce com papel `admin` e ganha o painel em Perfil → Moderação.

## Testes
```bash
npm test        # 7 testes de integração reais (HTTP + SQLite temporário)
npm run check   # sintaxe backend + frontend
```

## O que já funciona (MVP)
- Auth e-mail/senha (hash scrypt, sessão HttpOnly), declaração 18+, aceite de termos versionado, recuperação e troca de senha, exclusão de conta
- Perfil com foto (redimensionada no cliente), bio, cidade, interesses, disponibilidade, visibilidade e opt-in de descoberta
- Descoberta real paginada com busca/filtros e recomendação por interesses em comum; curtir, favoritar, bloquear/desbloquear, denunciar
- Chat só após curtida mútua: persistente, tempo real (SSE), não lidas, recibo de leitura, "digitando…", idempotência por nonce
- Chamadas de voz/vídeo WebRTC: chamar/aceitar/recusar/cancelar/encerrar, ocupado, perdida (expira em 45s), histórico com duração, mute, câmera, trocar câmera, PiP, tela cheia, estatísticas (RTT/bitrate/relay), recuperação ICE com orçamento por incidente e geração monotônica
- Notificações internas, temas claro/escuro, PWA (manifest + service worker sem cache de dados privados), painel de moderação com denúncias, suspensão e auditoria

## O que está BLOQUEADO para produção (precisa de você)
Ver `STATUS.md`: hospedagem HTTPS/domínio, TURN (Coturn/serviço) com credenciais temporárias, e-mail transacional (confirmação/recuperação reais), revisão jurídica dos termos/LGPD e homologação WebRTC em dois aparelhos/redes reais (E01–E21). **NO-GO produção até esses gates.**

Documentos: `PRD.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `STATUS.md`, `TEST_REPORT.md`, `SECURITY.md`, `DEPLOYMENT.md`.
