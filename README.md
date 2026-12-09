# Ops Dashboard: แดชบอร์ดงานเซิร์ฟเวอร์

หน้าเดียวที่รวมทุกระบบ และสรุป **"งานที่ต้องทำ"** ไว้บนสุด

| ระบบ | ดูอะไรบ้าง | กดทำอะไรได้ |
|---|---|---|
| NAS Synology DS923+ × 3 | DSM เวอร์ชัน/มีอัปเดตไหม, อุณหภูมิ, CPU/แรม, พื้นที่ Volume, สุขภาพดิสก์, Cloud Sync จาก Google Drive, Hyper Backup | เปิดหน้าอัปเดต DSM, Cloud Sync, Hyper Backup |
| ออร์เดอร์ซัพพลายเออร์ | ถึงขั้นตอนไหน, เสร็จกี่ชิ้น, ช้ากว่าแผนไหม, คาดว่าเสร็จวันไหน | เตือนถามทุกสัปดาห์, ข้อความถามซัพส่งทาง LINE, บันทึกความคืบหน้า+รูป |
| Gmail | อีเมลที่เป็นงาน (ป้าย "งาน" หรือจากผู้ส่งที่กำหนด) พร้อมวันกำหนดที่อ่านจากเนื้อหา | เปิดอีเมล, เสร็จแล้ว, เลื่อน, แก้วันกำหนด |
| เว็บ WordPress | เว็บล่มไหม, ความเร็ว, SSL, อัปเดต WordPress/ปลั๊กอิน/ธีม | กดอัปเดตจากแดชบอร์ด (มีขั้นยืนยัน) |
| เว็บเทรดเดอร์, ปังคิณณ์, ทะเบียนลูกบ้าน อสม. | ออนไลน์ไหม, ความเร็ว, SSL, error ใน 24 ชม. | เปิดแอป |
| VPS Hostinger | CPU, แรม, ดิสก์ | - |

แจ้งเตือนเข้า **Telegram** เฉพาะงานใหม่ที่ "ด่วน" หรือ "ต้องดูแล" (ไม่ส่งซ้ำทุก 5 นาที) และแจ้งเมื่อแก้ไขแล้ว

ไม่ต้อง `npm install` ใช้แค่ Node.js 18 ขึ้นไป

---

## ติดตั้งเร็ว (แนะนำ)

```bash
# บนคอมพิวเตอร์ของคุณ: ส่งไฟล์ขึ้น VPS (แทน IP ด้วย IP ของ VPS ใน hPanel)
scp ops-dashboard.zip root@IP-ของ-VPS:/root/

# บน VPS (ssh root@IP-ของ-VPS หรือ Browser terminal ใน hPanel)
apt-get install -y unzip && unzip -o ops-dashboard.zip && sudo bash ops-dashboard/install.sh
```

`install.sh` ติดตั้ง Node.js, Nginx, HTTPS, ตั้งให้รันตลอดเวลา, ติดตั้ง Tailscale และเปิดตัวช่วยตั้งค่าที่ถามทีละข้อ (โดเมน, รหัสผ่าน, Telegram, NAS, WordPress, เว็บแอป, Gmail)

คำสั่งที่ใช้บ่อยหลังติดตั้ง:

| คำสั่ง | ทำอะไร |
|---|---|
| `cd /opt/ops-dashboard && sudo -u opsdash node check.js --telegram` | ทดสอบการเชื่อมต่อทุกระบบ บอกว่าต้องแก้อะไร |
| `cd /opt/ops-dashboard && sudo node setup.js nas` | แก้ค่าเฉพาะส่วน (basic, telegram, nas, wordpress, apps, inbox) |
| `sudo systemctl restart ops-dashboard` | รีสตาร์ตหลังแก้ค่า |
| `sudo journalctl -u ops-dashboard -f` | ดู log |
| อัปเดตเวอร์ชันใหม่: unzip ไฟล์ใหม่แล้วรัน `sudo bash ops-dashboard/install.sh` อีกครั้ง | ค่าเดิมและข้อมูลงานไม่หาย |

รายละเอียดแต่ละขั้นอยู่ด้านล่าง

## ขั้นที่ 1: เชื่อม VPS กับ NAS ทั้ง 3 ตัวด้วย Tailscale

