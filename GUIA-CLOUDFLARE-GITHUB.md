# Guia — VibeConnect no GitHub + Cloudflare (beta fechado, custo ~zero)

Arquitetura: GitHub (código, repo privado) → Cloudflare Workers (API) + D1 (banco) +
Static Assets (frontend em `public/`) + Realtime TURN (chamadas; 1.000 GB/mês grátis).
Tempo real por polling curto (3,5 s) no beta; Durable Objects/WebSocket é evolução.

## Parte 1 — contas (só você, ~10 min, sem cartão para começar)
1. **GitHub** (github.com): crie a conta se não tiver e um repositório **privado** chamado `vibeconnect`.
2. **Cloudflare** (cloudflare.com): crie a conta gratuita.

## Parte 2 — subir o código
Opção simples: no repositório vazio, "uploading an existing file" e arraste o conteúdo
do zip (sem a pasta `.git`). Opção com Git (recomendada p/ atualizações):
```bash
git remote add origin https://github.com/SEU-USUARIO/vibeconnect.git
git push -u origin main
```
Me passe a URL do repositório. Se quiser que eu envie atualizações direto, você gera um
token fino (fine-grained, só neste repo, Contents read/write) e me entrega pelo cofre
seguro — nunca cole senha/token no chat comum sem combinarmos o canal.

## Parte 3 — Cloudflare (painel, ~10 min)
1. Workers & Pages → Create → **Import a repository** → conecte o GitHub e escolha `vibeconnect`.
   Build command: (vazio) · Deploy command: `npx wrangler deploy`
2. Crie o banco: Workers & Pages → D1 → Create database → nome `vibeconnect`.
   Copie o **Database ID** e cole em `wrangler.toml` (campo `database_id`), commit/push.
3. Aplique o schema: D1 → vibeconnect → Console, cole o conteúdo de
   `cloudflare/migrations/0001_init.sql` e execute. (Ou `npx wrangler d1 migrations apply vibeconnect --remote`.)
4. Variáveis do Worker (Settings → Variables): `INVITE_ONLY=1` (já no wrangler.toml) e
   `ADMIN_EMAIL=seu@email` — o primeiro cadastro com esse e-mail vira admin sem convite.
5. TURN das chamadas: Realtime → TURN → crie uma **TURN key**. Guarde o Key ID e o API token
   e cadastre como **secrets** do Worker: `TURN_KEY_ID` e `TURN_API_TOKEN`
   (Settings → Variables and Secrets → Add secret). Nunca no GitHub.
   Se a ativação pedir método de pagamento, é só cadastro: os primeiros 1.000 GB/mês são grátis.
6. Deploy. O endereço nasce como `https://vibeconnect.<sua-conta>.workers.dev`.
7. Abra, cadastre-se com o ADMIN_EMAIL (vira admin), vá em Perfil → Moderação e gere
   os convites dos primeiros testadores.

## Parte 4 — domínio próprio (quando quiser, R$ 40/ano)
Registre o `.com.br` no Registro.br, adicione o domínio na Cloudflare (plano Free),
troque os nameservers no Registro.br e, no Worker, Settings → Domains & Routes →
Add custom domain. HTTPS é automático.

## Deploy automático (opcional, já incluído)
`.github/workflows/deploy-cloudflare.yml` roda os testes e publica a cada push na `main`.
Para ativar: no GitHub, Settings → Secrets and variables → Actions, crie
`CLOUDFLARE_API_TOKEN` (token com permissão Workers Scripts + D1 edit) e `CLOUDFLARE_ACCOUNT_ID`.
Alternativa sem GitHub Actions: a integração Git da própria Cloudflare (Parte 3.1) já republica a cada push.

## Limites honestos do plano grátis
- Workers Free: 100 mil requisições/dia e 10 ms de CPU por requisição. O hash de senha
  (PBKDF2) é a operação mais pesada; se o beta crescer ou o login ficar lento, Workers Paid
  é US$ 5/mês e resolve.
- D1 Free: 5 GB no total (banco de até 500 MB). Fotos ficam como data URL no perfil no beta;
  evolução é R2.
- Sem e-mail transacional no dia 1: recuperação de senha é pelo admin (senha temporária).
- Chamada entre aparelhos/redes reais ainda precisa da homologação (2 redes, 2 cortes seguidos).
