/**
 * Logging helpers.
 */

const fs = require('fs');
const path = require('path');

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
  },

  success(message, taskId = null) {
    const formatted = formatMessage('SUCCESS', message, taskId);
    console.log('\x1b[32m%s\x1b[0m', formatted);
    writeToFile(formatted);
  },

  warn(message, taskId = null) {
    const formatted = formatMessage('WARN', message, taskId);
    console.log('\x1b[33m%s\x1b[0m', formatted);
    writeToFile(formatted);
  },

  error(message, taskId = null) {
    const formatted = formatMessage('ERROR', message, taskId);
    console.error('\x1b[31m%s\x1b[0m', formatted);
    writeToFile(formatted);
  },

  debug(message, taskId = null) {
    if (process.env.DEBUG === 'true') {
      const formatted = formatMessage('DEBUG', message, taskId);
      console.log('\x1b[90m%s\x1b[0m', formatted);
      writeToFile(formatted);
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
  },

  streamStart(label = 'AI STREAM', taskId = null) {
    const formatted = formatMessage('STREAM', `${label} >>>`, taskId);
    console.log('\x1b[34m%s\x1b[0m', formatted);
    writeToFile(formatted);
  },

  streamChunk(chunk, taskId = null) {
    if (!chunk) return;
    process.stdout.write(`\x1b[34m${chunk}\x1b[0m`);
    writeStreamToFile(chunk);
  },

  streamEnd(taskId = null) {
    process.stdout.write('\n');
    const formatted = formatMessage('STREAM', '<<< END', taskId);
    console.log('\x1b[34m%s\x1b[0m', formatted);
    writeToFile(formatted);
  }
};

module.exports = logger;
