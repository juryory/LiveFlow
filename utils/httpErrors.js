/**
 * Helpers for sending HTTP error responses without leaking internals.
 *
 * - Logs the full error stack server-side via the shared logger.
 * - 5xx responses always return a generic message to the client; the actual
 *   error.message is intentionally not exposed.
 * - 4xx responses keep the caller-provided message because it is typically a
 *   user-facing validation error.
 */

const logger = require('./logger');

function sendError(res, err, options = {}) {
  const status = Number(options.status) || Number(err?.status) || Number(err?.statusCode) || 500;
  const taskId = options.taskId || null;
  const context = options.context || '请求失败';
  const message = err && err.message ? err.message : String(err || '');

  logger.error(`${context}: ${message}`, taskId);
  if (err && err.stack) {
    logger.debug(err.stack, taskId);
  }

  if (res.headersSent) return;

  const clientMessage = status >= 500
    ? '服务器内部错误'
    : (options.publicMessage || message || context);

  res.status(status).json({
    success: false,
    error: clientMessage
  });
}

module.exports = {
  sendError
};
