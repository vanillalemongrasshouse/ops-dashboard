// อัปเดตแดชบอร์ดตัวเองจาก GitHub: ดาวน์โหลดโค้ดล่าสุด แตกไฟล์ทับ (ไม่แตะ config.json และ data/)
// แล้วปิดโปรแกรม ให้ systemd เปิดใหม่ด้วยโค้ดใหม่
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');
const { request } = require('./http');

function createUpdater(root, dataDir, repo) {
  const vfile = path.join(dataDir, 'version.json');
  const current = () => { try { return JSON.parse(fs.readFileSync(vfile, 'utf8')); } catch (_) { return null; } };

  async function latest() {
    const r = await request(`https://api.github.com/repos/${repo}/commits/main`, { headers: { Accept: 'application/vnd.github+json' }, timeout: 15000 });
    if (!r.json || !r.json.sha) throw new Error(`เช็กเวอร์ชันจาก GitHub ไม่ได้ (HTTP ${r.status})`);
    return { sha: r.json.sha, date: r.json.commit && r.json.commit.committer && r.json.commit.committer.date, message: ((r.json.commit && r.json.commit.message) || '').split('\n')[0] };
  }

  async function status() {
    const cur = current();
    let lat = null, error = null;
    try { lat = await latest(); } catch (e) { error = e.message; }
    return { current: cur, latest: lat, upToDate: !!(cur && lat && cur.sha === lat.sha), error };
  }

  function download(url, dest) {
    return new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'ops-dashboard' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return download(res.headers.location, dest).then(resolve, reject); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error(`ดาวน์โหลดไม่ได้ (HTTP ${res.statusCode})`)); }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close(resolve));
        out.on('error', reject);
      }).on('error', reject);
    });
  }

  function run(cmd, args) {
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} ล้มเหลว (${code})`))));
      p.on('error', reject);
    });
  }

  let busy = false;
  async function update() {
    if (busy) throw new Error('กำลังอัปเดตอยู่');
    busy = true;
    try {
      // ถ้าเช็กเวอร์ชันไม่ได้ (เช่น GitHub API จำกัดจำนวนครั้ง) ก็ยังอัปเดตจาก main ได้
      const lat = await latest().catch(() => ({ sha: 'main', date: new Date().toISOString(), message: '' }));
      const tgz = path.join(dataDir, 'update.tgz');
      await download(`https://codeload.github.com/${repo}/tar.gz/${lat.sha === 'main' ? 'refs/heads/main' : lat.sha}`, tgz);
      // ตรวจไฟล์ก่อนแตก: ต้องมี server.js อยู่ข้างใน
      await run('tar', ['-tzf', tgz, '--wildcards', '*/server.js']);
      await run('tar', ['-xzf', tgz, '-C', root, '--strip-components=1', '--wildcards', '--exclude=*/config.json', '--exclude=*/data', '--exclude=*/data/*']);
      fs.unlinkSync(tgz);
      fs.writeFileSync(vfile, JSON.stringify({ sha: lat.sha, date: lat.date, message: lat.message, updatedAt: new Date().toISOString() }));
      // ให้คำตอบกลับไปก่อน แล้วค่อยปิด systemd จะเปิดใหม่ให้เอง (Restart=always)
      setTimeout(() => process.exit(0), 800);
      return { ok: true, version: lat };
    } finally {
      busy = false;
    }
  }

  return { status, update };
}

module.exports = { createUpdater };
