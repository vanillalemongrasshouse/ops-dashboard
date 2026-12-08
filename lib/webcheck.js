// เช็กเว็บว่าเปิดได้ไหม ความเร็ว วันหมดอายุ SSL และ health endpoint ของเว็บแอป
const tls = require('tls');
const { request } = require('./http');

function sslDaysLeft(hostname) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host: hostname, port: 443, servername: hostname, timeout: 10000 }, () => {
      const cert = sock.getPeerCertificate();
      sock.end();
      if (!cert || !cert.valid_to) return resolve(null);
      resolve(Math.floor((new Date(cert.valid_to) - Date.now()) / 86400000));
    });
    sock.on('error', () => resolve(null));
    sock.on('timeout', () => { sock.destroy(); resolve(null); });
  });
}

async function check(site) {
  const out = { id: site.id, name: site.name, url: site.url, up: false };
  try {
    const res = await request(site.url, { timeout: 15000 });
    out.httpStatus = res.status;
    out.ms = res.ms;
    out.up = res.status >= 200 && res.status < 400;
  } catch (e) {
    out.error = e.message;
  }
  if (site.url.startsWith('https://')) out.sslDays = await sslDaysLeft(new URL(site.url).hostname);

  // health endpoint ที่เขียนเพิ่มในเว็บแอปเอง (ไม่บังคับ) เช่น /api/health
  if (site.healthUrl) {
    try {
      const h = await request(site.healthUrl, { timeout: 10000, headers: site.healthKey ? { 'X-Health-Key': site.healthKey } : {} });
      if (h.json) {
        out.health = {
          status: h.json.status || (h.status === 200 ? 'ok' : 'error'),
          errors24h: h.json.errors_24h ?? null,
          lastError: h.json.last_error ?? null,
          version: h.json.version ?? null,
          db: h.json.db ?? null,
        };
      } else {
        out.health = { status: h.status === 200 ? 'ok' : 'error' };
      }
    } catch (e) {
      out.health = { status: 'error', lastError: e.message };
    }
  }
  return out;
}

module.exports = { check, sslDaysLeft };
