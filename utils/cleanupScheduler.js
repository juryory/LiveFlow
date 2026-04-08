/**
 * Periodic cleanup scheduler.
 *
 * Runs the existing cleanup script (script/14_cleanup.js) on a fixed
 * interval after server startup. The interval is configurable via the
 * CLEANUP_INTERVAL_HOURS env var; setting it to 0 disables the scheduler.
 */

const logger = require('./logger');

const DEFAULT_INTERVAL_HOURS = 24;
const STARTUP_DELAY_MS = 60 * 1000; // 1 minute after boot

let timer = null;

async function runCleanupSafely() {
  try {
    // Lazy require to avoid pulling COS SDK during boot if disabled
    const { cleanup } = require('../script/14_cleanup');
    const result = await cleanup();
    logger.info(`定期清理完成: 本地 ${result.localDeleted} 项, COS ${result.cosDeleted} 项`);
  } catch (err) {
    logger.error(`定期清理执行失败: ${err.message}`);
  }
}

function startCleanupScheduler() {
  if (timer) return;

  const hours = Number(process.env.CLEANUP_INTERVAL_HOURS);
  const intervalHours = Number.isFinite(hours) && hours >= 0 ? hours : DEFAULT_INTERVAL_HOURS;

  if (intervalHours === 0) {
    logger.info('定期清理已禁用 (CLEANUP_INTERVAL_HOURS=0)');
    return;
  }

  const intervalMs = intervalHours * 60 * 60 * 1000;
  logger.info(`定期清理已启用，每 ${intervalHours} 小时执行一次`);

  setTimeout(() => {
    runCleanupSafely();
    timer = setInterval(runCleanupSafely, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }, STARTUP_DELAY_MS).unref?.();
}

function stopCleanupScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  startCleanupScheduler,
  stopCleanupScheduler
};
