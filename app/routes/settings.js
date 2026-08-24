const express = require('express');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const COS = require('cos-nodejs-sdk-v5');
const tencentcloud = require('tencentcloud-sdk-nodejs');
const config = require('../../config');
const {
  SETTINGS_SCHEMA_VERSION,
  getModelSources,
  saveModelSources,
  getTaskBindings,
  saveTaskBindings,
  migrateLegacySettings
} = require('../../config/ai');
const {
  normalizeSource,
  testConnection,
  discoverModels,
  testModel,
  isLikelyAuthError
} = require('../../config/aiProviderAdapters');
const { validateImageSize } = require('../../config/imageSize');
const { settingsStore } = require('../../config/settingsStore');
const logger = require('../../utils/logger');
const { sendError } = require('../../utils/httpErrors');
const loginThrottle = require('../../utils/loginThrottle');
const {
  normalizeStoredPassword,
  isSettingsPasswordEnabled,
  verifySettingsPassword,
  createSettingsSession,
  clearSettingsSession,
  clearAllSettingsSessions,
  attachSettingsAuthCookie,
  clearSettingsAuthCookie,
  parseCookies,
  hasValidSettingsSession,
  requireSettingsAuth
} = require('../../utils/settingsAuth');

const router = express.Router();
const StsClient = tencentcloud.sts.v20180813.Client;
const AsrClient = tencentcloud.asr.v20190614.Client;

const SECRET_KEYS = new Set([
  'TENCENT_SECRET_KEY',
  'ALIYUN_API_KEY',
  'SETTINGS_ACCESS_PASSWORD'
]);

const BASE_DEFAULTS = {
  FFMPEG_PATH: '',
  CHROME_PATH: '',
  YTDLP_PATH: '',
  PORT: '3000',
  TENCENT_SECRET_ID: '',
  TENCENT_SECRET_KEY: '',
  TENCENT_REGION: 'ap-guangzhou',
  COS_BUCKET: '',
  COS_REGION: 'ap-guangzhou',
  ASR_ENGINE_MODEL_TYPE: '16k_zh',
  ASR_REQ_TIMEOUT_SEC: '30',
  ASR_POLL_INTERVAL_MS: '5000',
  ASR_MAX_WAIT_MS: '7200000',
  MODEL_A_PROVIDER: 'tencent',
  MODEL_A_NAME: 'hunyuan-lite',
  MODEL_A_BASE_URL: 'https://api.hunyuan.cloud.tencent.com/v1',
  MODEL_B_PROVIDER: 'tencent',
  MODEL_B_NAME: 'hunyuan-pro',
  MODEL_B_BASE_URL: 'https://api.hunyuan.cloud.tencent.com/v1',
  MODEL_C_PROVIDER: 'tencent',
  MODEL_C_NAME: 'hunyuan-vision',
  MODEL_C_BASE_URL: 'https://api.hunyuan.cloud.tencent.com/v1',
  ALIYUN_API_KEY: '',
  ALIYUN_BASE_URL: 'https://dashscope.aliyuncs.com/api/v1',
  SETTINGS_ACCESS_PASSWORD: '',
  SRT_SEGMENT_MINUTES: '20',
  SRT_OVERLAP_MINUTES: '1',
  AI_TEMPERATURE: '0.7',
  AI_TOP_P: '0.8',
  AI_MAX_TOKENS: '4096',
  AI_RETRY_COUNT: '3',
  AI_RETRY_DELAY: '1000',
  AI_SUMMARY_CONCURRENCY: '10',
  AI_IMAGE_TIMEOUT_MS: '300000',
  AUDIO_DENOISE_ENGINE: 'rnnoise',
  AUDIO_DENOISE_MIX: '0.85',
  AUDIO_HIGHPASS: '120',
  AUDIO_LOWPASS: '13000',
  RNNOISE_MODEL_PATH: '',
  DEEPFILTER_BIN: '',
  DEEPFILTER_ATTEN_LIMIT: '0',
  DEEPFILTER_TIMEOUT_MS: '2400000',
  DEEPFILTER_CHUNKS: '2',
  IMAGE_SIZE_COVER: '1024x1024',
  IMAGE_SIZE_IMAGE_ARTICLE: '1024x1536'
};

