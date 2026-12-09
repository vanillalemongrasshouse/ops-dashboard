/**
 * ส่งอีเมลงานจาก Gmail เข้า Ops Dashboard
 * ติดตั้ง: script.google.com → New project → วางโค้ดนี้ → แก้ 3 ค่าด้านล่าง
 *          → Run "setup" หนึ่งครั้ง (อนุญาตสิทธิ์ Gmail) ระบบจะตั้งให้ทำงานทุก 10 นาที
 */
const DASHBOARD_URL = 'https://ops.yourdomain.com/api/inbox';
const INBOX_KEY = 'คีย์เดียวกับ inbox.key ใน config.json';

// อีเมลที่ถือเป็นงาน (ภายใน 3 วัน): ป้าย "งาน", ส่งต่อมาจากอีเมลบริษัท, ส่งมาที่ +ops, ผู้ส่งระบบ หรือหัวเรื่องมีคำสำคัญ
// แก้ from:lemongrasshouse.com และ +ops ให้ตรงกับโดเมนบริษัทและ Gmail ของคุณ
const QUERY = 'newer_than:3d -label:dashboard-added (label:งาน OR from:lemongrasshouse.com OR to:vanillalemongrasshouse+ops@gmail.com OR from:synology.com OR from:hostinger.com OR from:wordpress.org OR from:wordfence.com OR subject:(ด่วน OR urgent OR ใบแจ้งหนี้ OR invoice OR หมดอายุ OR expire OR RFQ OR "action required"))';

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('pushTasks').timeBased().everyMinutes(10).create();
  pushTasks();
}

function pushTasks() {
  const added = GmailApp.getUserLabelByName('dashboard-added') || GmailApp.createLabel('dashboard-added');
  const threads = GmailApp.search(QUERY, 0, 50);
  console.log('เจออีเมลที่ต้องส่ง ' + threads.length + ' ฉบับ');
  if (!threads.length) return;

  const messages = threads.map((th) => {
    const m = th.getMessages()[th.getMessageCount() - 1];
    return {
      id: m.getId(),
      from: m.getFrom(),
      subject: m.getSubject(),
      snippet: m.getPlainBody().slice(0, 500),
      body: m.getPlainBody().slice(0, 6000),
      date: m.getDate().toISOString(),
      link: 'https://mail.google.com/mail/u/0/#inbox/' + th.getId(),
    };
  });

  const res = UrlFetchApp.fetch(DASHBOARD_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Inbox-Key': INBOX_KEY },
    payload: JSON.stringify({ messages }),
    muteHttpExceptions: true,
  });
  console.log('แดชบอร์ดตอบกลับ ' + res.getResponseCode() + ': ' + res.getContentText());
  if (res.getResponseCode() !== 200) throw new Error('Dashboard ตอบกลับ ' + res.getResponseCode() + ': ' + res.getContentText());

  // ติดป้ายไว้ จะได้ไม่ส่งซ้ำ
  threads.forEach((th) => th.addLabel(added));
}
