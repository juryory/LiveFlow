/**
 * Brute-force protection for the settings login endpoint.
 *
 * Tracks failed attempts per source IP in memory and refuses requests once
 * the configured threshold is exceeded until the cooldown elapses.
 *
 * Configurable via env vars:
 *   - LOGIN_MAX_FAILURES   (default: 5)
 *   - LOGIN_LOCKOUT_MS     (default: 15 * 60 * 1000)
 *   - LOGIN_FAILURE_TTL_MS (default: 60 * 60 * 1000)
 */

const MAX_FAILURES = Math.max(1, parseInt(process.env.LOGIN_MAX_FAILURES, 10) || 5);
const LOCKOUT_MS = Math.max(1000, parseInt(process.env.LOGIN_LOCKOUT_MS, 10) || 15 * 60 * 1000);
const FAILURE_TTL_MS = Math.max(LOCKOUT_MS, parseInt(process.env.LOGIN_FAILURE_TTL_MS, 10) || 60 * 60 * 1000);
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;

const attempts = new Map();

function getClientKey(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneStale(now = Date.now()) {
  for (const [key, record] of attempts.entries()) {
    if (record.lockedUntil && record.lockedUntil > now) continue;
    if (record.lastAttempt && now - record.lastAttempt > FAILURE_TTL_MS) {
      attempts.delete(key);
    }
  }
}

let pruneTimer = setInterval(() => pruneStale(), PRUNE_INTERVAL_MS);
if (typeof pruneTimer.unref === 'function') pruneTimer.unref();

function checkAllowed(req) {
  const key = getClientKey(req);
  const record = attempts.get(key);
  if (!record) return { allowed: true };

  const now = Date.now();
  if (record.lockedUntil && record.lockedUntil > now) {
    const retryAfterSeconds = Math.ceil((record.lockedUntil - now) / 1000);
    return { allowed: false, retryAfterSeconds };
  }
  if (record.lockedUntil && record.lockedUntil <= now) {
    attempts.delete(key);
  }
  return { allowed: true };
}

function recordFailure(req) {
  const key = getClientKey(req);
  const now = Date.now();
  const record = attempts.get(key) || { failures: 0, lastAttempt: 0, lockedUntil: 0 };
  record.failures += 1;
  record.lastAttempt = now;
  if (record.failures >= MAX_FAILURES) {
    record.lockedUntil = now + LOCKOUT_MS;
    record.failures = 0;
  }
  attempts.set(key, record);
  return record;
}

function recordSuccess(req) {
  const key = getClientKey(req);
  attempts.delete(key);
}

function getConfig() {
  return {
    maxFailures: MAX_FAILURES,
    lockoutMs: LOCKOUT_MS,
    failureTtlMs: FAILURE_TTL_MS
  };
}

function _resetForTests() {
  attempts.clear();
}

module.exports = {
  checkAllowed,
  recordFailure,
  recordSuccess,
  getConfig,
  _resetForTests
};
