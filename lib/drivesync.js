// ซิงก์โฟลเดอร์ Google Drive (รวมโฟลเดอร์ที่ "แชร์กับฉัน") ลงโฟลเดอร์ใน NAS ด้วย rclone
// เส้นทาง: Google Drive → VPS (rclone) → NAS ผ่าน SFTP บน Tailscale
// ไม่ลบไฟล์ใน NAS แม้ต้นทางลบ (ใช้ rclone copy) จึงเป็นสำรองข้อมูลไปในตัว
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

function createDriveSync(config, dataDir, saveConfig) {
  const binDir = path.join(dataDir, 'bin');
  const rclone = path.join(binDir, 'rclone');
  const conf = path.join(dataDir, 'rclone.conf');
  const statusFile = path.join(dataDir, 'drivesync.json');
  let status = {};
  try { status = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch (_) { /* ใหม่ */ }
  const saveStatus = () => fs.writeFileSync(statusFile, JSON.stringify(status, null, 1));
  let running = null;

  function run(cmd, args, { input, timeout = 0 } = {}) {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      p.stdout.on('data', (d) => { out += d; if (out.length > 2e6) out = out.slice(-1e6); });
      p.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
      let timer = timeout ? setTimeout(() => p.kill('SIGTERM'), timeout) : null;
      p.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, out, err }); });
      p.on('error', (e) => resolve({ code: -1, out, err: e.message }));
      if (input) p.stdin.write(input);
      p.stdin.end();
    });
  }

  function download(url, dest) {
    return new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'ops-dashboard' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return download(res.headers.location, dest).then(resolve, reject); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error(`ดาวน์โหลด rclone ไม่ได้ (HTTP ${res.statusCode})`)); }
        const f = fs.createWriteStream(dest);
        res.pipe(f);
        f.on('finish', () => f.close(resolve));
        f.on('error', reject);
      }).on('error', reject);
    });
  }

  // ติดตั้ง rclone ไว้ในโฟลเดอร์ data/bin เอง (ไม่ต้องใช้ root)
  async function ensureRclone() {
    if (fs.existsSync(rclone)) return;
    fs.mkdirSync(binDir, { recursive: true });
    const zip = path.join(binDir, 'rclone.zip');
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    await download(`https://downloads.rclone.org/rclone-current-linux-${arch}.zip`, zip);
    const tmp = path.join(binDir, 'x');
    const r = await run('python3', ['-c', 'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, tmp]);
    if (r.code !== 0) throw new Error(`แตกไฟล์ rclone ไม่ได้: ${r.err.trim()}`);
    const sub = fs.readdirSync(tmp).find((d) => d.startsWith('rclone-'));
    fs.renameSync(path.join(tmp, sub, 'rclone'), rclone);
    fs.chmodSync(rclone, 0o755);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.unlinkSync(zip);
  }

  const nasById = (id) => (config.nas || []).find((n) => n.id === id);
  const remoteName = (nas) => `nas_${nas.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;

  // เขียน rclone.conf ใหม่เมื่อค่าที่ตั้งเปลี่ยน (เก็บ token ที่ rclone ต่ออายุให้ไว้ ถ้าเป็น token ชุดเดิม)
  async function writeConf() {
    const g = config.google || {};
    if (!g.token) throw new Error('ยังไม่ได้เชื่อมบัญชี Google');
    const nasList = [...new Set((config.driveSync || []).map((j) => j.nasId))].map(nasById).filter(Boolean);
    const sig = crypto.createHash('sha256').update(JSON.stringify([g.token, g.clientId, g.clientSecret, nasList.map((n) => [n.id, n.url, n.username, n.password, n.sftpPort])])).digest('hex');
    if (status.confSig === sig && fs.existsSync(conf)) return;
    let s = `[gdrive]\ntype = drive\nscope = drive\n${g.clientId ? `client_id = ${g.clientId}\nclient_secret = ${g.clientSecret || ''}\n` : ''}token = ${g.token}\n\n`;
    for (const n of nasList) {
      const host = new URL(n.url).hostname;
      const ob = await run(rclone, ['obscure', '-'], { input: n.password || '' });
      if (ob.code !== 0) throw new Error('เตรียมรหัสผ่าน NAS ไม่ได้');
      s += `[${remoteName(n)}]\ntype = sftp\nhost = ${host}\nport = ${n.sftpPort || 22}\nuser = ${n.username}\npass = ${ob.out.trim()}\nshell_type = unix\nmd5sum_command = none\nsha1sum_command = none\n\n`;
    }
    fs.writeFileSync(conf, s, { mode: 0o600 });
    status.confSig = sig;
    saveStatus();
  }

  const base = () => ['--config', conf, '--contimeout', '20s', '--timeout', '2m', '--low-level-retries', '3'];

  // แปลงข้อผิดพลาดของ rclone เป็นภาษาคน
  function explain(err) {
    const e = String(err);
    if (/invalid_grant|token.*expired|oauth2/i.test(e)) return 'สิทธิ์ Google หมดอายุหรือถูกยกเลิก ให้เชื่อมบัญชี Google ใหม่ในหน้าตั้งค่า';
    if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project|is disabled/i.test(e)) return 'ยังไม่ได้เปิด Google Drive API ในโปรเจกต์ Google Cloud (เปิดแล้วรอ 1-2 นาทีแล้วลองใหม่)';
    if (/RATE_LIMIT|rateLimitExceeded|userRateLimitExceeded|quota/i.test(e)) return 'Google จำกัดการใช้งานชั่วคราว รอสักครู่แล้วลองใหม่';
    if (/access_denied|insufficient|forbidden|403/i.test(e)) return 'Google ไม่อนุญาต (บัญชีที่เชื่อมไม่มีสิทธิ์ หรือแอปยังไม่ได้เพิ่มบัญชีนี้เป็นผู้ทดสอบ)';
    if (/File not found|notFound|404/i.test(e)) return 'หาโฟลเดอร์ใน Google Drive ไม่เจอ หรือบัญชีที่เชื่อมไม่มีสิทธิ์เข้าโฟลเดอร์นี้';
    if (/connection refused|connect: .*refused/i.test(e)) return 'NAS ยังไม่ได้เปิด SFTP (Control Panel → File Services → FTP → เปิด SFTP)';
    if (/i\/o timeout|no route|unreachable/i.test(e)) return 'เชื่อม NAS ไม่ได้ เช็กว่า Tailscale บน NAS ออนไลน์';
    if (/unable to authenticate|ssh: handshake failed/i.test(e)) return 'NAS ไม่รับชื่อผู้ใช้/รหัสผ่านทาง SFTP';
    if (/permission denied/i.test(e)) return 'บัญชี opsdash ไม่มีสิทธิ์เขียนโฟลเดอร์ปลายทางใน NAS (ตั้งใน Shared Folder → Permissions)';
    const msg = e.match(/"message":\s*"([^"]+)"/) || e.match(/Error \d+: ([^\n,]+)/);
    if (msg) return msg[1].slice(0, 300);
    const last = e.trim().split('\n').filter((l) => /ERROR|Failed|error/i.test(l)).pop();
    return (last || e.trim().split('\n').pop() || 'ไม่ทราบสาเหตุ').slice(0, 300);
  }

  // ทดสอบ: Google เห็นโฟลเดอร์ไหม และ NAS มีโฟลเดอร์แชร์อะไรบ้าง
  async function test(job) {
    await ensureRclone();
    await writeConf();
    const res = { drive: null, nas: null };
    if (job.folderId) {
      const r = await run(rclone, ['lsf', 'gdrive:', '--drive-root-folder-id', job.folderId, '--max-depth', '1', ...base()], { timeout: 60000 });
      res.drive = r.code === 0 ? { ok: true, items: r.out.split('\n').filter(Boolean).slice(0, 20) } : { ok: false, error: explain(r.err) };
    }
    const nas = nasById(job.nasId);
    if (nas) {
      const r = await run(rclone, ['lsf', `${remoteName(nas)}:/`, '--dirs-only', ...base()], { timeout: 60000 });
      res.nas = r.code === 0 ? { ok: true, folders: r.out.split('\n').filter(Boolean).map((d) => d.replace(/\/$/, '')) } : { ok: false, error: explain(r.err) };
    }
    return res;
  }

  async function runJob(job) {
    const nas = nasById(job.nasId);
    const st = status[job.id] = { ...(status[job.id] || {}), running: true, startedAt: new Date().toISOString() };
    saveStatus();
    try {
      if (!nas) throw new Error('ไม่พบ NAS ที่เลือก');
      await ensureRclone();
      await writeConf();
      const d0 = job.dest.replace(/^\/?volume\d+(?=\/|$)/i, '');
      const dest = `${remoteName(nas)}:${d0.startsWith('/') ? d0 : `/${d0}`}`;
      const r = await run(rclone, ['copy', 'gdrive:', dest, '--drive-root-folder-id', job.folderId, '--drive-export-formats', 'docx,xlsx,pptx,pdf',
        '--transfers', '4', '--checkers', '8', '--stats', '0', '-v', ...base()], { timeout: 6 * 3600000 });
      const copied = (r.err.match(/: Copied \((new|replaced existing)\)/g) || []).length;
      const names = [...r.err.matchAll(/INFO\s*:\s*(.+?): Copied \((?:new|replaced existing)\)/g)].map((m) => m[1]).reverse();
      const fin = new Date().toISOString();
      st.recent = [...names.map((n) => ({ name: n, at: fin })), ...(st.recent || [])].slice(0, 15);
      st.history = [{ at: fin, ok: r.code === 0, copied, sec: Math.round((Date.parse(fin) - Date.parse(st.startedAt)) / 1000) }, ...(st.history || [])].slice(0, 12);
      const errors = (r.err.match(/ERROR :/g) || []).length;
      Object.assign(st, { running: false, finishedAt: new Date().toISOString(), ok: r.code === 0, copied, errors, error: r.code === 0 ? null : explain(r.err) });
      if (r.code === 0) { st.lastOk = st.finishedAt; st.totalCopied = (st.totalCopied || 0) + copied; }
    } catch (e) {
      Object.assign(st, { running: false, finishedAt: new Date().toISOString(), ok: false, error: e.message });
      st.history = [{ at: st.finishedAt, ok: false, copied: 0, sec: 0 }, ...(st.history || [])].slice(0, 12);
    }
    saveStatus();
    return st;
  }

  // เรียกทุกนาที: รันงานที่ถึงรอบ ทีละงาน
  function tick() {
    if (running) return;
    const now = Date.now();
    const due = (config.driveSync || []).find((j) => {
      const st = status[j.id] || {};
      if (st.running) return false;
      const last = st.finishedAt ? Date.parse(st.finishedAt) : 0;
      return now - last >= (j.intervalMin || 60) * 60000;
    });
    if (!due) return;
    running = runJob(due).finally(() => { running = null; });
  }

  function runNow(id) {
    const job = (config.driveSync || []).find((j) => j.id === id);
    if (!job) throw new Error('ไม่พบงานซิงก์');
    if (running) throw new Error('กำลังซิงก์งานอื่นอยู่ รอสักครู่');
    running = runJob(job).finally(() => { running = null; });
    return { started: true };
  }

  // รับลิงก์หรือ ID โฟลเดอร์ Drive
  function folderIdFrom(s) {
    const m = String(s || '').match(/folders\/([A-Za-z0-9_-]{10,})/) || String(s || '').match(/^([A-Za-z0-9_-]{10,})$/);
    return m ? m[1] : null;
  }

  function setGoogle(tokenText, clientId, clientSecret) {
    const old = config.google || {};
    const cid = String(clientId || '').trim() || old.clientId || '';
    const csec = String(clientSecret || '').trim() || (cid && cid === old.clientId ? old.clientSecret : '');
    if (cid && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(cid)) throw new Error('Client ID ไม่ถูกต้อง (ต้องลงท้ายด้วย .apps.googleusercontent.com)');
    if (cid && !/^[\w-]{10,}$/.test(csec)) throw new Error('ใส่ Client secret ด้วย (ต้องใช้คู่กับ Client ID)');
    const t = String(tokenText || '').trim();
    const json = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
    let obj;
    try { obj = JSON.parse(json); } catch (_) { throw new Error('ข้อความที่วางไม่ใช่ token ของ rclone (ต้องเป็นข้อความที่ขึ้นต้นด้วย { และมี access_token)'); }
    if (!obj.access_token || !obj.refresh_token) throw new Error('token ไม่ครบ (ต้องมี access_token และ refresh_token)');
    config.google = { token: JSON.stringify(obj), clientId: cid || undefined, clientSecret: csec || undefined, connectedAt: new Date().toISOString() };
    status.confSig = null;
    saveConfig();
  }

  function setJobs(list) {
    if (!Array.isArray(list) || list.length > 20) throw new Error('ข้อมูลไม่ถูกต้อง');
    const old = Object.fromEntries((config.driveSync || []).map((j) => [j.id, j]));
    config.driveSync = list.map((j, i) => {
      const folderId = folderIdFrom(j.folder);
      if (!folderId) throw new Error(`งานที่ ${i + 1}: วางลิงก์โฟลเดอร์ Google Drive ให้ถูกต้อง`);
      if (!nasById(j.nasId)) throw new Error(`งานที่ ${i + 1}: เลือก NAS ปลายทาง`);
      const dest = String(j.dest || '').trim().replace(/\\/g, '/').replace(/^\/?volume\d+(?=\/|$)/i, '');
      if (!dest || dest === '/') throw new Error(`งานที่ ${i + 1}: ใส่โฟลเดอร์ปลายทางใน NAS เช่น /Drive/CLP`);
      const id = old[j.id] ? j.id : `ds${Date.now().toString(36)}${i}`;
      return { id, name: String(j.name || '').trim().slice(0, 60) || `ซิงก์ Drive ${i + 1}`, folderId, nasId: j.nasId, dest: dest.startsWith('/') ? dest : `/${dest}`, intervalMin: Math.max(15, Math.min(1440, parseInt(j.intervalMin, 10) || 60)) };
    });
    status.confSig = null;
    saveConfig();
  }

  function view() {
    return {
      google: { connected: !!(config.google && config.google.token), ownClient: !!(config.google && config.google.clientId), connectedAt: config.google && config.google.connectedAt },
      jobs: (config.driveSync || []).map((j) => {
        const st = status[j.id] || null;
        const nas = nasById(j.nasId);
        const nextAt = st && st.finishedAt ? new Date(Date.parse(st.finishedAt) + (j.intervalMin || 60) * 60000).toISOString() : null;
        return { ...j, nasName: nas ? nas.name : '', folderUrl: `https://drive.google.com/drive/folders/${j.folderId}`, status: st, nextAt };
      }),
    };
  }

  // งานสำหรับรายการ "งานที่ต้องทำ"
  function tasks() {
    const out = [];
    for (const j of config.driveSync || []) {
      const st = status[j.id];
      if (!st || st.running) continue;
      if (st.ok === false) out.push({ id: `drivesync:${j.id}:fail`, level: 'critical', system: 'Drive → NAS', title: `ซิงก์ "${j.name}" ล้มเหลว`, detail: st.error || '', action: { type: 'link', url: '#settings', label: 'ไปตั้งค่า' }, source: 'system' });
      else if (st.lastOk && Date.now() - Date.parse(st.lastOk) > Math.max(6, (j.intervalMin || 60) / 60 * 4) * 3600000) out.push({ id: `drivesync:${j.id}:stale`, level: 'warn', system: 'Drive → NAS', title: `ซิงก์ "${j.name}" ไม่สำเร็จมานาน`, detail: `สำเร็จล่าสุด ${st.lastOk}`, action: null, source: 'system' });
    }
    return out;
  }

  return { tick, runNow, test, setGoogle, setJobs, view, tasks, folderIdFrom };
}

module.exports = { createDriveSync };
