#!/usr/bin/env node
// ทดสอบการเชื่อมต่อทุกระบบ แล้วบอกว่าอะไรใช้ได้ อะไรต้องแก้
// ใช้: node check.js            ทดสอบทั้งหมด
//      node check.js --telegram ส่งข้อความทดสอบเข้า Telegram ด้วย
const fs = require('fs');
const path = require('path');
const synology = require('./lib/synology');
const wordpress = require('./lib/wordpress');
const web = require('./lib/webcheck');
const telegram = require('./lib/telegram');
const { request } = require('./lib/http');

const FILE = process.env.OPSDASH_CONFIG || path.join(__dirname, 'config.json');
const cfg = JSON.parse(fs.readFileSync(FILE, 'utf8'));
let bad = 0;
const ok = (s) => console.log(`  ✅ ${s}`);
const no = (s, hint) => { bad++; console.log(`  ❌ ${s}${hint ? `\n     → ${hint}` : ''}`); };
const warn = (s, hint) => console.log(`  ⚠️  ${s}${hint ? `\n     → ${hint}` : ''}`);

(async () => {
  console.log('\nแดชบอร์ด');
  if (!cfg.auth || !cfg.auth.password) no('ยังไม่ได้ตั้งรหัสผ่าน', 'node setup.js basic'); else ok(`รหัสผ่านตั้งแล้ว (ผู้ใช้ ${cfg.auth.username})`);
  try {
    const r = await request(`http://127.0.0.1:${cfg.port || 8090}/api/status`, { timeout: 5000 });
    r.status === 401 ? ok('บริการแดชบอร์ดทำงานอยู่') : warn(`บริการตอบ HTTP ${r.status}`);
  } catch (_) { warn('บริการแดชบอร์ดยังไม่ทำงาน', 'sudo systemctl start ops-dashboard'); }
  if (cfg.publicUrl) {
    try {
      const r = await request(`${cfg.publicUrl}/api/status`, { timeout: 10000 });
      r.status === 401 ? ok(`${cfg.publicUrl} เปิดได้ผ่าน HTTPS`) : warn(`${cfg.publicUrl} ตอบ HTTP ${r.status}`, 'เช็ก Nginx');
    } catch (e) { no(`${cfg.publicUrl} เปิดไม่ได้: ${e.message}`, 'เช็ก DNS ชี้มาที่ IP ของ VPS และรัน certbot'); }
  }

  console.log('\nTelegram');
  if (!cfg.telegram || !cfg.telegram.botToken) warn('ยังไม่ได้ตั้ง', 'node setup.js telegram');
  else {
    const me = await request(`https://api.telegram.org/bot${cfg.telegram.botToken}/getMe`).catch(() => ({}));
    me.json && me.json.ok ? ok(`บอต @${me.json.result.username}`) : no('token ใช้ไม่ได้', 'node setup.js telegram');
    if (!cfg.telegram.chatId) no('ยังไม่มี chat id', 'node setup.js telegram');
    else if (process.argv.includes('--telegram')) {
      try { await telegram.send(cfg.telegram, '✅ ทดสอบจาก check.js: แดชบอร์ดส่ง Telegram ได้แล้ว'); ok('ส่งข้อความทดสอบแล้ว ดูใน Telegram'); } catch (e) { no(`ส่งไม่ได้: ${e.message}`, 'ต้องส่งข้อความหาบอตก่อนอย่างน้อย 1 ครั้ง'); }
    }
  }

  console.log('\nNAS');
  if (!(cfg.nas || []).length) warn('ยังไม่ได้ตั้ง', 'node setup.js nas');
  for (const n of cfg.nas || []) {
    const r = await synology.check(n);
    if (!r.online) { no(`${n.name}: ${r.error}`, /ECONNREFUSED|หมดเวลา|EHOSTUNREACH|ENETUNREACH/.test(r.error || '') ? 'เช็กว่า Tailscale ออนไลน์ทั้งบน NAS และ VPS (tailscale status) และพอร์ต DSM ถูกต้อง' : ''); continue; }
    ok(`${n.name}: ${r.model || 'DSM'} ${r.firmware || ''}`);
    r.volumes ? ok(`  พื้นที่: ${r.volumes.map((v) => `${v.name} ${v.pct}%`).join(', ')}`) : warn('  อ่านพื้นที่ดิสก์ไม่ได้', 'บัญชีต้องอยู่กลุ่ม administrators');
    r.update ? ok(`  เช็กอัปเดต DSM ได้${r.update.available ? ` (มี ${r.update.version})` : ''}`) : warn('  เช็กอัปเดต DSM ไม่ได้ (ส่วนอื่นยังใช้ได้)');
    r.cloudSync ? ok(`  Cloud Sync: ${r.cloudSync.length} การเชื่อมต่อ`) : warn('  อ่าน Cloud Sync ไม่ได้', 'ยังไม่ได้ติดตั้ง Cloud Sync หรือ DSM รุ่นนี้ไม่รองรับ');
    r.backups ? ok(`  Hyper Backup: ${r.backups.length} งาน`) : warn('  อ่าน Hyper Backup ไม่ได้ (ส่วนอื่นยังใช้ได้)');
  }

  console.log('\nWordPress');
  for (const s of cfg.wordpress || []) {
    const r = await wordpress.check(s);
    r.up ? ok(`${s.name}: เปิดได้ ${(r.ms / 1000).toFixed(2)} วิ, SSL เหลือ ${r.sslDays ?? '-'} วัน`) : no(`${s.name}: เปิดไม่ได้ ${r.error || r.httpStatus}`);
    r.wpError ? no(`  ปลั๊กอิน: ${r.wpError}`, 'อัปโหลดปลั๊กอิน + ใส่ OPSDASH_KEY ใน wp-config.php (node setup.js wordpress จะแสดงบรรทัดให้)') : ok(`  ปลั๊กอินเชื่อมแล้ว: WP ${r.core.current}, ปลั๊กอิน ${r.plugins.length} ตัว`);
  }

  console.log('\nเว็บแอป');
  for (const a of cfg.apps || []) {
    const r = await web.check(a);
    r.up ? ok(`${a.name}: ${(r.ms / 1000).toFixed(2)} วิ, SSL เหลือ ${r.sslDays ?? '-'} วัน`) : no(`${a.name}: ${r.error || `HTTP ${r.httpStatus}`}`);
    if (a.healthUrl) r.health && r.health.status === 'ok' ? ok(`  health check ผ่าน`) : warn(`  health check: ${(r.health && (r.health.lastError || r.health.status)) || 'ไม่ตอบ'}`);
  }

  console.log('\nGmail');
  cfg.inbox && cfg.inbox.key ? ok('มีคีย์รับอีเมลแล้ว (ตั้งใน Apps Script ด้วย)') : warn('ยังไม่ได้ตั้ง', 'node setup.js inbox');

  console.log(bad ? `\nต้องแก้ ${bad} จุด ตามคำแนะนำข้างบน` : '\nเชื่อมต่อครบแล้ว 🎉');
  process.exit(bad ? 1 : 0);
})();
