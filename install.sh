#!/usr/bin/env bash
# ติดตั้ง Ops Dashboard บน VPS (Ubuntu 22.04/24.04 หรือ Debian 12) ด้วยคำสั่งเดียว
# วิธีใช้: แตกไฟล์ zip บน VPS แล้วรัน   sudo bash ops-dashboard/install.sh
# รันซ้ำได้ ไม่ทับ config.json และข้อมูลงานเดิม
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
DEST=/opt/ops-dashboard
step() { echo -e "\n\033[1m▶ $1\033[0m"; }

[ "$(id -u)" = 0 ] || { echo "ต้องรันด้วย sudo"; exit 1; }
. /etc/os-release
case "$ID" in ubuntu|debian) ;; *) echo "สคริปต์นี้รองรับ Ubuntu/Debian (เครื่องนี้คือ $ID)"; exit 1;; esac

step "1/7 ติดตั้งโปรแกรมที่ต้องใช้ (Node.js 22, Nginx, Certbot)"
apt-get update -qq
apt-get install -y -qq curl ca-certificates nginx certbot python3-certbot-nginx >/dev/null
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "Node $(node -v)"

step "2/7 คัดลอกไฟล์ไปที่ $DEST"
id opsdash >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin -d "$DEST" opsdash
mkdir -p "$DEST/data"
# คัดลอกโค้ด แต่ไม่ทับ config.json และ data/ ที่มีอยู่
tar -C "$SRC" --exclude=./config.json --exclude=./data -cf - . | tar -C "$DEST" -xf -

step "3/7 ตั้งค่า"
cd "$DEST"
if [ ! -f config.json ]; then
  if [ "${1:-}" = "--quick" ]; then node setup.js --quick </dev/null; else node setup.js </dev/tty; fi
else
  echo "มี config.json อยู่แล้ว ข้าม (แก้ภายหลังด้วย: cd $DEST && sudo node setup.js)"
fi
chown -R opsdash:opsdash "$DEST"
chmod 600 config.json
DOMAIN=$(node -p "(require('./config.json').publicUrl||'').replace(/^https?:\/\//,'')")

step "4/7 ตั้งให้แดชบอร์ดรันตลอดเวลา (systemd)"
cp ops-dashboard.service /etc/systemd/system/ops-dashboard.service
systemctl daemon-reload
systemctl enable --now ops-dashboard >/dev/null
systemctl restart ops-dashboard
sleep 2
systemctl is-active --quiet ops-dashboard && echo "บริการทำงานแล้ว" || { journalctl -u ops-dashboard -n 30 --no-pager; exit 1; }

step "5/7 ตั้ง Nginx สำหรับ $DOMAIN"
if grep -q ssl_certificate /etc/nginx/sites-available/ops-dashboard 2>/dev/null; then
  echo "ตั้ง Nginx และ HTTPS ไว้แล้ว ข้ามขั้น 5-6"
elif [ -n "$DOMAIN" ]; then
  cat > /etc/nginx/sites-available/ops-dashboard <<NGINX
server {
  listen 80;
  server_name $DOMAIN;
  client_max_body_size 8m;
  location / {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_read_timeout 300s;
  }
}
NGINX
  ln -sf /etc/nginx/sites-available/ops-dashboard /etc/nginx/sites-enabled/ops-dashboard
  nginx -t -q && systemctl reload nginx
  if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 'Nginx Full' >/dev/null; ufw allow OpenSSH >/dev/null; fi

  step "6/7 ขอใบรับรอง HTTPS (Let's Encrypt)"
  VPS_IP=$(curl -fsS4 https://api.ipify.org || true)
  DNS_IP=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)
  if [ -n "$VPS_IP" ] && [ "$VPS_IP" = "$DNS_IP" ]; then
    certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect || echo "ขอใบรับรองไม่สำเร็จ ลองใหม่: sudo certbot --nginx -d $DOMAIN"
  else
    echo "⚠️  DNS ของ $DOMAIN ยังไม่ชี้มาที่ VPS นี้ ($VPS_IP) ตอนนี้ชี้ไปที่ '${DNS_IP:-ไม่พบ}'"
    echo "   ไปที่ hPanel → Domains → DNS เพิ่ม A record: ${DOMAIN%%.*} → $VPS_IP"
    echo "   รอ 5-30 นาที แล้วรัน: sudo certbot --nginx -d $DOMAIN --redirect"
  fi
else
  echo "ไม่ได้ใส่โดเมน ข้ามขั้นนี้ (เข้าได้เฉพาะในเครื่อง)"
fi

step "7/7 Tailscale สำหรับเชื่อม NAS"
if ! command -v tailscale >/dev/null; then
  curl -fsSL https://tailscale.com/install.sh | sh >/dev/null
  echo "ติดตั้ง Tailscale แล้ว เชื่อมบัญชีภายหลังด้วย: sudo tailscale up"
else
  tailscale status | head -5 || true
fi

# ให้วางคำสั่งใน Web console ของ Hostinger ได้โดยไม่มีตัวอักษรแปลกแทรก
grep -qs 'enable-bracketed-paste' /root/.inputrc || echo 'set enable-bracketed-paste off' >> /root/.inputrc

echo -e "\n\033[1m✓ ติดตั้งเสร็จ\033[0m ทดสอบการเชื่อมต่อทุกระบบ:"
echo "   cd $DEST && sudo -u opsdash node check.js --telegram"
