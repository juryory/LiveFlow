const modelDefaults = require('../../shared/model-defaults.json');
const express = require('express');
const {settingsStore} = require('../../config/settingsStore');
const aiConfig = require('../../config/ai');
const {normalizeSource, toPublicSource, PROTOCOLS} = require('../../config/aiProviderAdapters');
const {validateImageSize} = require('../../config/imageSize');
const auth = require('../../utils/settingsAuth');
const loginThrottle = require('../../utils/loginThrottle');
const {getToolInstaller} = require('./tools-service');
const {createToolImportHandler, assertNoToolUpload} = require('./tool-import-route');
const {runtime} = require('../../config/runtime');

const vault = require('./local-vault');
const managed = require('./managed');
const crypto = require('crypto');
const SECRET_KEYS = new Set(['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY', 'ALIYUN_ASR_API_KEY']);
const DEFAULTS = {
  TENCENT_SECRET_ID: '', TENCENT_SECRET_KEY: '', TENCENT_REGION: 'ap-guangzhou',
  COS_BUCKET: '', COS_REGION: 'ap-guangzhou', COS_OUTPUT_PREFIX: require('../../utils/cosPath').DEFAULT_COS_PREFIX, ASR_ENGINE_MODEL_TYPE: '16k_zh',
  ASR_REQ_TIMEOUT_SEC: '30', ASR_POLL_INTERVAL_MS: '5000', ASR_MAX_WAIT_MS: '7200000',
  ALIYUN_ASR_API_KEY: '', ALIYUN_ASR_BASE_URL: 'https://dashscope.aliyuncs.com/api/v1', ALIYUN_ASR_MODEL: 'paraformer-v2',
  AI_TEMPERATURE: '0.7', AI_TOP_P: '0.8', AI_MAX_TOKENS: String(modelDefaults.output), AI_SUMMARY_CONCURRENCY: String(modelDefaults.parallel),
  AI_RETRY_COUNT: '3', AI_RETRY_DELAY: '1000', AI_TEXT_TIMEOUT_MS: '600000', AI_IMAGE_TIMEOUT_MS: '300000',
  SRT_SEGMENT_MINUTES: '20', SRT_OVERLAP_MINUTES: '1',
  IMAGE_SIZE_COVER: '1024x1024', IMAGE_SIZE_IMAGE_ARTICLE: '1024x1536', HTML_MAX_TOKENS: String(modelDefaults.output),
  FFMPEG_PATH: '', CHROME_PATH: '', YTDLP_PATH: '',
  PYTHON_PATH: 'python', WHISPER_MODEL_PATH: '', PYANNOTE_MODEL_PATH: '',
  ASR_FINANCE_HOTWORDS: '', ASR_PROVIDER: 'tencent', ASR_LOCAL_DEVICE: 'auto', ASR_LOCAL_COMPUTE_TYPE: 'default',
  AUDIO_DENOISE_ENGINE: 'rnnoise', AUDIO_DENOISE_MIX: '0.85', AUDIO_HIGHPASS: '120', AUDIO_LOWPASS: '13000',
  RNNOISE_MODEL_PATH: '', DEEPFILTER_BIN: '', DEEPFILTER_ATTEN_LIMIT: '0', DEEPFILTER_TIMEOUT_MS: '2400000', DEEPFILTER_CHUNKS: '2', DEEPFILTER_SEGMENT_SECONDS: '30'
};
const NUMBERS = {
  AI_TEMPERATURE: [0, 2], AI_TOP_P: [0, 1], AI_MAX_TOKENS: [256, 1000000, true], HTML_MAX_TOKENS: [256, 1000000, true],
  AI_SUMMARY_CONCURRENCY: [1, 20, true], AI_RETRY_COUNT: [1, 5, true], AI_RETRY_DELAY: [0, 600000, true],
  AI_TEXT_TIMEOUT_MS: [1000, 7200000, true], AI_IMAGE_TIMEOUT_MS: [1000, 7200000, true],
  SRT_SEGMENT_MINUTES: [1, 240, true], SRT_OVERLAP_MINUTES: [0, 30, true],
  ASR_REQ_TIMEOUT_SEC: [1, 600, true], ASR_POLL_INTERVAL_MS: [1000, 60000, true], ASR_MAX_WAIT_MS: [1000, 86400000, true],
  AUDIO_DENOISE_MIX: [-1, 1], AUDIO_HIGHPASS: [0, 20000, true], AUDIO_LOWPASS: [0, 48000, true],
  DEEPFILTER_ATTEN_LIMIT: [0, 100, true], DEEPFILTER_TIMEOUT_MS: [1000, 86400000, true], DEEPFILTER_CHUNKS: [1, 4, true], DEEPFILTER_SEGMENT_SECONDS: [5, 300, true]
};
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function invalid(message) { throw Object.assign(new Error(message), {status: 400}); }
function parseJson(value, fallback) { try { return JSON.parse(value || ''); } catch (_) { return fallback; } }
function string(value, label, max = 2000) {
  if (typeof value !== 'string' || value.length > max) invalid(`${label}格式不正确`);
  return value.trim();
}
function httpUrl(value, label) {
  let url;
  try { url = new URL(value); } catch (_) { invalid(`${label}必须是完整的 HTTP/HTTPS 地址`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) invalid(`${label}必须是无账号密码的 HTTP/HTTPS 地址`);
}
function normalizeScalars(raw = {}) {
  if (!object(raw)) invalid('设置字段格式不正确');
  const updates = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULTS, key)) invalid(`不支持的设置项：${key}`);
    if (SECRET_KEYS.has(key)) {
      const text = string(value, key, 8192);
      if (text && text !== '__SET__') updates[key] = text;
    } else if (Object.hasOwn(NUMBERS, key)) {
      if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') invalid(`${key}必须填写数值`);
      const number = Number(value), [min, max, integer] = NUMBERS[key];
      if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) invalid(`${key}必须在 ${min} 至 ${max} 范围内${integer ? '且为整数' : ''}`);
      updates[key] = String(number);
    } else {
      const text = string(value, key, key==='ASR_FINANCE_HOTWORDS'?4000:2000);
      if (key==='ASR_FINANCE_HOTWORDS') require('./finance-hotwords').financeHotwords(text);
      if (key === 'ASR_PROVIDER' && !['tencent', 'aliyun', 'local'].includes(text)) invalid('默认语音识别来源无效');
      if (key === 'ASR_LOCAL_DEVICE' && !['auto', 'cpu', 'cuda'].includes(text)) invalid('本地识别设备无效');
      if (key === 'ASR_LOCAL_COMPUTE_TYPE' && !['default', 'int8', 'int8_float16', 'float16', 'float32'].includes(text)) invalid('本地识别计算精度无效');
      if (key.startsWith('IMAGE_SIZE_')) {
        const result = validateImageSize(text);
        if (!result.ok) invalid(`${key}图片尺寸不合法`);
        updates[key] = result.value;
      } else {
        if (key === 'AUDIO_DENOISE_ENGINE' && !['rnnoise', 'deepfilter'].includes(text)) invalid('优先降噪引擎无效');
        if (key === 'ASR_ENGINE_MODEL_TYPE' && !/^[A-Za-z0-9_.-]{1,100}$/.test(text)) invalid('语音识别引擎格式不正确');
        if (['COS_REGION', 'TENCENT_REGION'].includes(key) && text && !/^[a-z0-9-]+$/.test(text)) invalid('腾讯云区域格式不正确');
        if (key === 'COS_BUCKET' && /\s|[\\/]/.test(text)) invalid('COS Bucket 需填写存储桶名称');
        updates[key] = key === 'COS_OUTPUT_PREFIX' ? require('../../utils/cosPath').normalizeCosPrefix(text) : text;
      }
    }
  }
  const segment = Number(updates.SRT_SEGMENT_MINUTES ?? settingsStore.get('SRT_SEGMENT_MINUTES', DEFAULTS.SRT_SEGMENT_MINUTES));
  const overlap = Number(updates.SRT_OVERLAP_MINUTES ?? settingsStore.get('SRT_OVERLAP_MINUTES', DEFAULTS.SRT_OVERLAP_MINUTES));
  if (overlap >= segment) invalid('字幕重叠时长必须小于每段时长');
  return updates;
}
function normalizedSources(raw, current) {
  if (!Array.isArray(raw) || raw.length > 100) invalid('模型源必须为列表，最多 100 个');
  const ids = new Set();
  return raw.map(source => {
    if (!object(source)) invalid('模型源格式不正确');
    const id = string(source.id, '模型源 ID', 100);
    if (!id || ids.has(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) invalid('模型源 ID 不能为空或重复');
    ids.add(id);
    if (!Object.values(PROTOCOLS).includes(source.protocol)) invalid('模型协议不支持');
    if (source.name !== undefined) string(source.name, '模型源名称', 200);
    if (source.apiKey !== undefined) string(source.apiKey, 'API Key', 8192);
    if (source.baseUrl !== undefined) string(source.baseUrl, '模型服务地址', 2000);
    if (!Array.isArray(source.models) || source.models.length > 200) invalid('模型列表格式不正确，最多 200 个');
    const modelIds = new Set();
    for (const model of source.models) {
      if (!object(model)) invalid('模型格式不正确');
      const modelId = string(model.id, '模型 ID', 200);
      if (!modelId || modelIds.has(modelId)) invalid('模型 ID 不能为空或重复');
      modelIds.add(modelId);
      if (model.label !== undefined) string(model.label, '模型名称', 200);
      if (!Array.isArray(model.capabilities) || !model.capabilities.length
        || model.capabilities.some(capability => !['text', 'image', 'vision', 'audio_input', 'video_input'].includes(capability))) invalid('模型能力包含不支持的类型');
      if (model.supportsReasoning !== undefined && typeof model.supportsReasoning !== 'boolean') invalid('推理模型标记格式不正确');
    }
    if (source.advanced !== undefined && !object(source.advanced)) invalid('模型高级配置格式不正确');
    if (source.advanced?.proxyUrl) httpUrl(source.advanced.proxyUrl, '代理地址');
    if (source.advanced?.legacyCredentialKey && !['TENCENT_SECRET_ID', 'ALIYUN_API_KEY'].includes(source.advanced.legacyCredentialKey)) invalid('旧版模型凭据绑定无效');
    const existing = current.find(existing => existing.id === id);
    const normalized = normalizeSource({...source, apiKey: source.apiKey === undefined ? '__SET__' : source.apiKey}, existing);
    httpUrl(normalized.baseUrl, '模型服务地址');
    return normalized;
  });
}
function normalizedBindings(raw, sources, {dropInvalid = false} = {}) {
  if (!object(raw)) invalid('模型任务绑定格式不正确');
  if (Object.keys(raw).some(key => !aiConfig.TASK_DEFINITIONS.some(task => task.key === key))) invalid('模型任务绑定包含未知任务');
  return Object.fromEntries(aiConfig.TASK_DEFINITIONS.map(task => {
    const binding = raw[task.key];
    if (binding == null) return [task.key, null];
    const source = object(binding) && sources.find(source => source.id === binding.sourceId);
    const model = source && source.models.find(model => model.id === binding.modelId);
    if (!model || !model.capabilities.includes(task.capability)) {
      if (dropInvalid) return [task.key, null];
      invalid(`${task.label}绑定的模型不存在或能力不匹配`);
    }
    if (binding.reasoningMode !== undefined && !['normal', 'deep'].includes(binding.reasoningMode)) invalid('模型推理模式无效');
    return [task.key, {sourceId: source.id, modelId: model.id, reasoningMode: model.supportsReasoning ? binding.reasoningMode || 'normal' : 'normal'}];
  }));
}
function getSettingsSnapshot() {
  const settings = Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => {
    const value = key === 'ASR_PROVIDER' && !runtime().local && settingsStore.get(key, fallback) === 'local' ? 'tencent' : settingsStore.get(key, fallback);
    return [key, SECRET_KEYS.has(key) ? (value ? '__SET__' : '') : String(value ?? fallback)];
  }));
  return {settings, runtime: {edition: runtime().edition}, modelSources: aiConfig.getModelSources({publicView: true}), taskBindings: aiConfig.getTaskBindings(), tasks: aiConfig.TASK_DEFINITIONS};
}
function saveSettings(payload) {
  if (!object(payload) || Object.keys(payload).some(key => !['settings', 'modelSources', 'taskBindings'].includes(key))) invalid('设置请求格式不正确');
  const updates = normalizeScalars(payload.settings || {});
  if (!runtime().local && updates.ASR_PROVIDER === 'local') invalid('服务器版使用云端语音识别，请选择腾讯云或阿里云');
  const currentSources = parseJson(settingsStore.get(aiConfig.MODEL_SOURCES_KEY, '[]'), []);
  const sources = payload.modelSources !== undefined ? normalizedSources(payload.modelSources, currentSources) : currentSources;
  if (payload.modelSources !== undefined) updates[aiConfig.MODEL_SOURCES_KEY] = JSON.stringify(sources);
  if (payload.taskBindings !== undefined || payload.modelSources !== undefined) {
    const rawBindings = payload.taskBindings ?? parseJson(settingsStore.get(aiConfig.TASK_BINDINGS_KEY, '{}'), {});
    updates[aiConfig.TASK_BINDINGS_KEY] = JSON.stringify(normalizedBindings(rawBindings, sources, {dropInvalid: payload.taskBindings === undefined}));
    updates.SETTINGS_SCHEMA_VERSION = aiConfig.SETTINGS_SCHEMA_VERSION;
  }
  if (Object.keys(updates).length) settingsStore.setMany(updates);
  const ffmpeg = settingsStore.get('FFMPEG_PATH', '');
  if (ffmpeg || Object.hasOwn(updates,'FFMPEG_PATH')) require('fluent-ffmpeg').setFfmpegPath(ffmpeg || 'ffmpeg');
  return getSettingsSnapshot();
}
const packageFields = Object.keys(DEFAULTS).filter(key=>/^(TENCENT_|COS_|ALIYUN_|AI_|IMAGE_SIZE_|HTML_MAX_|ASR_(PROVIDER|ENGINE_|REQ_|POLL_|MAX_))/.test(key));
function validPolicy(value) {
  if (!object(value) || typeof value.manageCos !== 'boolean' || typeof value.until !== 'string'
    || (value.until && (!/^\d{4}-\d{2}-\d{2}$/.test(value.until) || !Number.isFinite(Date.parse(value.until))
      || new Date(value.until).toISOString().slice(0,10)!==value.until))) invalid('配置有效期或权限无效');
  if (managed.expired(value)) invalid('配置包已过期，请更新有效期');
  return {until:value.until,manageCos:value.manageCos};
}
function packageContents({allowed,policy}) {
  if (!Array.isArray(allowed)) invalid('请确认允许使用的模型');
  const snapshot=getSettingsSnapshot();
  const settings=Object.fromEntries(packageFields.map(key=>[key,SECRET_KEYS.has(key)?settingsStore.get(key,''):snapshot.settings[key]]));
  const {getResolvedApiKey}=require('../../config/aiProviderAdapters');
  const modelSources=aiConfig.getModelSources().map(source=>{
    const advanced={...source.advanced};
    delete advanced.legacyCredentialKey;
    const models=source.models.filter(m=>allowed.includes(JSON.stringify([source.id,m.id])))
      .map(({id,label,capabilities,supportsReasoning})=>({id,label,capabilities,supportsReasoning}));
    return {id:source.id,name:source.name,baseUrl:source.baseUrl,protocol:source.protocol,
      apiKey:getResolvedApiKey(source),advanced,models};
  }).filter(source=>source.models.length);
  const taskBindings=normalizedBindings(snapshot.taskBindings,modelSources,{dropInvalid:true});
  return {settings,modelSources,taskBindings,policy:validPolicy(policy)};
}
function applyPackage(data,password) {
  if (!object(data) || !object(data.settings) || Object.keys(data.settings).some(k=>!packageFields.includes(k))
    || !packageFields.every(k=>Object.hasOwn(data.settings,k))) invalid('配置包字段无效');
  const updates=normalizeScalars(data.settings);
  for (const k of SECRET_KEYS) updates[k]=updates[k] || '';
  const sources=normalizedSources(data.modelSources,[]);
  if (sources.some(s=>s.advanced?.legacyCredentialKey)) invalid('不支持旧版密钥引用');
  updates[aiConfig.MODEL_SOURCES_KEY]=JSON.stringify(sources);
  updates[aiConfig.TASK_BINDINGS_KEY]=JSON.stringify(normalizedBindings(data.taskBindings,sources));
  updates.SETTINGS_SCHEMA_VERSION=aiConfig.SETTINGS_SCHEMA_VERSION;
  updates.LIVEFLOW_POLICY=JSON.stringify(validPolicy(data.policy));
  updates.LIVEFLOW_LOCAL_KEY=settingsStore.get('LIVEFLOW_LOCAL_KEY','') || crypto.randomBytes(32).toString('base64');
  updates.SETTINGS_ACCESS_PASSWORD=vault.passwordHash(password);
  settingsStore.setMany(updates);
  auth.clearAllSettingsSessions();
}
function createSettingsRouter({installer,runtimeDir,protectedDesktop=false,lan,service} = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({error: '设置修改只接受同源请求'});
    next();
  });
  router.get('/distribution', (req,res)=>res.set('Cache-Control','no-store').json({
    desktop:protectedDesktop,bundled:protectedDesktop ? require('./local-paths').bundled(runtimeDir) : {},local:runtime().local,managed:managed.status()
  }));
  if (protectedDesktop && runtime().local) {
    const paths = require('./local-paths');
    const snapshot=()=>({
      values:Object.fromEntries(paths.keys.map(key=>[key,settingsStore.get(key,DEFAULTS[key])])),
      bundled:paths.bundled(runtimeDir)
    });
    const {inspect}=require('./environment');
    let pending=null;
    const check=(test=false)=>{
      if (!pending) pending=inspect(snapshot().values,test).finally(()=>{pending=null;});
      return pending;
    };
    // Only launch our own packaged tools automatically on startup.
    const initial=snapshot();
    if (runtimeDir && initial.bundled.PYTHON_PATH && initial.bundled.FFMPEG_PATH &&
      ['PYTHON_PATH','FFMPEG_PATH'].every(key=>initial.values[key]===initial.bundled[key])) {
      check().catch(()=>{});
    }
    router.post('/environment',async(req,res,next)=>{
      try {
        const test=req.body?.test===true;
        if (test && (pending || service?.active.size)) invalid('请等待当前检测或任务结束后再测试');
        res.set('Cache-Control','no-store').json(await check(test));
      } catch (error) {next(error);}
    });
    router.get('/local-paths',(req,res)=>res.set('Cache-Control','no-store').json(snapshot()));
    router.post('/local-paths',(req,res)=>{
      if (!object(req.body) || Object.entries(req.body).some(([k,v])=>
        !paths.keys.includes(k) || typeof v!=='string' || /[\x00-\x1f]/.test(v))) invalid('只能修改本机工具和模型路径');
      if (service?.active.size || service?.cloudActive.size || service?.cloudDeletion) invalid('请等待任务结束再修改路径');
      saveSettings({settings:req.body});
      res.set('Cache-Control','no-store').json(snapshot());
    });
  }
  router.get('/auth/status', (req, res) => res.json({enabled: auth.isSettingsPasswordEnabled(), authenticated: !auth.isSettingsPasswordEnabled() || auth.hasValidSettingsSession(req)}));
  router.post('/auth/login', (req, res) => {
    if (!auth.isSettingsPasswordEnabled()) return res.json({enabled: false, authenticated: true});
    const gate = loginThrottle.checkAllowed(req);
    if (!gate.allowed) return res.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json({error: `登录失败次数过多，请 ${gate.retryAfterSeconds} 秒后再试`});
    if (typeof req.body?.password !== 'string' || !auth.verifySettingsPassword(req.body.password)) {
      loginThrottle.recordFailure(req);
      return res.status(401).json({error: '密码错误'});
    }
    loginThrottle.recordSuccess(req);
    auth.attachSettingsAuthCookie(res, auth.createSettingsSession());
    res.json({enabled: true, authenticated: true});
  });
  router.post('/auth/logout', (req, res) => {
    auth.clearSettingsSession(auth.parseCookies(req).liveflow_settings_auth);
    auth.clearSettingsAuthCookie(res);
    res.json({success: true});
  });
  router.use((req, res, next) => {
    if (auth.isSettingsPasswordEnabled()) return auth.requireSettingsAuth(req, res, next);
    const address = req.socket.remoteAddress || '';
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return res.status(403).json({error: '首次配置仅允许在本机进行'});
    next();
  });
  if (!runtime().local) router.use(['/tools','/lan'], (req,res) => res.status(404).json({error:'服务器版不提供桌面工具管理'}));
  if(lan) router.use('/lan',lan.router);
  router.post('/model-check',async (req,res,next)=>{
    if(managed.policy())return res.status(403).json({error:'受管配置不允许测试自定义模型源'});
    try{
      const result=await require('./model-checks').probe(req.body);
      res.set('Cache-Control','no-store').status(result.error?400:200).json(result);
    }catch(e){next(e);}
  });
  let transferring=false;
  for (const action of ['seal','install']) router.post('/distribution/'+action, async (req,res,next)=>{
    if (!runtime().local || (action==='install' && !protectedDesktop)) return res.status(403).json({error:'请使用 Windows 桌面版导入加密包'});
    if (transferring) return res.status(409).json({error:'正在处理配置包'});
    transferring=true;
    try {
      const body=req.body || {};
      res.set('Cache-Control','no-store');
      if (action==='seal') {
        if (managed.policy()) invalid('受管设备不允许转发配置包，请使用配置源设备');
        const sealed=await vault.transfer(body.password,packageContents(body));
        if (sealed.ciphertext.length>2500000) invalid('配置包过大，请减少模型数量');
        return res.json(sealed);
      }
      const data=await vault.transfer(body.password,body.bundle,true);
      if (auth.isSettingsPasswordEnabled() && !auth.hasValidSettingsSession(req)) return res.status(401).json({error:'请重新登录设置'});
      if (service?.active.size || service?.cloudActive.size || service?.cloudDeletion) invalid('请等待工作流或云端任务结束');
      applyPackage(data,body.password);
      auth.clearSettingsAuthCookie(res);
      res.json({installed:true});
    } catch(error) {next(error);} finally {transferring=false;}
  });
  router.post('/auth/password', (req, res, next) => {
    try {
      const body = req.body;
      if (!object(body) || Object.keys(body).some(key => !['currentPassword', 'newPassword', 'confirmPassword'].includes(key))
        || typeof body.currentPassword !== 'string' || body.currentPassword.length > 8192
        || typeof body.newPassword !== 'string' || typeof body.confirmPassword !== 'string') invalid('密码请求格式不正确');
      if (body.newPassword.length < 8 || body.newPassword.length > 128 || !body.newPassword.trim()) invalid('新密码需为 8 至 128 个字符，且不能全为空白');
      if (body.newPassword !== body.confirmPassword) invalid('两次输入的新密码不一致');
      const gate = loginThrottle.checkAllowed(req);
      if (!gate.allowed) return res.status(429).set('Retry-After', String(gate.retryAfterSeconds)).json({error: `密码验证失败次数过多，请 ${gate.retryAfterSeconds} 秒后再试`});
      if (auth.isSettingsPasswordEnabled() && !auth.verifySettingsPassword(body.currentPassword)) {
        loginThrottle.recordFailure(req);
        invalid('当前密码不正确');
      }
      if (auth.verifySettingsPassword(body.newPassword)) invalid('新密码不能与当前密码相同');
      settingsStore.setMany({SETTINGS_ACCESS_PASSWORD: protectedDesktop ? vault.passwordHash(body.newPassword) : auth.hashSettingsPassword(body.newPassword)});
      loginThrottle.recordSuccess(req);
      auth.clearAllSettingsSessions();
      auth.clearSettingsAuthCookie(res);
      res.set('Cache-Control', 'no-store').json({enabled: true, authenticated: false});
    } catch (error) { next(error); }
  });
  const toolManager = () => installer || getToolInstaller();
  router.get('/tools', (req, res, next) => {
    try { res.json(toolManager().snapshot()); } catch (error) { next(error); }
  });
  router.post('/tools/:toolId/install', (req, res, next) => {
    try {
      const body = req.body || {};
      if (!object(body) || Object.keys(body).some(key => key !== 'sourceId') || typeof body.sourceId !== 'string') invalid('请选择有效的工具下载源');
      const manager = toolManager();
      assertNoToolUpload(manager);
      res.status(202).json({job: manager.start(req.params.toolId, {sourceId: body.sourceId})});
    } catch (error) { next(error); }
  });
  router.post('/tools/:toolId/import', createToolImportHandler(toolManager));
  router.post('/tools/:toolId/cancel', (req, res, next) => {
    try {
      const body = req.body || {};
      if (!object(body) || Object.keys(body).some(key => key !== 'jobId') || typeof body.jobId !== 'string') invalid('请选择有效的部署任务');
      res.json({job: toolManager().cancel(req.params.toolId, body.jobId)});
    } catch (error) { next(error); }
  });
  router.post('/export', (req, res, next) => {
    try {
      if (!object(req.body) || Object.keys(req.body).some(key => key !== 'includeSecrets')
        || typeof req.body.includeSecrets !== 'boolean') invalid('请选择是否包含密钥');
      const {includeSecrets} = req.body;
      if (managed.policy() || (protectedDesktop && includeSecrets)) return res.status(403).json({error:'桌面版禁止明文导出密钥'});
      const snapshot = getSettingsSnapshot();
      const settings = {...snapshot.settings};
      for (const key of SECRET_KEYS) {
        if (includeSecrets) settings[key] = String(settingsStore.get(key, '') || '');
        else delete settings[key];
      }
      const {getResolvedApiKey} = require('../../config/aiProviderAdapters');
      const modelSources = aiConfig.getModelSources().map(source => {
        const copy = {...source, advanced: {...source.advanced}};
        if (includeSecrets) delete copy.advanced.legacyCredentialKey;
        delete copy.lastConnectionTest;
        if (includeSecrets) copy.apiKey = getResolvedApiKey(source);
        else delete copy.apiKey;
        return copy;
      });
      res.set('Cache-Control', 'no-store').json({format: 'liveflow-settings', version: 1,
        includesSecrets: includeSecrets, settings, modelSources, taskBindings: snapshot.taskBindings});
    } catch (error) { next(error); }
  });
  router.post('/import', (req, res, next) => {
    try {
      const payload = req.body;
      if (!object(payload) || payload.format !== 'liveflow-settings' || payload.version !== 1
        || !object(payload.settings) || !Array.isArray(payload.modelSources) || !object(payload.taskBindings)) invalid('不支持的配置文件格式或版本');
      res.set('Cache-Control', 'no-store').json(saveSettings({settings: payload.settings,
        modelSources: payload.modelSources, taskBindings: payload.taskBindings}));
    } catch (error) { next(error); }
  });
  router.get('/', (req, res, next) => {try {res.json(getSettingsSnapshot());} catch (error) {next(error);}});
  const save = (req, res, next) => {try {res.json(saveSettings(req.body));} catch (error) {next(error);}};
  router.put('/', save);
  router.post('/', save);
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    // Validation messages contain labels and key names only; never echo values.
    res.status(error.status || 500).json({error: error.status >= 400 && error.status < 500 ? error.message : '设置无法读取或保存，请检查本机数据目录权限'});
  });
  return router;
}

module.exports = {createSettingsRouter, getSettingsSnapshot, saveSettings, DEFAULTS};
