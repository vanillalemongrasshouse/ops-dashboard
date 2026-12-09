// ตั้งค่าระบบจากหน้าแดชบอร์ด: อ่าน (ซ่อนรหัสผ่าน) และบันทึกกลับลง config.json
const fs = require('fs');
const crypto = require('crypto');
const { request } = require('./http');

const clean = (s, n = 200) => String(s ?? '').trim().slice(0, n);
const newKey = () => crypto.randomBytes(32).toString('hex');
const slug = (s, i, pre) => (clean(s, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `${pre}${i + 1}`);

function isUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch (_) { return false; }
}

function createSettings(config, file) {
  function save() {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  // ส่งให้หน้าเว็บ: ไม่ส่งรหัสผ่าน NAS และ token ของ Telegram กลับไป
  const DEFAULT_PERSONA = `คุณคือเลขานุการผู้บริหารของ Lemongrass House ดูแลงานลูกค้า ซัพพลายเออร์ ออร์เดอร์ผลิต และอาร์ตเวิร์ก
ช่วยอ่านอีเมลด้านล่างแล้วสรุปเป็นภาษาไทย กระชับ อ่านง่ายบนมือถือ ตามหัวข้อนี้:
1. สรุป 1 บรรทัด: ใคร ต้องการอะไร
2. สิ่งที่ฉันต้องทำ (เป็นข้อ) พร้อมกำหนดวันถ้ามี
3. ข้อมูลสำคัญ: จำนวน ราคา ขนาด สี วัสดุ เลขออร์เดอร์ ไฟล์แนบ
4. ความเร่งด่วน: ด่วน / ปกติ / แค่รับทราบ พร้อมเหตุผลสั้นๆ
5. ร่างคำตอบสั้นๆ ในภาษาเดียวกับอีเมลต้นฉบับ
ถ้าเป็นอีเมลส่งต่อ (Fw) ให้สรุปเนื้อหาต้นฉบับ ไม่ต้องสรุปหัวอีเมลที่ส่งต่อ
ถ้าเนื้อหาด้านล่างไม่ครบ ให้เปิดอีเมลฉบับเต็มใน Gmail โดยค้นจากหัวเรื่อง
ห้ามเดาตัวเลขหรือวันที่ที่ไม่มีในอีเมล`;

  function view() {
    const t = config.telegram || {};
    return {
      publicUrl: config.publicUrl || '',
      telegram: { configured: !!(t.botToken && t.chatId), hasToken: !!t.botToken, chatId: t.chatId || '', dailyAt: t.dailyAt || '08:00' },
      nas: (config.nas || []).map((n) => {
        const u = (() => { try { return new URL(n.url); } catch (_) { return null; } })();
        return { id: n.id, name: n.name, host: u ? u.hostname : '', port: u ? u.port || '5001' : '5001', username: n.username || '', hasPassword: !!n.password };
      }),
      wordpress: (config.wordpress || []).map((w) => ({ id: w.id, name: w.name, url: w.url, key: w.key, defineLine: `define( 'OPSDASH_KEY', '${w.key}' );` })),
      apps: (config.apps || []).map((a) => ({ id: a.id, name: a.name, url: a.url, healthUrl: a.healthUrl || '' })),
      summaryPersona: config.summaryPersona || DEFAULT_PERSONA,
      summaryIsDefault: !config.summaryPersona,
      inbox: { url: `${config.publicUrl || ''}/api/inbox`, key: (config.inbox && config.inbox.key) || '' },
    };
  }

  function setNas(list) {
    if (!Array.isArray(list) || list.length > 10) throw new Error('ข้อมูล NAS ไม่ถูกต้อง');
    const old = Object.fromEntries((config.nas || []).map((n) => [n.id, n]));
    const used = new Set();
    config.nas = list.map((n, i) => {
      const host = clean(n.host, 100).replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
      const port = String(parseInt(n.port, 10) || 5001);
      if (!host) throw new Error(`NAS ตัวที่ ${i + 1}: ใส่ IP ของ Tailscale`);
      let id = old[n.id] ? n.id : slug(n.name, i, 'nas');
      while (used.has(id)) id += 'x';
      used.add(id);
      const prev = old[n.id] || {};
      const url = `https://${host}:${port}`;
      return { id, name: clean(n.name, 40) || `NAS ${i + 1}`, url, publicUrl: url, insecureTLS: true, username: clean(n.username, 60) || 'opsdash', password: n.password ? String(n.password).slice(0, 200) : prev.password || '' };
    });
    save();
  }

  function setWordpress(list) {
    if (!Array.isArray(list) || list.length > 20) throw new Error('ข้อมูลเว็บไม่ถูกต้อง');
    const old = Object.fromEntries((config.wordpress || []).map((w) => [w.id, w]));
    config.wordpress = list.map((w, i) => {
      const url = clean(w.url, 200).replace(/\/$/, '');
      if (!isUrl(url)) throw new Error(`เว็บที่ ${i + 1}: URL ต้องขึ้นต้นด้วย https://`);
      const prev = old[w.id];
      return { id: prev ? w.id : `wp${Date.now().toString(36)}${i}`, name: clean(w.name, 60) || 'เว็บไซต์ WordPress', url, key: prev && prev.key ? prev.key : newKey() };
    });
    save();
  }

  function setApps(list) {
    if (!Array.isArray(list) || list.length > 30) throw new Error('ข้อมูลเว็บแอปไม่ถูกต้อง');
    const used = new Set();
    config.apps = list.map((a, i) => {
      const url = clean(a.url, 200).replace(/\/$/, '');
      if (!isUrl(url)) throw new Error(`เว็บแอปที่ ${i + 1}: URL ต้องขึ้นต้นด้วย https://`);
      const health = clean(a.healthUrl, 200);
      if (health && !isUrl(health)) throw new Error(`เว็บแอปที่ ${i + 1}: health URL ไม่ถูกต้อง`);
      let id = clean(a.id, 40) || slug(a.name, i, 'app');
      while (used.has(id)) id += 'x';
      used.add(id);
      return { id, name: clean(a.name, 60) || `เว็บแอป ${i + 1}`, url, ...(health ? { healthUrl: health } : {}) };
    });
    save();
  }

  async function setTelegram({ botToken, dailyAt }) {
    config.telegram = { notifyResolved: true, dailyAt: '08:00', ...(config.telegram || {}) };
    if (botToken) {
      const token = clean(botToken, 100);
      if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error('token ไม่ถูกต้อง (หน้าตาแบบ 123456789:AA...)');
      const me = await request(`https://api.telegram.org/bot${token}/getMe`).catch(() => ({}));
      if (!me.json || !me.json.ok) throw new Error('Telegram ไม่รับ token นี้');
      if (token !== config.telegram.botToken) config.telegram.chatId = '';
      config.telegram.botToken = token;
      config.telegram.botName = me.json.result.username;
    }
    if (/^\d{2}:\d{2}$/.test(dailyAt || '')) config.telegram.dailyAt = dailyAt;
    save();
    return { botName: config.telegram.botName };
  }

  // หา chat id จากข้อความล่าสุดที่ส่งหาบอต
  async function detectChat() {
    const t = config.telegram || {};
    if (!t.botToken) throw new Error('ใส่ token ก่อน');
    const up = await request(`https://api.telegram.org/bot${t.botToken}/getUpdates`);
    const chats = ((up.json && up.json.result) || []).map((u) => (u.message || u.channel_post || u.my_chat_member || {}).chat).filter(Boolean);
    const chat = chats[chats.length - 1];
    if (!chat) throw new Error(`ยังไม่เจอข้อความ ส่งข้อความใหม่หา @${t.botName || 'บอต'} แล้วกดอีกครั้งภายใน 24 ชม. (Telegram เก็บข้อความให้อ่านแค่ 24 ชม.)`);
    t.chatId = String(chat.id);
    save();
    return { chatId: t.chatId, chatName: chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') };
  }

  function setSummary({ persona }) {
    const p = String(persona || '').trim().slice(0, 3000);
    config.summaryPersona = p && p !== DEFAULT_PERSONA ? p : undefined;
    save();
  }

  return { view, setSummary, setNas, setWordpress, setApps, setTelegram, detectChat, save };
}

module.exports = { createSettings };
