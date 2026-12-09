// คุยกับปลั๊กอิน "Ops Dashboard Connector" ที่ติดตั้งในเว็บ WordPress
const web = require('./webcheck');
const { request } = require('./http');

// เว็บที่ไม่ได้เปิด permalink สวยๆ ใช้ /wp-json ไม่ได้ จึงลอง ?rest_route= เป็นทางสำรอง
const plain = new Set();
function endpoint(site, path) {
  const base = site.url.replace(/\/$/, '');
  return plain.has(site.id) ? `${base}/?rest_route=/opsdash/v1/${path}` : `${base}/wp-json/opsdash/v1/${path}`;
}
async function call(site, path, opts) {
  let res = await request(endpoint(site, path), opts);
  if (!res.json && !plain.has(site.id)) {
    plain.add(site.id);
    const alt = await request(endpoint(site, path), opts).catch(() => null);
    if (alt && alt.json) return alt;
    plain.delete(site.id);
  }
  return res;
}

async function check(site) {
  const out = { ...(await web.check(site)), kind: 'wordpress', adminUrl: `${site.url.replace(/\/$/, '')}/wp-admin/update-core.php` };
  try {
    const res = await call(site, 'status', { headers: { 'X-Opsdash-Key': site.key }, timeout: 20000 });
    const code = res.json && res.json.code;
    if (code === 'opsdash_no_key') throw new Error('ยังไม่ได้ใส่คีย์: wp-admin → Settings → Ops Dashboard');
    if (code === 'opsdash_forbidden') throw new Error('คีย์ไม่ตรงกัน: คัดลอกคีย์จากแดชบอร์ดไปวางใหม่ใน wp-admin → Settings → Ops Dashboard');
    if (code === 'rest_no_route') throw new Error('ยังไม่ได้เปิดใช้ปลั๊กอิน Ops Dashboard Connector ใน wp-admin → Plugins');
    if (res.status === 401 || res.status === 403) throw new Error(`เว็บปฏิเสธการเชื่อมต่อ (HTTP ${res.status}) อาจถูกปลั๊กอินความปลอดภัยบล็อก REST API`);
    if (!res.json) throw new Error(`ยังไม่ได้ติดตั้งปลั๊กอิน Ops Dashboard Connector (HTTP ${res.status})`);
    Object.assign(out, {
      core: res.json.core,
      plugins: res.json.plugins || [],
      themes: res.json.themes || [],
      php: res.json.php,
    });
  } catch (e) {
    out.wpError = e.message;
  }
  return out;
}

async function update(site, type, slug) {
  const res = await call(site, 'update', {
    method: 'POST',
    headers: { 'X-Opsdash-Key': site.key, 'Content-Type': 'application/json' },
    body: { type, slug },
    timeout: 180000,
  });
  if (!res.json || !res.json.ok) throw new Error((res.json && res.json.message) || `อัปเดตไม่สำเร็จ (HTTP ${res.status})`);
  return res.json;
}

module.exports = { check, update };
