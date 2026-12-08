#!/usr/bin/env bash
# ติดตั้ง/อัปเดต Ops Dashboard จาก GitHub ด้วยคำสั่งเดียว (รันบน VPS ด้วย root)
#   curl -fsSL https://raw.githubusercontent.com/vanillalemongrasshouse/ops-dashboard/main/get.sh | bash
set -euo pipefail
cd /root
rm -rf ops-dashboard-main
curl -fsSL https://codeload.github.com/vanillalemongrasshouse/ops-dashboard/tar.gz/refs/heads/main | tar -xz
bash ops-dashboard-main/install.sh --quick </dev/null
