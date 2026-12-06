#!/usr/bin/env bash
# Instala ou atualiza a Central Max Buriti na VPS. Rodar de dentro da pasta do repositório (sugestão: /opt/central-maxburiti):
#   bash deploy/maxburiti/instalar.sh
# Pode rodar de novo quantas vezes quiser: não troca o .env que já existe e não mexe nos outros serviços da VPS
# (só cria o site "maxburiti" no nginx e o certificado de maxburiti.japax01.com.br).
set -euo pipefail
cd "$(dirname "$0")/../.."

DOMINIO=maxburiti.japax01.com.br
PORTA=3110
gera() { openssl rand -hex "${1:-24}"; }

if [ ! -f .env ]; then
  echo ">> Criando .env (senhas geradas aqui, ficam só na VPS)"
  cp .env.example .env
  definir() { # definir CHAVE valor  (troca a linha "CHAVE=..." do .env)
    local k="$1" v="$2"
    if grep -q "^$k=" .env; then sed -i "s|^$k=.*|$k=$v|" .env; else echo "$k=$v" >> .env; fi
  }
  definir APP_PORT "$PORTA"
  definir POSTGRES_PASSWORD "$(gera 24)"
  definir ADMIN_PASSWORD "$(gera 8)"
  definir WA_VERIFY_TOKEN "$(gera 16)"
  definir API_TOKEN "$(gera 24)"
  definir PUBLIC_URL "https://$DOMINIO"
  definir EMAIL_FROM "Central Max Buriti <convites@japax01.com.br>"
  definir WA_PHONE_NUMBER_ID 1290204400837327
  definir WA_WABA_ID 1795998154892442
  definir WA_FLOW_CHAMADO_ID 1820614379209861
  definir WA_FLOW_VAGA_ID 4161321144174425
  definir WA_FLOW_CADASTRO_ID 1891364865375913
  definir TYPEBOT_PUBLIC_ID whatsapp-project-bvn50go
  chmod 600 .env
else
  echo ">> .env já existe, mantido"
fi

echo ">> Subindo os containers (porta 127.0.0.1:$PORTA)"
docker compose up -d --build

echo ">> Esperando o app responder"
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORTA/health" -o /dev/null 2>/dev/null; then break; fi
  sleep 2
done
curl -fsS "http://127.0.0.1:$PORTA/health" -o /dev/null && echo "   app no ar"

if [ ! -f /etc/nginx/sites-available/maxburiti ]; then
  echo ">> Nginx: site maxburiti"
  sudo cp deploy/maxburiti/nginx.conf /etc/nginx/sites-available/maxburiti
  sudo ln -sf /etc/nginx/sites-available/maxburiti /etc/nginx/sites-enabled/maxburiti
  sudo nginx -t
  sudo systemctl reload nginx
fi
if ! sudo test -d "/etc/letsencrypt/live/$DOMINIO"; then
  echo ">> Certificado HTTPS"
  sudo certbot --nginx -d "$DOMINIO" --non-interactive --agree-tos --redirect --register-unsafely-without-email || \
    echo "!! certbot falhou: rode 'sudo certbot --nginx -d $DOMINIO' à mão"
fi
echo ">> Pronto: https://$DOMINIO  (usuário admin; senha em ADMIN_PASSWORD no .env)"
