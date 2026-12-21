// สำรองค่าตั้งค่าและข้อมูลของแดชบอร์ด (config.json + data/) เป็นไฟล์ .tgz
// ใช้ตอนย้ายเครื่อง: ดาวน์โหลดเก็บเอง หรือส่งเข้า NAS ผ่าน SFTP (rclone ตัวเดียวกับงานซิงก์ Drive)
// ไฟล์นี้มีรหัสผ่านและ token ทั้งหมด ห้ามวางไว้ที่สาธารณะ
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function createBackup(configPath, dataDir) {
  function run(cmd, args) {
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} ล้มเหลว (${code})`))));
      p.on('error', reject);
    });
  }

  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);

  // สร้างไฟล์สำรองใน data/ แล้วคืน path (ไม่รวม rclone, ไฟล์อัปเดตค้าง และไฟล์สำรองเก่า)
  async function make() {
    const name = `ops-dashboard-backup-${stamp()}.tgz`;
    const out = path.join(dataDir, name);
    await run('tar', ['-czf', out,
      '--exclude=./bin', '--exclude=./update.tgz', '--exclude=./*.tmp', '--exclude=./ops-dashboard-backup-*',
      '-C', path.dirname(configPath), path.basename(configPath),
      '-C', dataDir, '--transform', 's,^\\./,data/,', '.']);
    fs.chmodSync(out, 0o600);
    return { file: out, name, size: fs.statSync(out).size };
  }

  return { make };
}

module.exports = { createBackup };
