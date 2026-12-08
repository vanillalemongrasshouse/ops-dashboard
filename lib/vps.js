// สถานะของ VPS ที่แดชบอร์ดรันอยู่ (Hostinger)
const os = require('os');
const fs = require('fs');

async function check() {
  const total = os.totalmem();
  const free = os.freemem();
  let disk = null;
  try {
    const s = await fs.promises.statfs('/');
    const size = s.blocks * s.bsize;
    const avail = s.bavail * s.bsize;
    disk = { total: size, used: size - avail, pct: Math.round(((size - avail) / size) * 100) };
  } catch (_) { /* Node รุ่นเก่า */ }
  return {
    hostname: os.hostname(),
    cpus: os.cpus().length,
    load: os.loadavg().map((n) => Math.round(n * 100) / 100),
    cpuPct: Math.min(100, Math.round((os.loadavg()[0] / os.cpus().length) * 100)),
    ram: { total, used: total - free, pct: Math.round(((total - free) / total) * 100) },
    disk,
    uptimeSec: os.uptime(),
  };
}

module.exports = { check };
