/**
 * Express服务器
 */

const express = require('express');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const config = require('../config');
const logger = require('../utils/logger');
const { initDatabase, closeDatabase, settingsOps } = require('./database');
const { settingsStore } = require('../config/settingsStore');
const { redirectSettingsPageIfUnauthorized } = require('../utils/settingsAuth');

// 创建Express应用
const app = express();

// 中间件
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.get('/settings.html', redirectSettingsPageIfUnauthorized, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'settings.html'));
});
app.use(express.static(path.join(__dirname, 'public')));

// 静态文件访问 - 上传目录
app.use('/files', express.static(config.server.uploadDir));

// 路由
const uploadRoutes = require('./routes/upload');
const workflowRoutes = require('./routes/workflow');
const filesRoutes = require('./routes/files');
const settingsRoutes = require('./routes/settings');
const cosFilesRoutes = require('./routes/cos_files');

app.use('/api', uploadRoutes);
app.use('/api', workflowRoutes);
app.use('/api', filesRoutes);
app.use('/api', settingsRoutes);
app.use('/api', cosFilesRoutes);

// 健康检查
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 主页
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// COS文件浏览页
app.get('/cos-files', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'cos-files.html'));
});

// 错误处理
app.use((err, req, res, next) => {
  logger.error(`服务器错误: ${err.message}`);
  res.status(500).json({ error: err.message });
});

/**
 * 启动服务器
 */
const startServer = async () => {
  try {
    // 初始化数据库
    await initDatabase();
    logger.info('数据库初始化完成');

    // 从数据库加载设置到内存缓存
    settingsStore.init(settingsOps);
    logger.info('设置加载完成');

    // 应用 FFmpeg 路径（如果已配置）
    const ffmpegPath = config.tools.ffmpegPath;
    if (ffmpegPath) {
      ffmpeg.setFfmpegPath(ffmpegPath);
      logger.info(`FFmpeg 路径已设置: ${ffmpegPath}`);
    }

    // 启动HTTP服务器
    const PORT = config.server.port;
    app.listen(PORT, () => {
      logger.info(`服务器已启动: http://localhost:${PORT}`);
      logger.info(`上传目录: ${config.server.uploadDir}`);
      logger.info(`数据目录: ${config.server.dataDir}`);
    });
  } catch (err) {
    logger.error(`启动失败: ${err.message}`);
    process.exit(1);
  }
};

// 优雅关闭
process.on('SIGINT', () => {
  logger.info('正在关闭服务器...');
  closeDatabase();
  process.exit(0);
});

process.on('SIGTERM', () => {
  logger.info('正在关闭服务器...');
  closeDatabase();
  process.exit(0);
});

// 启动服务器
startServer();

module.exports = app;
