// เก็บสถานะงาน (เสร็จแล้ว เลื่อน วันกำหนดที่แก้เอง) และงานจากอีเมล ลงไฟล์ data/state.json
const fs = require('fs');
const path = require('path');

function createStore(file) {
  let data = { tasks: {}, inbox: {}, orders: {}, devices: {}, meta: {} };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (_) { /* เริ่มใหม่ */ }
  let timer = null;

  function save() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
      fs.renameSync(tmp, file); // เขียนแบบไม่ทำไฟล์เสียถ้าเครื่องดับกลางทาง
    }, 300);
  }

  return {
    task(id) { return data.tasks[id] || (data.tasks[id] = {}); },
    peek(id) { return data.tasks[id]; },
    update(id, patch) { Object.assign(this.task(id), patch); save(); return data.tasks[id]; },
    // ลบสถานะของงานระบบที่หายไปแล้ว (แก้ไขเสร็จ) แต่เก็บงานอีเมลไว้จนกว่าจะหมดอายุ
    prune(liveIds) {
      const live = new Set(liveIds);
      for (const id of Object.keys(data.tasks)) if (!id.startsWith('mail:') && !id.startsWith('order:') && !live.has(id)) delete data.tasks[id];
      const cutoff = Date.now() - 30 * 86400000;
      for (const [id, m] of Object.entries(data.inbox)) {
        const st = data.tasks[`mail:${id}`];
        if (st && st.done && st.doneAt < cutoff) { delete data.inbox[id]; delete data.tasks[`mail:${id}`]; }
      }
      save();
    },
    addMail(msg) {
      if (data.inbox[msg.id]) return false;
      data.inbox[msg.id] = { ...msg, receivedAt: Date.now() };
      // จำกัดจำนวน เก็บล่าสุด 300 ฉบับ
      const ids = Object.keys(data.inbox);
      if (ids.length > 300) ids.sort((a, b) => data.inbox[a].receivedAt - data.inbox[b].receivedAt).slice(0, ids.length - 300).forEach((k) => delete data.inbox[k]);
      save();
      return true;
    },
    mails() { return Object.values(data.inbox); },
    orders() { return Object.values(data.orders || {}); },
    order(id) { return (data.orders || {})[id]; },
    saveOrder(o) { (data.orders = data.orders || {})[o.id] = o; save(); return o; },
    deleteOrder(id) { if (data.orders) delete data.orders[id]; save(); },
    // อุปกรณ์เครือข่าย (แก้ในที่แล้วเรียก touch เพื่อบันทึก)
    devices() { return data.devices || (data.devices = {}); },
    touch() { save(); },
    meta(key, value) { if (value === undefined) return data.meta[key]; data.meta[key] = value; save(); return value; },
  };
}

module.exports = { createStore };