// 保存时需按官方约束校验的尺寸类设置项
const IMAGE_SIZE_KEYS = new Set(['IMAGE_SIZE_COVER', 'IMAGE_SIZE_IMAGE_ARTICLE']);

function getMaskedScalarSettings() {
  const result = {};

  for (const [key, defaultValue] of Object.entries(BASE_DEFAULTS)) {
    const value = settingsStore.get(key, defaultValue);
    result[key] = SECRET_KEYS.has(key)
      ? (value ? '__SET__' : '')
      : String(value ?? defaultValue);
  }

  return result;
}

function getRawScalarSettings() {
  const result = {};

  for (const [key, defaultValue] of Object.entries(BASE_DEFAULTS)) {
    const value = settingsStore.get(key, defaultValue);
    result[key] = value !== undefined && value !== null ? String(value) : String(defaultValue);
  }

  return result;
}

function parseModelSourcesInput(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      return JSON.parse(value);
    } catch (err) {
      throw new Error('MODEL_SOURCES_JSON 不是有效 JSON');
    }
  }
  return [];
}

function parseTaskBindingsInput(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      return JSON.parse(value);
    } catch (err) {
      throw new Error('TASK_MODEL_BINDINGS_JSON 不是有效 JSON');
    }
  }
  return {};
}

function getTencentCredentialOverride(body = {}) {
  return {
    secretId: body.secretId || settingsStore.get('TENCENT_SECRET_ID', ''),
    secretKey: body.secretKey || settingsStore.get('TENCENT_SECRET_KEY', ''),
    region: body.region || settingsStore.get('TENCENT_REGION', 'ap-guangzhou')
  };
}

function createTencentCredential(override = {}) {
  const { secretId, secretKey, region } = getTencentCredentialOverride(override);
  return {
    credential: { secretId, secretKey },
    region,
    profile: {
      httpProfile: {
        endpoint: 'sts.tencentcloudapi.com'
      }
    }
  };
}

function resolveIncomingSource(rawSource) {
  const existing = getModelSources().find((item) => item.id === rawSource?.id) || null;
  return normalizeSource(rawSource || {}, existing);
}

router.get('/settings/auth/status', (req, res) => {
  res.json({
    success: true,
    enabled: isSettingsPasswordEnabled(),
    authenticated: hasValidSettingsSession(req)
  });
});

router.post('/settings/auth/login', (req, res) => {
  try {
    if (!isSettingsPasswordEnabled()) {
      return res.json({ success: true, enabled: false, authenticated: true });
    }

    const gate = loginThrottle.checkAllowed(req);
    if (!gate.allowed) {
      res.setHeader('Retry-After', String(gate.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: `登录失败次数过多，请 ${gate.retryAfterSeconds} 秒后再试`
      });
    }

    const password = req.body?.password || '';
    if (!verifySettingsPassword(password)) {
      const record = loginThrottle.recordFailure(req);
      logger.warn(`设置页登录失败 (累计 ${record.failures} 次)`);
      return res.status(401).json({ success: false, error: '密码错误' });
    }

    loginThrottle.recordSuccess(req);
    const token = createSettingsSession();
    attachSettingsAuthCookie(res, token);
    return res.json({ success: true, enabled: true, authenticated: true });
  } catch (err) {
    return sendError(res, err, { context: '登录失败' });
  }
});

