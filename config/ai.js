/**
 * AI模型配置
 * 支持多云厂商切换，所有配置从环境变量读取
 */

// AI提供商配置
const providers = {
  tencent: {
    authType: 'tencent',
    // 腾讯云使用 SecretId 作为 Authorization header
    getAuthHeader: (secretId) => `Bearer ${secretId}`
  },
  aliyun: {
    authType: 'aliyun',
    // 阿里云使用 API-Key 作为 Authorization header
    getAuthHeader: (apiKey) => `Bearer ${apiKey}`
  }
};

/**
 * 获取模型配置
 * @param {string} prefix - 环境变量前缀 (MODEL_A, MODEL_B, MODEL_C)
 */
const getModelConfig = (prefix) => {
  const provider = process.env[`${prefix}_PROVIDER`] || 'tencent';
  const model = process.env[`${prefix}_NAME`] || 'hunyuan-lite';
  const baseUrl = process.env[`${prefix}_BASE_URL`] || 'https://api.hunyuan.cloud.tencent.com/v1';

  const providerConfig = providers[provider];
  if (!providerConfig) {
    throw new Error(`Unknown AI provider: ${provider}`);
  }

  return {
    provider,
    model,
    baseUrl,
    authType: providerConfig.authType
  };
};

// Model-A: 用于分段总结、时间轴、短视频打点
const modelA = getModelConfig('MODEL_A');

// Model-B: 用于公众号文章、生图文章
const modelB = getModelConfig('MODEL_B');

// Model-C: 用于生成配图（图片生成模型）
const modelC = getModelConfig('MODEL_C');

/**
 * 获取认证头
 * @param {string} provider - 提供商
 * @returns {object} 认证头对象
 */
const getAuthHeaders = (provider) => {
  const config = require('./index');
  const providerConfig = providers[provider];

  if (provider === 'tencent') {
    return {
      'Authorization': providerConfig.getAuthHeader(config.tencent.secretId),
      'Content-Type': 'application/json'
    };
  } else if (provider === 'aliyun') {
    return {
      'Authorization': providerConfig.getAuthHeader(config.aliyun.apiKey),
      'Content-Type': 'application/json'
    };
  }

  return { 'Content-Type': 'application/json' };
};

module.exports = {
  modelA,
  modelB,
  modelC,
  providers,
  getModelConfig,
  getAuthHeaders
};