// ดึงอีเมลงานจาก Gmail เข้าแดชบอร์ดเอง (ไม่ต้องมี Apps Script และไม่ต้องเปิดแดชบอร์ดออกอินเทอร์เน็ต)
// ใช้สิทธิ์อ่านอย่างเดียว (gmail.readonly) ของบัญชีที่เชื่อมไว้ในตั้งค่า หัวข้อ 7
// คัดอีเมลด้วยเงื่อนไขเดียวกับสคริปต์ Apps Script เดิม และไม่แตะอะไรใน Gmail (ไม่ติดป้าย ไม่ลบ)
const { request } = require('./http');

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const PROJECT = 'ops-dashboard-drive-517216';

// เงื่อนไขเดียวกับ apps-script/gmail-to-dashboard.gs (ยกเว้น -label:dashboard-added ซึ่งสคริปต์เดิมติดไว้
// กับอีเมลที่ส่งไปเครื่องเก่า ถ้าตัดออกด้วย อีเมลช่วงย้ายเครื่องจะไม่เข้า) ซ้ำกันกันด้วยรหัสอีเมลแทน
function defaultQuery(email) {
  const [user, domain] = String(email || '').split('@');
  const plus = user && domain ? ` OR to:${user}+ops@${domain}` : '';
  return `newer_than:3d (label:งาน OR from:lemongrasshouse.com${plus} OR from:synology.com OR from:hostinger.com OR from:wordpress.org OR from:wordfence.com OR subject:(ด่วน OR urgent OR ใบแจ้งหนี้ OR invoice OR หมดอายุ OR expire OR RFQ OR "action required"))`;
}