router.post('/settings/auth/logout', (req, res) => {
  try {
    const cookies = parseCookies(req);
    clearSettingsSession(cookies.liveflow_settings_auth);
    clearSettingsAuthCookie(res);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.use('/settings', (req, res, next) => requireSettingsAuth(req, res, next));

router.get('/settings', (req, res) => {
  try {
    migrateLegacySettings();

    res.json({
      success: true,
      settings: {
        ...getMaskedScalarSettings(),
        SETTINGS_SCHEMA_VERSION
      },
      modelSources: getModelSources({ publicView: true }),
      taskBindings: getTaskBindings()
    });
  } catch (err) {
    sendError(res, err, { context: '获取设置失败' });
  }
});

router.post('/settings', (req, res) => {
  try {
    const updates = req.body;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ success: false, error: '无效的请求体' });
    }

    const scalarUpdates = {};
    for (const [key, value] of Object.entries(updates)) {
      if (key === 'MODEL_SOURCES_JSON' || key === 'TASK_MODEL_BINDINGS_JSON') {
        continue;
      }

      if (!(key in BASE_DEFAULTS)) {
        continue;
      }

      if (IMAGE_SIZE_KEYS.has(key)) {
        // 自定义尺寸须符合 gpt-image 官方约束，非法值直接拒绝保存
        const check = validateImageSize(value);
        if (!check.ok) {
          return res.status(400).json({ success: false, error: `图片尺寸「${value}」不合法：${check.error}` });
        }
        scalarUpdates[key] = check.value;
      } else if (SECRET_KEYS.has(key)) {
        if (key === 'SETTINGS_ACCESS_PASSWORD') {
          if (value === '__CLEAR__') {
            scalarUpdates[key] = '';
          } else if (value && value !== '__SET__') {
            scalarUpdates[key] = normalizeStoredPassword(value);
          }
        } else if (value && value !== '__SET__') {
          scalarUpdates[key] = value;
        }
      } else {
        scalarUpdates[key] = value;
      }
    }

    if (Object.keys(scalarUpdates).length) {
      settingsStore.setMany(scalarUpdates);
      if (scalarUpdates.SETTINGS_ACCESS_PASSWORD !== undefined) {
        clearAllSettingsSessions();
        if (scalarUpdates.SETTINGS_ACCESS_PASSWORD) {
          attachSettingsAuthCookie(res, createSettingsSession());
        } else {
          clearSettingsAuthCookie(res);
        }
      }
    }

    if (updates.MODEL_SOURCES_JSON !== undefined) {
      const sources = parseModelSourcesInput(updates.MODEL_SOURCES_JSON);
      saveModelSources(sources);
    }

    if (updates.TASK_MODEL_BINDINGS_JSON !== undefined) {
      const bindings = parseTaskBindingsInput(updates.TASK_MODEL_BINDINGS_JSON);
      saveTaskBindings(bindings);
    }

    const ffmpegPath = config.tools.ffmpegPath;
    if (ffmpegPath) {
      ffmpeg.setFfmpegPath(ffmpegPath);
    }

    res.json({ success: true, message: '设置已保存' });
  } catch (err) {
    sendError(res, err, { context: '保存设置失败' });
  }
});

router.get('/settings/export', (req, res) => {
  try {
    migrateLegacySettings();
    res.json({
      success: true,
      exportedAt: new Date().toISOString(),
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      settings: getRawScalarSettings(),
      modelSources: getModelSources(),
      taskBindings: getTaskBindings()
    });
  } catch (err) {
    sendError(res, err, { context: '导出设置失败' });
  }
});

router.post('/settings/import', (req, res) => {
  try {
    const payload = req.body || {};
    const settings = payload.settings || {};
    const modelSources = payload.modelSources || payload.MODEL_SOURCES_JSON || [];
    const taskBindings = payload.taskBindings || payload.TASK_MODEL_BINDINGS_JSON || {};

    const scalarUpdates = {};
    for (const key of Object.keys(BASE_DEFAULTS)) {
      if (settings[key] !== undefined) {
        scalarUpdates[key] = key === 'SETTINGS_ACCESS_PASSWORD'
          ? (settings[key] === '__CLEAR__'
            ? ''
            : (settings[key] ? normalizeStoredPassword(settings[key]) : settings[key]))
          : settings[key];
      }
    }

    if (Object.keys(scalarUpdates).length > 0) {
      settingsStore.setMany(scalarUpdates);
      if (scalarUpdates.SETTINGS_ACCESS_PASSWORD !== undefined) {
        clearAllSettingsSessions();
        if (scalarUpdates.SETTINGS_ACCESS_PASSWORD) {
          attachSettingsAuthCookie(res, createSettingsSession());
        } else {
          clearSettingsAuthCookie(res);
        }
      }
    }

    saveModelSources(parseModelSourcesInput(modelSources));
    saveTaskBindings(parseTaskBindingsInput(taskBindings));

    res.json({ success: true, message: '配置已导入' });
  } catch (err) {
    sendError(res, err, { context: '导入设置失败', status: 400 });
  }
});

