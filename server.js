// Ops Dashboard: รวม NAS, WordPress, เว็บแอป และ VPS ไว้ในหน้าเดียว
// รัน: node server.js   (ต้องใช้ Node.js 18 ขึ้นไป ไม่ต้อง npm install)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createCollector } = require('./lib/collector');
const { createStore } = require('./lib/store');
const wordpress = require('./lib/wordpress');
const { createSettings } = require('./lib/settings');
const { zip } = require('./lib/zip');
const { createUpdater } = require('./lib/updater');
const { createDriveSync } = require('./lib/drivesync');
const { createBackup } = require('./lib/backup');
const { createDevices } = require('./lib/devices');
const { createGmailPull } = require('./lib/gmail');

const CONFIG_PATH = process.env.OPSDASH_CONFIG || path.join(__dirname, 'config.json');
if (!fs.existsSync(CONFIG_PATH)) {
  console.error(`ไม่พบไฟล์ ${CONFIG_PATH} ให้คัดลอก config.example.json เป็น config.json แล้วแก้ค่า`);
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
// ตอนรันในคอนเทนเนอร์บน NAS ตั้งค่าบางอย่างผ่าน environment ได้ (ทับค่าใน config.json)
if (process.env.PUBLIC_URL) config.publicUrl = process.env.PUBLIC_URL.replace(/\/$/, '');
if (process.env.HOST) config.host = process.env.HOST;
const store = createStore(process.env.OPSDASH_DATA || path.join(__dirname, 'data', 'state.json'));
const DATA_DIR = path.dirname(process.env.OPSDASH_DATA || path.join(__dirname, 'data', 'state.json'));
const settings = createSettings(config, CONFIG_PATH);
const driveSync = createDriveSync(config, DATA_DIR, () => settings.save());
const devices = createDevices(config, store, DATA_DIR);
let gmail = null;
const collector = createCollector(config, store, { extraTasks: () => [...driveSync.tasks(), ...devices.tasks(), ...(gmail ? gmail.tasks() : [])] });
gmail = createGmailPull({ config, store, driveSync, collector });
const updater = createUpdater(__dirname, DATA_DIR, config.updateRepo || 'vanillalemongrasshouse/ops-dashboard');
const backup = createBackup(CONFIG_PATH, DATA_DIR);
const PUBLIC = path.join(__dirname, 'public');
const PHOTOS = path.join(path.dirname(process.env.OPSDASH_DATA || path.join(__dirname, 'data', 'state.json')), 'photos');

// บันทึกรูปที่แนบมากับความคืบหน้าออร์เดอร์ (รับเฉพาะ jpg/png/webp ไม่เกิน 4 MB)
function savePhoto(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) return null;
  fs.mkdirSync(PHOTOS, { recursive: true });
  const name = `${crypto.randomBytes(8).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(PHOTOS, name), buf);
  return name;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authorized(req) {
  const { username, password } = config.auth || {};
  if (!username || !password) return false; // บังคับตั้งรหัสผ่านเสมอ
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, ...rest] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return safeEqual(u, username) && safeEqual(rest.join(':'), password);
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 1e5) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (_) { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  // รับอีเมลจาก Google Apps Script: ใช้คีย์ของตัวเอง ไม่ใช้รหัสผ่านแดชบอร์ด
  if (req.url === '/api/inbox' && req.method === 'POST') {
    const key = config.inbox && config.inbox.key;
    if (!key || key.length < 24 || !safeEqual(req.headers['x-inbox-key'] || '', key)) return send(res, 401, { ok: false });
    const body = await readBody(req, 2e6);
    const list = Array.isArray(body.messages) ? body.messages.slice(0, 100) : [];
    return send(res, 200, { ok: true, added: collector.addMails(list) });
  }
  // ไอคอนและ manifest ของแอปบนมือถือ เปิดได้โดยไม่ต้องล็อกอิน (มือถือโหลดไอคอนโดยไม่ส่งรหัสผ่าน)
  const pub = { '/manifest.webmanifest': 'application/manifest+json', '/icon-192.png': 'image/png', '/icon-512.png': 'image/png', '/icon-maskable-512.png': 'image/png', '/apple-touch-icon.png': 'image/png' };
  // หน้าแนะนำแอปและนโยบายความเป็นส่วนตัว (Google ต้องใช้ลิงก์นี้ตอนเปิดแอป Google เป็น In production)
  if (req.method === 'GET' && (req.url === '/privacy' || req.url === '/about')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    return res.end(fs.readFileSync(path.join(PUBLIC, 'privacy.html')));
  }
  if (req.method === 'GET' && pub[req.url]) {
    res.writeHead(200, { 'Content-Type': pub[req.url], 'Cache-Control': 'public, max-age=86400' });
    return res.end(fs.readFileSync(path.join(PUBLIC, req.url.slice(1))));
  }
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Ops Dashboard", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('ต้องเข้าสู่ระบบ');
  }
  const url = new URL(req.url, 'http://localhost');
  try {
    // ทุกคำสั่งที่เปลี่ยนข้อมูลต้องมี header นี้ (ฟอร์มจากเว็บอื่นส่งมาไม่ได้)
    if (req.method === 'POST' && req.headers['x-requested-with'] !== 'ops-dashboard') return send(res, 403, { ok: false, message: 'forbidden' });
    if (url.pathname === '/api/status' && req.method === 'GET') {
      const v = settings.view();
      return send(res, 200, { ...collector.get(), drivesync: driveSync.view(), gmail: gmail.view(), devices: devices.view(), summaryPersona: v.summaryPersona, setup: { telegram: v.telegram.configured, nas: v.nas.length, wordpress: v.wordpress.length, apps: v.apps.length, mail: (collector.get().inboxCount || 0) > 0 || gmail.view().accounts.some((a) => a.status && a.status.ok) } });
    }
    if (url.pathname === '/api/refresh' && req.method === 'POST') return send(res, 200, await collector.refresh());
    if (url.pathname === '/api/telegram/test' && req.method === 'POST') {
      try { if (!(await collector.sendTest())) throw new Error('ยังไม่ได้ตั้งค่า Telegram'); return send(res, 200, { ok: true }); } catch (e) { return send(res, 400, { ok: false, message: e.message }); }
    }
    if (url.pathname === '/api/settings' && req.method === 'GET') return send(res, 200, settings.view());
    if (url.pathname === '/api/system/version' && req.method === 'GET') return send(res, 200, await updater.status());
    if (url.pathname === '/api/drivesync' && req.method === 'GET') return send(res, 200, driveSync.view());
    if (url.pathname.startsWith('/api/drivesync/') && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const what = url.pathname.slice(15);
        if (what === 'google') { if (String(body.token || '').trim()) driveSync.setGoogle(body.token, body.clientId, body.clientSecret, body.email); else driveSync.setClient(body.clientId, body.clientSecret); }
        else if (what === 'jobs') driveSync.setJobs(body.list);
        else if (what === 'test') return send(res, 200, { ok: true, result: await driveSync.test({ folderId: driveSync.folderIdFrom(body.folder), nasId: body.nasId, account: body.account }) });
        else if (what === 'run') driveSync.runNow(body.id);
        else if (what === 'order/plan') return send(res, 200, { ok: true, ...(await driveSync.orderPlan(body.id)) });
        else if (what === 'order/dest') driveSync.setOrderDest(body.id, body.dir);
        else if (what === 'order/create') await driveSync.createOrder(body.id, body.country, body.name);
        else if (what === 'account/remove') driveSync.removeAccount(body.id);
        else if (what === 'oauth/start') return send(res, 200, { ok: true, ...driveSync.oauthStart(body.email, !!body.mail) });
        else if (what === 'oauth/finish') { const r = await driveSync.oauthFinish(body.url, body.email); if (r.mail) await gmail.run().catch(() => {}); return send(res, 200, { ok: true, ...r, drivesync: driveSync.view(), gmail: gmail.view() }); }
        else if (what === 'account/rename') driveSync.renameAccount(body.id, body.email);
        else return send(res, 404, { ok: false });
        return send(res, 200, { ok: true, drivesync: driveSync.view() });
      } catch (e) {
        return send(res, 400, { ok: false, message: e.message });
      }
    }
    // ดึงอีเมลจาก Gmail เอง
    if (url.pathname === '/api/gmail' && req.method === 'GET') return send(res, 200, gmail.view());
    if (url.pathname.startsWith('/api/gmail/') && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const what = url.pathname.slice(11);
        if (what === 'run') await gmail.run();
        else if (what === 'off') driveSync.setMail(String(body.id || ''), false);
        else return send(res, 404, { ok: false });
        return send(res, 200, { ok: true, gmail: gmail.view(), drivesync: driveSync.view(), state: collector.get() });
      } catch (e) {
        return send(res, 400, { ok: false, message: e.message });
      }
    }
    // อุปกรณ์เครือข่ายในวงแลน (อ่านสถานะอย่างเดียว)
    if (url.pathname === '/api/devices' && req.method === 'GET') return send(res, 200, devices.view());
    if (url.pathname.startsWith('/api/devices/') && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const what = url.pathname.slice(13);
        if (what === 'scan') return send(res, 200, { ok: true, devices: await devices.runScan() });
        if (what === 'save') devices.save(body);
        else if (what === 'remove') devices.remove(String(body.id || ''));
        else if (what === 'ignore') devices.ignore(body.mac, body.on !== false);
        else if (what === 'check') await devices.tick();
        else return send(res, 404, { ok: false });
        return send(res, 200, { ok: true, devices: devices.view() });
      } catch (e) {
        return send(res, 400, { ok: false, message: e.message });
      }
    }
    // สำรองค่าตั้งค่าและข้อมูล: ดาวน์โหลด หรือส่งเข้า NAS (ใช้ตอนย้ายเครื่อง)
    if (url.pathname === '/api/system/backup' && req.method === 'GET') return send(res, 200, { ok: true, nas: settings.view().nas.map((n) => ({ id: n.id, name: n.name })), ...driveSync.backupDefault() });
    if (url.pathname === '/api/system/backup/download' && req.method === 'POST') {
      const b = await backup.make();
      try {
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${b.name}"`, 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(b.file));
      } finally { fs.unlinkSync(b.file); }
    }
    if (url.pathname === '/api/system/backup/nas' && req.method === 'POST') {
      const body = await readBody(req);
      let b = null;
      try { b = await backup.make(); return send(res, 200, { ok: true, size: b.size, ...(await driveSync.putFile(body.nasId, b.file, body.dir)) }); }
      catch (e) { return send(res, 400, { ok: false, message: e.message }); }
      finally { if (b) try { fs.unlinkSync(b.file); } catch (_) {} }
    }
    if (url.pathname === '/api/system/update' && req.method === 'POST') {
      try { return send(res, 200, await updater.update()); } catch (e) { return send(res, 500, { ok: false, message: e.message }); }
    }
    if (url.pathname === '/api/settings/apps-script' && req.method === 'GET') {
      // สคริปต์ Gmail ที่ใส่ URL และคีย์ให้แล้ว คัดลอกไปวางใน Google Apps Script ได้ทันที
      const v = settings.view();
      const code = fs.readFileSync(path.join(__dirname, 'apps-script', 'gmail-to-dashboard.gs'), 'utf8')
        .replace(/const DASHBOARD_URL = '.*?';/, `const DASHBOARD_URL = '${v.inbox.url}';`)
        .replace(/const INBOX_KEY = '.*?';/, `const INBOX_KEY = '${v.inbox.key}';`);
      return send(res, 200, code, 'text/plain; charset=utf-8');
    }
    if (url.pathname === '/download/ops-dashboard-connector.zip' && req.method === 'GET') {
      const php = fs.readFileSync(path.join(__dirname, 'wordpress-plugin', 'ops-dashboard-connector.php'));
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="ops-dashboard-connector.zip"' });
      return res.end(zip([{ name: 'ops-dashboard-connector/ops-dashboard-connector.php', data: php }]));
    }
    if (url.pathname.startsWith('/api/settings/') && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const what = url.pathname.slice(14);
        let extra = {};
        if (what === 'nas') settings.setNas(body.list);
        else if (what === 'wordpress') settings.setWordpress(body.list);
        else if (what === 'apps') settings.setApps(body.list);
        else if (what === 'telegram') extra = await settings.setTelegram(body);
        else if (what === 'summary') settings.setSummary(body);
        else if (what === 'telegram/detect') extra = await settings.detectChat();
        else return send(res, 404, { ok: false });
        // ตรวจทุกระบบใหม่ทันที เพื่อให้เห็นผลการเชื่อมต่อ
        const state = what.startsWith('telegram') || what === 'summary' ? collector.get() : await collector.refresh();
        return send(res, 200, { ok: true, ...extra, settings: settings.view(), state });
      } catch (e) {
        return send(res, 400, { ok: false, message: e.message });
      }
    }
    if (url.pathname === '/api/manual' && req.method === 'POST') return send(res, 200, collector.addManual(await readBody(req)));
    if (url.pathname.startsWith('/api/orders') && req.method === 'POST') {
      const body = await readBody(req, 6e6);
      const id = typeof body.id === 'string' ? body.id.replace(/[^a-f0-9]/g, '') : '';
      try {
        if (url.pathname === '/api/orders/create') return send(res, 200, collector.createOrder(body));
        if (url.pathname === '/api/orders/edit') return send(res, 200, collector.editOrder(id, body));
        if (url.pathname === '/api/orders/progress') return send(res, 200, collector.progressOrder(id, body, savePhoto(body.photo)));
        if (url.pathname === '/api/orders/close') return send(res, 200, collector.closeOrder(id, body.received !== false));
        if (url.pathname === '/api/orders/delete') return send(res, 200, collector.removeOrder(id));
      } catch (e) {
        return send(res, 400, { ok: false, message: e.message });
      }
      return send(res, 404, { ok: false });
    }
    if (url.pathname.startsWith('/photos/') && req.method === 'GET') {
      const name = url.pathname.slice(8);
      const file = path.join(PHOTOS, name);
      if (!/^[a-f0-9]{16}\.(jpg|png|webp)$/.test(name) || !fs.existsSync(file)) return send(res, 404, 'ไม่พบรูป', 'text/plain; charset=utf-8');
      res.writeHead(200, { 'Content-Type': { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[name.split('.')[1]], 'Cache-Control': 'private, max-age=86400' });
      return res.end(fs.readFileSync(file));
    }
    if (url.pathname === '/api/task' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.id !== 'string' || body.id.length > 300) return send(res, 400, { ok: false });
      return send(res, 200, collector.setTask(body.id, body));
    }
    if (url.pathname === '/api/wp/update' && req.method === 'POST') {
      const { site, kind, slug } = await readBody(req);
      const s = (config.wordpress || []).find((w) => w.id === site);
      if (!s || !['core', 'plugin', 'theme'].includes(kind)) return send(res, 400, { ok: false, message: 'ข้อมูลไม่ถูกต้อง' });
      const result = await wordpress.update(s, kind, slug);
      collector.refresh().catch(() => {});
      return send(res, 200, result);
    }
    if (req.method !== 'GET') return send(res, 405, { ok: false });
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'ไม่พบหน้า', 'text/plain; charset=utf-8');
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
    return send(res, 200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    return send(res, 500, { ok: false, message: e.message });
  }
});

const PORT = Number(process.env.PORT || config.port || 8090);
const HOST = config.host || '127.0.0.1';
server.listen(PORT, HOST, () => console.log(`Ops Dashboard พร้อมใช้งานที่ http://${HOST}:${PORT}`));

const everyMs = Math.max(1, Number(config.intervalMinutes || 5)) * 60000;
collector.refresh().catch((e) => console.error('refresh:', e.message));
setInterval(() => collector.refresh().catch((e) => console.error('refresh:', e.message)), everyMs);
setInterval(() => { collector.tickDaily(); driveSync.tick(); gmail.tick(); devices.tick().catch((e) => console.error('devices:', e.message)); }, 60000);
setTimeout(() => devices.tick().catch(() => {}), 15000);
