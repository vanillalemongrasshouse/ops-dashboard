// อุปกรณ์เครือข่ายในวงแลนเดียวกับเครื่องที่รันแดชบอร์ด (เราเตอร์ ไวไฟ สวิตช์ คอม)
// - สแกนหาอุปกรณ์: ลองเปิดการเชื่อมต่อ TCP ไปทุก IP ในวงแลน แล้วอ่านตาราง ARP ของเครื่อง (/proc/net/arp)
//   ได้ IP + MAC แล้วดูยี่ห้อการ์ดเครือข่ายจาก MAC (ฐานข้อมูล OUI ดาวน์โหลดเก็บไว้ใน data/bin)
// - ตรวจสถานะทุกนาที: พอร์ตที่ตอบ (เปิดหรือปฏิเสธ) = ออนไลน์ ถ้าไม่ตอบเลยดูว่ายังตอบ ARP อยู่ไหม
// - หลุดเกินที่กำหนด (ค่าเริ่มต้น 5 นาที) แจ้ง Telegram และแจ้งอีกครั้งเมื่อกลับมา
// อ่านอย่างเดียว: ไม่ล็อกอิน ไม่ส่งคำสั่ง และไม่เปลี่ยนค่าในอุปกรณ์ตัวไหน
const fs = require('fs');
const os = require('os');
const net = require('net');
const dns = require('dns');
const dgram = require('dgram');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const telegram = require('./telegram');

const TYPES = ['router', 'wifi', 'switch', 'computer', 'camera', 'other'];
const TYPE_NAME = { router: 'เราเตอร์', wifi: 'ไวไฟ', switch: 'สวิตช์/ฮับ', computer: 'คอมพิวเตอร์', camera: 'กล้องวงจรปิด', other: 'อื่นๆ' };
// ยี่ห้อกล้องวงจรปิด (ดูจาก MAC) Imilab/Chuangmi คือผู้ผลิตกล้องให้ Xiaomi
const CAMERA_VENDORS = /imilab|chuangmi|hikvision|dahua|ezviz|uniview|reolink|wyze|imou|vstarcam|hanwha|axis communications|foscam|amcrest|annke|tp-link.*tapo/;
// พอร์ตที่ลองตอนสแกน (ใช้เดาประเภทและเลือกพอร์ตที่ใช้ตรวจสถานะ)
const SCAN_PORTS = [80, 443, 22, 23, 53, 139, 445, 554, 3389, 5900, 8080, 8443];
const REMOTE_NAME = { 3389: 'Remote Desktop', 5900: 'VNC', 22: 'SSH' };
const OUI_SOURCES = [
  'https://www.wireshark.org/download/automated/data/manuf',
  'https://standards-oui.ieee.org/oui/oui.csv',
];

const clean = (s, n = 120) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const isIp = (s) => net.isIPv4(String(s || ''));
const normMac = (s) => {
  const h = String(s || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return h.length === 12 ? h.match(/../g).join(':') : '';
};
const ipNum = (ip) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
const numIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
const isPrivate = (ip) => /^(10|127)\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
// MAC ที่ตั้งขึ้นเอง (บิตที่ 2 ของไบต์แรก) มักเป็นมือถือที่สุ่ม MAC
const randomMac = (mac) => !!mac && (parseInt(mac.slice(0, 2), 16) & 2) === 2;

// ---------- เครื่องมือเครือข่าย ----------

// ลองเชื่อมต่อ TCP: open = เปิดอยู่, refused = เครื่องตอบว่าไม่เปิด (แปลว่าเครื่องออนไลน์), unreach/timeout = ไม่ตอบ
function probe(ip, port, timeout = 1500) {
  return new Promise((resolve) => {
    const started = Date.now();
    const s = new net.Socket();
    let done = false;
    const end = (r) => { if (done) return; done = true; clearTimeout(t); s.destroy(); resolve({ port, r, ms: Date.now() - started }); };
    const t = setTimeout(() => end('timeout'), timeout);
    s.once('connect', () => end('open'));
    s.once('error', (e) => end(e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET' ? 'refused' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'unreach' : 'timeout'));
    s.connect(port, ip);
  });
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ตาราง ARP ของเครื่อง: { ip: mac } เฉพาะรายการที่ตอบแล้ว (flags 0x2)
function readArp(file = '/proc/net/arp') {
  const map = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(1)) {
      const [ip, , flags, mac, , dev] = line.trim().split(/\s+/);
      if (!isIp(ip) || !(parseInt(flags, 16) & 2)) continue;
      const m = normMac(mac);
      if (m && m !== '00:00:00:00:00:00') map[ip] = { mac: m, dev };
    }
  } catch (_) { /* ไม่มีไฟล์ (ไม่ใช่ Linux) */ }
  return map;
}

function readGateways(file = '/proc/net/route') {
  const gw = new Set();
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(1)) {
      const p = line.trim().split(/\s+/);
      if (p[1] !== '00000000' || !p[2] || p[2] === '00000000') continue;
      gw.add(Buffer.from(p[2], 'hex').reverse().join('.'));
    }
  } catch (_) { /* */ }
  return gw;
}

