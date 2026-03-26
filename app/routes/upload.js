/**
 * Upload routes.
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const { spawn } = require('child_process');
const { v4: uuidv4 } = require('uuid');
const config = require('../../config');
const logger = require('../../utils/logger');
const logBus = require('../../utils/logBus');
const { taskOps, initDatabase } = require('../database');
const { ensureDir, generateTimestampDir } = require('../../utils/helpers');

const router = express.Router();

let dbInitialized = false;

const ensureDbInit = async () => {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
};

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const timestamp = generateTimestampDir();
    const workDir = path.join(config.server.uploadDir, timestamp);
    ensureDir(workDir);
    req.uploadTimestamp = timestamp;
    cb(null, workDir);
  },
  filename: (req, file, cb) => {
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    cb(null, originalName);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 30 * 1024 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    const allowedExts = ['.mp4', '.mov', '.avi', '.mkv', '.flv', '.wmv', '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'];
    const ext = path.extname(file.originalname).toLowerCase();

    if (allowedExts.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`不支持的文件类型: ${ext}`));
    }
  }
});

function collectProcessOutput(stream, onLine) {
  if (!stream) return;

  let buffer = '';
  stream.on('data', (data) => {
    buffer += data.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    lines.map((line) => line.trim()).filter(Boolean).forEach(onLine);
  });

  stream.on('end', () => {
    const line = buffer.trim();
    if (line) onLine(line);
  });
}

function parsePercent(line) {
  const match = String(line).match(/(\d+(?:\.\d+)?)%/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function downloadWithYtDlp(ytdlpBin, outputPath, url, taskId) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ytdlpBin, ['--newline', '--no-warnings', '-o', outputPath, url], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    let stdoutOutput = '';
    let stderrOutput = '';
    let lastProgress = -1;

    const handleLine = (line, source) => {
      if (source === 'stdout') {
        stdoutOutput += `${line}\n`;
      } else {
        stderrOutput += `${line}\n`;
      }

      const progress = parsePercent(line);
      if (progress !== null && Math.floor(progress) !== lastProgress) {
        lastProgress = Math.floor(progress);
        logger.progress('下载', progress, taskId, line);
        return;
      }

      logger.info(`yt-dlp ${source}: ${line}`, taskId);
    };

    collectProcessOutput(proc.stdout, (line) => handleLine(line, 'stdout'));
    collectProcessOutput(proc.stderr, (line) => handleLine(line, 'stderr'));

    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      const detail = [stderrOutput.trim(), stdoutOutput.trim()].filter(Boolean).join(' | ');
      reject(new Error(detail ? `yt-dlp 退出码: ${code} | ${detail}` : `yt-dlp 退出码: ${code}`));
    });

    proc.on('error', reject);
  });
}

async function downloadWithAxios(videoPath, url, taskId) {
  const response = await axios({
    method: 'get',
    url,
    responseType: 'stream'
  });

  const total = Number(response.headers['content-length']) || 0;
  let downloaded = 0;
  let lastProgress = -1;

  response.data.on('data', (chunk) => {
    downloaded += chunk.length;
    if (!total) return;

    const progress = Math.round((downloaded / total) * 100);
    if (progress !== lastProgress) {
      lastProgress = progress;
      logger.progress('下载', progress, taskId, `已下载 ${progress}%`);
    }
  });

  const writer = fs.createWriteStream(videoPath);
  response.data.pipe(writer);

  await new Promise((resolve, reject) => {
    writer.on('finish', resolve);
    writer.on('error', reject);
  });
}

async function processUrlDownload(taskId, fileName, videoPath, url) {
  logger.info(`开始下载: ${url}`, taskId);

  const ytdlpBin = config.tools.ytdlpPath;
  if (ytdlpBin) {
    logger.info(`使用 yt-dlp 下载: ${ytdlpBin}`, taskId);
    await downloadWithYtDlp(ytdlpBin, videoPath, url, taskId);
  } else {
    logger.info('使用直连下载', taskId);
    await downloadWithAxios(videoPath, url, taskId);
  }

  taskOps.update(taskId, {
    video_name: fileName,
    video_path: videoPath,
    status: 'pending',
    current_step: null,
    progress: 0,
    error_message: null
  });
  logger.progress('下载', 100, taskId, '下载完成');
  logger.info(`下载完成: ${fileName}`, taskId);
  logBus.emit(taskId, { type: 'download_complete', taskId, videoName: fileName });
}

router.post('/upload', upload.single('video'), async (req, res) => {
  try {
    await ensureDbInit();

    if (!req.file) {
      return res.status(400).json({ error: '未找到上传文件' });
    }

    const taskId = uuidv4();
    const videoName = req.file.filename;
    const videoPath = req.file.path;

    taskOps.create(taskId, videoName, videoPath);
    logger.info(`文件已上传: ${videoName}`, taskId);

    res.json({
      success: true,
      taskId,
      videoName,
      videoPath,
      message: '文件上传成功'
    });
  } catch (err) {
    logger.error(`上传失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.post('/url', async (req, res) => {
  try {
    await ensureDbInit();

    const { url } = req.body;
    if (!url) {
      return res.status(400).json({ error: '请提供视频 URL' });
    }

    const taskId = uuidv4();
    const timestamp = generateTimestampDir();
    const workDir = path.join(config.server.uploadDir, timestamp);
    ensureDir(workDir);

    const urlPath = new URL(url).pathname;
    let fileName = path.basename(urlPath) || `video_${timestamp}.mp4`;
    if (!path.extname(fileName)) {
      fileName += '.mp4';
    }

    const videoPath = path.join(workDir, fileName);

    taskOps.create(taskId, fileName, videoPath, {
      workDir,
      statePath: path.join(workDir, 'workflow-state.json'),
      runMode: 'download'
    });
    taskOps.update(taskId, {
      status: 'processing',
      current_step: '下载',
      progress: 0,
      error_message: null
    });

    setImmediate(async () => {
      try {
        await processUrlDownload(taskId, fileName, videoPath, url);
      } catch (err) {
        taskOps.update(taskId, {
          status: 'failed',
          current_step: '下载',
          error_message: err.message
        });
        logger.error(`下载失败: ${err.message}`, taskId);
        logBus.emit(taskId, { type: 'download_failed', taskId, error: err.message });
      }
    });

    res.json({
      success: true,
      taskId,
      videoName: fileName,
      videoPath,
      message: '下载任务已开始'
    });
  } catch (err) {
    logger.error(`下载失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks', async (req, res) => {
  try {
    await ensureDbInit();

    const limit = parseInt(req.query.limit, 10) || 50;
    const offset = parseInt(req.query.offset, 10) || 0;
    const tasks = taskOps.getAll(limit, offset);

    res.json({
      success: true,
      tasks,
      count: tasks.length
    });
  } catch (err) {
    logger.error(`获取任务列表失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks/:id', async (req, res) => {
  try {
    await ensureDbInit();

    const { id } = req.params;
    const task = taskOps.get(id);

    if (!task) {
      return res.status(404).json({ error: '任务不存在' });
    }

    res.json({
      success: true,
      task
    });
  } catch (err) {
    logger.error(`获取任务详情失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id', async (req, res) => {
  try {
    await ensureDbInit();

    const { id } = req.params;
    const task = taskOps.get(id);

    if (!task) {
      return res.status(404).json({ error: '任务不存在' });
    }

    taskOps.delete(id);
    logger.info(`任务已删除: ${id}`);

    res.json({
      success: true,
      message: '任务已删除'
    });
  } catch (err) {
    logger.error(`删除任务失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