NAS อยู่ในวงแลน VPS อยู่บนอินเทอร์เน็ต วิธีที่ปลอดภัยที่สุดคือ VPN แบบ Tailscale (ไม่ต้องเปิดพอร์ต NAS สู่สาธารณะ)

1. ที่ NAS แต่ละตัว: Package Center → ค้นหา **Tailscale** → ติดตั้ง → ล็อกอินบัญชีเดียวกัน
2. ที่ VPS: `curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up`
3. ดู IP ของ NAS ที่ https://login.tailscale.com/admin/machines (ขึ้นต้นด้วย `100.`) ใส่ใน `config.json`

## ขั้นที่ 2: สร้างบัญชีสำหรับแดชบอร์ดบน NAS (ทำทั้ง 3 ตัว)

1. Control Panel → User & Group → Create → ชื่อ `opsdash`
2. ใส่ในกลุ่ม **administrators** (DSM ให้ดูสถานะดิสก์และอัปเดตเฉพาะผู้ดูแล)
3. **ไม่เปิด 2FA** ให้บัญชีนี้ (ระบบล็อกอินอัตโนมัติไม่ได้ถ้ามี 2FA) และตั้งรหัสผ่านยาวๆ
4. Control Panel → Login Portal: จดพอร์ต HTTPS (ปกติ 5001)

> ปุ่ม "อัปเดต DSM" จะเปิดหน้า Update & Restore ของ NAS ตัวนั้นให้กดติดตั้งเอง เพราะการอัปเดตเฟิร์มแวร์ทำให้ NAS รีสตาร์ต ควรทำตอนที่คุณพร้อมและสำรองการตั้งค่าแล้ว

## ขั้นที่ 3: ตั้ง Cloud Sync ดึงไฟล์จาก Google Drive (ทำบน NAS ที่ต้องรับไฟล์)

1. Package Center → ติดตั้ง **Cloud Sync**
2. เปิด Cloud Sync → เพิ่ม Google Drive → ล็อกอิน Google
3. เลือกโฟลเดอร์ต้นทางใน Drive และโฟลเดอร์ปลายทางใน NAS
4. Sync direction: **Download remote changes only** (ดึงทางเดียว ไฟล์ใน Drive ไม่ถูกแก้)

แดชบอร์ดจะเตือนเมื่อ Cloud Sync ผิดพลาด หยุดอยู่ หรือมีไฟล์รอเข้า NAS

## ขั้นที่ 4: ติดตั้งปลั๊กอินในเว็บ WordPress

1. บีบโฟลเดอร์ `wordpress-plugin` เป็น zip แล้วอัปโหลดที่ wp-admin → Plugins → Add New → Upload → เปิดใช้งาน
2. เพิ่มบรรทัดนี้ใน `wp-config.php` (สร้างคีย์ด้วย `openssl rand -hex 32`)
   ```php
   define( 'OPSDASH_KEY', 'คีย์ยาว 64 ตัวอักษรที่สร้างไว้' );
   ```
3. ใส่คีย์เดียวกันใน `config.json` ช่อง `wordpress[].key`

## ขั้นที่ 5 (แนะนำ): เพิ่ม health endpoint ในเว็บแอปทั้ง 3 ตัว

ถ้าไม่ทำ แดชบอร์ดก็ยังเช็กว่าเว็บเปิดได้ไหม ความเร็ว และ SSL ได้ แต่ถ้าเพิ่ม `/api/health` จะเห็น error ใน 24 ชม. และสถานะฐานข้อมูลด้วย ให้ตอบ JSON แบบนี้:

```json
{ "status": "ok", "errors_24h": 0, "last_error": null, "version": "1.2.3", "db": "ok" }
```

ตัวอย่าง Express (Node.js):

```js
let errors = [];
app.use((err, req, res, next) => { errors.push({ at: Date.now(), msg: err.message }); next(err); });
app.get('/api/health', async (req, res) => {
  const since = Date.now() - 864e5;
  errors = errors.filter((e) => e.at > since);
  let db = 'ok';
  try { await pool.query('SELECT 1'); } catch (e) { db = 'error'; }
  res.json({ status: db === 'ok' ? 'ok' : 'error', errors_24h: errors.length,
    last_error: errors.at(-1)?.msg ?? null, version: process.env.npm_package_version, db });
});
```

## ขั้นที่ 6: สร้างบอต Telegram

