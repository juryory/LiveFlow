/**
 * Logging helpers.
 */

const fs = require('fs');
const path = require('path');
const logBus = require('./logBus');

const LOG_DIR = path.join(__dirname, '..', 'logs');

if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function getTimestamp() {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

function formatMessage(level, message, taskId = null) {
  const timestamp = getTimestamp();
  const taskPrefix = taskId ? `[${String(taskId).substring(0, 8)}] ` : '';
  return `[${timestamp}] [${level.padEnd(6)}] ${taskPrefix}${message}`;
}

function writeToFile(message) {
  const today = new Date().toISOString().substring(0, 10);
  const logFile = path.join(LOG_DIR, `${today}.log`);
  fs.appendFileSync(logFile, `${message}\n`, 'utf8');
}

function writeStreamToFile(message) {
  const today = new Date().toISOString().substring(0, 10);
  const logFile = path.join(LOG_DIR, `${today}.log`);
  fs.appendFileSync(logFile, message, 'utf8');
}

const logger = {
  info(message, taskId = null) {
    const formatted = formatMessage('INFO', message, taskId);
    console.log('\x1b[36m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'log', level: 'info', message });
  },

  success(message, taskId = null) {
    const formatted = formatMessage('SUCCESS', message, taskId);
    console.log('\x1b[32m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'log', level: 'success', message });
  },

  warn(message, taskId = null) {
    const formatted = formatMessage('WARN', message, taskId);
    console.log('\x1b[33m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'log', level: 'warn', message });
  },

  error(message, taskId = null) {
    const formatted = formatMessage('ERROR', message, taskId);
    console.error('\x1b[31m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'log', level: 'error', message });
  },

  debug(message, taskId = null) {
    if (process.env.DEBUG === 'true') {
      const formatted = formatMessage('DEBUG', message, taskId);
      console.log('\x1b[90m%s\x1b[0m', formatted);
      writeToFile(formatted);
    }
  },

  progress(stepName, progress, taskId = null, detail = '') {
    const normalizedProgress = Math.max(0, Math.min(100, Number(progress) || 0));
    if (taskId) {
      logBus.emit(taskId, {
        type: 'progress',
        stepName,
        progress: normalizedProgress,
        detail
      });
    }
  },

  step(stepName, status, taskId = null) {
    const statusIcons = {
      start: '>',
      complete: '✓',
      fail: '✗'
    };
    const icon = statusIcons[status] || '-';
    const formatted = formatMessage('STEP', `${icon} ${stepName}`, taskId);
    console.log('\x1b[35m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'step', status, stepName });
  },

  streamStart(label = 'AI STREAM', taskId = null) {
    const formatted = formatMessage('STREAM', `${label} >>>`, taskId);
    console.log('\x1b[34m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'stream_start', label });
  },

  streamChunk(chunk, taskId = null) {
    if (!chunk) return;
    process.stdout.write(`\x1b[34m${chunk}\x1b[0m`);
    writeStreamToFile(chunk);
    if (taskId) logBus.emit(taskId, { type: 'stream_chunk', chunk });
  },

  streamEnd(taskId = null) {
    process.stdout.write('\n');
    const formatted = formatMessage('STREAM', '<<< END', taskId);
    console.log('\x1b[34m%s\x1b[0m', formatted);
    writeToFile(formatted);
    if (taskId) logBus.emit(taskId, { type: 'stream_end' });
  }
};

module.exports = logger;
