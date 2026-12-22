// รวบรวมสถานะทุกระบบ + งานจากอีเมล สรุปเป็น "งานที่ต้องทำ" พร้อมวันกำหนด
// และส่ง Telegram เฉพาะงานใหม่ + สรุปงานประจำวัน
const synology = require('./synology');
const wordpress = require('./wordpress');
const web = require('./webcheck');
const vps = require('./vps');
const telegram = require('./telegram');
const due = require('./duedate');
const mail = require('./mail');
const orders = require('./orders');
const crypto = require('crypto');
const { request } = require('./http');

const LEVEL_ICON = { critical: '🔴', warn: '🟠', info: '🔵' };
const ORDER = { critical: 0, warn: 1, info: 2 };

function buildTasks(state, th) {
  const t = [];
  const add = (id, level, system, title, detail, action, extra = {}) => t.push({ id, level, system, title, detail, action, source: 'system', ...extra });
  const base = due.today();

  for (const n of state.nas) {
    if (!n.online) {
      // ขึ้นเป็นงานเมื่อหลุดต่อเนื่องเกินเวลาที่ตั้งเท่านั้น (Telegram ส่งเองใน trackNas)
      if (n.longOffline) add(`nas:${n.id}:offline`, 'critical', n.name, 'เชื่อมต่อ NAS ไม่ได้', `${n.error || ''} · หลุดตั้งแต่ ${hhmm(n.offlineSince)} น.`.replace(/^ · /, ''), { type: 'link', url: n.links.dsm, label: 'เปิด DSM' }, { silent: true });
      continue;
    }
    if (n.update && n.update.available) add(`nas:${n.id}:dsm:${n.update.version}`, 'warn', n.name, `มี DSM ใหม่ ${n.update.version || ''}`.trim(), `ตอนนี้ ${n.firmware || '-'} · สำรองการตั้งค่าก่อน`, { type: 'link', url: n.links.update, label: 'ไปหน้าอัปเดต' }, { kind: 'dsm-update' });
    for (const v of n.volumes || []) {
      if (v.status && !/normal/i.test(v.status)) add(`nas:${n.id}:vol:${v.name}:${v.status}`, 'critical', n.name, `${v.name} สถานะ ${v.status}`, 'ตรวจใน Storage Manager', { type: 'link', url: n.links.dsm, label: 'เปิด DSM' });
      else if (v.pct >= th.diskPct) add(`nas:${n.id}:vol:${v.name}:full`, v.pct >= 95 ? 'critical' : 'warn', n.name, `${v.name} ใช้ไป ${v.pct}%`, 'ลบไฟล์เก่าหรือขยายพื้นที่', { type: 'link', url: n.links.dsm, label: 'เปิด DSM' });
    }
    for (const d of n.disks || []) {
      const bad = [d.status, d.smart, d.health].some((s) => s && !/normal|healthy/i.test(s));
      if (bad) add(`nas:${n.id}:disk:${d.name}`, 'critical', n.name, `${d.name} สุขภาพผิดปกติ`, `${d.model || ''} ${d.smart || d.status || ''} · เตรียมดิสก์สำรอง`.trim(), { type: 'link', url: n.links.dsm, label: 'เปิด DSM' });
      else if (d.temp >= th.diskTemp) add(`nas:${n.id}:disktemp:${d.name}`, 'warn', n.name, `${d.name} ร้อน ${d.temp}°C`, 'เช็กการระบายอากาศ', null);
    }
    for (const c of n.cloudSync || []) {
      if (/error|fail/i.test(c.status)) add(`nas:${n.id}:cs:${c.name}`, 'critical', n.name, 'Cloud Sync ผิดพลาด', `${c.name} · ${c.error || 'ไฟล์จาก Google Drive ไม่เข้า NAS'}`, { type: 'link', url: n.links.cloudSync, label: 'เปิด Cloud Sync' });
      else if (/pause|stop/i.test(c.status)) add(`nas:${n.id}:cs:${c.name}:pause`, 'warn', n.name, 'Cloud Sync หยุดอยู่', c.name, { type: 'link', url: n.links.cloudSync, label: 'เปิด Cloud Sync' });
      else if (c.pending > 0) add(`nas:${n.id}:cs:${c.name}:pending`, 'info', n.name, `ไฟล์จาก Drive รอเข้า NAS ${c.pending} ไฟล์`, c.name, { type: 'link', url: n.links.cloudSync, label: 'ดูความคืบหน้า' });
    }
    for (const b of n.backups || []) {
      const age = b.lastAt ? (Date.now() - Date.parse(b.lastAt)) / 86400000 : null;
      if (b.result && /fail|error|partial/i.test(b.result)) add(`nas:${n.id}:bk:${b.name}`, 'critical', n.name, 'สำรองข้อมูลล้มเหลว', `Hyper Backup "${b.name}"`, { type: 'link', url: n.links.backup, label: 'เปิด Hyper Backup' });
      else if (age != null && age > th.backupDays) add(`nas:${n.id}:bk:${b.name}:old`, 'warn', n.name, `ไม่ได้สำรองข้อมูลมา ${Math.floor(age)} วัน`, `Hyper Backup "${b.name}"`, { type: 'link', url: n.links.backup, label: 'เปิด Hyper Backup' });
    }
  }

  for (const s of state.wordpress) {
    if (!s.up) add(`wp:${s.id}:down`, 'critical', s.name, 'เว็บไซต์ล่ม', s.error || `HTTP ${s.httpStatus}`, { type: 'link', url: s.url, label: 'เปิดเว็บ' });
    if (s.wpError) add(`wp:${s.id}:conn`, 'warn', s.name, 'อ่านข้อมูล WordPress ไม่ได้', s.wpError, { type: 'link', url: s.adminUrl, label: 'เปิด wp-admin' });
    if (s.core && s.core.update) add(`wp:${s.id}:core:${s.core.update}`, 'warn', s.name, `WordPress ${s.core.update} พร้อมอัปเดต`, `ตอนนี้ ${s.core.current} · สำรองเว็บก่อน`, { type: 'wp-update', site: s.id, kind: 'core', slug: 'core', label: 'อัปเดต' });
    for (const p of s.plugins || []) if (p.new_version) add(`wp:${s.id}:plugin:${p.slug}:${p.new_version}`, 'info', s.name, `ปลั๊กอิน ${p.name} → ${p.new_version}`, `ตอนนี้ ${p.version}`, { type: 'wp-update', site: s.id, kind: 'plugin', slug: p.file || p.slug, label: 'อัปเดต' });
    for (const p of s.themes || []) if (p.new_version) add(`wp:${s.id}:theme:${p.slug}:${p.new_version}`, 'info', s.name, `ธีม ${p.name} → ${p.new_version}`, `ตอนนี้ ${p.version}`, { type: 'wp-update', site: s.id, kind: 'theme', slug: p.slug, label: 'อัปเดต' });
  }

  for (const s of [...state.wordpress, ...state.apps]) {
    if (s.sslDays != null && s.sslDays <= th.sslDays) {
      // ทำให้เสร็จก่อนหมดอายุ 7 วัน
      add(`ssl:${s.id}`, s.sslDays <= 7 ? 'critical' : 'warn', s.name, `SSL หมดอายุใน ${s.sslDays} วัน`, 'ต่ออายุใน hPanel ของ Hostinger', null, { dueHint: due.addDays(base, Math.max(0, s.sslDays - 7)) });
    }
  }

  for (const a of state.apps) {
    if (!a.up) add(`app:${a.id}:down`, 'critical', a.name, 'เว็บแอปล่ม', a.error || `HTTP ${a.httpStatus}`, { type: 'link', url: a.url, label: 'เปิดแอป' });
    else if (a.ms > th.slowMs) add(`app:${a.id}:slow`, 'warn', a.name, `โหลดช้า ${(a.ms / 1000).toFixed(1)} วินาที`, 'เช็กฐานข้อมูลหรือ CPU ของ VPS', null);
    if (a.health && a.health.status !== 'ok') add(`app:${a.id}:health`, 'critical', a.name, 'health check ไม่ผ่าน', a.health.lastError || a.health.status, null);
    else if (a.health && a.health.errors24h > 0) add(`app:${a.id}:errors`, 'warn', a.name, `มี error ${a.health.errors24h} ครั้งใน 24 ชม.`, a.health.lastError || '', null);
  }

  const v = state.vps;
  if (v) {
    if (v.disk && v.disk.pct >= th.diskPct) add('vps:disk', 'warn', 'VPS', `ดิสก์ VPS ใช้ไป ${v.disk.pct}%`, 'ล้าง log เก่าและไฟล์ backup', null);
    if (v.ram.pct >= 92) add('vps:ram', 'warn', 'VPS', `แรม VPS ใช้ไป ${v.ram.pct}%`, '', null);
  }
  return t;
}

