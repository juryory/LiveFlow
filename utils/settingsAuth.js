const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { settingsStore } = require('../config/settingsStore');

const SETTINGS_AUTH_COOKIE = 'liveflow_settings_auth';
const HASH_PREFIX = 'sha256:';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const sessions = new Map();

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  return header
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((acc, part) => {
      const index = part.indexOf('=');
      if (index === -1) return acc;
      const key = decodeURIComponent(part.slice(0, index).trim());
      const value = decodeURIComponent(part.slice(index + 1).trim());
      acc[key] = value;
      return acc;
    }, {});
}

function hashSettingsPassword(password) {
  return `${HASH_PREFIX}${crypto.createHash('sha256').update(String(password)).digest('hex')}`;
}

function normalizeStoredPassword(password) {
  if (!password) return '';
  const raw = String(password);
  return raw.startsWith(HASH_PREFIX) ? raw : hashSettingsPassword(raw);
}

function isSettingsPasswordEnabled() {
  return Boolean(settingsStore.get('SETTINGS_ACCESS_PASSWORD', ''));
}

function timingSafeCompare(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifySettingsPassword(candidate) {
  const value = settingsStore.get('SETTINGS_ACCESS_PASSWORD', '');
  if (value.startsWith('scrypt-v1:')) {
    const salt = Buffer.from(value.split(':')[1], 'base64');
    return timingSafeCompare(value,require('../app/canvas/local-vault').passwordHash(candidate || '',salt));
  }
  const stored = normalizeStoredPassword(value);
  if (!stored) return false;
  return timingSafeCompare(stored, hashSettingsPassword(candidate || ''));
}

function createSettingsSession() {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { createdAt: Date.now() });
  return token;
}

function clearSettingsSession(token) {
  if (!token) return;
  sessions.delete(token);
}

function clearAllSettingsSessions() {
  sessions.clear();
}

function isSessionValid(token) {
  const session = sessions.get(token);
  if (!session) return false;
  if (Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function hasValidSettingsSession(req) {
  if (!isSettingsPasswordEnabled()) return false;
  const cookies = parseCookies(req);
  const token = cookies[SETTINGS_AUTH_COOKIE];
  return Boolean(token && isSessionValid(token));
}

function ensureInitialPassword(dataDir) {
  if (isSettingsPasswordEnabled()) return null;

  const generated = crypto.randomBytes(12).toString('base64')
    .replace(/[+/=]/g, '')
    .slice(0, 16);
  const hashed = hashSettingsPassword(generated);
  settingsStore.set('SETTINGS_ACCESS_PASSWORD', hashed);

  try {
    if (dataDir && !fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    if (dataDir) {
      const credPath = path.join(dataDir, 'initial-admin-password.txt');
      fs.writeFileSync(credPath, `${generated}\n`, { mode: 0o600 });
      try { fs.chmodSync(credPath, 0o600); } catch (err) { /* best-effort */ }
    }
  } catch (err) {
    // best-effort write; password is still stored in DB
  }

  return generated;
}

function attachSettingsAuthCookie(res, token) {
  res.setHeader('Set-Cookie', `${SETTINGS_AUTH_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`);
}

function clearSettingsAuthCookie(res) {
  res.setHeader('Set-Cookie', `${SETTINGS_AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function requireSettingsAuth(req, res, next) {
  if (hasValidSettingsSession(req)) {
    next();
    return;
  }

  res.status(401).json({
    success: false,
    error: '设置页需要密码，请先登录'
  });
}

function redirectSettingsPageIfUnauthorized(req, res, next) {
  if (hasValidSettingsSession(req)) {
    next();
    return;
  }

  res.redirect('/settings-login.html');
}

module.exports = {
  SETTINGS_AUTH_COOKIE,
  parseCookies,
  hashSettingsPassword,
  normalizeStoredPassword,
  isSettingsPasswordEnabled,
  verifySettingsPassword,
  createSettingsSession,
  clearSettingsSession,
  clearAllSettingsSessions,
  hasValidSettingsSession,
  attachSettingsAuthCookie,
  clearSettingsAuthCookie,
  requireSettingsAuth,
  redirectSettingsPageIfUnauthorized,
  ensureInitialPassword
};
