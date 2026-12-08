// ส่งแจ้งเตือนเข้า Telegram
const { request } = require('./http');

async function send(cfg, text) {
  if (!cfg || !cfg.botToken || !cfg.chatId) return false;
  const res = await request(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { chat_id: cfg.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true },
  });
  if (!res.json || !res.json.ok) throw new Error((res.json && res.json.description) || `Telegram HTTP ${res.status}`);
  return true;
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

module.exports = { send, esc };
