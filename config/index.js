const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

module.exports = {
  // 服务器配置
  server: {
    port: parseInt(process.env.PORT) || 3000,
    uploadDir: path.join(__dirname, '..', 'upload'),
    dataDir: path.join(__dirname, '..', 'data')
  },

  // 腾讯云配置
  tencent: {
    secretId: process.env.TENCENT_SECRET_ID,
    secretKey: process.env.TENCENT_SECRET_KEY,
    region: process.env.TENCENT_REGION || 'ap-guangzhou'
  },

  // COS配置
  cos: {
    bucket: process.env.COS_BUCKET,
    region: process.env.COS_REGION || 'ap-guangzhou'
  },

  // ASR配置
  asr: {
    engineModelType: process.env.ASR_ENGINE_MODEL_TYPE || '16k_zh'
  },

  // 阿里云配置
  aliyun: {
    apiKey: process.env.ALIYUN_API_KEY,
    baseUrl: process.env.ALIYUN_BASE_URL || 'https://dashscope.aliyuncs.com/api/v1'
  },

  // 字幕拆分配置
  srtSplit: {
    segmentMinutes: parseInt(process.env.SRT_SEGMENT_MINUTES) || 20,
    overlapMinutes: parseInt(process.env.SRT_OVERLAP_MINUTES) || 1
  },

  // AI调用配置
  ai: {
    temperature: parseFloat(process.env.AI_TEMPERATURE) || 0.7,
    topP: parseFloat(process.env.AI_TOP_P) || 0.8,
    maxTokens: parseInt(process.env.AI_MAX_TOKENS) || 4096,
    retryCount: parseInt(process.env.AI_RETRY_COUNT) || 3,
    retryDelay: parseInt(process.env.AI_RETRY_DELAY) || 1000
  }
};