// วงแลนของเครื่องนี้ (ข้าม Tailscale, Docker, PPPoE และ IP สาธารณะ) จำกัดวงละไม่เกิน /24
function localSubnets() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (/^(lo|docker|br-|veth|tailscale|ts\d|tun|tap|wg|ppp|virbr|zt)/i.test(name)) continue;
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || !isPrivate(a.address) || /^100\./.test(a.address)) continue;
      const bits = Math.max(24, Math.min(30, Number(String(a.cidr || '').split('/')[1]) || 24));
      const size = 2 ** (32 - bits);
      const base = Math.floor(ipNum(a.address) / size) * size;
      if (out.some((s) => s.base === base)) continue;
      out.push({ iface: name, self: a.address, base, size, cidr: `${numIp(base)}/${bits}` });
    }
  }
  return out;
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
}

async function reverseName(ip) {
  const names = await withTimeout(dns.promises.reverse(ip).catch(() => null), 1500);
  const n = names && names[0];
  return n && !/in-addr\.arpa$/i.test(n) ? n.replace(/\.$/, '') : '';
}

// ถามชื่อเครื่อง Windows (NetBIOS name query) ไม่มีผลกับเครื่องปลายทาง
function netbiosName(ip, timeout = 1200) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let done = false;
    const end = (v) => { if (done) return; done = true; clearTimeout(t); try { sock.close(); } catch (_) {} resolve(v || ''); };
    const t = setTimeout(() => end(''), timeout);
    sock.on('error', () => end(''));
    sock.on('message', (msg) => {
      try {
        let o = 12;
        if ((msg[o] & 0xc0) === 0xc0) o += 2; // ชื่อแบบย่อ
        else { while (msg[o] !== 0) o += msg[o] + 1; o += 1; } // ข้ามชื่อในคำตอบ
        o += 8 + 2; // type, class, ttl, rdlength
        const count = msg[o]; o += 1;
        for (let i = 0; i < count; i++, o += 18) {
          const name = msg.slice(o, o + 15).toString('latin1').trim();
          const suffix = msg[o + 15];
          const group = msg[o + 16] & 0x80;
          if (suffix === 0 && !group && name) return end(name);
        }
      } catch (_) { /* */ }
      end('');
    });
    const q = Buffer.alloc(50);
    q.writeUInt16BE(crypto.randomBytes(2).readUInt16BE(0), 0);
    q.writeUInt16BE(1, 4); // 1 คำถาม
    q[12] = 0x20; q[13] = 0x43; q[14] = 0x4b; // "*" encoded = CKAAAA...
    for (let i = 15; i < 45; i++) q[i] = 0x41;
    q[45] = 0; q.writeUInt16BE(0x21, 46); q.writeUInt16BE(1, 48); // NBSTAT, IN
    sock.send(q, 137, ip, (e) => { if (e) end(''); });
  });
}

