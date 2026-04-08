/**
 * Validate critical configuration on server startup.
 *
 * Checks both database-stored settings and process.env values via the
 * shared settingsStore so users can supply credentials either way. Missing
 * values are logged as warnings (the related features will fail at runtime
 * with a clearer error) rather than aborting startup, because the settings
 * page can also be used to fill them in interactively after first launch.
 */

const { settingsStore } = require('../config/settingsStore');

const REQUIRED_KEYS = [
  {
    key: 'TENCENT_SECRET_ID',
    feature: '腾讯云 ASR / COS'
  },
  {
    key: 'TENCENT_SECRET_KEY',
    feature: '腾讯云 ASR / COS'
  },
  {
    key: 'COS_BUCKET',
    feature: 'COS 上传'
  }
];

function validateRequiredEnv(logger) {
  const missing = [];
  for (const item of REQUIRED_KEYS) {
    const value = settingsStore.get(item.key, '');
    if (!value) {
      missing.push(item);
    }
  }

  if (missing.length === 0) {
    return { ok: true, missing: [] };
  }

  logger.warn('========== 配置检查 ==========');
  logger.warn('以下关键配置项尚未填写，相关功能将不可用：');
  for (const item of missing) {
    logger.warn(`  - ${item.key} (${item.feature})`);
  }
  logger.warn('请在设置页或环境变量中补全后重启服务。');
  logger.warn('==============================');

  return { ok: false, missing };
}

module.exports = {
  validateRequiredEnv,
  REQUIRED_KEYS
};
