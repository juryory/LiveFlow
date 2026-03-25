/**
 * Express服务器
 */

const express = require('express');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { initDatabase, closeDatabase } = require('./database');

// 创建Express应用
const app = express();

// 中间件
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// 静态文件访问 - 上传目录
app.use('/files', express.static(config.server.uploadDir));

// 路由
const uploadRoutes = require('./routes/upload');
const workflowRoutes = require('./routes/workflow');
const filesRoutes = require('./routes/files');

app.use('/api', uploadRoutes);
app.use('/api', workflowRoutes);
app.use('/api', filesRoutes);

// 健康检查
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 主页
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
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