// อ่านหน้าแรกของเว็บตั้งค่าในอุปกรณ์ (GET อย่างเดียว ไม่ล็อกอิน) เอาชื่อหน้า/ชื่อรุ่นมาช่วยบอกว่าเป็นเครื่องอะไร
const GENERIC_TITLE = /^(login|log in|index|home|welcome|web ?ui|redirect|loading|untitled|document|302 found|301 moved.*|404.*|401.*|403.*|error.*|sign in|router|wireless router|management)$/i;
function webInfo(ip, port, redirects = 2, reqPath = '/') {
  const tls = port === 443 || port === 8443;
  return new Promise((resolve) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    const lib = tls ? https : http;
    const req = lib.request({ host: ip, port, path: reqPath, method: 'GET', timeout: 3000, rejectUnauthorized: false, headers: { 'User-Agent': 'Mozilla/5.0 ops-dashboard', Accept: 'text/html' } }, (res) => {
      const info = { url: `${tls ? 'https' : 'http'}://${ip}${port === 80 || port === 443 ? '' : `:${port}`}/`, server: clean(res.headers.server, 60), realm: '' };
      const auth = String(res.headers['www-authenticate'] || '');
      const rm = auth.match(/realm="([^"]*)"/i);
      if (rm) info.realm = clean(rm[1], 80);
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc && redirects > 0) {
        res.resume();
        try {
          const u = new URL(loc, info.url);
          // ตามไปเฉพาะเครื่องเดียวกัน
          if (u.hostname === ip) {
            const p2 = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
            return webInfo(ip, p2, redirects - 1, (u.pathname + u.search).slice(0, 300) || '/').then((x) => end(x ? { ...info, ...x, server: x.server || info.server } : info));
          }
        } catch (_) { /* */ }
        return end(info);
      }
      let body = '';
      res.setEncoding('latin1');
      res.on('data', (c) => { body += c; if (body.length > 65536) res.destroy(); });
      const fin = () => {
        let raw = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
        try { raw = Buffer.from(raw, 'latin1').toString('utf8'); } catch (_) { /* */ }
        const title = clean(raw.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#\d+;|&[a-z]+;/gi, ' ').replace(/\s+/g, ' '), 80);
        end({ ...info, title: title && !GENERIC_TITLE.test(title) ? title : '' });
      };
      res.on('end', fin);
      res.on('close', fin);
    });
    req.on('timeout', () => { req.destroy(); end(null); });
    req.on('error', () => end(null));
    req.end();
  });
}
const webLabel = (w) => (w ? w.title || w.realm || '' : '');

// ---------- ยี่ห้อจาก MAC ----------
function createOui(binDir) {
  const file = path.join(binDir, 'oui.txt');
  let map = null; // prefix (24/28/36 bits, hex) -> ชื่อ
  let loading = null;

  function parse(text) {
    const m = new Map();
    for (const line of text.split('\n')) {
      if (!line || line[0] === '#') continue;
      let prefix = '', bits = 24, name = '';
      const csv = line.match(/^MA-[LMS],([0-9A-F]{6,9}),("([^"]*)"|[^,]*)/i);
      if (csv) { prefix = csv[1]; bits = prefix.length * 4; name = csv[3] ?? csv[2]; }
      else {
        const p = line.split('\t');
        if (p.length < 2) continue;
        const [hex, len] = p[0].split('/');
        prefix = hex.replace(/[^0-9a-f]/gi, '');
        bits = Number(len) || prefix.length * 4;
        prefix = prefix.slice(0, Math.ceil(bits / 4));
        name = (p[2] || p[1]).trim();
      }
      if (prefix && name) m.set(`${bits}:${prefix.toUpperCase()}`, name.trim());
    }
    return m;
  }

  function download(url) {
    return new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 ops-dashboard' }, timeout: 30000 }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', reject).on('timeout', function onT() { this.destroy(new Error('timeout')); });
    });
  }

  async function ensure() {
    if (map) return true;
    if (loading) return loading;
    loading = (async () => {
      try {
        const fresh = fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 90 * 86400000;
        if (!fresh) {
          for (const u of OUI_SOURCES) {
            try {
              const text = await download(u);
              if (parse(text).size < 1000) throw new Error('ไฟล์ไม่ครบ');
              fs.mkdirSync(binDir, { recursive: true });
              fs.writeFileSync(file, text);
              break;
            } catch (_) { /* ลองแหล่งถัดไป */ }
          }
        }
        if (fs.existsSync(file)) map = parse(fs.readFileSync(file, 'utf8'));
      } finally { loading = null; }
      return !!map;
    })();
    return loading;
  }

  function lookup(mac) {
    if (!mac) return '';
    if (randomMac(mac)) return '';
    const hex = mac.replace(/:/g, '').toUpperCase();
    if (!map) return '';
    for (const bits of [36, 28, 24]) {
      const v = map.get(`${bits}:${hex.slice(0, bits / 4)}`);
      if (v) return v;
    }
    return '';
  }

  return { ensure, lookup, ready: () => !!map, parse };
}

