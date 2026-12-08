// คุยกับปลั๊กอิน "Ops Dashboard Connector" ที่ติดตั้งในเว็บ WordPress
const web = require('./webcheck');
const { request } = require('./http');

function endpoint(site, path) {
  return `${site.url.replace(/\/$/, '')}/wp-json/opsdash/v1/${path}`;
}

async function check(site) {
  const out = { ...(await web.check(site)), kind: 'wordpress', adminUrl: `${site.url.replace(/\/$/, '')}/wp-admin/update-core.php` };
  try {
    const res = await request(endpoint(site, 'status'), { headers: { 'X-Opsdash-Key': site.key }, timeout: 20000 });
    if (res.status === 401 || res.status === 403) throw new Error('คีย์ของปลั๊กอินไม่ตรงกัน');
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
  const res = await request(endpoint(site, 'update'), {
    method: 'POST',
    headers: { 'X-Opsdash-Key': site.key, 'Content-Type': 'application/json' },
    body: { type, slug },
    timeout: 180000,
  });
  if (!res.json || !res.json.ok) throw new Error((res.json && res.json.message) || `อัปเดตไม่สำเร็จ (HTTP ${res.status})`);
  return res.json;
}

module.exports = { check, update };
