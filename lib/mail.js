// แปลงอีเมลที่ Google Apps Script ส่งมา ให้เป็นงานในแดชบอร์ด
const due = require('./duedate');

const CRITICAL = /(ด่วนที่สุด|ล่ม|down\b|outage|critical|failed|failure|ผิดพลาด|error|ถูกระงับ|suspend|hack|malware|ไวรัส|ransom)/i;
const WARN = /(ด่วน|urgent|important|สำคัญ|หมดอายุ|expir|renew|ต่ออายุ|ใบแจ้งหนี้|invoice|ชำระ|payment|overdue|ค้างชำระ|warning|เตือน|update available|อัปเดต)/i;

function clean(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function senderName(from) {
  const m = String(from || '').match(/^\s*"?([^"<]+?)"?\s*</);
  return clean(m ? m[1] : from, 40) || 'อีเมล';
}

function toTask(msg, base) {
  const text = `${msg.subject || ''}\n${msg.snippet || ''}`;
  const level = msg.manual ? msg.level : CRITICAL.test(text) ? 'critical' : WARN.test(text) ? 'warn' : 'info';
  const received = msg.date ? due.today(new Date(msg.date)) : base;
  const fromText = due.parseDue(text, received);
  return {
    id: `mail:${msg.id}`,
    source: msg.manual ? 'manual' : 'email',
    level,
    system: senderName(msg.from),
    title: clean(msg.subject || '(ไม่มีหัวเรื่อง)', 120),
    detail: clean(msg.snippet, 160),
    receivedAt: msg.date || null,
    from: msg.from || '',
    body: msg.body || msg.snippet || '',
    dueHint: fromText || (level === 'critical' ? received : due.addDays(received, level === 'warn' ? 2 : 3)),
    dueFromText: !!fromText,
    action: msg.link ? { type: 'link', url: msg.link, label: 'เปิดอีเมล' } : null,
  };
}

// ตรวจข้อมูลที่ส่งเข้ามาก่อนรับ
function validate(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const id = String(msg.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  if (!id) return null;
  const link = typeof msg.link === 'string' && /^https:\/\/mail\.google\.com\//.test(msg.link) ? msg.link : null;
  return {
    id,
    from: clean(msg.from, 200),
    subject: clean(msg.subject, 300),
    snippet: clean(msg.snippet, 500),
    body: String(msg.body || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 6000),
    date: msg.date && !isNaN(Date.parse(msg.date)) ? new Date(msg.date).toISOString() : null,
    link,
  };
}

module.exports = { toTask, validate };