function b64(data) { return Buffer.from(String(data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64'); }

function decode(buf, charset) {
  const cs = String(charset || 'utf-8').toLowerCase().replace(/^tis-?620$/, 'windows-874');
  try { return new TextDecoder(cs).decode(buf); } catch (_) { return buf.toString('utf8'); }
}

function htmlToText(h) {
  return String(h)
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}

// หาเนื้อหาตัวอักษรของอีเมล: ใช้ text/plain ก่อน ถ้าไม่มีใช้ text/html แล้วตัดแท็กออก
function bodyText(payload) {
  const plain = [], html = [];
  (function walk(p) {
    if (!p) return;
    const type = String(p.mimeType || '').toLowerCase();
    if (p.body && p.body.data && !(p.filename)) {
      const ct = ((p.headers || []).find((h) => /^content-type$/i.test(h.name)) || {}).value || '';
      const cs = (ct.match(/charset="?([^";\s]+)/i) || [])[1];
      if (type === 'text/plain') plain.push(decode(b64(p.body.data), cs));
      else if (type === 'text/html') html.push(decode(b64(p.body.data), cs));
    }
    (p.parts || []).forEach(walk);
  })(payload);
  return (plain.length ? plain.join('\n') : htmlToText(html.join('\n'))).replace(/\r/g, '');
}

const header = (m, name) => ((m.payload && m.payload.headers) || []).find((h) => h.name.toLowerCase() === name)?.value || '';

function createGmailPull({ config, store, driveSync, collector }) {
  const status = {}; // ต่อบัญชี: { at, ok, error, found, added, enableUrl }
  let running = null;
  let lastRun = 0;
  const intervalMin = () => Math.max(2, Number((config.gmail && config.gmail.intervalMin) || 5));

  async function api(token, pathAndQuery) {
    const r = await request(`${API}${pathAndQuery}`, { headers: { Authorization: `Bearer ${token}` }, timeout: 20000 });
    if (r.status === 200 && r.json) return r.json;
    const err = (r.json && r.json.error) || {};
    const reason = ((err.errors || [])[0] || {}).reason || (err.details || []).map((d) => d.reason).find(Boolean) || '';
    const e = new Error(err.message || `Gmail ตอบกลับ ${r.status}`);
    e.status = r.status;
    e.reason = reason;
    throw e;
  }

  function explain(e, email) {
    const msg = String(e.message || e);
    if (e.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/i.test(`${e.reason} ${msg}`)) {
      return { error: 'ยังไม่ได้เปิด Gmail API ในโปรเจกต์ Google ของแดชบอร์ด กดปุ่ม "เปิด Gmail API" แล้วกด Enable (ครั้งเดียว) รอ 1-2 นาทีแล้วกดดึงอีเมลตอนนี้', enableUrl: `https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=${PROJECT}&authuser=${encodeURIComponent(email)}` };
    }
    if (e.status === 403 && /insufficient|scope|PERMISSION/i.test(`${e.reason} ${msg}`)) return { error: `บัญชี ${email} ยังไม่ได้อนุญาตให้อ่าน Gmail กด "เชื่อม Gmail" แล้วติ๊กช่องอ่านอีเมลด้วย`, needMail: true };
    if (e.status === 401 || e.auth) return { error: msg.includes('เชื่อมใหม่') ? msg : `สิทธิ์ Google ของ ${email} หมดอายุ กด "เชื่อม Gmail" ใหม่`, needMail: true };
    return { error: `ดึงอีเมลไม่สำเร็จ: ${msg}` };
  }

  // จำเธรดที่ดึงไปแล้ว (หนึ่งเธรด = งานเดียว เหมือนสคริปต์เดิม) เก็บไว้ 10 วัน
  function seenMap() {
    const m = store.meta('gmailSeen') || {};
    const cut = Date.now() - 10 * 86400000;
    for (const [k, t] of Object.entries(m)) if (t < cut) delete m[k];
    return m;
  }

  async function pullAccount(acc) {
    const token = await driveSync.accessToken(acc.id);
    const q = (config.gmail && config.gmail.query) || defaultQuery(acc.email);
    const list = await api(token, `/threads?maxResults=50&q=${encodeURIComponent(q)}`);
    const threads = list.threads || [];
    const seen = seenMap();
    const known = new Set(store.mails().map((m) => m.id));
    const out = [];
    for (const th of threads) {
      const key = `${acc.id}:${th.id}`;
      if (seen[key]) continue;
      const full = await api(token, `/threads/${th.id}?format=full`);
      const msgs = full.messages || [];
      // เธรดนี้เคยเข้าแดชบอร์ดแล้ว (เช่น จากสคริปต์เดิมก่อนย้ายเครื่อง) ไม่ต้องเพิ่มซ้ำ
      if (!msgs.length || msgs.some((m) => known.has(m.id))) { seen[key] = Date.now(); continue; }
      const m = msgs[msgs.length - 1];
      const body = bodyText(m.payload);
      const date = m.internalDate ? new Date(Number(m.internalDate)).toISOString() : (header(m, 'date') && !isNaN(Date.parse(header(m, 'date'))) ? new Date(header(m, 'date')).toISOString() : null);
      out.push({ key, mail: {
        id: m.id,
        from: header(m, 'from'),
        subject: header(m, 'subject'),
        snippet: body.slice(0, 500) || m.snippet || '',
        body: body.slice(0, 6000),
        date,
        link: `https://mail.google.com/mail/?authuser=${encodeURIComponent(acc.email)}#all/${th.id}`,
      } });
    }
    const added = out.length ? collector.addMails(out.map((x) => x.mail)) : 0;
    out.forEach((x) => { seen[x.key] = Date.now(); });
    store.meta('gmailSeen', seen);
    return { found: threads.length, added };
  }

  async function run() {
    if (running) return running;
    running = (async () => {
      lastRun = Date.now();
      for (const acc of driveSync.mailAccounts()) {
        const st = { at: new Date().toISOString() };
        try { Object.assign(st, { ok: true }, await pullAccount(acc)); }
        catch (e) { Object.assign(st, { ok: false }, explain(e, acc.email)); console.error(`Gmail ${acc.email}:`, e.message); }
        status[acc.id] = st;
      }
      return view();
    })().finally(() => { running = null; });
    return running;
  }

  function tick() {
    if (!driveSync.mailAccounts().length || running) return;
    if (Date.now() - lastRun >= intervalMin() * 60000) run().catch((e) => console.error('gmail:', e.message));
  }

  function view() {
    return { intervalMin: intervalMin(), accounts: driveSync.mailAccounts().map((a) => ({ ...a, status: status[a.id] || null })) };
  }

  // งานในรายการ "งานที่ต้องทำ" เมื่อดึงอีเมลไม่ได้
  function tasks() {
    return driveSync.mailAccounts().filter((a) => status[a.id] && status[a.id].ok === false).map((a) => ({
      id: `gmail:${a.id}:error`, source: 'system', level: 'warn', system: 'Gmail', title: `ดึงอีเมลจาก ${a.email} ไม่ได้`, detail: status[a.id].error, action: { type: 'link', url: '#settings', label: 'ไปตั้งค่า' },
    }));
  }

  return { run, tick, view, tasks };
}

module.exports = { createGmailPull, defaultQuery, bodyText };
