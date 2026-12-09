#!/usr/bin/env bash
# ติดตั้ง/อัปเดต Ops Dashboard จาก GitHub ด้วยคำสั่งเดียว (รันบน VPS ด้วย root)
#   curl -fsSL https://raw.githubusercontent.com/vanillalemongrasshouse/ops-dashboard/main/get.sh | bash
set -euo pipefail
cd /root
rm -rf ops-dashboard-main
curl -fsSL https://codeload.github.com/vanillalemongrasshouse/ops-dashboard/tar.gz/refs/heads/main | tar -xz
bash ops-dashboard-main/install.sh --quick </dev/null
# จดเวอร์ชันที่ติดตั้ง เพื่อให้ปุ่มอัปเดตในแดชบอร์ดรู้ว่ามีของใหม่หรือไม่
SHA=$(curl -fsSL https://api.github.com/repos/vanillalemongrasshouse/ops-dashboard/commits/main | grep -m1 '"sha"' | cut -d'"' -f4 || true)
[ -n "$SHA" ] && echo "{\"sha\":\"$SHA\",\"updatedAt\":\"$(date -Is)\"}" > /opt/ops-dashboard/data/version.json && chown opsdash:opsdash /opt/ops-dashboard/data/version.json || true
