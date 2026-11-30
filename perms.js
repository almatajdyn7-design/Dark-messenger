'use strict';
const crypto = require('crypto');

// Rank levels. Higher number = more authority. Only the server decides ranks.
const RANKS = { OWNER: 100, OWNER2: 90, ADMIN: 70, MODERATOR: 60, DARK_CLIENT: 50, VIP: 20, USER: 10 };

const RANK_LABELS = {
  OWNER: 'OWNER', OWNER2: 'OWNER 2', ADMIN: 'ADMIN', MODERATOR: 'MODERATOR',
  DARK_CLIENT: 'DARK CLIENT', VIP: 'VIP', USER: 'USER'
};

// Permissions an Owner 2 can be granted by the main Owner.
const OWNER2_GRANTABLE = ['dark_ai', 'security_reports', 'bug_reports', 'stats', 'dark_client', 'support_login'];

const BASE_PERMS = {
  OWNER: ['*'],
  OWNER2: ['panel.view'],
  ADMIN: ['panel.view', 'users.manage', 'users.ban', 'reports.manage', 'groups.manage', 'stats', 'messages.delete', 'ranks.cosmetic', 'bug_reports'],
  MODERATOR: ['panel.view', 'reports.manage', 'messages.delete', 'users.warn'],
  DARK_CLIENT: ['panel.view', 'dark_client', 'dark_ai', 'security_reports', 'bug_reports'],
  VIP: [],
  USER: []
};

function permsOf(user) {
  if (!user) return [];
  const base = BASE_PERMS[user.rank] || [];
  if (user.rank === 'OWNER2') {
    let extra = [];
    try { extra = JSON.parse(user.owner2_perms || '[]'); } catch (e) { extra = []; }
    return base.concat(extra.filter(p => OWNER2_GRANTABLE.includes(p)));
  }
  return base;
}

function can(user, perm) {
  const p = permsOf(user);
  return p.includes('*') || p.includes(perm);
}

function level(rank) { return RANKS[rank] || 0; }

// May `actor` change the rank of `target` to `newRank`?
function canAssignRank(actor, target, newRank) {
  if (!RANKS[newRank]) return false;
  if (newRank === 'OWNER' || target.rank === 'OWNER') return false; // main owner is fixed
  if (actor.rank === 'OWNER') return actor.id !== target.id;
  if (can(actor, 'ranks.cosmetic')) {
    return ['VIP', 'USER'].includes(newRank) && ['VIP', 'USER'].includes(target.rank);
  }
  return false;
}

// May `actor` ban/modify `target`?
function outranks(actor, target) {
  return level(actor.rank) > level(target.rank);
}

function randomToken(bytes = 32) { return crypto.randomBytes(bytes).toString('base64url'); }
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

function hashSecret(secret, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(secret, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { hash, salt };
}
function verifySecret(secret, hash, salt) {
  const h = crypto.scryptSync(secret, salt, 64, { N: 16384, r: 8, p: 1 });
  const b = Buffer.from(hash, 'hex');
  return b.length === h.length && crypto.timingSafeEqual(b, h);
}

function newRecoveryCode() {
  const a = crypto.randomBytes(10).toString('hex').toUpperCase();
  return a.match(/.{5}/g).join('-');
}

module.exports = {
  RANKS, RANK_LABELS, OWNER2_GRANTABLE, permsOf, can, level, canAssignRank, outranks,
  randomToken, sha256, hashSecret, verifySecret, newRecoveryCode
};
