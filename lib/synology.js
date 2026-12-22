// ดึงสถานะ Synology NAS ผ่าน DSM Web API (DSM 7.x)
const { request } = require('./http');

async function api(nas, sid, params) {
  const q = new URLSearchParams({ ...params, ...(sid ? { _sid: sid } : {}) });
  const res = await request(`${nas.url}/webapi/entry.cgi?${q}`, { insecure: nas.insecureTLS, timeout: 20000 });
  if (!res.json) throw new Error(`NAS ตอบกลับไม่ใช่ JSON (HTTP ${res.status})`);
  if (!res.json.success) {
    const code = res.json.error && res.json.error.code;
    const err = new Error(`DSM error ${code}`);
    err.code = code;
    throw err;
  }
  return res.json.data || {};
}

// ถ้า API ตัวไหนไม่รองรับ ให้คืนค่า null แทนที่จะทำให้ทั้งการ์ดพัง
async function soft(fn) {
  try { return await fn(); } catch (_) { return null; }
}

function updatePageUrl(nas) {
  const p = encodeURIComponent('fn=SYNO.SDS.AdminCenter.Update_Reset.Main');
  return `${nas.publicUrl || nas.url}/?launchApp=SYNO.SDS.AdminCenter.Application&launchParam=${p}`;
}

function cloudSyncUrl(nas) {
  return `${nas.publicUrl || nas.url}/?launchApp=SYNO.SDS.CloudSync.Application`;
}

function backupUrl(nas) {
  return `${nas.publicUrl || nas.url}/?launchApp=SYNO.SDS.Backup.Application`;
}

