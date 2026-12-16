/**
 * Logging helpers.
 */

const fs = require('fs');
const path = require('path');
const managed=require('../app/canvas/managed');
const logBus = require('./logBus');

const LOG_DIR = require('../config/runtime').runtime().logDir;
const LOG_RETENTION_DAYS = Math.max(
  1,
  parseInt(process.env.LOG_RETENTION_DAYS, 10) || 14
);
const LOG_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.log$/;
let lastRotationDay = '';

if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function getTimestamp() {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

function pruneOldLogs() {
  const today = new Date().toISOString().substring(0, 10);
  if (today === lastRotationDay) return;
  lastRotationDay = today;

  let entries;
  try {
    entries = fs.readdirSync(LOG_DIR);
  } catch (err) {
    return;
  }

  const cutoff = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  for (const entry of entries) {
    const match = entry.match(LOG_FILE_RE);
    if (!match) continue;
    const fileDate = Date.parse(`${match[1]}T00:00:00Z`);
    if (Number.isFinite(fileDate) && fileDate < cutoff) {
      try {
        fs.unlinkSync(path.join(LOG_DIR, entry));
      } catch (err) {
        // best-effort cleanup
      }
    }
  }
}

function formatMessage(level, message, taskId = null) {
  message=managed.redact(message);
  const timestamp = getTimestamp();
  const taskPrefix = taskId ? `[${String(taskId).substring(0, 8)}] ` : '';
  return `[${timestamp}] [${level.padEnd(6)}] ${taskPrefix}${message}`;
}

function writeToFile(message) {
  const today = new Date().toISOString().substring(0, 10);
  pruneOldLogs();
  const logFile = path.join(LOG_DIR, `${today}.log`);
  try {
    fs.appendFileSync(logFile, `${message}\n`, 'utf8');
  } catch (err) {
    // best-effort - never throw from logger
  }
}

function writeStreamToFile(message) {
  const today = new Date().toISOString().substring(0, 10);
  const logFile = path.join(LOG_DIR, `${today}.log`);
  try {
    fs.appendFileSync(logFile, message, 'utf8');
  } catch (err) {
    // best-effort - never throw from logger
  }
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

  progress(stepName, progress, taskId = null, detail = '', metadata = {}) {
    const normalizedProgress = progress === null ? null : Math.max(0, Math.min(100, Number(progress) || 0));
    if (taskId) {
      logBus.emit(taskId, {
        ...metadata,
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
    if (!chunk || managed.policy()) return;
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
