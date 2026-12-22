// ซิงก์โฟลเดอร์ Google Drive (รวมโฟลเดอร์ที่ "แชร์กับฉัน") ลงโฟลเดอร์ใน NAS ด้วย rclone
// เส้นทาง: Google Drive → VPS (rclone) → NAS ผ่าน SFTP บน Tailscale
// ไม่ลบไฟล์ใน NAS แม้ต้นทางลบ (ใช้ rclone copy) จึงเป็นสำรองข้อมูลไปในตัว
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { request } = require('./http');

function createDriveSync(config, dataDir, saveConfig) {
  const binDir = path.join(dataDir, 'bin');
  const rclone = path.join(binDir, 'rclone');
  const conf = path.join(dataDir, 'rclone.conf');
  const statusFile = path.join(dataDir, 'drivesync.json');
  let status = {};
  try { status = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch (_) { /* ใหม่ */ }
  // ถ้าโปรแกรมถูกปิดกลางคัน สถานะ "กำลังซิงก์" จะค้างและงานจะไม่รันอีกเลย ต้องล้างตอนเปิด
  for (const st of Object.values(status)) {
    if (!st || typeof st !== 'object') continue;
    if (st.running) Object.assign(st, { running: false, ok: false, error: 'โปรแกรมถูกปิดระหว่างซิงก์ จะลองใหม่ให้เอง', finishedAt: null });
    if (st.order && st.order.running) Object.assign(st.order, { running: false, ok: false, error: 'โปรแกรมถูกปิดระหว่างคัดลอก กดสร้างใหม่ด้วยชื่อเดิม จะทำต่อจากเดิม' });
  }
  // รอบที่ล้มเหลวลองใหม่ใน 30 นาที ไม่ต้องรอครบรอบ (เช่น วันละครั้ง)
  const waitMin = (j, st) => (st && st.ok === false ? Math.min(30, j.intervalMin || 60) : j.intervalMin || 60);
  const saveStatus = () => fs.writeFileSync(statusFile, JSON.stringify(status, null, 1));
  let running = null;

  // rclone (Go) อ่านใบรับรอง CA จากระบบ แต่ image แบบ slim บน NAS ไม่มีไฟล์นี้ → "tls: failed to verify certificate"
  // ถ้าไม่มี ให้เขียนชุดใบรับรองที่ Node มีอยู่แล้วลงไฟล์ แล้วชี้ rclone ไปที่ไฟล์นั้น
  const caFile = path.join(dataDir, 'ca-certificates.pem');
  const SYSTEM_CA = ['/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/cert.pem'];
  function rcloneEnv() {
    if (process.env.SSL_CERT_FILE || SYSTEM_CA.some((f) => fs.existsSync(f))) return process.env;
    try {
      if (!fs.existsSync(caFile)) fs.writeFileSync(caFile, require('tls').rootCertificates.join('\n') + '\n');
      return { ...process.env, SSL_CERT_FILE: caFile };
    } catch (_) { return process.env; }
  }

  function run(cmd, args, { input, timeout = 0 } = {}) {
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: cmd === rclone ? rcloneEnv() : process.env });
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
    // แตกเฉพาะไฟล์ rclone ออกจาก zip ด้วย Node เอง (เครื่องที่ไม่มี python3 หรือ unzip ก็ใช้ได้ เช่นคอนเทนเนอร์บน NAS)
    const buf = fs.readFileSync(zip);
    let eocd = buf.length - 22;
    while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error('แตกไฟล์ rclone ไม่ได้ (zip เสีย)');
    let p = buf.readUInt32LE(eocd + 16), found = null;
    for (let i = 0, n = buf.readUInt16LE(eocd + 10); i < n; i++) {
      const name = buf.toString('utf8', p + 46, p + 46 + buf.readUInt16LE(p + 28));
      if (/\/rclone$/.test(name)) found = { method: buf.readUInt16LE(p + 10), size: buf.readUInt32LE(p + 20), local: buf.readUInt32LE(p + 42) };
      p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    }
    if (!found) throw new Error('แตกไฟล์ rclone ไม่ได้ (ไม่พบไฟล์ rclone ใน zip)');
    const start = found.local + 30 + buf.readUInt16LE(found.local + 26) + buf.readUInt16LE(found.local + 28);
    const raw = buf.subarray(start, start + found.size);
    const bin = found.method === 0 ? raw : require('zlib').inflateRawSync(raw);
    fs.writeFileSync(rclone, bin, { mode: 0o755 });
    fs.unlinkSync(zip);
  }

  const nasById = (id) => (config.nas || []).find((n) => n.id === id);
  const remoteName = (nas) => `nas_${nas.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  // Client ID ของแอป Google (ไม่ใช่ความลับ) ส่วน secret ต้องใส่ในหน้าตั้งค่า
  const DEFAULT_CLIENT_ID = '910549826184-81ephurrgdstecmt8h4k39ol36dtvlkb.apps.googleusercontent.com';
  const gc = () => { const g = config.google || {}; return { id: g.clientId || (g.clientSecret ? DEFAULT_CLIENT_ID : ''), secret: g.clientSecret || '' }; };
  // บัญชี Google หลายบัญชี (แต่ละงานเลือกได้ว่าจะใช้บัญชีไหน)
  function accounts() {
    const g = config.google || (config.google = {});
    if (!Array.isArray(g.accounts)) g.accounts = g.token ? [{ id: 'a1', email: g.email || 'บัญชีแรก', token: g.token, connectedAt: g.connectedAt }] : [];
    return g.accounts;
  }
  const lsDrive = (acc, folderId) => run(rclone, ['lsf', `gdrive_${acc.id}:`, '--drive-root-folder-id', folderId, '--max-depth', '1', ...base()], { timeout: 60000 });
  // งานที่ตั้งเป็น "อัตโนมัติ": ลองทุกบัญชี ใช้บัญชีแรกที่เห็นไฟล์ในโฟลเดอร์
  async function resolveAccount(job, force) {
    const list = accounts();
    if (!list.length) throw new Error('ยังไม่ได้เชื่อมบัญชี Google');
    const fixed = list.find((a) => a.id === job.account);
    if (fixed) return { acc: fixed };
    const st = job.id ? (status[job.id] = status[job.id] || {}) : {};
    const cached = !force && list.find((a) => a.id === st.autoAccount);
    if (cached) return { acc: cached };
    const authBad = [], otherErr = [];
    for (const a of list) {
      const r = await lsDrive(a, job.folderId);
      if (r.code === 0 && r.out.trim()) { st.autoAccount = a.id; markAccount(a.id, null); return { acc: a, out: r.out }; }
      if (r.code === 0) continue;
      if (isAuthErr(r.err)) { authBad.push(a); markAccount(a.id, r.err); }
      else if (!isNoAccessErr(r.err)) otherErr.push(r.err);
    }
    // ข้อความต้องบอกสาเหตุจริง: สิทธิ์ Google หมดอายุ ≠ ยังไม่ได้รับแชร์
    if (authBad.length) throw new Error(authMsg(authBad, list.length > authBad.length));
    if (otherErr.length) throw new Error(explain(otherErr[0]));
    const e = new Error(list.length > 1 ? `ไม่มีบัญชีไหนที่เชื่อมไว้ (${list.map((a) => a.email).join(', ')}) เห็นไฟล์ในโฟลเดอร์นี้ เพิ่มบัญชีที่ได้รับแชร์โฟลเดอร์ หรือขอให้เจ้าของแชร์ให้` : `บัญชี ${list[0].email} มองไม่เห็นไฟล์ในโฟลเดอร์นี้ (ยังไม่ได้รับแชร์) กด "+ เพิ่มบัญชี Google" แล้วเลือกบัญชีที่เห็นโฟลเดอร์`);
    e.noAccess = true;
    throw e;
  }

  // สิทธิ์ Google ของบัญชีหมดอายุ/ถูกยกเลิก (ต้องกด "เชื่อมใหม่")
  const isAuthErr = (err) => /invalid_grant|invalid_client|unauthorized_client|expired or revoked|couldn't fetch token|failed to refresh|oauth2: /i.test(String(err || ''));
  const isNoAccessErr = (err) => /File not found|notFound|Error 404|directory not found|not found/i.test(String(err || ''));
  function authMsg(accs, othersOk) {
    const who = accs.map((a) => a.email).join(', ');
    return `สิทธิ์ Google ของบัญชี ${who} หมดอายุ (ไม่ใช่เรื่องการแชร์) ไปที่ตั้งค่า หัวข้อ 7 แล้วกด "เชื่อมใหม่" ข้างชื่อบัญชี${othersOk ? ' (บัญชีอื่นที่เชื่อมไว้ก็มองไม่เห็นโฟลเดอร์นี้)' : ''}`;
  }
  // จำว่าบัญชีไหนต้องเชื่อมใหม่ เพื่อแสดงปุ่มในหน้าตั้งค่า
  function markAccount(id, err) {
    const m = status.accountErr = status.accountErr || {};
    if (err) m[id] = { at: new Date().toISOString(), msg: explain(err) };
    else delete m[id];
    saveStatus();
  }

  // เขียน rclone.conf ใหม่เมื่อค่าที่ตั้งเปลี่ยน (เก็บ token ที่ rclone ต่ออายุให้ไว้ ถ้าเป็น token ชุดเดิม)
  async function writeConf() {
    const g = config.google || {};
    const accs = accounts();
    if (!accs.length) throw new Error('ยังไม่ได้เชื่อมบัญชี Google');
    const nasList = (config.nas || []).filter((n) => n && n.id && n.url);
    const sig = crypto.createHash('sha256').update(JSON.stringify([accs.map((a) => [a.id, a.token]), g.clientId, g.clientSecret, nasList.map((n) => [n.id, n.url, n.username, n.password, n.sftpPort])])).digest('hex');
    if (status.confSig === sig && fs.existsSync(conf)) return;
    let s = accs.map((a) => `[gdrive_${a.id}]\ntype = drive\nscope = drive\n${gc().id ? `client_id = ${gc().id}\nclient_secret = ${gc().secret}\n` : ''}token = ${a.token}\n\n`).join('');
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
    const e = String(err).replace(/"https?:\/\/[^"]+"/g, '(Google)').replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d (NOTICE|ERROR) ?:? ?/gm, '');
    if (/invalid_client|unauthorized_client/i.test(e)) return 'Client secret ของแอป Google ใช้ไม่ได้แล้ว (อาจถูกลบใน Google Cloud) ใส่ secret ใหม่ในหน้าตั้งค่า หัวข้อ 7 → ตั้งค่าขั้นสูง';
    if (/invalid_grant|token.*expired|expired or revoked|oauth2/i.test(e)) return 'สิทธิ์ Google หมดอายุหรือถูกยกเลิก ไปที่ตั้งค่า หัวข้อ 7 แล้วกด "เชื่อมใหม่" ข้างชื่อบัญชี';
    if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project|is disabled/i.test(e)) return 'ยังไม่ได้เปิด Google Drive API ในโปรเจกต์ Google Cloud (เปิดแล้วรอ 1-2 นาทีแล้วลองใหม่)';
    if (/x509|tls: failed to verify|certificate signed by unknown authority/i.test(e)) return 'เครื่องที่รันแดชบอร์ดตรวจใบรับรองของ Google ไม่ได้ (ไม่มีไฟล์ใบรับรองในระบบ หรือเวลาของเครื่องผิด) กดอัปเดตแดชบอร์ดที่หัวข้อ 6 แล้วลองใหม่';
    if (/RATE_LIMIT|rateLimitExceeded|userRateLimitExceeded|quota/i.test(e)) return 'Google จำกัดการใช้งานชั่วคราว รอสักครู่แล้วลองใหม่';
    if (/File not found|notFound|Error 404/i.test(e)) return 'บัญชี Google ที่เลือกมองไม่เห็นโฟลเดอร์นี้ (ยังไม่ได้รับแชร์) ลองเลือกบัญชีอื่นในงานนี้ หรือขอให้เจ้าของแชร์ให้บัญชีนี้';
    if (/access_denied|insufficient|forbidden|403/i.test(e)) return 'Google ไม่อนุญาตให้บัญชีที่เลือกเข้าโฟลเดอร์นี้ ลองเลือกบัญชีอื่นในงานนี้ หรือขอให้เจ้าของแชร์ให้บัญชีนี้';
    if (/File not found|notFound|404/i.test(e)) return 'หาโฟลเดอร์ใน Google Drive ไม่เจอ หรือบัญชีที่เชื่อมไม่มีสิทธิ์เข้าโฟลเดอร์นี้';
    if (/connection refused|connect: .*refused/i.test(e)) return 'NAS ยังไม่ได้เปิด SFTP (Control Panel → File Services → FTP → เปิด SFTP)';
    if (/i\/o timeout|no route|unreachable/i.test(e)) return 'เชื่อม NAS ไม่ได้ เช็กว่า Tailscale บน NAS ออนไลน์';
    if (/unable to authenticate|ssh: handshake failed/i.test(e)) return 'NAS ไม่รับชื่อผู้ใช้/รหัสผ่านทาง SFTP';
    if (/permission denied/i.test(e)) return 'บัญชี opsdash ไม่มีสิทธิ์เขียนโฟลเดอร์ปลายทางใน NAS (ตั้งใน Shared Folder → Permissions)';
    const msg = e.match(/"message":\s*"([^"]+)"/) || e.match(/Error \d+: ([^\n,]+)/);
    if (msg) return msg[1].slice(0, 300);
    const last = e.trim().split('\n').filter((l) => /ERROR|Failed|error/i.test(l)).pop();
    const out = (last || e.trim().split('\n').pop() || 'ไม่ทราบสาเหตุ');
    return out.length > 300 ? '…' + out.slice(-300) : out;
  }

  // ทดสอบ: Google เห็นโฟลเดอร์ไหม และ NAS มีโฟลเดอร์แชร์อะไรบ้าง
  async function test(job) {
    await ensureRclone();
    await writeConf();
    const res = { drive: null, nas: null };
    if (job.folderId) {
      try {
        const { acc, out } = await resolveAccount(job, true);
        const r = out != null ? { code: 0, out } : await lsDrive(acc, job.folderId);
        res.drive = r.code === 0 ? { ok: true, account: acc.id, accountEmail: acc.email, items: r.out.split('\n').filter(Boolean).slice(0, 20) } : { ok: false, error: explain(r.err) };
      } catch (e) { res.drive = { ok: false, error: e.message }; }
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
      const { acc } = await resolveAccount(job);
      st.usedAccount = acc.email;
      const r = await run(rclone, ['copy', `gdrive_${acc.id}:`, dest, '--drive-root-folder-id', job.folderId, '--drive-export-formats', 'docx,xlsx,pptx,pdf',
        '--transfers', '4', '--checkers', '8', '--stats', '0', '-v', ...base()], { timeout: 6 * 3600000 });
      const copied = (r.err.match(/: Copied \((new|replaced existing)\)/g) || []).length;
      const names = [...r.err.matchAll(/INFO\s*:\s*(.+?): Copied \((?:new|replaced existing)\)/g)].map((m) => m[1]).reverse();
      const fin = new Date().toISOString();
      st.recent = [...names.map((n) => ({ name: n, at: fin })), ...(st.recent || [])].slice(0, 15);
      st.history = [{ at: fin, ok: r.code === 0, copied, sec: Math.round((Date.parse(fin) - Date.parse(st.startedAt)) / 1000) }, ...(st.history || [])].slice(0, 12);
      const errors = (r.err.match(/ERROR :/g) || []).length;
      Object.assign(st, { running: false, finishedAt: new Date().toISOString(), ok: r.code === 0, copied, errors, error: r.code === 0 ? null : explain(r.err) });
      if (r.code === 0) { st.lastOk = st.finishedAt; st.totalCopied = (st.totalCopied || 0) + copied; markAccount(acc.id, null); }
      else if (isAuthErr(r.err)) markAccount(acc.id, r.err);
      else if (!job.account) st.autoAccount = null;
    } catch (e) {
      Object.assign(st, { running: false, finishedAt: new Date().toISOString(), ok: false, error: e.message, copied: 0, errors: 0 });
      st.history = [{ at: st.finishedAt, ok: false, copied: 0, sec: 0 }, ...(st.history || [])].slice(0, 12);
    }
    saveStatus();
    return st;
  }

  // เรียกทุกนาที: รันงานที่ถึงรอบ ทีละงาน
  function tick() {
    labelAccounts().catch(() => {});
    if (running) return;
    const now = Date.now();
    const due = (config.driveSync || []).find((j) => {
      const st = status[j.id] || {};
      if (st.running) return false;
      const last = st.finishedAt ? Date.parse(st.finishedAt) : 0;
      return now - last >= waitMin(j, st) * 60000;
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

  // ---------- โฟลเดอร์ออเดอร์: ดึงไฟล์ล่าสุดของประเทศจาก Drive ลงโฟลเดอร์ใหม่ เช่น "UK-Order 7_2026" ----------
  // ดึงจาก Drive ตรงๆ ไม่ใช้ชุดที่ซิงก์ไว้ เพราะชุดนั้นยังมีไฟล์เก่าที่ลูกค้าลบไปแล้วค้างอยู่
  const orderJob = (id) => {
    const job = (config.driveSync || []).find((j) => j.id === id);
    if (!job) throw new Error('ไม่พบงานซิงก์');
    if (!job.orderDest) throw new Error('ยังไม่ได้ใส่ "โฟลเดอร์ออเดอร์" ของงานนี้ในหน้าตั้งค่า หัวข้อ 7');
    const nas = nasById(job.nasId);
    if (!nas) throw new Error('ไม่พบ NAS ที่เลือก');
    return { job, nas, root: `${remoteName(nas)}:${job.orderDest}` };
  };

  const lsNas = (p) => run(rclone, ['lsf', p, '--dirs-only', '--format', 'tp', '--separator', '|', ...base()], { timeout: 60000 });
  const parseDirs = (out) => out.split('\n').filter(Boolean).map((l) => { const i = l.indexOf('|'); return { year: +l.slice(0, 4), name: l.slice(i + 1).replace(/\/$/, '') }; });
  async function orderDirs(root, dir) {
    const r = await lsNas(root);
    if (r.code !== 0) throw new Error(isNoAccessErr(r.err) ? `ไม่พบโฟลเดอร์ ${dir} ใน NAS (ตัวพิมพ์เล็ก/ใหญ่ต้องตรงกัน)` : explain(r.err));
    return parseDirs(r.out);
  }
  const hasDir = (dirs, name) => dirs.some((d) => d.name.toLowerCase() === name.toLowerCase());

  // อ่านได้ทุกแบบที่เคยตั้ง: "UK-Order 4_ 2026", "CA-Order_6_2026", "AU-Order2-2026", "AU-Order 3 Update"
  function parseOrders(all, country) {
    const re = new RegExp(`^${country.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-_ ]*Order[-_ ]*(\\d{1,3})(?!\\d)(.*)$`, 'i');
    return all.map((d) => { const m = d.name.match(re); return m && { n: +m[1], year: +(m[2].match(/20\d\d/) || [d.year])[0], name: d.name }; }).filter(Boolean);
  }
  const parentOf = (p) => p.replace(/^\/?volume\d+(?=\/|$)/i, '').replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/';

  async function orderPlan(id) {
    const job = (config.driveSync || []).find((j) => j.id === id);
    if (!job) throw new Error('ไม่พบงานซิงก์');
    await ensureRclone();
    await writeConf();
    const now = new Date(), two = (n) => String(n).padStart(2, '0');
    const today = `${two(now.getDate())}-${two(now.getMonth() + 1)}-${now.getFullYear()}`;
    if (!job.orderDest) {
      // ครั้งแรก: ให้เลือกโฟลเดอร์ออเดอร์จากโฟลเดอร์ที่อยู่ข้างๆ โฟลเดอร์ซิงก์ (เดาชื่อให้ เช่น BRADY ARTWORK → Brady)
      const nas = nasById(job.nasId);
      if (!nas) throw new Error('ไม่พบ NAS ที่เลือก');
      const parent = parentOf(job.dest), own = job.dest.replace(/\/+$/, '').split('/').pop();
      const names = (await orderDirs(`${remoteName(nas)}:${parent}`, parent)).map((d) => d.name).filter((n) => n !== own && !/^[#@]/.test(n));
      const guess = names.find((n) => n.toLowerCase() === own.replace(/\s*artworks?$/i, '').toLowerCase());
      return { needDest: true, folders: names.map((n) => ({ name: n, path: `${parent === '/' ? '' : parent}/${n}` })), guess: guess || '' };
    }
    const { root } = orderJob(id);
    const { acc } = await resolveAccount(job);
    const src = await run(rclone, ['lsf', `gdrive_${acc.id}:`, '--dirs-only', '--drive-root-folder-id', job.folderId, ...base()], { timeout: 60000 });
    if (src.code !== 0) throw new Error(explain(src.err));
    const top = await orderDirs(root, job.orderDest);
    const all = [...top];
    for (const d of top.filter((x) => /^20\d\d$/.test(x.name))) all.push(...await orderDirs(`${root}/${d.name}`, d.name));
    const countries = src.out.split('\n').filter(Boolean).map((d) => d.replace(/\/$/, '')).sort();
    return { dest: job.orderDest, today, year: now.getFullYear(), taken: top.map((d) => d.name), countries: countries.map((c) => ({ name: c, orders: parseOrders(all, c) })) };
  }

  function setOrderDest(id, dir) {
    const job = (config.driveSync || []).find((j) => j.id === id);
    if (!job) throw new Error('ไม่พบงานซิงก์');
    const d = String(dir || '').trim().replace(/^\/*|\/+$/g, '');
    if (!d || /(^|\/)\.\.?(\/|$)/.test(d)) throw new Error('เลือกโฟลเดอร์ก่อน');
    job.orderDest = `/${d}`;
    saveConfig();
  }

  async function runOrder({ job, root }, country, name) {
    const st = status[job.id] = status[job.id] || {};
    const o = st.order = { running: true, country, name, startedAt: new Date().toISOString() };
    saveStatus();
    try {
      const { acc } = await resolveAccount(job);
      // คัดลอกลงชื่อชั่วคราวก่อน เปลี่ยนชื่อเมื่อครบ จะได้ไม่มีโฟลเดอร์ออเดอร์ที่ไฟล์ไม่ครบ (ถ้าล้ม กดใหม่จะทำต่อจากเดิม)
      const tmp = `${root}/${name} (copying)`;
      const r = await run(rclone, ['sync', `gdrive_${acc.id}:${country}`, `${tmp}/${country}`, '--drive-root-folder-id', job.folderId, '--drive-export-formats', 'docx,xlsx,pptx,pdf',
        '--transfers', '4', '--checkers', '8', '--stats', '0', '-v', ...base()], { timeout: 2 * 3600000 });
      if (r.code !== 0) throw new Error(explain(r.err));
      const ls = await run(rclone, ['lsf', '-R', '--files-only', tmp, ...base()], { timeout: 5 * 60000 });
      if (ls.code !== 0 && !isNoAccessErr(ls.err)) throw new Error(explain(ls.err));
      const files = ls.out.split('\n').filter(Boolean).length;
      if (!files) throw new Error(`โฟลเดอร์ ${country} ใน Drive ไม่มีไฟล์`);
      if (hasDir(await orderDirs(root, job.orderDest), name)) throw new Error(`มีโฟลเดอร์ "${name}" อยู่แล้ว`);
      const mv = await run(rclone, ['moveto', tmp, `${root}/${name}`, ...base()], { timeout: 10 * 60000 });
      if (mv.code !== 0) throw new Error(explain(mv.err));
      Object.assign(o, { ok: true, files, duplicates: (r.err.match(/Duplicate (object|directory) found/g) || []).length });
    } catch (e) { Object.assign(o, { ok: false, error: e.message }); }
    Object.assign(o, { running: false, finishedAt: new Date().toISOString() });
    if (o.ok) st.orders = [{ name, files: o.files, at: o.finishedAt }, ...(st.orders || [])].slice(0, 10);
    saveStatus();
  }

  async function createOrder(id, country, name) {
    const ctx = orderJob(id);
    country = String(country || ''); name = String(name || '').trim();
    if (!name || name.length > 100 || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.|\.$/.test(name)) throw new Error('ชื่อโฟลเดอร์ไม่ถูกต้อง (ห้ามใช้ \\ / : * ? " < > |)');
    if (running) throw new Error('กำลังซิงก์งานอื่นอยู่ รอสักครู่');
    // จองคิวก่อนตรวจ จะได้ไม่มีสองงานเริ่มพร้อมกัน
    let release;
    running = new Promise((res) => { release = res; });
    const done = () => { running = null; release(); };
    try {
      const plan = await orderPlan(id);
      if (!plan.countries.some((c) => c.name === country)) throw new Error('ไม่พบโฟลเดอร์ประเทศนี้ใน Drive');
      if (plan.taken.some((t) => t.toLowerCase() === name.toLowerCase())) throw new Error(`มีโฟลเดอร์ "${name}" อยู่แล้ว ใช้ชื่ออื่น`);
    } catch (e) { done(); throw e; }
    runOrder(ctx, country, name).finally(done);
    return { started: true };
  }

  // รับลิงก์หรือ ID โฟลเดอร์ Drive
  function folderIdFrom(s) {
    const m = String(s || '').match(/folders\/([A-Za-z0-9_-]{10,})/) || String(s || '').match(/^([A-Za-z0-9_-]{10,})$/);
    return m ? m[1] : null;
  }

  function setGoogle(tokenText, clientId, clientSecret, email) {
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
    const list = accounts();
    const em = String(email || '').trim().toLowerCase().slice(0, 120) || `บัญชี ${list.length + 1}`;
    const now = new Date().toISOString();
    const hit = list.find((a) => a.email.toLowerCase() === em);
    if (hit) { Object.assign(hit, { token: JSON.stringify(obj), connectedAt: now }); if (status.accountErr) delete status.accountErr[hit.id]; }
    else list.push({ id: `a${Date.now().toString(36)}`, email: em, token: JSON.stringify(obj), connectedAt: now });
    config.google = { clientId: cid || undefined, clientSecret: csec || undefined, accounts: list, connectedAt: now };
    // งานที่ล้มเหลวอยู่ ให้ลองหาบัญชีใหม่อัตโนมัติ
    (config.driveSync || []).forEach((j) => { const st = status[j.id]; if (st && st.ok === false) { j.account = ''; st.autoAccount = null; } });
    status.confSig = null;
    saveStatus();
    saveConfig();
  }

  // เชื่อมบัญชี Google จากมือถือ/คอม โดยไม่ต้องใช้ rclone บนเครื่อง:
  // เปิดลิงก์ Google → อนุญาต → เบราว์เซอร์ไปหน้า 127.0.0.1 (เปิดไม่ขึ้น ไม่เป็นไร) → คัดลอกที่อยู่หน้านั้นมาวาง
  const REDIRECT = 'http://127.0.0.1:53682/';
  const pending = new Map();
  const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
  // mail = ขอสิทธิ์อ่าน Gmail (อ่านอย่างเดียว) เพิ่มด้วย เพื่อให้แดชบอร์ดดึงอีเมลงานเอง
  function oauthStart(email, mail) {
    const g = config.google || {};
    if (!g.clientSecret) { const e = new Error('ต้องตั้งค่าครั้งแรกก่อน (ใส่ Client secret)'); e.needClient = true; throw e; }
    const state = crypto.randomBytes(12).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    pending.set(state, { verifier, email: String(email || '').trim().toLowerCase(), mail: !!mail, at: Date.now() });
    for (const [k, v] of pending) if (Date.now() - v.at > 30 * 60000) pending.delete(k);
    const q = new URLSearchParams({ client_id: gc().id, redirect_uri: REDIRECT, response_type: 'code', scope: `https://www.googleapis.com/auth/drive${mail ? ` ${GMAIL_SCOPE}` : ''}`, include_granted_scopes: 'true', access_type: 'offline', prompt: 'consent select_account', state, code_challenge: challenge, code_challenge_method: 'S256' });
    if (email) q.set('login_hint', String(email).trim());
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` };
  }
  async function oauthFinish(pasted, email) {
    const g = config.google || {};
    let u;
    try { u = new URL(String(pasted || '').trim()); } catch (_) { throw new Error('วางที่อยู่หน้าเว็บที่ขึ้นต้นด้วย http://127.0.0.1:53682/?state=… ให้ครบ'); }
    if (u.searchParams.get('error')) throw new Error(`Google ไม่อนุญาต: ${u.searchParams.get('error')}`);
    const code = u.searchParams.get('code'), state = u.searchParams.get('state');
    const p = pending.get(state);
    if (!code || !p) throw new Error('ลิงก์นี้ใช้ไม่ได้หรือหมดอายุ กด "เปิดหน้า Google" ใหม่อีกครั้ง');
    pending.delete(state);
    const body = new URLSearchParams({ code, client_id: gc().id, client_secret: gc().secret, redirect_uri: REDIRECT, grant_type: 'authorization_code', code_verifier: p.verifier }).toString();
    const r = await request('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, timeout: 20000 });
    if (r.status !== 200 || !r.json || !r.json.refresh_token) throw new Error(`แลก token ไม่สำเร็จ: ${(r.json && (r.json.error_description || r.json.error)) || r.status}`);
    let em = null;
    try { const who = await request('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: `Bearer ${r.json.access_token}` } }); em = who.json && who.json.user && who.json.user.emailAddress; } catch (_) { /* ไม่เป็นไร */ }
    em = em || email || p.email;
    const tok = { access_token: r.json.access_token, token_type: 'Bearer', refresh_token: r.json.refresh_token, expiry: new Date(Date.now() + (r.json.expires_in || 3600) * 1000).toISOString() };
    setGoogle(JSON.stringify(tok), gc().id, gc().secret, em);
    // จำว่าบัญชีนี้อนุญาตให้อ่าน Gmail หรือไม่ (ดูจากสิทธิ์ที่ Google ให้จริง ไม่ใช่สิ่งที่ขอ)
    const acc = accounts().find((a) => a.email.toLowerCase() === String(em).toLowerCase());
    const canMail = String(r.json.scope || '').split(/\s+/).includes(GMAIL_SCOPE);
    if (acc) { acc.mail = canMail && (p.mail || !!acc.mail); delete acc.mailOff; tokenCache.delete(acc.id); saveConfig(); }
    if (p.mail && !canMail) throw new Error('Google ไม่ได้ให้สิทธิ์อ่าน Gmail (ตอนอนุญาต ต้องติ๊กช่องอ่านอีเมลด้วย) กดเชื่อมใหม่อีกครั้ง');
    return { email: em, mail: !!(acc && acc.mail) };
  }

  // access token สำหรับเรียก Google API เอง (ใช้กับการอ่าน Gmail) ขอใหม่จาก refresh token เมื่อหมดอายุ
  const tokenCache = new Map();
  async function accessToken(id) {
    const a = accounts().find((x) => x.id === id);
    if (!a) throw new Error('ไม่พบบัญชี');
    const c = tokenCache.get(id);
    if (c && c.exp > Date.now() + 60000) return c.token;
    let t;
    try { t = JSON.parse(a.token); } catch (_) { throw new Error('token ของบัญชีเสีย กดเชื่อมใหม่'); }
    const body = new URLSearchParams({ client_id: gc().id, client_secret: gc().secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }).toString();
    const r = await request('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, timeout: 20000 });
    if (!r.json || !r.json.access_token) {
      const err = (r.json && (r.json.error_description || r.json.error)) || `HTTP ${r.status}`;
      if (r.json && /invalid_grant|invalid_client|unauthorized_client/.test(r.json.error || '')) markAccount(id, `invalid_grant: ${err}`);
      const e = new Error(`สิทธิ์ Google ของ ${a.email} ใช้ไม่ได้ (${err}) กด "เชื่อมใหม่"`);
      e.auth = true;
      throw e;
    }
    tokenCache.set(id, { token: r.json.access_token, exp: Date.now() + (r.json.expires_in || 3600) * 1000 });
    return r.json.access_token;
  }
  const mailAccounts = () => accounts().filter((a) => a.mail).map((a) => ({ id: a.id, email: a.email }));
  function setMail(id, on) {
    const a = accounts().find((x) => x.id === id);
    if (!a) throw new Error('ไม่พบบัญชี');
    a.mail = !!on;
    saveConfig();
  }

  // หาอีเมลจริงของบัญชีที่ยังไม่มีชื่อ (เช่น "บัญชีแรก")
  let labelTried = 0;
  async function labelAccounts() {
    const g = config.google || {};
    if (!g.clientSecret || Date.now() - labelTried < 3600000) return;
    labelTried = Date.now();
    for (const a of accounts().filter((x) => !/@/.test(x.email))) {
      try {
        const t = JSON.parse(a.token);
        const body = new URLSearchParams({ client_id: gc().id, client_secret: gc().secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }).toString();
        const r = await request('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        if (!r.json || !r.json.access_token) continue;
        const who = await request('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: `Bearer ${r.json.access_token}` } });
        const em = who.json && who.json.user && who.json.user.emailAddress;
        if (em) { a.email = em.toLowerCase(); saveConfig(); }
      } catch (_) { /* ลองใหม่รอบหน้า */ }
    }
  }

  function setClient(clientId, clientSecret) {
    const g = config.google || (config.google = {});
    const cid = String(clientId || '').trim() || g.clientId || DEFAULT_CLIENT_ID, csec = String(clientSecret || '').trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(cid)) throw new Error('Client ID ไม่ถูกต้อง');
    if (csec && !/^GOCSPX-[\w-]{10,}$/.test(csec)) throw new Error('Client secret ต้องขึ้นต้นด้วย GOCSPX-');
    if (!csec && !g.clientSecret) throw new Error('วาง Client secret (ขึ้นต้นด้วย GOCSPX-)');
    accounts();
    g.clientId = cid; if (csec) g.clientSecret = csec;
    status.confSig = null;
    saveConfig();
  }

  function renameAccount(id, email) {
    const a = accounts().find((x) => x.id === id);
    const em = String(email || '').trim().toLowerCase().slice(0, 120);
    if (!a || !em) throw new Error('ข้อมูลไม่ถูกต้อง');
    a.email = em;
    saveConfig();
  }

  function removeAccount(id) {
    const list = accounts();
    const i = list.findIndex((a) => a.id === id);
    if (i < 0) throw new Error('ไม่พบบัญชี');
    (config.driveSync || []).forEach((j) => { if (j.account === id) j.account = ''; if (status[j.id] && status[j.id].autoAccount === id) status[j.id].autoAccount = null; });
    list.splice(i, 1);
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
      const orderDest = String(j.orderDest == null ? (old[j.id] || {}).orderDest || '' : j.orderDest).trim().replace(/\\/g, '/').replace(/^\/?volume\d+(?=\/|$)/i, '').replace(/^\/*|\/+$/g, '');
      const id = old[j.id] ? j.id : `ds${Date.now().toString(36)}${i}`;
      const acc = accounts().find((a) => a.id === j.account);
      return { id, account: acc ? acc.id : '', name: String(j.name || '').trim().slice(0, 60) || `ซิงก์ Drive ${i + 1}`, folderId, nasId: j.nasId, dest: dest.startsWith('/') ? dest : `/${dest}`, orderDest: orderDest ? `/${orderDest}` : '', intervalMin: Math.max(15, Math.min(1440, parseInt(j.intervalMin, 10) || 60)) };
    });
    status.confSig = null;
    saveConfig();
  }

  function view() {
    return {
      google: { connected: accounts().length > 0, accounts: accounts().map((a) => ({ id: a.id, email: a.email, mail: !!a.mail, connectedAt: a.connectedAt, needsReconnect: !!(status.accountErr && status.accountErr[a.id]) })), ownClient: !!(config.google && config.google.clientSecret), clientId: gc().id || DEFAULT_CLIENT_ID, connectedAt: config.google && config.google.connectedAt },
      jobs: (config.driveSync || []).map((j) => {
        const st = status[j.id] || null;
        const nas = nasById(j.nasId);
        const nextAt = st && st.finishedAt ? new Date(Date.parse(st.finishedAt) + waitMin(j, st) * 60000).toISOString() : null;
        const fixed = accounts().find((a) => a.id === j.account);
        const auto = !fixed && st && accounts().find((a) => a.id === st.autoAccount);
        const reconnect = accounts().some((a) => status.accountErr && status.accountErr[a.id] && (a.id === j.account || !j.account));
        return { ...j, needsReconnect: !!(st && st.ok === false && reconnect), accountEmail: fixed ? fixed.email : auto ? `${auto.email} (อัตโนมัติ)` : 'อัตโนมัติ', nasName: nas ? nas.name : '', folderUrl: `https://drive.google.com/drive/folders/${j.folderId}`, status: st, nextAt };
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

  // ส่งไฟล์ในเครื่องเข้าโฟลเดอร์ใน NAS (ใช้ตอนสำรองข้อมูลแดชบอร์ด)
  async function putFile(nasId, localFile, dir) {
    const nas = nasById(nasId);
    if (!nas) throw new Error('ไม่พบ NAS ที่เลือก');
    await ensureRclone();
    await writeConf();
    const d0 = String(dir || '').trim().replace(/^\/?volume\d+(?=\/|$)/i, '');
    if (!d0 || d0 === '/') throw new Error('ใส่โฟลเดอร์ปลายทางใน NAS ก่อน');
    const dest = `${remoteName(nas)}:${d0.startsWith('/') ? d0 : `/${d0}`}`.replace(/\/$/, '');
    const r = await run(rclone, ['copyto', localFile, `${dest}/${path.basename(localFile)}`, ...base()], { timeout: 10 * 60000 });
    if (r.code !== 0) throw new Error(explain(r.err));
    return { nas: nas.name, path: `${d0.startsWith('/') ? d0 : `/${d0}`}/${path.basename(localFile)}`.replace(/\/\//g, '/') };
  }

  // ปลายทางแนะนำ: NAS และโฟลเดอร์แชร์เดียวกับงานซิงก์แรก
  function backupDefault() {
    const j = (config.driveSync || [])[0];
    const nas = (j && nasById(j.nasId)) || (config.nas || [])[0];
    const share = j ? (j.dest.replace(/^\/?volume\d+(?=\/|$)/i, '').split('/').filter(Boolean)[0] || '') : '';
    return { nasId: nas ? nas.id : '', dir: share ? `/${share}/ops-dashboard-backup` : '' };
  }

  return { accessToken, mailAccounts, setMail, putFile, backupDefault, tick, runNow, orderPlan, setOrderDest, createOrder, test, setGoogle, setClient, oauthStart, oauthFinish, renameAccount, removeAccount, setJobs, view, tasks, folderIdFrom };
}

module.exports = { createDriveSync };
