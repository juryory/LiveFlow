/**
 * 定期清理
 * 删除一周前的临时文件
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { listCosFiles, deleteFromCos, COS_ROOT_PREFIX } = require('./02_upload_cos');

/**
 * 获取一周前的时间戳
 */
const getOneWeekAgo = () => {
  const now = new Date();
  now.setDate(now.getDate() - 7);
  return now;
};

/**
 * 检查目录名是否超过一周
 * 目录名格式: yyyymmdd_hhmmss
 */
const isDirectoryExpired = (dirName) => {
  const match = dirName.match(/^(\d{4})(\d{2})(\d{2})_/);
  if (!match) return false;

  const year = parseInt(match[1]);
  const month = parseInt(match[2]) - 1;
  const day = parseInt(match[3]);
  const dirDate = new Date(year, month, day);

  return dirDate < getOneWeekAgo();
};

/**
 * 清理本地文件
 * @param {string} baseDir - 基础目录
 * @param {string} taskId - 任务ID
 * @returns {Promise<number>} 删除的目录数量
 */
const cleanupLocal = async (baseDir = null, taskId = null) => {
  const uploadDir = baseDir || config.server.uploadDir;

  logger.step('清理本地文件', 'start', taskId);
  logger.info(`扫描目录: ${uploadDir}`, taskId);

  if (!fs.existsSync(uploadDir)) {
    logger.info('目录不存在，无需清理', taskId);
    return 0;
  }

  const dirs = fs.readdirSync(uploadDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  let deletedCount = 0;

  for (const dir of dirs) {
    if (isDirectoryExpired(dir)) {
      const dirPath = path.join(uploadDir, dir);

      try {
        fs.rmSync(dirPath, { recursive: true, force: true });
        logger.info(`已删除: ${dir}`, taskId);
        deletedCount++;
      } catch (err) {
        logger.error(`删除失败 ${dir}: ${err.message}`, taskId);
      }
    }
  }

  logger.step('清理本地文件', 'complete', taskId);
  logger.success(`删除了 ${deletedCount} 个过期目录`, taskId);

  return deletedCount;
};

/**
 * 清理COS文件
 * @param {string} taskId - 任务ID
 * @returns {Promise<number>} 删除的文件数量
 */
const cleanupCos = async (taskId = null) => {
  logger.step('清理COS文件', 'start', taskId);

  try {
    const files = await listCosFiles(COS_ROOT_PREFIX, taskId);
    const oneWeekAgo = getOneWeekAgo();
    let deletedCount = 0;

    for (const file of files) {
      // 检查目录名是否过期
      const parts = String(file.Key || '').split('/');
      const dirName = parts.length >= 3 ? parts[2] : parts[0];
      if (isDirectoryExpired(dirName)) {
        try {
          await deleteFromCos(file.Key, taskId);
          deletedCount++;
        } catch (err) {
          logger.error(`删除COS文件失败 ${file.Key}: ${err.message}`, taskId);
        }
      }
    }

    logger.step('清理COS文件', 'complete', taskId);
    logger.success(`删除了 ${deletedCount} 个COS文件`, taskId);

    return deletedCount;
  } catch (err) {
    logger.error(`清理COS失败: ${err.message}`, taskId);
    return 0;
  }
};

/**
 * 执行完整清理
 * @param {string} taskId - 任务ID
 * @returns {Promise<object>} 清理结果
 */
const cleanup = async (taskId = null) => {
  logger.info('开始定期清理任务', taskId);

  const localDeleted = await cleanupLocal(null, taskId);
  const cosDeleted = await cleanupCos(taskId);

  const result = {
    localDeleted,
    cosDeleted,
    timestamp: new Date().toISOString()
  };

  logger.info('清理任务完成', taskId);
  return result;
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);

  const onlyLocal = args.includes('--local');
  const onlyCos = args.includes('--cos');

  if (onlyLocal) {
    cleanupLocal()
      .then(count => {
        console.log(`删除了 ${count} 个本地目录`);
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  } else if (onlyCos) {
    cleanupCos()
      .then(count => {
        console.log(`删除了 ${count} 个COS文件`);
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  } else {
    cleanup()
      .then(result => {
        console.log('清理结果:', JSON.stringify(result, null, 2));
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  }
}

module.exports = {
  cleanup,
  cleanupLocal,
  cleanupCos,
  isDirectoryExpired
};