router.get('/browse', (req, res) => {
  try {
    let dirPath = req.query.path;

    if (!dirPath) {
      if (process.platform === 'win32') {
        const drives = [];
        for (let i = 65; i <= 90; i += 1) {
          const drive = `${String.fromCharCode(i)}:\\`;
          try {
            fs.readdirSync(drive);
            drives.push({ name: drive, fullPath: drive, isDir: true });
          } catch (err) {
            // Ignore inaccessible drives.
          }
        }
        return res.json({ success: true, path: '', parent: null, entries: drives });
      }
      dirPath = os.homedir();
    }

    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (err) {
      const parentDir = path.dirname(dirPath);
      if (parentDir === dirPath) {
        return res.status(400).json({ success: false, error: `无法读取目录: ${err.message}` });
      }

      try {
        dirents = fs.readdirSync(parentDir, { withFileTypes: true });
        dirPath = parentDir;
      } catch (fallbackErr) {
        return res.status(400).json({ success: false, error: `无法读取目录: ${fallbackErr.message}` });
      }
    }

    const entries = dirents
      .map((dirent) => ({
        name: dirent.name,
        fullPath: path.join(dirPath, dirent.name),
        isDir: dirent.isDirectory()
      }))
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    const resolvedPath = path.resolve(dirPath);
    const parentPath = path.dirname(resolvedPath);

    res.json({
      success: true,
      path: resolvedPath,
      parent: parentPath !== resolvedPath ? parentPath : null,
      entries
    });
  } catch (err) {
    logger.error(`浏览目录失败: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/settings/test-ffmpeg', (req, res) => {
  const ffmpegPath = req.body?.path || 'ffmpeg';

  execFile(ffmpegPath, ['-version'], { timeout: 5000 }, (err, stdout, stderr) => {
    if (err) {
      return res.status(400).json({
        success: false,
        error: `FFmpeg 不可用: ${err.message}`
      });
    }

    const version = (stdout || stderr).split('\n')[0];
    return res.json({ success: true, version });
  });
});

router.post('/settings/test-ytdlp', (req, res) => {
  const ytdlpPath = req.body?.path || 'yt-dlp';

  execFile(ytdlpPath, ['--version'], { timeout: 5000 }, (err, stdout, stderr) => {
    if (err) {
      const detail = String(stderr || stdout || '').trim();
      const suffix = detail ? ` | ${detail}` : '';
      return res.status(400).json({
        success: false,
        error: `yt-dlp 不可用: ${err.message}${suffix}`
      });
    }

    return res.json({ success: true, version: stdout.trim() });
  });
});

router.post('/settings/test-deepfilter', (req, res) => {
  const binPath = req.body?.path || 'deep-filter';

  execFile(binPath, ['--help'], { timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) {
      const detail = String(stderr || stdout || '').trim();
      const suffix = detail ? ` | ${detail.slice(0, 200)}` : '';
      return res.status(400).json({
        success: false,
        error: `DeepFilterNet 不可用: ${err.message}${suffix}`
      });
    }

    const firstLine = String(stdout || stderr || '').split('\n').map((l) => l.trim()).find(Boolean) || 'deep-filter';
    return res.json({ success: true, version: firstLine });
  });
});

router.post('/settings/test-chrome', (req, res) => {
  const chromePath = req.body?.path;
  if (!chromePath) {
    return res.status(400).json({ success: false, error: '请先填写 Chrome/Chromium 路径' });
  }
  // snap 版浏览器无法从 systemd 服务进程（如宝塔 bt.service）启动，提前拦下
  if (/(^|\/)snap\//i.test(chromePath)) {
    return res.status(400).json({
      success: false,
      error: 'snap 版 Chromium 无法从后台服务启动（snap cgroup 限制），请改用独立版 Chrome：'
        + 'PUPPETEER_DOWNLOAD_BASE_URL=https://cdn.npmmirror.com/binaries/chrome-for-testing '
        + 'npx @puppeteer/browsers install chrome@stable，再填入打印出的绝对路径'
    });
  }

  execFile(chromePath, ['--version'], { timeout: 8000 }, (err, stdout, stderr) => {
    if (err) {
      const detail = String(stderr || stdout || '').trim();
      const suffix = detail ? ` | ${detail.slice(0, 200)}` : '';
      return res.status(400).json({
        success: false,
        error: `Chrome/Chromium 不可用: ${err.message}${suffix}`
      });
    }

    return res.json({ success: true, version: String(stdout || stderr || '').trim() });
  });
});

router.post('/settings/test-tencent', async (req, res) => {
  try {
    const { secretId, secretKey, region } = getTencentCredentialOverride(req.body || {});
    if (!secretId || !secretKey) {
      return res.status(400).json({ success: false, error: '请先填写腾讯云 Secret ID 和 Secret Key' });
    }

    const client = new StsClient(createTencentCredential({ secretId, secretKey, region }));
    const data = await client.GetCallerIdentity({});

    return res.json({
      success: true,
      message: '腾讯云凭证可用',
      detail: data
    });
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message
    });
  }
});

router.post('/settings/test-cos', async (req, res) => {
  try {
    const { secretId, secretKey } = getTencentCredentialOverride(req.body || {});
    const bucket = req.body?.bucket || settingsStore.get('COS_BUCKET', '');
    const region = req.body?.region || settingsStore.get('COS_REGION', 'ap-guangzhou');

    if (!secretId || !secretKey) {
      return res.status(400).json({ success: false, error: '请先填写腾讯云 Secret ID 和 Secret Key' });
    }
    if (!bucket) {
      return res.status(400).json({ success: false, error: '请先填写 COS Bucket' });
    }

    const cos = new COS({
      SecretId: secretId,
      SecretKey: secretKey
    });

    const data = await new Promise((resolve, reject) => {
      cos.getBucket({
        Bucket: bucket,
        Region: region,
        Prefix: '',
        MaxKeys: 1
      }, (err, response) => {
        if (err) return reject(err);
        return resolve(response);
      });
    });

    return res.json({
      success: true,
      message: 'COS 连接成功',
      detail: {
        bucket,
        region,
        name: data?.Name || bucket
      }
    });
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message
    });
  }
});

router.post('/settings/test-asr', async (req, res) => {
  try {
    const { secretId, secretKey, region } = getTencentCredentialOverride(req.body || {});
    const engineModelType = req.body?.engineModelType || settingsStore.get('ASR_ENGINE_MODEL_TYPE', '16k_zh');

    if (!secretId || !secretKey) {
      return res.status(400).json({ success: false, error: '请先填写腾讯云 Secret ID 和 Secret Key' });
    }

    const client = new AsrClient({
      credential: { secretId, secretKey },
      region,
      profile: {
        httpProfile: {
          endpoint: 'asr.tencentcloudapi.com'
        }
      }
    });

    try {
      await client.DescribeTaskStatus({ TaskId: 0 });
    } catch (err) {
      if (isLikelyAuthError(err.message, err.code)) {
        throw err;
      }
    }

    return res.json({
      success: true,
      message: 'ASR 服务可达',
      detail: {
        region,
        engineModelType
      }
    });
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message
    });
  }
});

router.post('/settings/test-model-source', async (req, res) => {
  try {
    const source = resolveIncomingSource(req.body?.source || {});
    const result = await testConnection(source);
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/settings/discover-models', async (req, res) => {
  try {
    const source = resolveIncomingSource(req.body?.source || {});
    const models = await discoverModels(source);
    return res.json({ success: true, models });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/settings/test-model', async (req, res) => {
  try {
    const source = resolveIncomingSource(req.body?.source || {});
    const modelId = String(req.body?.modelId || '').trim();
    const capability = String(req.body?.capability || 'text').trim();

    if (!modelId) {
      return res.status(400).json({ success: false, error: '缺少模型 ID' });
    }

    const result = await testModel(source, modelId, capability);
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
