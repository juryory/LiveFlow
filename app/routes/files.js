/**
 * 文件查看路由
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const config = require('../../config');
const logger = require('../../utils/logger');

const router = express.Router();

/**
 * GET /api/files
 * 列出所有文件夹
 */
router.get('/files', (req, res) => {
  try {
    const uploadDir = config.server.uploadDir;

    if (!fs.existsSync(uploadDir)) {
      return res.json({ success: true, folders: [] });
    }

    const folders = fs.readdirSync(uploadDir, { withFileTypes: true })
      .filter(dirent => dirent.isDirectory())
      .map(dirent => {
        const folderPath = path.join(uploadDir, dirent.name);
        const stats = fs.statSync(folderPath);

        // 获取文件夹内的文件列表
        const files = fs.readdirSync(folderPath, { withFileTypes: true })
          .filter(f => f.isFile() || f.isDirectory())
          .map(f => ({
            name: f.name,
            type: f.isDirectory() ? 'directory' : 'file',
            path: path.join(dirent.name, f.name)
          }));

        return {
          name: dirent.name,
          created: stats.birthtime,
          modified: stats.mtime,
          files
        };
      })
      .sort((a, b) => b.modified - a.modified);

    res.json({
      success: true,
      folders
    });
  } catch (err) {
    logger.error(`获取文件列表失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/files/:folder
 * 获取文件夹内容
 */
router.get('/files/:folder', (req, res) => {
  try {
    const { folder } = req.params;
    const folderPath = path.join(config.server.uploadDir, folder);

    if (!fs.existsSync(folderPath)) {
      return res.status(404).json({ error: '文件夹不存在' });
    }

    const items = fs.readdirSync(folderPath, { withFileTypes: true })
      .map(dirent => {
        const itemPath = path.join(folderPath, dirent.name);
        const stats = fs.statSync(itemPath);

        return {
          name: dirent.name,
          type: dirent.isDirectory() ? 'directory' : 'file',
          path: path.join(folder, dirent.name),
          size: dirent.isFile() ? stats.size : null,
          modified: stats.mtime
        };
      });

    res.json({
      success: true,
      folder,
      items
    });
  } catch (err) {
    logger.error(`获取文件夹内容失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/files/:folder/:filename
 * 获取文件内容
 */
router.get('/files/:folder/:filename', (req, res) => {
  try {
    const { folder, filename } = req.params;
    const filePath = path.join(config.server.uploadDir, folder, filename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '文件不存在' });
    }

    // 检查是否是目录
    const stats = fs.statSync(filePath);
    if (stats.isDirectory()) {
      // 列出目录内容
      const items = fs.readdirSync(filePath, { withFileTypes: true })
        .map(dirent => ({
          name: dirent.name,
          type: dirent.isDirectory() ? 'directory' : 'file',
          path: path.join(folder, filename, dirent.name)
        }));

      return res.json({
        success: true,
        isDirectory: true,
        path: path.join(folder, filename),
        items
      });
    }

    // 读取文本文件内容
    const ext = path.extname(filename).toLowerCase();
    const textExts = ['.txt', '.md', '.json', '.srt', '.log'];

    if (textExts.includes(ext)) {
      const content = fs.readFileSync(filePath, 'utf8');
      return res.json({
        success: true,
        isDirectory: false,
        path: path.join(folder, filename),
        name: filename,
        size: stats.size,
        content
      });
    }

    // 其他文件类型，返回文件信息
    res.json({
      success: true,
      isDirectory: false,
      path: path.join(folder, filename),
      name: filename,
      size: stats.size,
      downloadUrl: `/files/${folder}/${filename}`
    });
  } catch (err) {
    logger.error(`获取文件内容失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/files/:folder
 * 删除文件夹
 */
router.delete('/files/:folder', (req, res) => {
  try {
    const { folder } = req.params;
    const folderPath = path.join(config.server.uploadDir, folder);

    if (!fs.existsSync(folderPath)) {
      return res.status(404).json({ error: '文件夹不存在' });
    }

    fs.rmSync(folderPath, { recursive: true, force: true });

    logger.info(`已删除文件夹: ${folder}`);

    res.json({
      success: true,
      message: '文件夹已删除'
    });
  } catch (err) {
    logger.error(`删除文件夹失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;