/**
 * 辅助函数工具集
 */

const path = require('path');
const fs = require('fs');

/**
 * 生成时间戳目录名 (yyyymmdd_hhmmss)
 */
const generateTimestampDir = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hour = String(now.getHours()).padStart(2, '0');
  const minute = String(now.getMinutes()).padStart(2, '0');
  const second = String(now.getSeconds()).padStart(2, '0');
  return `${year}${month}${day}_${hour}${minute}${second}`;
};

/**
 * 确保目录存在
 */
const ensureDir = (dirPath) => {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
  return dirPath;
};

/**
 * 获取工作目录路径
 */
const getWorkDir = (baseDir, timestamp) => {
  return path.join(baseDir, timestamp);
};

/**
 * 解析SRT时间格式为秒
 * 格式: 00:00:00,000
 */
const parseSrtTime = (timeStr) => {
  const match = timeStr.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
  if (!match) return 0;
  const [, hours, minutes, seconds, ms] = match;
  return parseInt(hours) * 3600 + parseInt(minutes) * 60 + parseInt(seconds) + parseInt(ms) / 1000;
};

/**
 * 秒转换为SRT时间格式
 */
const toSrtTime = (seconds) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
};

/**
 * 格式化时间为 [hh:mm:ss] 格式
 */
const formatTime = (seconds) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  return `[${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}]`;
};

/**
 * 解析SRT文件内容
 */
const parseSrt = (content) => {
  const blocks = content.trim().split(/\n\n+/);
  const subtitles = [];

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 2) continue;

    const timeLine = lines[1];
    const timeMatch = timeLine.match(/(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/);

    if (timeMatch) {
      subtitles.push({
        index: parseInt(lines[0]),
        startTime: parseSrtTime(timeMatch[1]),
        endTime: parseSrtTime(timeMatch[2]),
        text: lines.slice(2).join('\n')
      });
    }
  }

  return subtitles;
};

/**
 * 生成SRT格式内容
 */
const generateSrt = (subtitles) => {
  return subtitles.map((sub, index) => {
    return `${index + 1}\n${toSrtTime(sub.startTime)} --> ${toSrtTime(sub.endTime)}\n${sub.text}`;
  }).join('\n\n');
};

/**
 * 延迟函数
 */
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 获取文件扩展名（不含点）
 */
const getExtension = (filename) => {
  return path.extname(filename).toLowerCase().substring(1);
};

/**
 * 获取无扩展名的文件名
 */
const getBaseName = (filename) => {
  return path.basename(filename, path.extname(filename));
};

/**
 * 安全地读取JSON文件
 */
const readJsonFile = (filePath) => {
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(content);
    }
    return null;
  } catch (error) {
    return null;
  }
};

/**
 * 安全地写入JSON文件
 */
const writeJsonFile = (filePath, data) => {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
};

/**
 * 重试函数
 */
const retry = async (fn, maxRetries = 3, delayMs = 1000) => {
  let lastError;
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (i < maxRetries - 1) {
        await sleep(delayMs * (i + 1));
      }
    }
  }
  throw lastError;
};

module.exports = {
  generateTimestampDir,
  ensureDir,
  getWorkDir,
  parseSrtTime,
  toSrtTime,
  formatTime,
  parseSrt,
  generateSrt,
  sleep,
  getExtension,
  getBaseName,
  readJsonFile,
  writeJsonFile,
  retry
};