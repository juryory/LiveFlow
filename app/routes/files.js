/**
 * File browsing routes.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const config = require('../../config');
const logger = require('../../utils/logger');
const { sendError } = require('../../utils/httpErrors');

const router = express.Router();

const SAFE_FOLDER_NAME = /^[A-Za-z0-9._-]+$/;

function resolveUploadPath(relativePath = '') {
  const uploadDir = path.resolve(config.server.uploadDir);
  const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.split('/').some((segment) => segment === '..')) {
    throw new Error('\u975e\u6cd5\u8def\u5f84');
  }
  const targetPath = path.resolve(uploadDir, normalized);
  const relative = path.relative(uploadDir, targetPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('\u975e\u6cd5\u8def\u5f84');
  }
  return targetPath;
}

function serializeDirectoryItems(relativeRoot) {
  const targetPath = resolveUploadPath(relativeRoot);

  return fs.readdirSync(targetPath, { withFileTypes: true }).map((dirent) => {
    const itemRelativePath = path.posix.join(relativeRoot.replace(/\\/g, '/'), dirent.name).replace(/^\/+/, '');
    const itemPath = path.join(targetPath, dirent.name);
    const stats = fs.statSync(itemPath);

    return {
      name: dirent.name,
      type: dirent.isDirectory() ? 'directory' : 'file',
      path: itemRelativePath,
      size: dirent.isFile() ? stats.size : null,
      modified: stats.mtime
    };
  });
}

function sendContentResponse(res, relativePath) {
  const targetPath = resolveUploadPath(relativePath);
  if (!fs.existsSync(targetPath)) {
    return res.status(404).json({ error: '\u6587\u4ef6\u6216\u76ee\u5f55\u4e0d\u5b58\u5728' });
  }

  const stats = fs.statSync(targetPath);
  if (stats.isDirectory()) {
    return res.json({
      success: true,
      isDirectory: true,
      path: relativePath,
      items: serializeDirectoryItems(relativePath)
    });
  }

  const ext = path.extname(targetPath).toLowerCase();
  const textExts = ['.txt', '.md', '.json', '.srt', '.log', '.html'];

  if (textExts.includes(ext)) {
    return res.json({
      success: true,
      isDirectory: false,
      path: relativePath,
      name: path.basename(targetPath),
      size: stats.size,
      content: fs.readFileSync(targetPath, 'utf8')
    });
  }

  return res.json({
    success: true,
    isDirectory: false,
    path: relativePath,
    name: path.basename(targetPath),
    size: stats.size,
    downloadUrl: `/files/${relativePath.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`
  });
}

router.get('/files', (req, res) => {
  try {
    const uploadDir = config.server.uploadDir;
    if (!fs.existsSync(uploadDir)) {
      return res.json({ success: true, folders: [] });
    }

    const folders = fs.readdirSync(uploadDir, { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory())
      .map((dirent) => {
        const folderPath = path.join(uploadDir, dirent.name);
        const stats = fs.statSync(folderPath);

        return {
          name: dirent.name,
          created: stats.birthtime,
          modified: stats.mtime,
          files: serializeDirectoryItems(dirent.name)
        };
      })
      .sort((left, right) => right.modified - left.modified);

    res.json({
      success: true,
      folders
    });
  } catch (err) {
    sendError(res, err, { context: '\u83b7\u53d6\u6587\u4ef6\u5217\u8868\u5931\u8d25' });
  }
});

router.get('/files/content', (req, res) => {
  try {
    const relativePath = String(req.query.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!relativePath) {
      return res.status(400).json({ error: '\u7f3a\u5c11 path \u53c2\u6570' });
    }
    return sendContentResponse(res, relativePath);
  } catch (err) {
    sendError(res, err, { context: '\u83b7\u53d6\u6587\u4ef6\u5185\u5bb9\u5931\u8d25' });
  }
});

router.get('/files-archive/:folder', (req, res) => {
  try {
    const folder = req.params.folder;
    if (!SAFE_FOLDER_NAME.test(folder)) {
      return res.status(400).json({ success: false, error: '\u975e\u6cd5\u7684\u6587\u4ef6\u5939\u540d' });
    }
    const folderPath = resolveUploadPath(folder);
    if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
      return res.status(404).json({ success: false, error: '\u6587\u4ef6\u5939\u4e0d\u5b58\u5728' });
    }

    const archiveName = `${folder}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(archiveName)}"; filename*=UTF-8''${encodeURIComponent(archiveName)}`
    );

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('warning', (err) => logger.warn(`zip \u8b66\u544a: ${err.message}`));
    archive.on('error', (err) => {
      logger.error(`zip \u6253\u5305\u5931\u8d25: ${err.message}`);
      try { res.destroy(err); } catch (_) { /* ignore */ }
    });

    archive.pipe(res);
    archive.directory(folderPath, false);
    archive.finalize();
  } catch (err) {
    if (!res.headersSent) {
      sendError(res, err, { context: '\u6253\u5305\u4efb\u52a1\u6587\u4ef6\u5931\u8d25' });
    } else {
      logger.error(`\u6253\u5305\u4efb\u52a1\u6587\u4ef6\u5931\u8d25: ${err.message}`);
      try { res.end(); } catch (_) { /* ignore */ }
    }
  }
});

router.get('/files/:folder', (req, res) => {
  try {
    const folder = req.params.folder;
    const folderPath = resolveUploadPath(folder);

    if (!fs.existsSync(folderPath)) {
      return res.status(404).json({ error: '\u6587\u4ef6\u5939\u4e0d\u5b58\u5728' });
    }

    res.json({
      success: true,
      folder,
      items: serializeDirectoryItems(folder)
    });
  } catch (err) {
    sendError(res, err, { context: '\u83b7\u53d6\u6587\u4ef6\u5939\u5185\u5bb9\u5931\u8d25' });
  }
});

router.get('/files/:folder/:filename', (req, res) => {
  try {
    const relativePath = path.posix.join(req.params.folder, req.params.filename);
    return sendContentResponse(res, relativePath);
  } catch (err) {
    sendError(res, err, { context: '\u83b7\u53d6\u6587\u4ef6\u5185\u5bb9\u5931\u8d25' });
  }
});

router.delete('/files/:folder', (req, res) => {
  try {
    const folderPath = resolveUploadPath(req.params.folder);
    if (!fs.existsSync(folderPath)) {
      return res.status(404).json({ error: '\u6587\u4ef6\u5939\u4e0d\u5b58\u5728' });
    }

    fs.rmSync(folderPath, { recursive: true, force: true });
    logger.info(`\u5df2\u5220\u9664\u6587\u4ef6\u5939: ${req.params.folder}`);

    res.json({
      success: true,
      message: '\u6587\u4ef6\u5939\u5df2\u5220\u9664'
    });
  } catch (err) {
    sendError(res, err, { context: '\u5220\u9664\u6587\u4ef6\u5939\u5931\u8d25' });
  }
});

module.exports = router;
