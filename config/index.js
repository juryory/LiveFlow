const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { settingsStore: s } = require('./settingsStore');

module.exports = {
  // 服务器配置
  get server() {
    return {
      port: parseInt(s.get('PORT', 3000)),
      uploadDir: path.join(__dirname, '..', 'upload'),
      dataDir: path.join(__dirname, '..', 'data')
    };
  },

  // 腾讯云配置
  get tencent() {
    return {
      secretId: s.get('TENCENT_SECRET_ID'),
      secretKey: s.get('TENCENT_SECRET_KEY'),
      region: s.get('TENCENT_REGION', 'ap-guangzhou')
    };
  },

  // COS配置
  get cos() {
    return {
      bucket: s.get('COS_BUCKET'),
      region: s.get('COS_REGION', 'ap-guangzhou')
    };
  },

  // ASR配置
  get asr() {
    return {
      engineModelType: s.get('ASR_ENGINE_MODEL_TYPE', '16k_zh')
    };
  },

  // 阿里云配置
  get aliyun() {
    return {
      apiKey: s.get('ALIYUN_API_KEY'),
      baseUrl: s.get('ALIYUN_BASE_URL', 'https://dashscope.aliyuncs.com/api/v1')
    };
  },

  // 字幕拆分配置
  get srtSplit() {
    return {
      segmentMinutes: parseInt(s.get('SRT_SEGMENT_MINUTES', 20)),
      overlapMinutes: parseInt(s.get('SRT_OVERLAP_MINUTES', 1))
    };
  },

  // AI调用配置
  get ai() {
    return {
      temperature: parseFloat(s.get('AI_TEMPERATURE', 0.7)),
      topP: parseFloat(s.get('AI_TOP_P', 0.8)),
      maxTokens: parseInt(s.get('AI_MAX_TOKENS', 4096)),
      textTimeoutMs: parseInt(s.get('AI_TEXT_TIMEOUT_MS', 600000)),
      retryCount: parseInt(s.get('AI_RETRY_COUNT', 3)),
      retryDelay: parseInt(s.get('AI_RETRY_DELAY', 1000)),
      summaryConcurrency: parseInt(s.get('AI_SUMMARY_CONCURRENCY', 10))
    };
  },

  // 工具路径配置
  get tools() {
    return {
      ffmpegPath: s.get('FFMPEG_PATH', ''),
      ytdlpPath: s.get('YTDLP_PATH', '')
    };
  }
};
