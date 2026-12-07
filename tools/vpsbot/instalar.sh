#!/usr/bin/env bash
# Instala o VPS Bot como serviço. Rode na VPS: sudo bash instalar.sh
# Pede o token do BotFather e o seu ID do Telegram (o token não aparece na tela).
set -euo pipefail
cd "$(dirname "$0")"
install -d -m 755 /opt/vpsbot /etc/vpsbot
install -m 755 vpsbot.py /opt/vpsbot/vpsbot.py
[ -f /etc/vpsbot/projetos.json ] || install -m 644 projetos.exemplo.json /etc/vpsbot/projetos.json
if [ ! -f /etc/vpsbot/vpsbot.env ]; then
  TOKEN="${TELEGRAM_TOKEN:-}"; ID="${TELEGRAM_ALLOWED_IDS:-}"
  [ -n "$TOKEN" ] || { read -rsp "Token do BotFather: " TOKEN; echo; }
  [ -n "$ID" ] || read -rp "Seu ID do Telegram (número): " ID
  umask 077
  printf 'TELEGRAM_TOKEN=%s\nTELEGRAM_ALLOWED_IDS=%s\n' "$TOKEN" "$ID" > /etc/vpsbot/vpsbot.env
  chown root:duam /etc/vpsbot/vpsbot.env; chmod 640 /etc/vpsbot/vpsbot.env
fi
install -m 644 vpsbot.service /etc/systemd/system/vpsbot.service
systemctl daemon-reload
systemctl enable --now vpsbot
systemctl restart vpsbot
sleep 2; systemctl --no-pager status vpsbot | head -5
echo "Pronto. Mande /p no bot."