async function check(nas) {
  const out = {
    id: nas.id, name: nas.name, kind: 'nas', online: false,
    links: { dsm: nas.publicUrl || nas.url, update: updatePageUrl(nas), cloudSync: cloudSyncUrl(nas), backup: backupUrl(nas) },
  };
  let sid;
  try {
    const login = () => api(nas, null, {
      api: 'SYNO.API.Auth', version: '6', method: 'login',
      account: nas.username, passwd: nas.password, session: 'OpsDashboard', format: 'sid',
    });
    // เน็ตสะดุดชั่วครู่ (เช่น Tailscale สลับเส้นทาง) ลองใหม่อีกครั้งก่อนสรุปว่าหลุด
    let auth;
    try { auth = await login(); } catch (e) {
      if (typeof e.code === 'number') throw e; // DSM ตอบกลับแล้ว (เช่น รหัสผ่านผิด) ไม่ต้องลองซ้ำ
      await new Promise((r) => setTimeout(r, 5000));
      auth = await login();
    }
    sid = auth.sid;
    out.online = true;

    const [info, util, storage, upgrade, cloud, backup] = await Promise.all([
      soft(() => api(nas, sid, { api: 'SYNO.Core.System', version: '1', method: 'info' })),
      soft(() => api(nas, sid, { api: 'SYNO.Core.System.Utilization', version: '1', method: 'get' })),
      soft(() => api(nas, sid, { api: 'SYNO.Storage.CGI.Storage', version: '1', method: 'load_info' })),
      soft(() => api(nas, sid, { api: 'SYNO.Core.Upgrade.Server', version: '1', method: 'check' })),
      soft(() => api(nas, sid, { api: 'SYNO.CloudSync', version: '1', method: 'list' })),
      soft(() => api(nas, sid, { api: 'SYNO.Backup.Task', version: '1', method: 'list', additional: '["last_bkp_result","last_bkp_time","status"]' })),
    ]);
    if (backup) {
      out.backups = (backup.task_list || backup.tasks || []).map((b) => {
        const t = b.last_bkp_end_time || b.last_bkp_time || (b.additional && b.additional.last_bkp_time);
        return {
          name: b.name || `#${b.task_id}`,
          result: b.last_bkp_result || (b.additional && b.additional.last_bkp_result) || b.status || null,
          lastAt: t ? (typeof t === 'number' ? new Date(t * 1000).toISOString() : String(t)) : null,
        };
      });
    }

    if (info) {
      out.model = info.model;
      out.firmware = info.firmware_ver || info.version_string;
      out.temperature = Number(info.sys_temp ?? info.temperature) || null;
      out.uptimeSec = typeof info.up_time === 'string' ? parseUptime(info.up_time) : info.up_time;
    }
    if (util) {
      const c = util.cpu || {};
      out.cpu = (Number(c.user_load) || 0) + (Number(c.system_load) || 0) + (Number(c.other_load) || 0);
      out.ram = util.memory ? Number(util.memory.real_usage) : null;
    }
    if (storage) {
      out.volumes = (storage.volumes || []).map((v) => {
        const total = Number(v.size && v.size.total) || 0;
        const used = Number(v.size && v.size.used) || 0;
        return { name: (v.id || v.vol_path || '').replace('volume_', 'Volume '), status: v.status, total, used, pct: total ? Math.round((used / total) * 100) : null };
      });
      out.disks = (storage.disks || []).map((d) => ({
        name: d.longName || d.name, model: d.model, temp: d.temp,
        status: d.status, smart: d.smart_status, health: d.overview_status,
      }));
    }
    if (upgrade) {
      const u = upgrade.update || upgrade;
      out.update = { available: !!(u.available ?? u.update_available), version: u.version || u.title || null };
    }
    if (cloud) {
      out.cloudSync = (cloud.conn || cloud.connections || []).map((c) => ({
        name: c.connection_name || c.user_name || `#${c.id}`,
        provider: c.type || 'GoogleDrive',
        status: c.status || c.link_status,
        pending: c.pending_count ?? c.queue_count ?? null,
        error: c.error_desc || null,
      }));
    }
  } catch (e) {
    out.error = e.code === 400 || e.code === 401 ? 'ชื่อผู้ใช้หรือรหัสผ่าน NAS ไม่ถูกต้อง'
      : e.code === 403 ? 'บัญชีนี้เปิด 2FA อยู่ ให้ปิด 2FA ของบัญชีนี้ (DSM → ตัวเลือกส่วนบุคคล → ความปลอดภัย)'
      : e.code === 406 ? 'NAS บังคับให้บัญชีนี้ใช้ 2FA: Control Panel → Security → Account → แก้ส่วนบังคับ 2FA ให้ยกเว้นบัญชีนี้'
      : e.code === 407 ? 'IP ของ VPS ถูก NAS บล็อก: Control Panel → Security → Protection → Allow/Block List'
      : e.code === 401 ? 'บัญชีนี้ถูกปิดใช้งาน'
      : e.code === 402 ? 'บัญชีนี้ไม่มีสิทธิ์ ต้องอยู่กลุ่ม administrators'
      : e.code === 409 || e.code === 410 ? 'รหัสผ่านบัญชีนี้หมดอายุหรือ NAS บังคับให้เปลี่ยน ล็อกอิน DSM ด้วยบัญชีนี้หนึ่งครั้งเพื่อเปลี่ยนรหัส'
      : /EPROTO|wrong version/i.test(e.message) ? 'พอร์ตนี้ไม่ใช่ HTTPS ของ DSM (ปกติคือ 5001)'
      : /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|หมดเวลา|ETIMEDOUT/i.test(e.message) ? 'เชื่อมไม่ได้ เช็กว่า Tailscale บน NAS ออนไลน์ และ IP/พอร์ตถูกต้อง'
      : e.message;
  } finally {
    if (sid) soft(() => api(nas, sid, { api: 'SYNO.API.Auth', version: '6', method: 'logout', session: 'OpsDashboard' }));
  }
  return out;
}

function parseUptime(s) {
  const [h = 0, m = 0, sec = 0] = String(s).split(':').map(Number);
  return h * 3600 + m * 60 + sec;
}

module.exports = { check };
