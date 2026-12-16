const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { settingsStore: s } = require('./settingsStore');
const { normalizeImageSize } = require('./imageSize');

module.exports = {
  // 服务器配置
  get server() {
    return {
      port: parseInt(s.get('PORT', 3000)),
      uploadDir: require('./runtime').runtime().uploadDir,
      dataDir: require('./runtime').runtime().dataDir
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
      engineModelType: s.get('ASR_ENGINE_MODEL_TYPE', '16k_zh'),
      // 单次 API 请求超时（秒）。SDK 默认不限，请求挂住会让轮询循环静默卡死
      reqTimeoutSec: parseInt(s.get('ASR_REQ_TIMEOUT_SEC', 30)) || 30,
      pollIntervalMs: parseInt(s.get('ASR_POLL_INTERVAL_MS', 5000)) || 5000,
      // 轮询总时长上限，默认 2 小时：与 COS 预签名 URL 的有效期一致，
      // 超过这个点腾讯云也拉不到音频了，再等没有意义
      maxWaitMs: parseInt(s.get('ASR_MAX_WAIT_MS', 2 * 60 * 60 * 1000)) || 2 * 60 * 60 * 1000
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
      maxTokens: parseInt(s.get('AI_MAX_TOKENS', 312000)),
      textTimeoutMs: parseInt(s.get('AI_TEXT_TIMEOUT_MS', 600000)),
      imageTimeoutMs: parseInt(s.get('AI_IMAGE_TIMEOUT_MS', 300000)),
      // HTML 长图输出很长，普通 4096 会截断；单独放开上限
      htmlMaxTokens: parseInt(s.get('HTML_MAX_TOKENS', 312000)),
      retryCount: parseInt(s.get('AI_RETRY_COUNT', 3)),
      retryDelay: parseInt(s.get('AI_RETRY_DELAY', 1000)),
      summaryConcurrency: parseInt(s.get('AI_SUMMARY_CONCURRENCY', 20)),
      // 生图尺寸：普通配图 / 生图文章配图 各一份，非法值自动回退，避免脏值导致生图崩溃
      imageSizeCover: normalizeImageSize(s.get('IMAGE_SIZE_COVER', '1024x1024'), '1024x1024'),
      imageSizeImageArticle: normalizeImageSize(s.get('IMAGE_SIZE_IMAGE_ARTICLE', '1024x1536'), '1024x1536')
    };
  },

  // 工具路径配置
  get tools() {
    return {
      ffmpegPath: s.get('FFMPEG_PATH', ''),
      ytdlpPath: s.get('YTDLP_PATH', ''),
      // 无头浏览器可执行文件，用于把 HTML 长图整页截图为 PNG（puppeteer-core）
      chromePath: s.get('CHROME_PATH', '')
    };
  },

  // 音频降噪配置
  get audio() {
    const modelPath = s.get('RNNOISE_MODEL_PATH', '')
      || path.join(__dirname, '..', 'assets', 'rnnoise', 'sh.rnnn');
    // mix: -1~1，1=完全降噪，越低保留越多原始声音（更自然）
    let mix = parseFloat(s.get('AUDIO_DENOISE_MIX', 0.85));
    if (!Number.isFinite(mix)) mix = 0.85;
    mix = Math.max(-1, Math.min(1, mix));
    return {
      denoiseEngine: s.get('AUDIO_DENOISE_ENGINE', 'rnnoise'),
      rnnoiseModelPath: modelPath,
      denoiseMix: mix,
      deepfilterBin: s.get('DEEPFILTER_BIN', ''),
      deepfilterAttenLimit: parseInt(s.get('DEEPFILTER_ATTEN_LIMIT', 0)) || 0,
      deepfilterTimeoutMs: parseInt(s.get('DEEPFILTER_TIMEOUT_MS', 2400000)) || 2400000,
      deepfilterSegmentSeconds: Math.max(5, Math.min(300, parseInt(s.get('DEEPFILTER_SEGMENT_SECONDS', 30)) || 30)),
      // 有效音频片段的最大并发数；默认 2，给同时运行的主工作流保留资源。
      deepfilterChunks: Math.max(1, Math.min(4, parseInt(s.get('DEEPFILTER_CHUNKS', 2)) || 2)),
      highpass: parseInt(s.get('AUDIO_HIGHPASS', 120)),
      lowpass: parseInt(s.get('AUDIO_LOWPASS', 13000))
    };
  }
};
