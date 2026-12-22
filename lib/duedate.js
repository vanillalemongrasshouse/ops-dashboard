// วันกำหนดส่งงาน: อ่านวันที่จากข้อความ (ไทย/อังกฤษ) และตั้งค่าอัตโนมัติตามประเภทงาน
// วันที่ทั้งหมดเก็บเป็นสตริง YYYY-MM-DD ตามเขตเวลาที่ตั้งไว้ (ค่าเริ่มต้น Asia/Bangkok)

let TZ = 'Asia/Bangkok';
function setTimezone(tz) { if (tz) TZ = tz; }

function today(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function diffDays(a, b) { // b - a เป็นจำนวนวัน
  const p = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((p(b) - p(a)) / 86400000);
}

function weekday(ymd) { // 0 = อาทิตย์
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function ymd(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null; // เช่น 31 ก.พ.
  return t.toISOString().slice(0, 10);
}

function fixYear(y) {
  if (y == null) return null;
  y = Number(y);
  if (y >= 2400) return y - 543; // พ.ศ.
  if (y < 100) return y >= 60 ? y + 2500 - 543 : 2000 + y; // 69 = พ.ศ. 2569, 26 = ค.ศ. 2026
  return y;
}

const TH_MONTHS = [
  ['มกราคม', 'ม.ค.'], ['กุมภาพันธ์', 'ก.พ.'], ['มีนาคม', 'มี.ค.'], ['เมษายน', 'เม.ย.'], ['พฤษภาคม', 'พ.ค.'], ['มิถุนายน', 'มิ.ย.'],
  ['กรกฎาคม', 'ก.ค.'], ['สิงหาคม', 'ส.ค.'], ['กันยายน', 'ก.ย.'], ['ตุลาคม', 'ต.ค.'], ['พฤศจิกายน', 'พ.ย.'], ['ธันวาคม', 'ธ.ค.'],
];
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TH_RE = TH_MONTHS.flat().sort((a, b) => b.length - a.length).map(reEsc).join('|');

function thMonth(s) { return TH_MONTHS.findIndex((pair) => pair.includes(s)) + 1; }

// หาวันที่ทุกแบบในข้อความ คืนรายการ { date, index }
function findDates(text, base) {
  const out = [];
  const push = (date, index, hasYear) => {
    if (!date) return;
    // ไม่ระบุปีและวันผ่านไปแล้วเกิน 30 วัน → น่าจะหมายถึงปีหน้า
    if (!hasYear && diffDays(base, date) < -30) date = addDays(date, 365);
    out.push({ date, index });
  };
  let m;
  const iso = /(\d{4})-(\d{1,2})-(\d{1,2})/g;
  while ((m = iso.exec(text))) push(ymd(fixYear(m[1]), +m[2], +m[3]), m.index, true);
  const dmy = /(?<![\d-])(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})(?!\d)/g;
  while ((m = dmy.exec(text))) push(ymd(fixYear(m[3]), +m[2], +m[1]), m.index, true);
  const th = new RegExp(`(?<!\\d)(\\d{1,2})\\s*(${TH_RE})\\s*(\\d{2,4})?`, 'g');
  while ((m = th.exec(text))) {
    const y = fixYear(m[3]) || Number(base.slice(0, 4));
    push(ymd(y, thMonth(m[2]), +m[1]), m.index, !!m[3]);
  }
  const en1 = /(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s*(\d{4})?/gi;
  while ((m = en1.exec(text))) push(ymd(fixYear(m[3]) || +base.slice(0, 4), EN_MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]), m.index, !!m[3]);
  const en2 = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?!\d)(?:st|nd|rd|th)?,?\s*(\d{4})?/gi;
  while ((m = en2.exec(text))) push(ymd(fixYear(m[3]) || +base.slice(0, 4), EN_MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]), m.index, !!m[3]);

  const rel = [
    [/วันนี้|today|asap|ทันที/gi, () => 0],
    [/พรุ่งนี้|tomorrow/gi, () => 1],
    [/มะรืน/gi, () => 2],
    [/(?:ภายใน|อีก|within|in)\s*(\d{1,3})\s*(?:วัน|days?)/gi, (x) => +x[1]],
    [/สัปดาห์หน้า|อาทิตย์หน้า|next week/gi, () => 7],
    [/(?:ภายใน|within)\s*(\d{1,2})\s*(?:สัปดาห์|weeks?)/gi, (x) => +x[1] * 7],
  ];
  for (const [re, fn] of rel) while ((m = re.exec(text))) out.push({ date: addDays(base, fn(m)), index: m.index });
  if (/สิ้นเดือน|end of (?:the )?month/i.test(text)) {
    const [y, mo] = base.split('-').map(Number);
    out.push({ date: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10), index: text.search(/สิ้นเดือน|end of/i) });
  }
  return out;
}

const DUE_WORDS = /(ภายใน|ก่อน(?:วันที่)?|กำหนด(?:ส่ง|ชำระ)?|ครบกำหนด|ส่งงาน|นัด|due|by|deadline|before|expires?|expir(?:y|ation)|หมดอายุ|renew|ต่ออายุ|ชำระ)/i;

// อ่านวันกำหนดจากข้อความ: ให้ความสำคัญกับวันที่ที่อยู่หลังคำอย่าง "ภายใน", "due", "หมดอายุ"
function parseDue(text, baseDate) {
  if (!text) return null;
  const base = baseDate || today();
  const found = findDates(text, base);
  if (!found.length) return null;
  const near = found.filter((f) => {
    const before = text.slice(Math.max(0, f.index - 30), f.index + 1);
    return DUE_WORDS.test(before) || DUE_WORDS.test(text.slice(f.index, f.index + 12));
  });
  const pick = (near.length ? near : found).filter((f) => diffDays(base, f.date) >= -1);
  if (!pick.length) return null;
  pick.sort((a, b) => a.date.localeCompare(b.date));
  return pick[0].date;
}

// ตั้งวันกำหนดอัตโนมัติ (นับจากวันที่ระบบเห็นงานนี้ครั้งแรก)
function defaultDue(task, firstSeen) {
  const start = firstSeen || today();
  if (task.dueHint) return task.dueHint;
  if (task.level === 'critical') return start;
  if (task.kind === 'dsm-update') { // อัปเดต NAS วันเสาร์ถัดไป เพราะต้องรีสตาร์ต
    const wd = weekday(start);
    return addDays(start, wd === 6 ? 7 : 6 - wd);
  }
  if (task.level === 'warn') return addDays(start, 2);
  return addDays(start, 7);
}

const timezone = () => TZ;
module.exports = { setTimezone, timezone, today, addDays, diffDays, parseDue, defaultDue, findDates };