1. คุยกับ **@BotFather** → `/newbot` → ได้ `botToken`
2. ส่งข้อความหาบอตของคุณ 1 ครั้ง แล้วเปิด `https://api.telegram.org/bot<TOKEN>/getUpdates` ดูเลข `chat.id`
3. ใส่ทั้งสองค่าใน `config.json` (ถ้าอยากส่งเข้ากลุ่ม ให้เชิญบอตเข้ากลุ่ม แล้ว chat id จะขึ้นต้นด้วย `-`)

## ขั้นที่ 6.1: ดึงงานจาก Gmail เข้าแดชบอร์ด

ใช้ Google Apps Script (ฟรี รันในบัญชี Google ของคุณเอง ไม่ต้องเก็บรหัส Gmail ไว้บน VPS)

1. สร้างคีย์: `openssl rand -hex 32` ใส่ใน `config.json` ช่อง `inbox.key`
2. เปิด https://script.google.com → New project → วางโค้ดจาก `apps-script/gmail-to-dashboard.gs`
3. แก้ `DASHBOARD_URL` (เช่น `https://ops.yourdomain.com/api/inbox`) และ `INBOX_KEY`
4. ปรับ `QUERY` ว่าอีเมลแบบไหนนับเป็นงาน ค่าเริ่มต้นคือ อีเมลที่ติดป้าย **งาน**, จาก Synology/Hostinger/WordPress/Wordfence หรือหัวเรื่องมีคำว่า ด่วน, ใบแจ้งหนี้, หมดอายุ, invoice, expire
5. กด Run ฟังก์ชัน `setup` หนึ่งครั้ง แล้วอนุญาตสิทธิ์ ระบบจะเช็กทุก 10 นาที
6. อีเมลที่ส่งเข้าแดชบอร์ดแล้วจะติดป้าย `dashboard-added` จะได้ไม่ส่งซ้ำ

> อยากให้อีเมลไหนเป็นงาน แค่ติดป้าย "งาน" ใน Gmail ก็พอ

## วันกำหนดอัตโนมัติ

ทุกงานได้วันกำหนดเองโดยไม่ต้องตั้ง และแก้เองได้ในหน้าแดชบอร์ด

| งาน | วันกำหนด |
|---|---|
| อีเมลที่มีวันที่ในข้อความ เช่น "ภายใน 15 ธ.ค. 2569", "ครบกำหนด 31/12/69", "within 7 days", "expires on Dec 20", "พรุ่งนี้", "สิ้นเดือน" | อ่านจากข้อความ (รองรับ พ.ศ. และ ค.ศ.) |
| อีเมลที่ไม่มีวันที่ | ด่วน = วันที่ได้รับ, สำคัญ = +2 วัน, ทั่วไป = +3 วัน |
| งานระบบ ด่วน (เว็บล่ม ดิสก์เสีย สำรองข้อมูลล้มเหลว) | วันที่ตรวจเจอ |
| SSL ใกล้หมดอายุ | 7 วันก่อนหมดอายุ |
| อัปเดต DSM | วันเสาร์ถัดไป (เพราะ NAS ต้องรีสตาร์ต) |
| งานระบบ ต้องดูแล | +2 วัน |
| อัปเดตปลั๊กอิน/ทั่วไป | +7 วัน |

วันกำหนดนับจากวันที่ระบบเห็นงานครั้งแรก จึงไม่เลื่อนไปเรื่อยๆ ทุกรอบที่ตรวจ

ในแต่ละงานกดได้: **เสร็จแล้ว**, **เลื่อน 1 วัน**, **เลื่อน 7 วัน**, หรือเปลี่ยนวันที่เอง
- งานระบบที่กด "เสร็จแล้ว" แต่ระบบยังตรวจเจอปัญหาอยู่ จะกลับมาแสดงหลัง 24 ชม. (กันลืมเรื่องที่ยังไม่หายจริง)
- งานระบบที่แก้แล้วจริงจะหายไปเอง
- ปุ่ม + มุมขวาบน เพิ่มงานเองได้

สถานะงานเก็บที่ `data/state.json` (สำรองไฟล์นี้ไว้ด้วย)

## ติดตามออร์เดอร์ซัพพลายเออร์

