/** Validate the settings needed before starting any COS upload. */
function requireCosConfiguration(configuration = require('../config')) {
  require('../app/canvas/managed').requireActive();
  const cos = configuration?.cos || {};
  const tencent = configuration?.tencent || {};
  const fields = [
    ['COS_BUCKET', 'bucket', cos.bucket],
    ['COS_REGION', 'region', cos.region],
    ['TENCENT_SECRET_ID', 'secretId', tencent.secretId],
    ['TENCENT_SECRET_KEY', 'secretKey', tencent.secretKey]
  ];
  const missingKeys = [];
  const snapshot = {};
  for (const [key, property, value] of fields) {
    if (typeof value !== 'string' || !value.trim()) missingKeys.push(key);
    else snapshot[property] = value.trim();
  }
  if (missingKeys.length) {
    throw Object.assign(new Error(`腾讯云 COS 配置缺失：${missingKeys.join('、')}。请在 config/.env 或原版 LiveFlow 设置页补全后重启画布服务。`), {
      status: 400,
      code: 'COS_CONFIGURATION_MISSING',
      missingKeys
    });
  }
  return snapshot;
}

module.exports = {requireCosConfiguration};
