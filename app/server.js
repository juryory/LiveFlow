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
const {
  redirectSettingsPageIfUnauthorized,
  requireSettingsAuth,
  ensureInitialPassword
} = require('../utils/settingsAuth');
const { validateRequiredEnv } = require('../utils/envValidator');
const { startCleanupScheduler } = require('../utils/cleanupScheduler');

// Endpoints that must remain reachable without an authenticated session.
// Paths are relative to the /api mount point.
const AUTH_EXEMPT_API_PATHS = new Set([
  '/settings/auth/status',
  '/settings/auth/login',
  '/settings/auth/logout'
]);

// 创建Express应用
const app = express();

// CORS - 默认仅允许同源；通过 CORS_ALLOWED_ORIGINS 环境变量提供白名单
const corsAllowedOrigins = String(process.env.CORS_ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && corsAllowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
});

// 中间件
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Pages that require authentication redirect to the login page when no
// active settings session is present.
app.get('/settings.html', redirectSettingsPageIfUnauthorized, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'settings.html'));
});
app.get('/', redirectSettingsPageIfUnauthorized, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/index.html', redirectSettingsPageIfUnauthorized, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/cos-files', redirectSettingsPageIfUnauthorized, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'cos-files.html'));
});
app.get('/cos-files.html', redirectSettingsPageIfUnauthorized, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'cos-files.html'));
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// 静态文件访问 - 上传目录（需要登录）
app.use('/files', redirectSettingsPageIfUnauthorized, express.static(config.server.uploadDir));

// 路由
const uploadRoutes = require('./routes/upload');
const workflowRoutes = require('./routes/workflow');
const filesRoutes = require('./routes/files');
const settingsRoutes = require('./routes/settings');
const cosFilesRoutes = require('./routes/cos_files');

// Global API auth gate: every /api/* endpoint requires an authenticated
// settings session, except the login/logout/status endpoints used to obtain
// that session.
app.use('/api', (req, res, next) => {
  if (AUTH_EXEMPT_API_PATHS.has(req.path)) {
    return next();
  }
  return requireSettingsAuth(req, res, next);
});

app.use('/api', uploadRoutes);
app.use('/api', workflowRoutes);
app.use('/api', filesRoutes);
app.use('/api', settingsRoutes);
app.use('/api', cosFilesRoutes);

// 健康检查
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 错误处理 - 不向客户端泄露内部错误细节
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  logger.error(`服务器错误: ${err.message}\n${err.stack || ''}`);
  if (res.headersSent) {
    return next(err);
  }
  res.status(status).json({
    error: status >= 500 ? '服务器内部错误' : (err.message || '请求失败')
  });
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

    // 校验关键运行环境配置
    validateRequiredEnv(logger);

    // 首次运行生成初始管理员密码
    const initialPassword = ensureInitialPassword(config.server.dataDir);
    if (initialPassword) {
      logger.warn('=================================================');
      logger.warn('已自动生成设置页初始管理员密码（仅显示一次）：');
      logger.warn(initialPassword);
      logger.warn(`同时已写入: ${path.join(config.server.dataDir, 'initial-admin-password.txt')}`);
      logger.warn('请尽快登录设置页修改默认密码！');
      logger.warn('=================================================');
    }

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

    // 启动定期清理调度器
    startCleanupScheduler();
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
