# Guia — Beta do VibeConnect na Oracle grátis (São Paulo)

## Parte 1 — só você pode fazer (conta no seu nome)
1. Crie a conta em oracle.com/cloud/free (pede cartão só para verificação; dentro dos limites Always Free não cobra).
2. **Região principal (home region): escolha Brazil East (Sao Paulo)** — isso NÃO muda depois e o grátis só vale nela.
3. No console: Compute → Instances → Create instance:
   - Imagem: **Ubuntu 24.04** (Canonical)
   - Shape: **Ampere VM.Standard.A1.Flex — 2 OCPU, 12 GB** (limite grátis atual)
   - Rede: crie/selecione a VCN padrão e **atribua IP público**
   - Chave SSH: cole a chave pública que o Milo te passou (ou gere a sua e guarde a privada)
   - Se der "Out of host capacity": tente de novo em outro horário/AD — é o gargalo conhecido do grátis em SP. Não crie shape pago sem querer.
4. Networking → VCN → Security List padrão → Add Ingress Rules (origem 0.0.0.0/0):
   `80/tcp`, `443/tcp`, `3478/tcp`, `3478/udp`, `49152-65535/udp` (a faixa UDP é o relay das chamadas).
5. Anote o **IP público** da VM e me passe (IP pode compartilhar; senha/chave privada, nunca).

## Parte 2 — domínio (R$ 40/ano)
1. Registro.br: registre o `.com.br` escolhido no seu CPF (Pix).
2. DNS: crie registro **A** do subdomínio do app (ex.: `app`) apontando para o IP da VM. (Pode fazer depois que a VM existir.)

## Parte 3 — eu faço (via SSH com a chave)
1. Copio o projeto para a VM e rodo `scripts/deploy-oracle.sh` (Docker, firewall local, `.env` com segredo TURN gerado, sobe app+Caddy HTTPS+Coturn).
2. Confiro `/api/health`, cadastro da sua conta admin, gero os primeiros convites com você.
3. Teste de homologação: 2 aparelhos/redes reais, chamada de vídeo, cortar a rede 2× na mesma chamada e verificar recuperação (critério E20).
4. Backup agendado do banco + cópia fora da VM.

## Avisos honestos
- Sem e-mail transacional no dia 1: confirmação de cadastro fica para depois; recuperação de senha no beta é pelo admin (botão "Nova senha temp." no painel). Oracle Email Delivery tem 3.000/mês grátis — configuramos na sequência com SPF/DKIM no domínio.
- Conta só gratuita pode ter VM ociosa recolhida; uso real do beta + backup frequente mitigam. Se virar problema, migramos o mesmo Docker para Hetzner (~€4–6/mês).
- Nada de cobrança real/premium no beta. Termos seguem minuta até revisão jurídica; beta fechado com convidados conhecidos reduz o risco, não elimina.
