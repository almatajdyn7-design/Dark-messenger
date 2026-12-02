'use strict';
// Game-like progress rules that do not need the database: levels, streak bonuses, achievements, missions, themes.
// The server applies them. The client only displays what the server returns.

// Total XP needed to reach a level: 25 * (L-1) * L  (level 2 = 50, level 5 = 500, level 10 = 2250).
const xpForLevel = (L) => 25 * (L - 1) * L;
const levelOf = (xp) => Math.max(1, Math.floor((1 + Math.sqrt(1 + (4 * Math.max(0, xp)) / 25)) / 2));
function levelInfo(xp) {
  const level = levelOf(xp), from = xpForLevel(level), to = xpForLevel(level + 1);
  return { level, xp, level_from: from, level_to: to, into: xp - from, need: to - from };
}

const XP = { daily: 10, mission: 15, achievement: 50, gift_sent: 5, friend: 10, message: 1, message_daily_cap: 30 };

// Extra DARK coins on top of the normal +1, paid once when the streak reaches exactly this many days.
const STREAK_BONUS = { 3: 2, 7: 5, 14: 10, 30: 25, 60: 50, 100: 100, 365: 300 };
const nextStreakBonus = (streak) => {
  const days = Object.keys(STREAK_BONUS).map(Number).sort((a, b) => a - b).find((d) => d > streak);
  return days ? { days, coins: STREAK_BONUS[days] } : null;
};

const RARITIES = ['common', 'rare', 'epic', 'legendary'];
const RARITY_LABEL = { common: 'Обычный', rare: 'Редкий', epic: 'Эпический', legendary: 'Легендарный' };

// stats: see gatherStats() in social.js
const ACHIEVEMENTS = [
  { code: 'first_friend', icon: '🤝', name: 'Первый друг', descr: 'Добавь первого друга', reward: 3, prog: (s) => [s.friends, 1] },
  { code: 'friends_10', icon: '👥', name: 'Своя компания', descr: '10 друзей', reward: 10, prog: (s) => [s.friends, 10] },
  { code: 'streak_7', icon: '🔥', name: '7 дней подряд', descr: 'Заходи 7 дней подряд', reward: 5, prog: (s) => [s.best_streak, 7] },
  { code: 'streak_30', icon: '🌋', name: '30 дней подряд', descr: 'Заходи 30 дней подряд', reward: 20, prog: (s) => [s.best_streak, 30] },
  { code: 'msgs_100', icon: '💬', name: '100 сообщений', descr: 'Отправь 100 сообщений', reward: 5, prog: (s) => [s.msg_count, 100] },
  { code: 'msgs_1000', icon: '📡', name: 'Голос сети', descr: 'Отправь 1000 сообщений', reward: 20, prog: (s) => [s.msg_count, 1000] },
  { code: 'first_gift', icon: '🎁', name: 'Первый подарок', descr: 'Подари подарок другу', reward: 3, prog: (s) => [s.gifts_sent, 1] },
  { code: 'gift_collector', icon: '🗃️', name: 'Коллекционер подарков', descr: 'Собери 5 подарков', reward: 10, prog: (s) => [s.gifts_owned, 5] },
  { code: 'full_collection', icon: '🏛️', name: 'Полная коллекция', descr: 'Собери все виды подарков', reward: 25, prog: (s) => [s.gift_types_owned, Math.max(1, s.gift_types_total)] },
  { code: 'unique_item', icon: '💎', name: 'Уникум', descr: 'Улучши подарок до уникального', reward: 5, prog: (s) => [s.upgraded, 1] },
  { code: 'level_5', icon: '⭐', name: 'Уровень 5', descr: 'Достигни 5 уровня', reward: 10, prog: (s) => [s.level, 5] },
  { code: 'level_10', icon: '🌟', name: 'Уровень 10', descr: 'Достигни 10 уровня', reward: 30, prog: (s) => [s.level, 10] },
  { code: 'missions_10', icon: '🎯', name: 'Исполнитель', descr: 'Выполни 10 заданий', reward: 10, prog: (s) => [s.missions_done, 10] },
  { code: 'avatar', icon: '🪪', name: 'Своё лицо', descr: 'Поставь аватар', reward: 2, prog: (s) => [s.has_avatar ? 1 : 0, 1] },
  { code: 'qr_friend', icon: '📱', name: 'Свой по QR', descr: 'Добавь друга по QR-коду', reward: 3, prog: (s) => [s.qr_friends, 1] },
  { code: 'theme_owner', icon: '🎨', name: 'Со стилем', descr: 'Разблокируй тему', reward: 3, prog: (s) => [s.themes_bought, 1] },
  { code: 'bot_maker', icon: '🤖', name: 'Создатель бота', descr: 'Создай своего бота', reward: 10, prog: (s) => [s.bots_made, 1] }
];

