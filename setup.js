#!/usr/bin/env node
// ตัวช่วยตั้งค่า: ถามทีละข้อแล้วเขียน config.json ให้ (รันซ้ำได้ ค่าที่มีอยู่จะเป็นค่าเริ่มต้น)
// ใช้: node setup.js            ตั้งค่าทั้งหมด
//      node setup.js telegram   ตั้งเฉพาะส่วน (telegram | nas | wordpress | apps | inbox | basic)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { request } = require('./lib/http');

const FILE = process.env.OPSDASH_CONFIG || path.join(__dirname, 'config.json');
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) { /* ใหม่ */ }

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lines = [];
let waiting = null;
rl.on('line', (l) => { if (waiting) { const w = waiting; waiting = null; w(l); } else lines.push(l); });
function ask(q, def) {
  process.stdout.write(`${q}${def !== undefined && def !== '' ? ` [${def}]` : ''}: `);
  return new Promise((resolve) => {
    const done = (l) => { const v = l.trim(); resolve(v === '' ? (def ?? '') : v); };
    if (lines.length) done(lines.shift()); else waiting = done;
  });
}
const yes = async (q, def = 'y') => /^y/i.test(await ask(`${q} (y/n)`, def));
const key = () => crypto.randomBytes(32).toString('hex');
const say = (s = '') => console.log(s);
const save = () => { fs.writeFileSync(FILE, JSON.stringify(cfg, null, 2)); fs.chmodSync(FILE, 0o600); say(`✓ บันทึก ${FILE}`); };

// โดเมนฟรี: ใช้ชื่อเครื่องของ Hostinger (srvXXXX.hstgr.cloud) ถ้ามี ไม่งั้นใช้ <ip>.sslip.io
async function freeDomain() {
  const host = require('os').hostname();
  if (/\.hstgr\.cloud$/.test(host)) return host;
  try {
    const r = await request('https://api.ipify.org', { timeout: 8000 });
    if (/^\d+\.\d+\.\d+\.\d+$/.test(r.text.trim())) return `${r.text.trim().replace(/\./g, '-')}.sslip.io`;
  } catch (_) { /* ออฟไลน์ */ }
  return '';
}

