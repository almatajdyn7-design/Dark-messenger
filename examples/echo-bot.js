'use strict';
// A tiny DARK MESSENGER bot: answers /start and /help, repeats any other text. Node 18+ (uses built-in fetch).
//   BOT_TOKEN=123:abcdef... SERVER=https://your-server.onrender.com node examples/echo-bot.js
const SERVER = (process.env.SERVER || '').replace(/\/+$/, ''), TOKEN = process.env.BOT_TOKEN || '';
if (!SERVER || !TOKEN) { console.error('Set SERVER and BOT_TOKEN'); process.exit(1); }
const call = async (method, body) => {
  const r = await fetch(SERVER + '/bot-api/' + TOKEN + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(method + ': ' + (j.description || r.status));
  return j.result;
};
(async () => {
  const me = await call('getMe'); console.log('Bot started: @' + me.username);
  await call('setMyCommands', { commands: [{ command: 'start', description: 'Начать' }, { command: 'help', description: 'Помощь' }] });
  let offset = 0;
  for (;;) {
    try {
      const r = await call('getUpdates', { offset, timeout: 20 });
      for (const u of r) {
        offset = u.update_id + 1;
        const m = u.message; if (!m || !m.text) continue;
        const text = /^\/(start|help)\b/.test(m.text) ? 'Привет! Я эхо-бот. Напиши что-нибудь, я повторю.' : 'Ты написал: ' + m.text;
        await call('sendMessage', { chat_id: m.chat.id, text, reply_to_message_id: m.message_id });
      }
    } catch (e) { console.error(e.message); await new Promise((ok) => setTimeout(ok, 3000)); }
  }
})();
