// ตัวช่วยเรียก HTTP แบบไม่ต้องติดตั้งไลบรารีเพิ่ม (รองรับใบรับรอง self-signed ของ NAS)
const http = require('http');
const https = require('https');

function request(url, { method = 'GET', headers = {}, body = null, timeout = 15000, insecure = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const started = Date.now();
    const req = lib.request(u, {
      method,
      headers: { 'User-Agent': 'ops-dashboard/1.0', ...headers },
      rejectUnauthorized: !insecure,
      timeout,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* ไม่ใช่ JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json, ms: Date.now() - started });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`หมดเวลา (${timeout / 1000} วินาที)`)));
    req.on('error', reject);
    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

module.exports = { request };
