/**
 * 上传路由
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
const { taskOps, initDatabase } = require('../database');
const { ensureDir, generateTimestampDir } = require('../../utils/helpers');

const router = express.Router();

// 数据库初始化标志
let dbInitialized = false;

/**
 * 确保数据库已初始化
 */
const ensureDbInit = async () => {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
};

// 配置multer存储
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const timestamp = generateTimestampDir();
    const workDir = path.join(config.server.uploadDir, timestamp);
    ensureDir(workDir);
    req.uploadTimestamp = timestamp;
    cb(null, workDir);
  },
  filename: (req, file, cb) => {
    // 保留原始文件名
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    cb(null, originalName);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024  // 2GB限制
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

/**
 * POST /api/upload
 * 上传视频文件
 */
router.post('/upload', upload.single('video'), async (req, res) => {
  try {
    await ensureDbInit();

    if (!req.file) {
      return res.status(400).json({ error: '未找到上传文件' });
    }

    const taskId = uuidv4();
    const videoName = req.file.filename;
    const videoPath = req.file.path;

    // 创建任务记录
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

/**
 * POST /api/url
 * 通过URL下载视频
 */
router.post('/url', async (req, res) => {
  try {
    await ensureDbInit();

    const { url } = req.body;

    if (!url) {
      return res.status(400).json({ error: '请提供视频URL' });
    }

    const taskId = uuidv4();
    const timestamp = generateTimestampDir();
    const workDir = path.join(config.server.uploadDir, timestamp);
    ensureDir(workDir);

    // 从URL提取文件名
    const urlPath = new URL(url).pathname;
    let fileName = path.basename(urlPath) || `video_${timestamp}.mp4`;

    // 确保有扩展名
    if (!path.extname(fileName)) {
      fileName += '.mp4';
    }

    const videoPath = path.join(workDir, fileName);

    logger.info(`开始下载: ${url}`, taskId);

    const ytdlpBin = config.tools.ytdlpPath;

    if (ytdlpBin) {
      // 使用 yt-dlp 下载
      logger.info(`使用 yt-dlp 下载: ${ytdlpBin}`, taskId);
      await new Promise((resolve, reject) => {
        let stderrOutput = '';
        const proc = spawn(ytdlpBin, ['-o', videoPath, url]);
        proc.stderr.on('data', (data) => {
          const chunk = data.toString().trim();
          stderrOutput += `${chunk}\n`;
          logger.debug(`yt-dlp: ${chunk}`, taskId);
        });
        proc.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            const detail = stderrOutput.trim();
            reject(new Error(detail ? `yt-dlp 退出码: ${code} | ${detail}` : `yt-dlp 退出码: ${code}`));
          }
        });
        proc.on('error', reject);
      });
    } else {
      // 使用 axios 直接下载
      const response = await axios({
        method: 'get',
        url,
        responseType: 'stream'
      });

      const writer = fs.createWriteStream(videoPath);
      response.data.pipe(writer);

      await new Promise((resolve, reject) => {
        writer.on('finish', resolve);
        writer.on('error', reject);
      });
    }

    // 创建任务记录
    taskOps.create(taskId, fileName, videoPath);

    logger.info(`下载完成: ${fileName}`, taskId);

    res.json({
      success: true,
      taskId,
      videoName: fileName,
      videoPath,
      message: '文件下载成功'
    });
  } catch (err) {
    logger.error(`下载失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/tasks
 * 获取任务列表
 */
router.get('/tasks', async (req, res) => {
  try {
    await ensureDbInit();

    const limit = parseInt(req.query.limit) || 50;
    const offset = parseInt(req.query.offset) || 0;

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

/**
 * GET /api/tasks/:id
 * 获取任务详情
 */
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

/**
 * DELETE /api/tasks/:id
 * 删除任务
 */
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