// Daily missions reset at the same hour as the daily bonus. `once` missions stay until they are claimed.
const MISSIONS = [
  { code: 'daily', icon: '🔥', name: 'Зайти в приложение', descr: 'Забери ежедневный бонус', target: 1, reward: 1 },
  { code: 'msg', icon: '💬', name: 'Написать друзьям', descr: 'Отправь 3 сообщения в личных чатах', target: 3, reward: 2 },
  { code: 'react', icon: '👍', name: 'Поставить реакции', descr: 'Поставь 3 реакции на сообщения', target: 3, reward: 1 },
  { code: 'gift', icon: '🎁', name: 'Сделать подарок', descr: 'Подари подарок другому человеку', target: 1, reward: 2 },
  { code: 'friend', icon: '🤝', name: 'Новый друг', descr: 'Добавь кого-то в друзья', target: 1, reward: 2 },
  { code: 'avatar', icon: '🪪', name: 'Установить аватар', descr: 'Поставь аватар (один раз)', target: 1, reward: 3, once: true }
];

// Themes. `basic` themes are free for VIP and staff. The look itself is in style.css (html[data-theme=...]).
const THEMES = [
  { id: 'dark_green', name: 'DARK Green', price: 0, rarity: 'common', accent: '#39ff7a', bg: '#050806', basic: true },
  { id: 'cyan_ice', name: 'Cyan Ice', price: 15, rarity: 'common', accent: '#37e8ff', bg: '#04090b', basic: true },
  { id: 'violet_neon', name: 'Violet Neon', price: 15, rarity: 'common', accent: '#b57bff', bg: '#07050b', basic: true },
  { id: 'amber_forge', name: 'Amber Forge', price: 15, rarity: 'common', accent: '#ffc247', bg: '#0a0704', basic: true },
  { id: 'crimson_core', name: 'Crimson Core', price: 30, rarity: 'rare', accent: '#ff4d5e', bg: '#0b0405' },
  { id: 'toxic_acid', name: 'Toxic Acid', price: 30, rarity: 'rare', accent: '#d4ff3a', bg: '#080a03' },
  { id: 'midnight_blue', name: 'Midnight Blue', price: 45, rarity: 'epic', accent: '#5b8cff', bg: '#03060e' },
  { id: 'royal_gold', name: 'Royal Gold', price: 80, rarity: 'legendary', accent: '#ffd24d', bg: '#0a0803' }
];
const themeById = (id) => THEMES.find((t) => t.id === id);

// Status colours (the client draws them; the server only accepts these names).
const STATUS_COLORS = ['green', 'cyan', 'violet', 'amber', 'red', 'white'];

// Premium (short) usernames cost coins once, when the name is taken.
const shortNamePrice = (name) => (name.length <= 3 ? 60 : name.length === 4 ? 30 : 0);

module.exports = { xpForLevel, levelOf, levelInfo, XP, STREAK_BONUS, nextStreakBonus, RARITIES, RARITY_LABEL, ACHIEVEMENTS, MISSIONS, THEMES, themeById, STATUS_COLORS, shortNamePrice };
