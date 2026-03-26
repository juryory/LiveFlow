const crypto = require('crypto');
const { settingsStore } = require('../config/settingsStore');

const SETTINGS_AUTH_COOKIE = 'liveflow_settings_auth';
const HASH_PREFIX = 'sha256:';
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

function verifySettingsPassword(candidate) {
  const stored = normalizeStoredPassword(settingsStore.get('SETTINGS_ACCESS_PASSWORD', ''));
  if (!stored) return true;
  return stored === hashSettingsPassword(candidate || '');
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

function hasValidSettingsSession(req) {
  if (!isSettingsPasswordEnabled()) return true;
  const cookies = parseCookies(req);
  const token = cookies[SETTINGS_AUTH_COOKIE];
  return Boolean(token && sessions.has(token));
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
  redirectSettingsPageIfUnauthorized
};