// เดาประเภทจาก IP เกตเวย์ ยี่ห้อ และพอร์ตที่เปิด (ผู้ใช้เลือกเองได้)
function guessType({ ip, vendor, open = [], web }, gateways) {
  if (gateways.has(ip)) return 'router';
  const v = String(vendor || '').toLowerCase();
  if (CAMERA_VENDORS.test(v) || (open.includes(554) && !open.includes(445))) return 'camera';
  const w = `${webLabel(web)} ${(web && web.server) || ''}`.toLowerCase();
  if (/switch|\b(t?l-)?sg\d{3,4}|\bgs\d{3,4}|easy smart|smart switch/.test(w)) return 'switch';
  if (/access point|\beap\d|unifi|\bap\b|wi-?fi|wireless|deco|mesh|\bcpe\d|omada/.test(w)) return 'wifi';
  if (/routeros|mikrotik|archer|\bwr\d|\ber\d{3}|router|gateway|edgeos|pfsense|opnsense|fritz/.test(w)) return 'router';
  if (open.includes(3389) || open.includes(445) || open.includes(139)) return 'computer';
  if (/dell|lenovo|hewlett|hp inc|asustek computer|micro-star|gigabyte|asrock|intel corporate|apple|acer|microsoft/.test(v)) return 'computer';
  if (/ubiquiti|ruckus|aruba|cambium|engenius|grandstream|ruijie|reyee|meraki|omada/.test(v)) return 'wifi';
  return 'other';
}