function createCollector(config, store, opts = {}) {
  const th = { diskPct: 85, diskTemp: 50, sslDays: 21, slowMs: 3000, backupDays: 2, nasOfflineMinutes: 10, ...(config.thresholds || {}) };
  due.setTimezone(config.timezone);
  let state = { updatedAt: null, nas: [], wordpress: [], apps: [], vps: null, tasks: [], hidden: 0 };
  let systemTasks = [];
  let notified = new Set(store.meta('notified') || []);
  let first = notified.size === 0;
  let running = null;

  // รวมงานระบบ + งานอีเมล ใส่วันกำหนด และซ่อนงานที่เสร็จ/เลื่อนไว้
  function decorate() {
    const now = Date.now();
    const base = due.today();
    const mailsRaw = store.mails();
    const mailTasks = mailsRaw.map((m) => mail.toTask(m, base));
    const orderList = store.orders().map((o) => {
      const c = orders.compute(o, config.timezone);
      // อีเมลที่มีเลขออร์เดอร์ แนบไว้กับออร์เดอร์นั้น
      const hits = o.orderNo && o.orderNo.length >= 3 ? mailsRaw.filter((m) => `${m.subject} ${m.snippet}`.includes(o.orderNo)).map((m) => ({ subject: m.subject, link: m.link, date: m.date })) : [];
      return { ...o, calc: c, mails: hits, tasks: orders.tasksFor(o, c, []) };
    }).sort((a, b) => Number(a.received) - Number(b.received) || a.due.localeCompare(b.due));
    const orderTasks = orderList.flatMap((o) => o.tasks.map((t) => ({ ...t })));
    orderList.forEach((o) => delete o.tasks);
    const all = [...systemTasks, ...mailTasks, ...orderTasks];
    const visible = [];
    let hidden = 0;
    for (const t of all) {
      const st = store.task(t.id);
      if (!st.firstSeen) store.update(t.id, { firstSeen: t.source === 'email' && t.receivedAt ? due.today(new Date(t.receivedAt)) : base });
      t.due = st.due || due.defaultDue(t, st.firstSeen);
      t.dueAuto = !st.due;
      t.overdue = due.diffDays(base, t.due) < 0;
      t.daysLeft = due.diffDays(base, t.due);
      // งานระบบที่กด "เสร็จ" แต่ยังตรวจเจออยู่ จะกลับมาแสดงหลัง 24 ชม.
      const doneHide = st.done && (t.source === 'email' || now - st.doneAt < 86400000);
      const snoozed = st.snoozeUntil && st.snoozeUntil > base;
      if (doneHide || snoozed) { hidden++; continue; }
      if (st.done && t.source !== 'email') t.reopened = true;
      visible.push(t);
    }
    visible.sort((a, b) => a.due.localeCompare(b.due) || ORDER[a.level] - ORDER[b.level]);
    state = { ...state, tasks: visible, hidden, inboxCount: mailTasks.length, orders: orderList };
    return visible;
  }

  async function refresh() {
    if (running) return running;
    running = (async () => {
      const [nas, wp, apps, v] = await Promise.all([
        Promise.all((config.nas || []).map(synology.check)),
        Promise.all((config.wordpress || []).map(wordpress.check)),
        Promise.all((config.apps || []).map(web.check)),
        vps.check(),
      ]);
      await trackNas(nas);
      state = { ...state, updatedAt: new Date().toISOString(), nas, wordpress: wp, apps, vps: v };
      systemTasks = [...buildTasks(state, th), ...(opts.extraTasks ? opts.extraTasks() : [])];
      store.prune(systemTasks.map((t) => t.id));
      const visible = decorate();
      await notify(visible);
      heartbeat();
      return state;
    })().finally(() => { running = null; });
    return running;
  }

  // NAS หลุดชั่วครู่ไม่แจ้ง: แจ้งครั้งเดียวเมื่อหลุดต่อเนื่องเกิน nasOfflineMinutes และแจ้งอีกครั้งเมื่อกลับมา
  async function trackNas(list) {
    const limit = Math.max(1, Number(th.nasOfflineMinutes) || 10) * 60000;
    const old = store.meta('nasDown') || {};
    const mem = {};
    const now = Date.now();
    for (const n of list) {
      const m = old[n.id];
      if (!n.online) {
        const cur = mem[n.id] = m ? { ...m, fails: (m.fails || 0) + 1 } : { since: new Date(now).toISOString(), fails: 1 };
        n.offlineSince = cur.since;
        n.longOffline = now - Date.parse(cur.since) >= limit;
        if (n.longOffline && !cur.alerted && !first) {
          if (await safeSend(`🔴 <b>${telegram.esc(n.name)}</b> หลุด
เชื่อมไม่ได้ตั้งแต่ ${hhmm(cur.since)} น. (${mins(cur.since)} นาที)${n.error ? `
<i>${telegram.esc(n.error)}</i>` : ''}
${config.publicUrl || ''}`)) cur.alerted = true;
        }
      } else if (m && m.alerted) {
        await safeSend(`✅ <b>${telegram.esc(n.name)}</b> กลับมาออนไลน์
หลุดไป ${mins(m.since)} นาที (ตั้งแต่ ${hhmm(m.since)} น.)`);
      }
    }
    store.meta('nasDown', mem);
  }

  async function notify(tasks) {
    const current = new Set(tasks.map((t) => t.id));
    const fresh = tasks.filter((t) => !notified.has(t.id) && t.level !== 'info' && !t.silent); // silent = ส่งแจ้งเตือนเองแล้ว (อุปกรณ์เครือข่าย)
    const resolved = [...notified].filter((id) => !current.has(id) && !id.startsWith('mail:') && !id.startsWith('dev:') && !/^nas:.*:offline$/.test(id));
    notified = current;
    store.meta('notified', [...current]);
    if (first) { // ครั้งแรกส่งสรุปครั้งเดียว ไม่ไล่ส่งทีละรายการ
      first = false;
      if (tasks.length) await safeSend(summaryText(tasks, '📋 <b>แดชบอร์ดเริ่มทำงาน</b>'));
      return;
    }
    for (const t of fresh.slice(0, 10)) {
      await safeSend(`${LEVEL_ICON[t.level]} <b>${telegram.esc(t.system)}</b>${t.source === 'email' ? ' (อีเมล)' : ''}\n${telegram.esc(t.title)}${t.detail ? `\n<i>${telegram.esc(t.detail)}</i>` : ''}\nกำหนด: ${thaiDate(t.due)}\n${config.publicUrl || ''}`);
    }
    if (fresh.length > 10) await safeSend(`และอีก ${fresh.length - 10} รายการ ดูในแดชบอร์ด`);
    if (resolved.length && config.telegram && config.telegram.notifyResolved) await safeSend(`✅ ระบบกลับมาปกติ ${resolved.length} รายการ`);
  }

  function summaryText(tasks, head) {
    const base = due.today();
    const late = tasks.filter((t) => t.due < base);
    const today = tasks.filter((t) => t.due === base);
    const line = (t) => `${LEVEL_ICON[t.level]} ${telegram.esc(t.system)}: ${telegram.esc(t.title)}`;
    let s = `${head}\nทั้งหมด ${tasks.length} งาน · เกินกำหนด ${late.length} · วันนี้ ${today.length}`;
    if (late.length) s += `\n\n<b>เกินกำหนด</b>\n${late.slice(0, 8).map(line).join('\n')}`;
    if (today.length) s += `\n\n<b>ต้องทำวันนี้</b>\n${today.slice(0, 8).map(line).join('\n')}`;
    return `${s}\n\n${config.publicUrl || ''}`;
  }

  // สรุปงานประจำวันตามเวลาที่ตั้ง (ค่าเริ่มต้น 08:00)
  function tickDaily() {
    const at = (config.telegram && config.telegram.dailyAt) || '08:00';
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone || 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
    const key = due.today();
    if (hm >= at && store.meta('dailySent') !== key && state.updatedAt) {
      store.meta('dailySent', key);
      safeSend(summaryText(state.tasks, `☀️ <b>สรุปงานวันนี้</b> ${thaiDate(key)}`));
    }
  }

  // แจ้ง healthchecks.io (หรือบริการคล้ายกัน) ว่าแดชบอร์ดยังทำงาน ถ้าเงียบไป บริการนั้นจะเตือนเอง
  function heartbeat() {
    if (config.heartbeatUrl) request(config.heartbeatUrl, { timeout: 10000 }).catch(() => {});
  }

  async function safeSend(text) {
    try { return await telegram.send(config.telegram, text); } catch (e) { console.error('Telegram:', e.message); return false; }
  }

  function addMails(list) {
    let added = 0;
    for (const raw of list) {
      const m = mail.validate(raw);
      if (m && store.addMail(m)) added++;
    }
    if (added) notify(decorate()).catch(() => {});
    return added;
  }

  // งานที่เพิ่มเองจากหน้าแดชบอร์ด (เก็บรวมกับกล่องอีเมล แต่ติดป้ายว่าเพิ่มเอง)
  function addManual({ title, due: d, level }) {
    const t = String(title || '').trim().slice(0, 200);
    if (!t) return state;
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    store.addMail({ id, manual: true, from: 'งานของฉัน', subject: t, snippet: '', date: new Date().toISOString(), link: null, level: ['critical', 'warn', 'info'].includes(level) ? level : 'warn' });
    if (/^\d{4}-\d{2}-\d{2}$/.test(d || '')) store.update(`mail:${id}`, { due: d });
    decorate();
    return state;
  }

  // ---------- ออร์เดอร์ซัพพลายเออร์ ----------
  function createOrder(body) {
    const o = orders.validateNew(body);
    if (!o) throw new Error('กรอกซัพพลายเออร์ รายการ และวันกำหนดเสร็จให้ครบ');
    o.id = crypto.randomBytes(5).toString('hex');
    o.updates = [];
    o.received = false;
    o.createdAt = new Date().toISOString();
    store.saveOrder(o);
    decorate();
    return state;
  }

  function editOrder(id, body) {
    const old = store.order(id);
    if (!old) throw new Error('ไม่พบออร์เดอร์');
    const o = orders.validateNew({ ...old, ...body });
    if (!o) throw new Error('ข้อมูลไม่ครบ');
    store.saveOrder({ ...old, ...o });
    decorate();
    return state;
  }

  // บันทึกความคืบหน้า (photo คือชื่อไฟล์ที่ server บันทึกไว้แล้ว)
  function progressOrder(id, body, photo) {
    const o = store.order(id);
    if (!o) throw new Error('ไม่พบออร์เดอร์');
    const stage = Math.max(0, Math.min(o.stages.length - 1, parseInt(body.stage, 10) || 0));
    o.updates.push({
      date: orders.isDate(body.date) ? body.date : due.today(),
      at: new Date().toISOString(),
      stage,
      doneQty: Math.max(0, Math.min(o.qty || 1e7, parseInt(body.doneQty, 10) || 0)),
      note: orders.clean(body.note, 500),
      photo: photo || null,
    });
    o.updates.sort((a, b) => a.date.localeCompare(b.date) || a.at.localeCompare(b.at));
    store.saveOrder(o);
    decorate();
    return state;
  }

  function closeOrder(id, received) {
    const o = store.order(id);
    if (!o) throw new Error('ไม่พบออร์เดอร์');
    o.received = !!received;
    o.receivedAt = received ? due.today() : null;
    store.saveOrder(o);
    decorate();
    return state;
  }

  function removeOrder(id) {
    store.deleteOrder(id);
    decorate();
    return state;
  }

  function setTask(id, patch) {
    const p = {};
    if (patch.done === true) { p.done = true; p.doneAt = Date.now(); }
    if (patch.done === false) { p.done = false; p.doneAt = null; }
    if (patch.due === null || /^\d{4}-\d{2}-\d{2}$/.test(patch.due || '')) p.due = patch.due || null;
    if (patch.snoozeDays) p.snoozeUntil = due.addDays(due.today(), Math.min(30, Math.max(1, Number(patch.snoozeDays) || 1)));
    store.update(id, p);
    decorate();
    return state;
  }

  return {
    refresh,
    get: () => state,
    addMails,
    addManual,
    setTask,
    createOrder,
    editOrder,
    progressOrder,
    closeOrder,
    removeOrder,
    redecorate: () => { decorate(); return state; },
    tickDaily,
    sendTest: () => telegram.send(config.telegram, '✅ ทดสอบแจ้งเตือนจาก Ops Dashboard สำเร็จ'),
  };
}

function hhmm(iso) {
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: due.timezone ? due.timezone() : 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false });
}

function mins(iso) {
  return Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
}

function thaiDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}

module.exports = { createCollector, buildTasks };
