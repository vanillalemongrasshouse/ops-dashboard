// ติดตามออร์เดอร์จากซัพพลายเออร์: แผนตามเวลา ความคืบหน้าจริง ช้ากว่าแผนไหม คาดว่าเสร็จวันไหน
// และสร้างงาน "ถามความคืบหน้า" ทุกสัปดาห์
const due = require('./duedate');

const DEFAULT_STAGES = ['สั่งผ้า/วัตถุดิบ', 'ตัด', 'สกรีน/ปัก', 'เย็บ', 'QC', 'แพ็ก', 'ส่งของ'];

function nowHM(tz) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
}

function weekdayOf(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// วันนัดถามล่าสุดที่ถึงเวลาแล้ว (เช่น จันทร์ 10:00 ล่าสุด)
function lastCheckDate(order, today, hm) {
  const back = (weekdayOf(today) - order.checkDay + 7) % 7;
  let d = due.addDays(today, -back);
  if (back === 0 && hm < order.checkTime) d = due.addDays(d, -7);
  return d;
}

function compute(order, tz) {
  const today = due.today();
  const n = order.stages.length;
  const total = Math.max(1, due.diffDays(order.start, order.due));
  const elapsed = Math.min(total, Math.max(0, due.diffDays(order.start, today)));
  const plannedPct = Math.round((elapsed / total) * 100);
  const plannedStage = Math.min(n - 1, Math.floor((elapsed / total) * n));

  const last = order.updates[order.updates.length - 1] || null;
  const stage = last ? last.stage : 0;
  const stageQty = last && order.qty ? Math.min(1, (last.doneQty || 0) / order.qty) : 0;
  const progressPct = order.received ? 100 : Math.round(((stage + stageQty) / n) * 100);

  // คาดการณ์วันเสร็จจากความเร็วที่ผ่านมา
  let forecast = null;
  const days = due.diffDays(order.start, last ? last.date : today);
  if (progressPct > 0 && days > 0 && !order.received) {
    forecast = due.addDays(order.start, Math.ceil(days / (progressPct / 100)));
  }
  // ช้ากว่าแผนเกินครึ่งขั้น (ตัดสินเมื่อมีอัปเดตจากซัพแล้วเท่านั้น ก่อนนั้นให้ถามก่อน)
  const behind = !!last && !order.received && progressPct + 100 / n / 2 < plannedPct;
  const late = forecast && due.diffDays(order.due, forecast) > 0;

  const check = lastCheckDate(order, today, nowHM(tz));
  const needCheck = !order.received && check >= order.start && (!last || last.date < check);
  const nextCheck = needCheck ? check : due.addDays(lastCheckDate(order, today, nowHM(tz)), 7);

  return { plannedPct, plannedStage, progressPct, stage, forecast, behind, late, needCheck, checkDate: check, nextCheck, daysLeft: due.diffDays(today, order.due), lastUpdate: last };
}

function tasksFor(order, c, mailHits) {
  if (order.received) return [];
  const t = [];
  const name = `${order.item}${order.qty ? ` ${order.qty} ${order.unit || 'ชิ้น'}` : ''}`;
  const base = { system: order.supplier, source: 'order', orderId: order.id, action: { type: 'order', id: order.id, label: 'อัปเดตความคืบหน้า' } };
  if (c.needCheck) {
    t.push({ ...base, id: `order:${order.id}:check:${c.checkDate}`, level: 'warn', title: `ถามความคืบหน้า: ${name}`, detail: `ล่าสุด: ${order.stages[c.stage]}${c.lastUpdate ? ` (${c.lastUpdate.date})` : ' ยังไม่มีอัปเดต'} · ตามแผนควรถึง ${order.stages[c.plannedStage]}`, dueHint: c.checkDate });
  }
  if (c.daysLeft < 0) {
    t.push({ ...base, id: `order:${order.id}:overdue`, level: 'critical', title: `เลยกำหนดส่ง ${-c.daysLeft} วัน: ${name}`, detail: `ตอนนี้อยู่ขั้น ${order.stages[c.stage]} · ${c.progressPct}%`, dueHint: order.due });
  } else if (c.behind || c.late) {
    t.push({ ...base, id: `order:${order.id}:behind`, level: c.late && due.diffDays(order.due, c.forecast) > 3 ? 'critical' : 'warn', title: `ช้ากว่าแผน: ${name}`, detail: `ทำได้ ${c.progressPct}% แผนควรได้ ${c.plannedPct}%${c.forecast ? ` · คาดเสร็จ ${c.forecast}` : ''} · คุยแผนเร่งกับซัพ`, dueHint: due.today() });
  }
  if (c.daysLeft >= 0 && c.daysLeft <= 3) {
    t.push({ ...base, id: `order:${order.id}:receive`, level: 'info', title: `เตรียมรับของ/ตรวจ QC: ${name}`, detail: `กำหนดส่ง ${order.due}`, dueHint: due.addDays(order.due, -1) < due.today() ? due.today() : due.addDays(order.due, -1) });
  }
  for (const m of mailHits) {
    t.push({ ...base, id: `order:${order.id}:mail:${m.id}`, level: 'info', title: `อีเมลเรื่องออร์เดอร์ ${order.orderNo}`, detail: m.subject, dueHint: due.today(), action: m.link ? { type: 'link', url: m.link, label: 'เปิดอีเมล' } : base.action });
  }
  return t;
}

const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

function validateNew(b) {
  const stages = (Array.isArray(b.stages) ? b.stages : String(b.stages || '').split(/[,\n→>]+/)).map((s) => clean(s, 40)).filter(Boolean).slice(0, 12);
  const o = {
    supplier: clean(b.supplier, 80),
    item: clean(b.item, 120),
    qty: Math.max(0, Math.min(1e7, parseInt(b.qty, 10) || 0)),
    unit: clean(b.unit, 12) || 'ตัว',
    orderNo: clean(b.orderNo, 40),
    contact: clean(b.contact, 80),
    start: isDate(b.start) ? b.start : due.today(),
    due: isDate(b.due) ? b.due : null,
    stages: stages.length >= 2 ? stages : DEFAULT_STAGES,
    checkDay: [0, 1, 2, 3, 4, 5, 6].includes(Number(b.checkDay)) ? Number(b.checkDay) : 1,
    checkTime: /^\d{2}:\d{2}$/.test(b.checkTime || '') ? b.checkTime : '10:00',
  };
  if (!o.supplier || !o.item || !o.due || o.due < o.start) return null;
  return o;
}

module.exports = { compute, tasksFor, validateNew, DEFAULT_STAGES, clean, isDate };