// ---------- ตัวจัดการ ----------
function createDevices(config, store, dataDir) {
  const oui = createOui(path.join(dataDir, 'bin'));
  const db = () => {
    const d = store.devices();
    d.list = d.list || {};
    d.ignored = d.ignored || [];
    return d;
  };
  const offlineMin = () => Math.max(1, Number((config.devices && config.devices.offlineMinutes) || 5));
  // ผลสแกนล่าสุดเก็บลงไฟล์ด้วย จะได้ไม่หายตอนอัปเดตหรือรีสตาร์ต
  const saved = db().lastScan || {};
  let scan = { running: false, at: saved.at || null, found: Array.isArray(saved.found) ? saved.found : [], subnets: saved.subnets || [], error: saved.error || '' };
  const keepScan = () => { db().lastScan = { at: scan.at, found: scan.found, subnets: scan.subnets, error: scan.error }; store.touch(); };
  let checking = null;

  function sanitize(b, prev = {}) {
    const type = TYPES.includes(b.type) ? b.type : 'other';
    const ip = clean(b.ip, 15);
    if (ip && !isIp(ip)) throw new Error('IP ไม่ถูกต้อง (เช่น 192.168.1.1)');
    const ports = String(Array.isArray(b.ports) ? b.ports.join(',') : b.ports ?? '').split(/[^0-9]+/).map(Number).filter((p) => p > 0 && p < 65536).slice(0, 5);
    const remotePort = type === 'computer' ? (Number(b.remotePort) > 0 && Number(b.remotePort) < 65536 ? Number(b.remotePort) : null) : null;
    const warranty = /^\d{4}-\d{2}-\d{2}$/.test(b.warranty || '') ? b.warranty : '';
    const name = clean(b.name, 60);
    if (!name) throw new Error('ใส่ชื่ออุปกรณ์');
    return {
      ...prev,
      name, type, ip,
      mac: normMac(b.mac) || prev.mac || '',
      brand: clean(b.brand, 60), model: clean(b.model, 80), location: clean(b.location, 80),
      warranty, note: clean(b.note, 500),
      ports, remotePort,
      alert: b.alert !== false,
      webTitle: clean(b.webTitle ?? prev.webTitle, 80),
      webUrl: /^https?:\/\/[0-9.]+(:\d+)?\/$/.test(b.webUrl || '') ? b.webUrl : prev.webUrl || '',
    };
  }

  function save(b) {
    const d = db();
    const id = typeof b.id === 'string' && d.list[b.id] ? b.id : `d${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
    const prev = d.list[id] || { id, addedAt: new Date().toISOString(), vendor: '', st: {} };
    const dev = sanitize(b, prev);
    dev.vendor = oui.lookup(dev.mac) || prev.vendor || '';
    if (dev.ip !== prev.ip || String(dev.ports) !== String(prev.ports || '') || dev.remotePort !== prev.remotePort) dev.st = {};
    d.list[id] = dev;
    if (dev.mac) d.ignored = d.ignored.filter((m) => m !== dev.mac);
    store.touch();
    scan.found = scan.found.filter((f) => !(dev.mac && f.mac === dev.mac) && f.ip !== dev.ip);
    keepScan();
    if (dev.ip) checkOne(dev).then(() => store.touch()).catch(() => {});
    return dev;
  }

  function remove(id) {
    const d = db();
    delete d.list[id];
    store.touch();
  }

  function ignore(mac, on = true) {
    const d = db();
    const m = normMac(mac);
    if (!m) throw new Error('MAC ไม่ถูกต้อง');
    d.ignored = d.ignored.filter((x) => x !== m);
    if (on) d.ignored.push(m);
    d.ignored = d.ignored.slice(-300);
    store.touch();
    scan.found = scan.found.map((f) => (f.mac === m ? { ...f, ignored: on } : f));
    keepScan();
  }

  // ---------- สแกน ----------
  async function runScan() {
    if (scan.running) return view();
    scan = { ...scan, running: true, error: '', startedAt: new Date().toISOString() };
    (async () => {
      try {
        const subnets = localSubnets();
        if (!subnets.length) throw new Error('ไม่เจอวงแลนของเครื่องนี้ (คอนเทนเนอร์ต้องใช้เครือข่ายแบบ host)');
        await oui.ensure().catch(() => false);
        const self = new Set(subnets.map((s) => s.self));
        const ips = [];
        for (const s of subnets) for (let i = 1; i < s.size - 1; i++) { const ip = numIp(s.base + i); if (!self.has(ip)) ips.push(ip); }
        // รอบแรก: แตะทุก IP ให้เครื่องถาม ARP (และจดว่าใครตอบ TCP)
        const answered = new Set();
        await pool(ips, 96, async (ip) => { const r = await probe(ip, 80, 1200); if (r.r === 'open' || r.r === 'refused') answered.add(ip); });
        await new Promise((r) => setTimeout(r, 800));
        const arp = readArp();
        const gateways = readGateways();
        const hosts = ips.filter((ip) => arp[ip] || answered.has(ip));
        const known = db();
        const byMac = Object.fromEntries(Object.values(known.list).filter((x) => x.mac).map((x) => [x.mac, x]));
        const byIp = Object.fromEntries(Object.values(known.list).filter((x) => x.ip).map((x) => [x.ip, x]));
        const found = await pool(hosts, 16, async (ip) => {
          const mac = (arp[ip] || {}).mac || '';
          const res = await Promise.all(SCAN_PORTS.map((p) => probe(ip, p, 1200)));
          const open = res.filter((x) => x.r === 'open').map((x) => x.port);
          const webPort = [80, 443, 8080, 8443].find((p) => open.includes(p));
          const [rname, nb, web] = await Promise.all([reverseName(ip), netbiosName(ip), webPort ? webInfo(ip, webPort) : null]);
          const vendor = oui.lookup(mac);
          const f = { ip, mac, vendor, randomMac: randomMac(mac), hostname: nb || rname, open, gateway: gateways.has(ip), web: web || null, webTitle: webLabel(web) };
          f.type = guessType(f, gateways);
          const dev = (mac && byMac[mac]) || byIp[ip];
          if (dev) {
            f.deviceId = dev.id;
            // IP เปลี่ยน (DHCP แจกใหม่) ให้ตามไปเอง
            if (mac && dev.mac === mac && dev.ip !== ip) { dev.ip = ip; dev.st = {}; }
            if (!dev.mac && mac && dev.ip === ip) dev.mac = mac;
            if (!dev.vendor && vendor) dev.vendor = vendor;
            if (web) { dev.webTitle = webLabel(web); dev.webUrl = web.url; }
          }
          f.ignored = !!mac && known.ignored.includes(mac);
          return f;
        });
        store.touch();
        found.sort((a, b) => ipNum(a.ip) - ipNum(b.ip));
        scan = { running: false, at: new Date().toISOString(), found, subnets: subnets.map((s) => s.cidr), error: '' };
        keepScan();
      } catch (e) {
        scan = { ...scan, running: false, at: new Date().toISOString(), error: e.message };
        keepScan();
      }
    })();
    return view();
  }

  // ---------- ตรวจสถานะ ----------
  async function checkOne(dev) {
    const st = dev.st || (dev.st = {});
    const now = new Date().toISOString();
    if (!dev.ip) { dev.st = {}; return; }
    const ports = dev.ports && dev.ports.length ? dev.ports : [80];
    const res = await Promise.all(ports.map((p) => probe(dev.ip, p, 2500)));
    let online = res.some((x) => x.r === 'open' || x.r === 'refused');
    let how = online ? 'tcp' : '';
    const hit = res.find((x) => x.r === 'open' || x.r === 'refused');
    if (!online) {
      const a = readArp()[dev.ip];
      if (a && (!dev.mac || a.mac === dev.mac)) { online = true; how = 'arp'; }
    }
    if (online && !dev.mac) { const a = readArp()[dev.ip]; if (a) dev.mac = a.mac; }
    if (dev.mac && !dev.vendor) dev.vendor = oui.lookup(dev.mac);
    if (dev.type === 'computer' && dev.remotePort) {
      const r = online ? await probe(dev.ip, dev.remotePort, 2500) : { r: 'timeout' };
      const ok = r.r === 'open';
      if (ok) { st.remoteOk = true; st.remoteDownSince = null; }
      else { if (st.remoteOk !== false || !st.remoteDownSince) st.remoteDownSince = now; st.remoteOk = false; }
    } else { st.remoteOk = null; st.remoteDownSince = null; }
    if (online) {
      if (st.online !== true) { st.since = now; st.wasOfflineSince = st.offlineSince || null; }
      st.online = true; st.lastSeen = now; st.offlineSince = null; st.how = how; st.ms = hit ? hit.ms : null;
    } else {
      if (st.online !== false) { st.since = now; st.offlineSince = now; }
      st.online = false; st.how = '';
    }
    st.checkedAt = now;
  }

  // ทุกนาที: ตรวจทุกตัวที่มี IP แล้วแจ้ง Telegram ตามเกณฑ์
  async function tick() {
    if (checking) return checking;
    checking = (async () => {
      const list = Object.values(db().list).filter((d) => d.ip);
      await pool(list, 16, (d) => checkOne(d).catch(() => {}));
      await alerts(list);
      store.touch();
    })().finally(() => { checking = null; });
    return checking;
  }

  const hhmm = (t) => new Date(t).toLocaleTimeString('th-TH', { timeZone: config.timezone || 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
  const mins = (from) => Math.max(1, Math.round((Date.now() - Date.parse(from)) / 60000));
  const durTxt = (m) => (m < 60 ? `${m} นาที` : `${Math.floor(m / 60)} ชม. ${m % 60} นาที`);
  const link = () => (config.publicUrl ? `\n${config.publicUrl}/#devices` : '');

  async function send(text) {
    try { await telegram.send(config.telegram, text); return true; } catch (e) { console.error('telegram:', e.message); return false; }
  }

  async function alerts(list) {
    const limit = offlineMin() * 60000;
    for (const d of list) {
      const st = d.st || {};
      const label = `<b>${telegram.esc(d.name)}</b> (${telegram.esc(TYPE_NAME[d.type])} · ${telegram.esc(d.ip)})`;
      if (d.alert === false) { st.alerted = false; st.remoteAlerted = false; continue; }
      if (st.online === false && st.offlineSince && Date.now() - Date.parse(st.offlineSince) >= limit && !st.alerted) {
        if (await send(`🔴 อุปกรณ์หลุดจากวงแลน\n${label}\nไม่ตอบตั้งแต่ ${hhmm(st.offlineSince)} น.${d.location ? `\nที่ตั้ง: ${telegram.esc(d.location)}` : ''}${link()}`)) { st.alerted = true; st.alertedAt = new Date().toISOString(); }
      } else if (st.online === true && st.alerted) {
        const m = st.wasOfflineSince && st.since ? Math.max(1, Math.round((Date.parse(st.since) - Date.parse(st.wasOfflineSince)) / 60000)) : null;
        if (await send(`🟢 กลับมาออนไลน์แล้ว\n${label}${m ? `\nหลุดไปประมาณ ${durTxt(m)}` : ''}`)) st.alerted = false;
      }
      // คอมที่เปิดไว้รีโมท: เครื่องออนไลน์แต่พอร์ตรีโมทไม่ตอบ
      if (d.type === 'computer' && d.remotePort) {
        if (st.online && st.remoteOk === false && st.remoteDownSince && Date.now() - Date.parse(st.remoteDownSince) >= limit && !st.remoteAlerted) {
          if (await send(`🟠 รีโมทเข้าเครื่องไม่ได้\n${label}\nเครื่องเปิดอยู่ แต่พอร์ต ${d.remotePort}${REMOTE_NAME[d.remotePort] ? ` (${REMOTE_NAME[d.remotePort]})` : ''} ไม่ตอบตั้งแต่ ${hhmm(st.remoteDownSince)} น.${link()}`)) st.remoteAlerted = true;
        } else if (st.remoteOk === true && st.remoteAlerted) {
          if (await send(`🟢 รีโมทเข้าเครื่องได้แล้ว\n${label}`)) st.remoteAlerted = false;
        }
      }
    }
  }

  // ---------- ส่งให้หน้าเว็บและรายการงาน ----------
  function view() {
    const d = db();
    const known = new Set(Object.values(d.list).map((x) => x.mac).filter(Boolean));
    const knownIp = new Set(Object.values(d.list).map((x) => x.ip).filter(Boolean));
    return {
      list: Object.values(d.list).sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.name.localeCompare(b.name, 'th')),
      // ผลสแกนเก่าที่บันทึกไว้ก่อนมีประเภทกล้อง: เดาใหม่จากยี่ห้อ
      scan: { ...scan, found: scan.found.filter((f) => !(f.mac && known.has(f.mac)) && !knownIp.has(f.ip)).map((f) => (f.type === 'other' && CAMERA_VENDORS.test(String(f.vendor || '').toLowerCase()) ? { ...f, type: 'camera' } : f)) },
      offlineMinutes: offlineMin(),
      vendorDb: oui.ready(),
    };
  }

  function tasks() {
    const out = [];
    const limit = offlineMin() * 60000;
    const today = new Date().toISOString().slice(0, 10);
    for (const d of Object.values(db().list)) {
      const st = d.st || {};
      const base = { system: d.name, source: 'system', kind: 'device', silent: true, action: { type: 'link', url: '#devices', label: 'ดูอุปกรณ์' } };
      if (st.online === false && st.offlineSince && Date.now() - Date.parse(st.offlineSince) >= limit) {
        out.push({ ...base, id: `dev:${d.id}:offline`, level: 'critical', title: 'อุปกรณ์หลุดจากวงแลน', detail: `${d.ip} · ไม่ตอบมา ${durTxt(mins(st.offlineSince))}${d.location ? ` · ${d.location}` : ''}` });
      } else if (d.type === 'computer' && st.online && st.remoteOk === false && st.remoteDownSince && Date.now() - Date.parse(st.remoteDownSince) >= limit) {
        out.push({ ...base, id: `dev:${d.id}:remote`, level: 'warn', title: 'รีโมทเข้าเครื่องไม่ได้', detail: `เครื่องเปิดอยู่ แต่พอร์ต ${d.remotePort} ไม่ตอบ` });
      }
      if (d.warranty) {
        const days = Math.round((Date.parse(d.warranty) - Date.parse(today)) / 86400000);
        if (days <= 30 && days >= -1) out.push({ ...base, id: `dev:${d.id}:warranty:${d.warranty}`, level: 'info', title: days < 0 ? 'หมดประกันแล้ว' : `ประกันหมดใน ${days} วัน`, detail: [d.brand, d.model].filter(Boolean).join(' ') || TYPE_NAME[d.type] });
      }
    }
    return out;
  }

  return { view, tasks, tick, runScan, save, remove, ignore, oui };
}

module.exports = { webInfo, createDevices, readArp, readGateways, localSubnets, guessType, createOui, probe, randomMac };
