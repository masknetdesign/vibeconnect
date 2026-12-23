#!/bin/bash
# VibeConnect — deploy na Oracle Cloud Always Free (Ubuntu 24.04 ARM, São Paulo)
# Uso: dentro da pasta do projeto na VM:  bash scripts/deploy-oracle.sh
set -euo pipefail
echo "== 1/5 Instalando Docker (se faltar) =="
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi
echo "== 2/5 Firewall local (iptables da imagem Oracle) =="
# A Oracle bloqueia por padrão no iptables da VM além da Security List do console.
for spec in "tcp 80" "tcp 443" "tcp 3478" "udp 3478"; do
  set -- $spec
  sudo iptables -C INPUT -p "$1" --dport "$2" -j ACCEPT 2>/dev/null || sudo iptables -I INPUT -p "$1" --dport "$2" -j ACCEPT
done
sudo iptables -C INPUT -p udp --dport 49152:65535 -j ACCEPT 2>/dev/null || sudo iptables -I INPUT -p udp --dport 49152:65535 -j ACCEPT
sudo sh -c 'iptables-save > /etc/iptables/rules.v4' 2>/dev/null || sudo netfilter-persistent save 2>/dev/null || echo "(aviso: persistência do iptables não configurada; regras valem até reiniciar)"
echo "== 3/5 Configuração (.env) =="
if [ ! -f .env ]; then
  read -rp "Domínio do app (ex.: app.vibeconnect.com.br): " DOMAIN
  read -rp "Seu e-mail (vira admin ao cadastrar): " ADMIN_EMAIL
  TURN_SECRET=$(openssl rand -hex 32)
  cat > .env <<EOF
DOMAIN=$DOMAIN
ADMIN_EMAIL=$ADMIN_EMAIL
INVITE_ONLY=1
TURN_URLS=turn:$DOMAIN:3478,turn:$DOMAIN:3478?transport=tcp
TURN_SECRET=$TURN_SECRET
EOF
  chmod 600 .env
  echo ".env criado (segredo TURN gerado, não compartilhe)."
fi
echo "== 4/5 Subindo app + HTTPS + TURN =="
sudo docker compose up -d --build
echo "== 5/5 Conferindo saúde =="
sleep 5
sudo docker compose ps
curl -s http://127.0.0.1:3000/api/health || sudo docker compose exec -T app wget -qO- http://127.0.0.1:3000/api/health || true
echo
echo "Pronto. Aponte o DNS do domínio (registro A) para o IP público desta VM;"
echo "o Caddy emite o certificado HTTPS sozinho quando o DNS propagar."
echo "Lembrete: na Security List da Oracle libere entrada 80/tcp, 443/tcp, 3478/tcp+udp e 49152-65535/udp."