// ตั้งค่าขั้นต่ำโดยไม่ถาม: แดชบอร์ดขึ้นได้ทันที ส่วนอื่นเพิ่มทีหลังด้วย node setup.js <ส่วน>
async function quick() {
  const domain = (cfg.publicUrl || '').replace(/^https?:\/\//, '') || await freeDomain();
  cfg.publicUrl = domain ? `https://${domain}` : '';
  cfg.port = Number(cfg.port || 8090);
  cfg.host = '127.0.0.1';
  cfg.timezone = cfg.timezone || 'Asia/Bangkok';
  cfg.intervalMinutes = Number(cfg.intervalMinutes || 5);
  if (!cfg.auth || !cfg.auth.password) cfg.auth = { username: 'admin', password: crypto.randomBytes(12).toString('base64url') };
  cfg.thresholds = { diskPct: 85, diskTemp: 50, sslDays: 21, slowMs: 3000, backupDays: 2, ...(cfg.thresholds || {}) };
  cfg.telegram = cfg.telegram || { botToken: '', chatId: '', dailyAt: '08:00', notifyResolved: true };
  cfg.inbox = cfg.inbox && cfg.inbox.key ? cfg.inbox : { key: key() };
  cfg.nas = cfg.nas || [];
  cfg.wordpress = cfg.wordpress || [];
  cfg.apps = cfg.apps || [];
  save();
  say(`\nแดชบอร์ด: ${cfg.publicUrl || 'http://127.0.0.1:8090'}`);
  say(`ผู้ใช้: ${cfg.auth.username}   รหัสผ่าน: ${cfg.auth.password}   (จดไว้)`);
}

async function basic() {
  say('\n== ข้อมูลพื้นฐาน ==');
  const domain = await ask('โดเมนของแดชบอร์ด (Enter = ใช้โดเมนฟรี)', (cfg.publicUrl || '').replace(/^https?:\/\//, '') || await freeDomain());
  cfg.publicUrl = domain ? `https://${domain}` : '';
  cfg.port = Number(cfg.port || 8090);
  cfg.host = '127.0.0.1';
  cfg.timezone = cfg.timezone || 'Asia/Bangkok';
  cfg.intervalMinutes = Number(await ask('ตรวจทุกกี่นาที', cfg.intervalMinutes || 5));
  const user = await ask('ชื่อผู้ใช้เข้าแดชบอร์ด', (cfg.auth && cfg.auth.username) || 'admin');
  let pass = await ask('รหัสผ่านเข้าแดชบอร์ด (เว้นว่าง = สุ่มให้)', '');
  if (!pass) pass = (cfg.auth && cfg.auth.password && !/เปลี่ยน/.test(cfg.auth.password)) ? cfg.auth.password : crypto.randomBytes(12).toString('base64url');
  cfg.auth = { username: user, password: pass };
  say(`  → รหัสผ่านแดชบอร์ด: ${pass}  (จดไว้)`);
  cfg.heartbeatUrl = await ask('Ping URL จาก healthchecks.io (เว้นว่างได้)', cfg.heartbeatUrl || '');
  cfg.thresholds = { diskPct: 85, diskTemp: 50, sslDays: 21, slowMs: 3000, backupDays: 2, ...(cfg.thresholds || {}) };
}

async function telegram() {
  say('\n== Telegram ==');
  say('1) ใน Telegram คุยกับ @BotFather → /newbot → ตั้งชื่อ → จะได้ token');
  const token = await ask('วาง bot token', (cfg.telegram && cfg.telegram.botToken) || '');
  cfg.telegram = { dailyAt: '08:00', notifyResolved: true, ...(cfg.telegram || {}), botToken: token };
  if (!token) return;
  const me = await request(`https://api.telegram.org/bot${token}/getMe`).catch((e) => ({ json: null, err: e }));
  if (!me.json || !me.json.ok) { say('✗ token ไม่ถูกต้อง หรือ VPS ออกเน็ตไม่ได้'); return; }
  say(`✓ บอตชื่อ @${me.json.result.username}`);
  say(`2) เปิด Telegram ส่งข้อความอะไรก็ได้หา @${me.json.result.username} (หรือเชิญบอตเข้ากลุ่มแล้วพิมพ์ในกลุ่ม)`);
  await ask('ส่งแล้วกด Enter', '');
  const up = await request(`https://api.telegram.org/bot${token}/getUpdates`);
  const chats = ((up.json && up.json.result) || []).map((u) => (u.message || u.channel_post || u.my_chat_member || {}).chat).filter(Boolean);
  const chat = chats[chats.length - 1];
  if (chat) {
    say(`✓ พบแชท: ${chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ')} (${chat.id})`);
    cfg.telegram.chatId = String(chat.id);
  } else {
    cfg.telegram.chatId = await ask('ไม่พบข้อความ ใส่ chat id เอง', cfg.telegram.chatId || '');
  }
  cfg.telegram.dailyAt = await ask('ส่งสรุปงานประจำวันกี่โมง', cfg.telegram.dailyAt);
}

async function nas() {
  say('\n== NAS Synology (ผ่าน Tailscale) ==');
  say('ดู IP ของ NAS ได้ที่ https://login.tailscale.com/admin/machines (ขึ้นต้น 100.)');
  const old = cfg.nas || [];
  const n = Number(await ask('มี NAS กี่ตัว', old.length || 3));
  cfg.nas = [];
  for (let i = 0; i < n; i++) {
    const o = old[i] || {};
    say(`-- NAS ตัวที่ ${i + 1}`);
    const name = await ask('  ชื่อที่จะแสดง', o.name || `NAS ${i + 1}`);
    const ip = await ask('  Tailscale IP', (o.url || '').replace(/^https?:\/\/|:\d+$/g, ''));
    const port = await ask('  พอร์ต HTTPS ของ DSM', (o.url || '').match(/:(\d+)$/)?.[1] || '5001');
    const username = await ask('  บัญชี (ไม่เปิด 2FA)', o.username || 'opsdash');
    const password = await ask('  รหัสผ่าน', o.password || '');
    const url = `https://${ip}:${port}`;
    cfg.nas.push({ id: `nas${i + 1}`, name, url, publicUrl: url, insecureTLS: true, username, password });
  }
}

async function wordpress() {
  say('\n== WordPress ==');
  const old = cfg.wordpress || [];
  const n = Number(await ask('มีเว็บ WordPress กี่เว็บ', old.length || 1));
  cfg.wordpress = [];
  const lines2 = [];
  for (let i = 0; i < n; i++) {
    const o = old[i] || {};
    const name = await ask(`  ชื่อเว็บที่ ${i + 1}`, o.name || 'เว็บไซต์ WordPress');
    const url = (await ask('  URL เช่น https://www.yourdomain.com', o.url || '')).replace(/\/$/, '');
    const k = o.key && o.key.length >= 32 ? o.key : key();
    cfg.wordpress.push({ id: `wp${i + 1}`, name, url, key: k });
    lines2.push(`  ${name}: define( 'OPSDASH_KEY', '${k}' );`);
  }
  say('\nเพิ่มบรรทัดนี้ใน wp-config.php ของแต่ละเว็บ (เหนือบรรทัด "That\'s all, stop editing"):');
  lines2.forEach((l) => say(l));
}

async function apps() {
  say('\n== เว็บแอป ==');
  const defs = [['trader', 'เว็บเทรดเดอร์'], ['pangkin', 'ปังคิณณ์'], ['osm', 'ทะเบียนลูกบ้าน อสม.']];
  const old = cfg.apps && cfg.apps.length ? cfg.apps : defs.map(([id, name]) => ({ id, name }));
  cfg.apps = [];
  for (const o of old) {
    const url = (await ask(`  URL ของ ${o.name}`, o.url || '')).replace(/\/$/, '');
    if (!url) continue;
    const health = await ask('    health URL (เว้นว่างถ้ายังไม่มี)', o.healthUrl || '');
    cfg.apps.push({ id: o.id, name: o.name, url, ...(health ? { healthUrl: health } : {}) });
  }
  while (await yes('  เพิ่มเว็บแอปอีกไหม', 'n')) {
    const name = await ask('    ชื่อ', '');
    const url = await ask('    URL', '');
    if (name && url) cfg.apps.push({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `app${cfg.apps.length + 1}`, name, url });
  }
}

async function inbox() {
  say('\n== Gmail → แดชบอร์ด ==');
  cfg.inbox = { key: (cfg.inbox && cfg.inbox.key && cfg.inbox.key.length >= 32) ? cfg.inbox.key : key() };
  say('ใส่ค่าเหล่านี้ในไฟล์ apps-script/gmail-to-dashboard.gs:');
  say(`  DASHBOARD_URL = '${cfg.publicUrl || 'https://ops.yourdomain.com'}/api/inbox'`);
  say(`  INBOX_KEY     = '${cfg.inbox.key}'`);
}

(async () => {
  const only = process.argv[2];
  if (only === '--quick') { await quick(); rl.close(); return; }
  const steps = { basic, telegram, nas, wordpress, apps, inbox };
  if (only && !steps[only]) { say(`ไม่รู้จัก "${only}" ใช้ได้: ${Object.keys(steps).join(', ')}`); process.exit(1); }
  say('ตัวช่วยตั้งค่า Ops Dashboard (กด Enter เพื่อใช้ค่าในวงเล็บ)');
  for (const [name, fn] of Object.entries(steps)) {
    if (only && name !== only) continue;
    if (!only && name !== 'basic' && !(await yes(`\nตั้งค่า ${name} ตอนนี้เลยไหม`))) continue;
    await fn();
    save();
  }
  say('\nเสร็จแล้ว ทดสอบการเชื่อมต่อด้วย: node check.js');
  rl.close();
})().catch((e) => { console.error(e); process.exit(1); });