เมนู **ออร์เดอร์** → กด **เปิดออร์เดอร์** ใส่ ซัพพลายเออร์, ชื่อผู้ติดต่อใน LINE, รายการ, จำนวน, เลขที่ออร์เดอร์, วันสั่ง, กำหนดเสร็จ, ขั้นตอนการผลิต และวัน/เวลาที่อยากให้เตือนถามความคืบหน้า (ค่าเริ่มต้น จันทร์ 10:00)

ขั้นตอนเริ่มต้น: สั่งผ้า/วัตถุดิบ → ตัด → สกรีน/ปัก → เย็บ → QC → แพ็ก → ส่งของ (แก้ได้ทุกออร์เดอร์)

ระบบทำอะไรให้:
- **ทุกสัปดาห์ตามวันที่ตั้งไว้** สร้างงาน "ถามความคืบหน้า" ในรายการงานและส่ง Telegram ถ้ายังไม่ได้บันทึกอัปเดตตั้งแต่รอบนั้น งานนี้จะหายเองเมื่อบันทึกความคืบหน้าแล้ว
- ปุ่ม **ข้อความถามซัพ** เขียนข้อความสุภาพให้ (เลือกลงท้าย ครับ/ค่ะ แก้ข้อความได้) แล้วกด **ส่งทาง LINE** เพื่อเปิด LINE เลือกแชทซัพ หรือกด **คัดลอก** ไปวางเอง
- ซัพตอบใน LINE แล้ว กด **อัปเดตความคืบหน้า** เลือกขั้นตอน ใส่จำนวนที่เสร็จ หมายเหตุ และแนบรูปที่ซัพส่งมา (ระบบย่อรูปให้อัตโนมัติ เก็บที่ `data/photos`)
- **แผนเทียบของจริง** แบ่งเวลาจากวันสั่งถึงกำหนดเสร็จให้แต่ละขั้นเท่าๆ กัน แถบขั้นตอนมีเครื่องหมาย "แผน" บอกว่าตอนนี้ควรถึงไหน
- **คาดว่าเสร็จ** คำนวณจากความเร็วที่ผ่านมา ถ้าช้ากว่าแผนจะขึ้นงาน "ช้ากว่าแผน" (ถ้าคาดว่าเลยกำหนดเกิน 3 วัน จะเป็นงานด่วน)
- **3 วันก่อนกำหนดส่ง** ขึ้นงาน "เตรียมรับของ/ตรวจ QC" และถ้าเลยกำหนดแล้วยังไม่ได้รับของ ขึ้นงานด่วน
- อีเมลที่มีเลขที่ออร์เดอร์ (เช่น PO-6912) จะแนบเข้าประวัติของออร์เดอร์นั้นให้
- รับของแล้วกด **รับของแล้ว** เพื่อปิดออร์เดอร์

> ข้อจำกัด: LINE ไม่เปิดให้ระบบภายนอกอ่านแชทส่วนตัว จึงต้องกดบันทึกความคืบหน้าเอง (ใช้เวลาไม่กี่วินาทีบนมือถือ) ถ้าในอนาคตซัพยอมคุยผ่าน LINE Official Account ของร้าน สามารถต่อ LINE Messaging API ให้ดึงข้อความอัตโนมัติได้

## สรุปงานรายวันและ heartbeat

- `telegram.dailyAt`: ส่งสรุปงานที่เกินกำหนดและต้องทำวันนี้เข้า Telegram ทุกวัน (ค่าเริ่มต้น 08:00)
- `heartbeatUrl`: สมัคร https://healthchecks.io (ฟรี) สร้าง check รอบ 5 นาที แล้วใส่ ping URL ไว้ตรงนี้ ถ้า VPS หรือแดชบอร์ดดับ healthchecks จะเตือนคุณเอง (แดชบอร์ดเตือนตัวเองไม่ได้ถ้าตัวมันดับ)

## ขั้นที่ 7: ติดตั้งบน VPS Hostinger

```bash
# ติดตั้ง Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash - && sudo apt install -y nodejs

# วางไฟล์
sudo useradd -r -s /usr/sbin/nologin opsdash
sudo mkdir -p /opt/ops-dashboard && sudo cp -r . /opt/ops-dashboard
cd /opt/ops-dashboard && sudo cp config.example.json config.json && sudo nano config.json
sudo mkdir -p data && sudo chown -R opsdash:opsdash /opt/ops-dashboard && sudo chmod 600 config.json

# ทดสอบรัน
sudo -u opsdash node server.js

# ตั้งให้รันตลอดเวลา
sudo cp ops-dashboard.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now ops-dashboard
sudo journalctl -u ops-dashboard -f      # ดู log
```

