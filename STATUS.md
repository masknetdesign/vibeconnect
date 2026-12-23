# STATUS — VibeConnect (2026-12-23)

## Atualização 2026-12-23 (noite): caminho Cloudflare + GitHub
Oseas não conseguiu ativar a Oracle e escolheu adaptar para Cloudflare. Entregue:
`cloudflare/worker.js` (API completa em Workers, PBKDF2, convites, bootstrap do 1º admin),
`cloudflare/migrations/0001_init.sql` (D1), `wrangler.toml` (Static Assets de `public/`),
TURN via Cloudflare Realtime (credenciais geradas no servidor, segredos fora do repo),
tempo real por polling curto no cliente, workflow GitHub Actions com testes+deploy e
`GUIA-CLOUDFLARE-GITHUB.md`. Testes: 13/13 PASS (8 VPS + 5 Worker com adaptador D1/SQLite real).
Pendente dele: contas GitHub/Cloudflare, repo privado, D1 id no wrangler.toml, secrets TURN.
A versão VPS/Docker segue no repo como alternativa portátil.

## Marco entregue: MVP unificado local (Fast Track 1–7, parcial no 7)
| Área | Estado |
|---|---|
| Foundation (servidor, design, PWA, health, testes) | ✅ PASS |
| Auth + Perfil (18+, termos, recuperação, exclusão, foto) | ✅ PASS local · ⚠️ confirmação por e-mail BLOCKED (sem provedor) |
| Social (descoberta, presença, curtidas, favoritos, bloqueio, denúncia) | ✅ PASS (testes de integração) |
| Chat (persistência, leitura, digitação, idempotência, SSE) | ✅ PASS (testes) |
| Chamadas voz/vídeo (sinalização, controles, histórico, recuperação) | ✅ código + sinalização testada · ⚠️ mídia E01–E21 em 2 aparelhos/redes = NOT RUN / BLOCKED neste ambiente |
| Admin/moderação (denúncias, suspensão, auditoria) | ✅ PASS básico · ⚠️ MFA admin pendente p/ produção |
| Premium/pagamentos/carteira/stories | ⏸️ Pós-MVP (não iniciado, conforme roadmap) |
| Produção pública | ⛔ NO-GO (gates abaixo) |

## Decisão de Oseas (2026-12-23): beta fechado com convidados
Implementado: `INVITE_ONLY=1` por padrão no deploy; cadastro exige código `VIBE-XXXXXXXX` gerado pelo admin (hash no banco, uso único por padrão, expira em 14 dias, revogável, auditado); campo de convite no cadastro com prefill via `?convite=CODIGO`; gestão de convites no painel de moderação. Teste automatizado do fluxo: PASS (8/8).

## Gates para produção — preciso de você
1. **Hospedagem/domínio HTTPS** (decisão + custo): VPS ou plataforma; eu preparo o deploy.
2. **TURN** (Coturn próprio ou serviço) com credenciais temporárias — sem isso, chamadas falham em muitas redes móveis.
3. **E-mail transacional** (ex.: Resend/SES) para confirmação e recuperação reais.
4. **Jurídico/LGPD:** revisão dos termos/privacidade (minutas no app), controlador, contato e retenção.
5. **Homologação WebRTC:** teste em 2 aparelhos/redes distintas, incluindo 2 interrupções reais seguidas na mesma chamada (critério do Prompt Mestre).
6. Decisão: manter SQLite p/ beta fechado ou migrar já para Supabase/Postgres (precisa do projeto/credenciais).

## Como testar agora
`node server.js` → http://127.0.0.1:3000 · duas contas, curtida mútua, chat e chamada. `npm test` roda a suíte.

## Pesquisa de custos (2026-12-23, a pedido de Oseas)
- Domínio .com.br direto no Registro.br: R$ 40/ano (renovação igual; evitar promo de revendedor com renovação cara).
- Servidor opção zero: Oracle Cloud Always Free em São Paulo (ARM 2 OCPU/12 GB, 200 GB, 10 TB/mês) — exige cartão p/ verificação, capacidade pode faltar, risco de recolhimento por ociosidade em conta só gratuita.
- Pago barato: Hetzner (Europa/EUA, ~€3,79–5,99/mês + IOF/câmbio, latência maior p/ chamadas) ou Contabo US East (€4,40/mês em 24 meses).
- Brasil sem fidelidade longa: Vultr São Paulo US$ 5/mês (1 GB, apertado) — planos maiores em SP têm prêmio de preço. Hostinger KVM1 R$ 29,99/mês só pagando 24 meses adiantado (renova R$ 59,99).
- Recomendação registrada: tentar Oracle grátis p/ o beta; fallback Hetzner. Nada contratado sem sim e sem dados de pagamento de Oseas (cadastro é feito por ele).