### เปิดใช้ผ่านโดเมนพร้อม HTTPS (Nginx)

แดชบอร์ดฟังที่ `127.0.0.1:8090` เท่านั้น ให้ Nginx เป็นด่านหน้า

```nginx
server {
  server_name ops.yourdomain.com;
  location / {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header Host $host;
    proxy_read_timeout 300s;   # อัปเดตปลั๊กอินอาจใช้เวลานาน
  }
}
```

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo certbot --nginx -d ops.yourdomain.com
```

อย่าลืมชี้ DNS `ops.yourdomain.com` มาที่ IP ของ VPS ใน hPanel

## ความปลอดภัย

- แดชบอร์ดบังคับรหัสผ่านเสมอ (ช่อง `auth` ใน config) ถ้าไม่ตั้งจะเข้าไม่ได้
- `config.json` มีรหัสผ่าน NAS และคีย์ทั้งหมด: `chmod 600` และห้ามขึ้น Git
- NAS เข้าถึงผ่าน Tailscale เท่านั้น ไม่ต้องเปิดพอร์ต 5001 บนเราเตอร์
- ปุ่มอัปเดต WordPress ต้องกดยืนยัน 2 ครั้ง แนะนำให้สำรองเว็บใน hPanel ก่อนอัปเดตใหญ่

## ปรับค่าเตือน

ใน `config.json` → `thresholds`: `diskPct` (เตือนพื้นที่ %), `diskTemp` (°C), `sslDays` (เตือนก่อน SSL หมดกี่วัน), `slowMs` (เว็บช้ากว่ากี่มิลลิวินาที) และ `intervalMinutes` (ตรวจทุกกี่นาที)

## แก้ปัญหา

| อาการ | สาเหตุที่พบบ่อย |
|---|---|
| NAS: ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง | พิมพ์ผิด หรือบัญชีไม่ได้อยู่กลุ่ม administrators |
| NAS: บัญชีเปิด 2FA | สร้างบัญชี opsdash แยกที่ไม่เปิด 2FA |
| NAS: ECONNREFUSED / หมดเวลา | Tailscale บน NAS หรือ VPS ไม่ได้ออนไลน์ หรือพอร์ตผิด |
| NAS: certificate error | ใส่ `"insecureTLS": true` (ปลอดภัยเพราะวิ่งใน Tailscale) |
| WordPress: ยังไม่ได้ติดตั้งปลั๊กอิน | ปลั๊กอินยังไม่ได้เปิดใช้ หรือ REST API ถูกปลั๊กอินความปลอดภัยบล็อก |
| WordPress: อัปเดตไม่สำเร็จ เขียนไฟล์ไม่ได้ | สิทธิ์ไฟล์บนโฮสต์ ให้อัปเดตใน wp-admin แทน |

## ซิงก์ Google Drive → NAS (รวมโฟลเดอร์ที่ "แชร์กับฉัน")

หน้าตั้งค่า หัวข้อ **7** ใช้ rclone บน VPS ดึงไฟล์จากโฟลเดอร์ Google Drive แล้วส่งเข้า NAS ผ่าน SFTP บน Tailscale ตามรอบเวลา (ค่าเริ่มต้นทุก 1 ชั่วโมง)

- ใช้ `rclone copy`: ไฟล์ใน NAS ไม่ถูกลบแม้ต้นทางลบ, Google Docs/Sheets/Slides แปลงเป็น docx/xlsx/pptx
- แดชบอร์ดติดตั้ง rclone เองที่ `data/bin/rclone` (ไม่ต้องใช้ root)
- ต้องทำเอง: (1) บนคอมรัน `rclone authorize "drive"` แล้ววาง token ในหน้าตั้งค่า (2) เปิด SFTP ใน DSM และให้ opsdash มีสิทธิ์เขียนโฟลเดอร์ปลายทาง
- ซิงก์ล้มเหลวหรือไม่สำเร็จนานเกินไป จะขึ้นเป็นงานและเตือนเข้า Telegram
