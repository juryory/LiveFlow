const fs = require('fs');
const path = require('path');
const {settingsStore} = require('../../config/settingsStore');
const {requireCosConfiguration} = require('../../utils/cosConfiguration');
const {throwIfCancelled} = require('../../utils/cancellation');
const logger = require('../../utils/logger');
const config = require('../../config');
const {integerParameter, noLinks, outputDirectory, renderSrt} = require('./universal-documents');

function configurationError(message, code = 'ASR_CONFIGURATION_MISSING') {return Object.assign(new Error(message), {status: 400, code});}
function normalizeAsrParameters(parameters = {}) {
  const localEdition = require('../../config/runtime').runtime().local;
  const configured = settingsStore.get('ASR_PROVIDER', 'tencent');
  const provider = parameters.provider || (!localEdition && configured === 'local' ? 'tencent' : configured);
  if (!localEdition && provider === 'local') throw configurationError('服务器版使用云端语音识别，请将此节点切换到腾讯云或阿里云');
  if (!['tencent', 'aliyun', 'local'].includes(provider)) throw configurationError('不支持的语音识别来源');
  const diarization = parameters.diarization || 'no';
  if (!['yes', 'no'].includes(diarization)) throw configurationError('说话人区分参数无效');
  const speakerCount = integerParameter(parameters.speakerCount, 0, 0, 20, '指定说话人数');
  const minSpeakers = integerParameter(parameters.minSpeakers, 0, 0, 20, '最少说话人数');
  const maxSpeakers = integerParameter(parameters.maxSpeakers, 0, 0, 20, '最多说话人数');
  if (minSpeakers && maxSpeakers && minSpeakers > maxSpeakers) throw configurationError('最少说话人数不能大于最多说话人数');
  if (speakerCount && (minSpeakers > speakerCount || maxSpeakers && maxSpeakers < speakerCount)) throw configurationError('指定说话人数必须在最少和最多人数之间');
  const device = parameters.device || settingsStore.get('ASR_LOCAL_DEVICE', 'auto');
  const computeType = parameters.computeType || settingsStore.get('ASR_LOCAL_COMPUTE_TYPE', 'default');
  if (!['auto', 'cpu', 'cuda'].includes(device) || !['default', 'int8', 'int8_float16', 'float16', 'float32'].includes(computeType)) throw configurationError('本地语音模型运行参数无效');
  return {...parameters, provider, diarization, speakerCount, minSpeakers, maxSpeakers, device, computeType};
}
function localDirectory(setting, label) {
  const value = String(settingsStore.get(setting, '')).trim();
  if (!value || !fs.existsSync(value) || !fs.statSync(value).isDirectory()) throw configurationError(`请配置 ${setting}：${label}必须是已存在的本地模型目录`);
  noLinks(value);
  if (setting === 'WHISPER_MODEL_PATH') {
    for (const filename of ['model.bin', 'config.json', 'tokenizer.json']) {
      const file = path.join(value, filename);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile() || !fs.statSync(file).size) {
        throw configurationError(`Whisper 模型目录缺少 ${filename}，请使用完整的 faster-whisper / CTranslate2 模型（支持 large-v2）`);
      }
      noLinks(file);
    }
  }
  return path.resolve(value);
}
function pythonExecutable() {
  const configured = String(settingsStore.get('PYTHON_PATH', 'python')).trim();
  const suffixes = process.platform === 'win32' ? ['', '.exe'] : [''];
  const candidates = /[\\/]/.test(configured) || path.isAbsolute(configured) ? [configured]
    : String(process.env.PATH || '').split(path.delimiter).flatMap(directory => suffixes.map(suffix => path.join(directory, configured + suffix)));
  const executable = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 0);
  if (!executable) throw configurationError('找不到本地 Python，请在设置中配置 PYTHON_PATH');
  return path.resolve(executable);
}
function preflightAsr(parameters = {}) {
  const normalized = normalizeAsrParameters(parameters);
  if (normalized.provider === 'tencent') {
    normalized.hotwords = require('./finance-hotwords').financeHotwords(settingsStore.get('ASR_FINANCE_HOTWORDS',''),normalized.hotwords);
    if (normalized.hotwords.includes('|100') && !['16k_zh','8k_zh'].includes(normalized.engineModelType || config.asr.engineModelType))
      throw configurationError('权重 100 只支持腾讯云普通话通用引擎');
  }
  if (normalized.provider !== 'local') {
    require('./managed').requireActive();
    requireCosConfiguration();
    if (normalized.provider === 'aliyun' && !String(settingsStore.get('ALIYUN_ASR_API_KEY', '')).trim()) throw configurationError('阿里云语音识别缺少 ALIYUN_ASR_API_KEY');
    if (normalized.diarization === 'yes' && normalized.provider === 'aliyun' && normalized.speakerCount === 1) throw configurationError('阿里云说话人参考数量至少为 2；请设为 0 自动判断或使用本地模型');
    if (normalized.diarization === 'yes' && normalized.provider === 'tencent' && normalized.speakerCount > 10) throw configurationError('腾讯云指定说话人数最多为 10；设为 0 可自动分离');
    if (normalized.provider === 'aliyun') serviceBaseUrl();
  } else {
    pythonExecutable();localDirectory('WHISPER_MODEL_PATH', 'Whisper 模型');
    if (normalized.diarization === 'yes') localDirectory('PYANNOTE_MODEL_PATH', 'Pyannote 说话人模型');
  }
  return normalized;
}

function positiveSetting(key, fallback, maximum) {
  const value = Number(settingsStore.get(key, fallback));
  return Number.isFinite(value) && value > 0 ? Math.min(value, maximum) : fallback;
}
function asrTiming() {
  return {pollIntervalMs: positiveSetting('ASR_POLL_INTERVAL_MS', 5000, 60000),
    maxWaitMs: positiveSetting('ASR_MAX_WAIT_MS', 2 * 60 * 60 * 1000, 24 * 60 * 60 * 1000),
    requestTimeoutMs: positiveSetting('ASR_REQ_TIMEOUT_SEC', 30, 300) * 1000};
}
function serviceBaseUrl() {
  const value = String(settingsStore.get('ALIYUN_ASR_BASE_URL', 'https://dashscope.aliyuncs.com/api/v1')).replace(/\/+$/, '');
  let parsed;
  try {parsed = new URL(value);} catch (_) {throw configurationError('ALIYUN_ASR_BASE_URL 不是有效地址');}
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw configurationError('ALIYUN_ASR_BASE_URL 只能是 HTTP(S) 服务地址');
  return value;
}
async function cancellableDelay(duration, taskId) {
  const deadline = Date.now() + duration;
  do {
    throwIfCancelled(taskId);
    await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(1, deadline - Date.now()))));
  } while (Date.now() < deadline);
  throwIfCancelled(taskId);
}
async function requestJson(options, taskId, timing) {
  throwIfCancelled(taskId);
  const controller = new AbortController();
  const poll = setInterval(() => {
    try {throwIfCancelled(taskId);} catch (_) {controller.abort();}
  }, 100);
  try {
    const host = new URL(options.url).hostname;
    const directLocal = host === 'localhost' || host === '[::1]' || /^127\./.test(host);
    const response = await require('axios')({...options, signal: controller.signal, timeout: timing.requestTimeoutMs,
      ...(directLocal ? {proxy: false} : {}), maxContentLength: 32 * 1024 * 1024, maxBodyLength: 1024 * 1024, maxRedirects: 3, responseType: 'json'});
    throwIfCancelled(taskId);
    if (!response.data || typeof response.data !== 'object') throw new Error('语音识别服务返回的 JSON 无效');
    return response.data;
  } catch (error) {
    throwIfCancelled(taskId);
    const status = error.response?.status;
    const message = error.response?.data?.message || error.response?.data?.Message || (error.code === 'ECONNABORTED' ? '请求超时' : error.message);
    throw Object.assign(new Error(`语音识别服务请求失败${status ? `（HTTP ${status}）` : ''}：${String(message).slice(0, 600)}`), {statusCode: status});
  } finally {clearInterval(poll);}
}
function normalizeSegments(segments) {
  if (!Array.isArray(segments) || segments.length > 200000) throw new Error('语音识别返回的分段数据无效或过多');
  const result = segments.map(segment => {
    const start = Number(segment.start), end = Number(segment.end), text = String(segment.text || '').replace(/\r\n?/g, '\n').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > 365 * 24 * 3600) throw new Error('语音识别返回了无效的分段时间');
    if (!text) return null;
    const speaker = segment.speaker === undefined || segment.speaker === null ? undefined : String(segment.speaker).slice(0, 120);
    return {start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text, ...(segment.words?.length ? {words:segment.words} : {}), ...(speaker ? {speaker} : {})};
  }).filter(Boolean).sort((left, right) => left.start - right.start || left.end - right.end);
  if (!result.length) throw new Error('语音识别已结束，但没有返回有效语音内容');
  if (Buffer.byteLength(JSON.stringify(result)) > 32 * 1024 * 1024) throw new Error('语音识别结果超过 32 MB，请分段处理音频');
  return result.map((segment, index) => ({index: index + 1, ...segment}));
}
function tencentWords(sentence) {
  const origin=sentence.StartMs ?? sentence.StartTime, end=sentence.EndMs ?? sentence.EndTime;
  const words=[];
  let previous=origin;
  for(const item of Array.isArray(sentence.Words)?sentence.Words:[]){
    if(!item?.Word?.trim())continue;
    const a=item.OffsetStartMs,b=item.OffsetEndMs;
    // Tencent duplicates the preceding word's interval for punctuation.
    // The displayed sentence retains punctuation, but it is not a spoken word.
    if(/^[\p{P}\s]+$/u.test(item.Word))continue;
    if(!Number.isFinite(a)||!Number.isFinite(b)||a<0||b<=a||origin+a<previous||origin+b>end)return [];
    words.push({start:(origin+a)/1000,end:(origin+b)/1000,text:item.Word.trim()});
    previous=origin+b;
  }
  return words;
}
function tencentSegments(result, diarization) {
  const detail = Array.isArray(result?.ResultDetail) ? result.ResultDetail : result?.Result?.SentenceInfo;
  return normalizeSegments((detail || []).map(sentence => ({
    start: Number(sentence.StartMs ?? sentence.StartTime) / 1000, end: Number(sentence.EndMs ?? sentence.EndTime) / 1000,
    words:tencentWords(sentence),
    text: sentence.FinalSentence || sentence.Text || sentence.SliceSentence,
    ...(diarization === 'yes' ? {speaker: sentence.SpeakerId ?? sentence.SpeakerID ?? sentence.speakerId ?? sentence.speaker_id} : {})
  })));
}
function aliyunSegments(data, diarization) {
  const transcripts = Array.isArray(data?.transcripts) ? data.transcripts : [];
  return normalizeSegments(transcripts.flatMap(transcript => Array.isArray(transcript.sentences) ? transcript.sentences : []).map(sentence => ({
    start: Number(sentence.begin_time) / 1000, end: Number(sentence.end_time) / 1000, text: sentence.text,
    ...(diarization === 'yes' ? {speaker: sentence.speaker_id} : {})
  })));
}
async function recognizeTencent(audioUrl, parameters, taskId, timing) {
  const asr = require('../../script/03_asr');
  const overrides = {EngineModelType: parameters.engineModelType || config.asr.engineModelType,
    SpeakerDiarization: parameters.diarization === 'yes' ? 1 : 0,
    ...(parameters.diarization === 'yes' ? {SpeakerNumber: parameters.speakerCount} : {}),
    ...(parameters.hotwords?.trim() ? {HotwordList: parameters.hotwords.trim()} : {})};
  throwIfCancelled(taskId);
  const remoteTaskId = await asr.submitAsrTask(audioUrl, taskId, overrides);
  throwIfCancelled(taskId);
  const result = await asr.waitForAsrCompletion(remoteTaskId, taskId, {intervalMs: timing.pollIntervalMs, maxWaitMs: timing.maxWaitMs});
  throwIfCancelled(taskId);
  return tencentSegments(result, parameters.diarization);
}
async function recognizeAliyun(audioUrl, parameters, taskId, timing) {
  const base = serviceBaseUrl(), headers = {Authorization: `Bearer ${String(settingsStore.get('ALIYUN_ASR_API_KEY')).trim()}`, 'X-DashScope-Async': 'enable', 'Content-Type': 'application/json'};
  const requestParameters = {channel_id: [0], diarization_enabled: parameters.diarization === 'yes',
    ...(parameters.diarization === 'yes' && parameters.speakerCount ? {speaker_count: parameters.speakerCount} : {}),
    ...(parameters.language?.trim() ? {language_hints: [parameters.language.trim()]} : {})};
  const submission = await requestJson({method: 'POST', url: `${base}/services/audio/asr/transcription`, headers,
    data: {model: settingsStore.get('ALIYUN_ASR_MODEL', 'paraformer-v2'), input: {file_urls: [audioUrl]}, parameters: requestParameters}}, taskId, timing);
  const remoteTaskId = submission.output?.task_id;
  if (typeof remoteTaskId !== 'string' || !remoteTaskId || remoteTaskId.length > 200) throw new Error('阿里云没有返回有效语音识别任务编号');
  const deadline = Date.now() + timing.maxWaitMs;
  let method = 'GET';
  while (true) {
    throwIfCancelled(taskId);
    if (Date.now() >= deadline) throw new Error('阿里云语音识别等待超时，请稍后重试或提高 ASR_MAX_WAIT_MS');
    let response;
    try {response = await requestJson({method, url: `${base}/tasks/${encodeURIComponent(remoteTaskId)}`, headers}, taskId, timing);}
    catch (error) {
      // Existing DashScope endpoints support GET; newer workspace endpoints
      // document POST. Fall back only for an explicit method rejection.
      if (method === 'GET' && error.statusCode === 405) {method = 'POST';continue;}
      throw error;
    }
    const output = response.output || response, status = output.task_status;
    if (status === 'SUCCEEDED') {
      const results = output.results;
      if (!Array.isArray(results) || !results.length || results.some(result => result.subtask_status && result.subtask_status !== 'SUCCEEDED')) throw new Error('阿里云转写子任务失败：' + String(results?.find(result => result.subtask_status !== 'SUCCEEDED')?.message || '没有可下载的转写结果').slice(0, 600));
      const segments = [];
      for (const result of results) {
        throwIfCancelled(taskId);
        let url;
        try {url = new URL(result.transcription_url);} catch (_) {throw new Error('阿里云返回的转写结果地址无效');}
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('阿里云转写结果必须通过 HTTP(S) 下载');
        // Signed result URLs need no API credentials. Never forward the API key.
        const transcript = await requestJson({method: 'GET', url: url.toString()}, taskId, timing);
        segments.push(...aliyunSegments(transcript, parameters.diarization));
      }
      return normalizeSegments(segments);
    }
    if (!['PENDING', 'RUNNING', 'UNKNOWN'].includes(status)) throw new Error(`阿里云语音识别失败：${String(output.message || response.message || status || '未知状态').slice(0, 600)}`);
    logger.progress('语音识别', null, taskId, `阿里云${status === 'PENDING' ? '排队中' : '处理中'}`, {mode: 'indeterminate', stage: '云端转写'});
    await cancellableDelay(Math.min(timing.pollIntervalMs, Math.max(1, deadline - Date.now())), taskId);
  }
}
async function recognizeLocal(audioPath, parameters, taskId, timing) {
  const deadline=Date.now()+timing.maxWaitMs;
  try {
    return await runLocal(audioPath,parameters,taskId,timing);
  } catch (error) {
    throwIfCancelled(taskId);
    const remaining=deadline-Date.now();
    if (!error.gpuFailure || parameters.device!=='auto' || parameters.computeType!=='default' || remaining<=0) throw error;
    logger.progress('语音识别',null,taskId,'GPU 识别失败，正在使用 CPU 重试',{mode:'indeterminate',stage:'loading'});
    return runLocal(audioPath,{...parameters,device:'cpu',computeType:'int8'},taskId,{maxWaitMs:remaining});
  }
}
function runLocal(audioPath, parameters, taskId, timing) {
  const executable = pythonExecutable(), script = path.resolve(__dirname, '../../script/canvas_asr.py');
  const workerConfiguration = {audioPath: path.resolve(audioPath), modelPath: localDirectory('WHISPER_MODEL_PATH', 'Whisper 模型'),
    ...(parameters.diarization === 'yes' ? {pyannoteModelPath: localDirectory('PYANNOTE_MODEL_PATH', 'Pyannote 说话人模型')} : {}),
    device: parameters.device, computeType: parameters.computeType, language: parameters.language || '', hotwords: parameters.hotwords || '',
    diarization: parameters.diarization, speakerCount: parameters.speakerCount, minSpeakers: parameters.minSpeakers, maxSpeakers: parameters.maxSpeakers};
  return new Promise((resolve, reject) => {
    let gpu=false;
    let child, result, settled = false, stdout = '', stderr = '', stdoutBytes = 0;
    let cancellationTimer, timeoutTimer;
    const cleanup = () => {clearInterval(cancellationTimer);clearTimeout(timeoutTimer);};
    const fail = error => {
      if (settled) return;
      settled = true;cleanup();
      try {child?.kill();} catch (_) {}
      reject(error);
    };
    try {
      throwIfCancelled(taskId);
      child = require('child_process').spawn(executable, ['-u', script], {shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: {...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1', PYTHONIOENCODING: 'utf-8'}});
      child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
      const processLine = line => {
        if (!line.trim() || settled) return;
        let event;
        try {event = JSON.parse(line);} catch (_) {return fail(new Error('本地语音识别进程返回了无效的 NDJSON 数据'));}
        if (!event || typeof event !== 'object' || !['error', 'progress', 'result'].includes(event.type)) return fail(new Error('本地语音识别进程返回了未知的协议事件'));
        if (event.type === 'progress' && event.device) gpu=event.device==='cuda';
        if (event.stage==='diarizing') gpu=false;
        if (event.type === 'error') {
          const error=new Error(`本地语音识别失败：${String(event.message || '模型运行失败').slice(0, 1000)}`);
          error.gpuFailure=gpu && /cuda|cublas|cudnn|gpu|out of memory|device-side|显存/i.test(error.message);
          return fail(error);
        }
        if (event.type === 'progress') logger.progress('语音识别', Number.isFinite(event.percent) ? event.percent : null, taskId, String(event.detail || event.stage || '本地模型处理中').slice(0, 500), {mode: Number.isFinite(event.percent) ? 'determinate' : 'indeterminate', stage: String(event.stage || '本地转写').slice(0, 100)});
        else if (event.type === 'result') {
          try {result = normalizeSegments(event.segments);} catch (error) {fail(error);}
        }
      };
      child.stdout.on('data', chunk => {
        stdoutBytes += Buffer.byteLength(chunk);
        if (stdoutBytes > 64 * 1024 * 1024) return fail(new Error('本地语音识别进程输出过大，请分段处理音频'));
        stdout += chunk.toString('utf8');
        let newline;
        while ((newline = stdout.indexOf('\n')) >= 0) {const line = stdout.slice(0, newline);stdout = stdout.slice(newline + 1);processLine(line);}
        if (Buffer.byteLength(stdout) > 32 * 1024 * 1024) fail(new Error('本地语音识别单条结果超过 32 MB'));
      });
      child.stderr.on('data', chunk => {stderr = (stderr + chunk.toString('utf8')).slice(-8000);});
      child.on('error', error => fail(new Error(`无法启动本地 Python 语音识别进程：${error.message}`)));
      child.stdin.on('error', error => fail(new Error(`无法向本地语音识别进程发送配置：${error.message}`)));
      child.on('close', code => {
        if (settled) return;
        if (stdout.trim()) processLine(stdout);
        if (settled) return;
        try {throwIfCancelled(taskId);} catch (error) {return fail(error);}
        if (code !== 0) return fail(Object.assign(new Error(`本地语音识别进程异常退出（${code}）：${stderr.trim().slice(-2000) || '请检查 faster-whisper、pyannote.audio 和模型配置'}`),{gpuFailure:gpu}));
        if (!result?.length) return fail(new Error('本地语音识别没有返回有效语音内容'));
        settled = true;cleanup();resolve(result);
      });
      cancellationTimer = setInterval(() => {try {throwIfCancelled(taskId);} catch (error) {fail(error);}}, 100);
      timeoutTimer = setTimeout(() => fail(new Error('本地语音识别运行超时，请检查模型设备或提高 ASR_MAX_WAIT_MS')), timing.maxWaitMs);
      child.stdin.end(JSON.stringify(workerConfiguration));
    } catch (error) {fail(error);}
  });
}
async function executeAsr({input, workDir, taskId, parameters = {}}) {
  throwIfCancelled(taskId);
  const normalized = preflightAsr(parameters), timing = asrTiming();
  if (!input?.path || input.collection) throw new Error('语音识别需要单个本地音频文件');
  noLinks(input.path);
  if (!fs.statSync(input.path).isFile() || fs.statSync(input.path).size <= 0) throw new Error('语音识别音频文件为空或不可读取');
  await outputDirectory(workDir);
  logger.progress('语音识别', null, taskId, normalized.provider === 'local' ? '准备本地模型' : '上传音频', {mode: 'indeterminate', stage: '准备识别'});
  let segments, removeAudio;
  if (normalized.provider === 'local') segments = await recognizeLocal(input.path, normalized, taskId, timing);
  else {
    const {normalizeCosPrefix, DEFAULT_COS_PREFIX} = require('../../utils/cosPath');
    const root = normalizeCosPrefix(require('../../config/settingsStore').settingsStore.get('COS_OUTPUT_PREFIX', DEFAULT_COS_PREFIX));
    const url = await require('../../script/02_upload_cos').uploadAudio(input.path,
      `canvas-asr-${require('crypto').randomUUID()}`, taskId, `${root}/_asr`, input.name,
      remove => {removeAudio = remove;});
    throwIfCancelled(taskId);
    segments = normalized.provider === 'aliyun' ? await recognizeAliyun(url, normalized, taskId, timing) : await recognizeTencent(url, normalized, taskId, timing);
  }
  throwIfCancelled(taskId);
  segments = normalizeSegments(segments);
  if (normalized.diarization !== 'yes') segments = segments.map(({speaker, ...segment}) => segment);
  const srt = renderSrt(segments.map(segment => ({start: Math.round(segment.start * 1000), end: Math.round(segment.end * 1000), text: segment.text.replace(/\n[ \t]*\n+/g, '\n')})));
  const txt = segments.map(segment => `${segment.speaker !== undefined ? `[说话人 ${segment.speaker}] ` : ''}${segment.text}`).join('\n');
  const transcript = JSON.stringify({version: 1, kind: 'transcript', provider: normalized.provider, language: normalized.language || '', segments}, null, 2);
  const outputs = [
    {path: path.join(workDir, 'output.srt'), type: 'document', format: 'srt', collection: false, outputPort: 'output'},
    {path: path.join(workDir, 'output.txt'), type: 'document', format: 'txt', collection: false, outputPort: 'text'},
    {path: path.join(workDir, 'transcript.json'), type: 'document', format: 'json', collection: false, outputPort: 'transcript'}
  ];
  for (const [index, content] of [srt, txt, transcript].entries()) {
    throwIfCancelled(taskId);
    if (fs.existsSync(outputs[index].path)) noLinks(outputs[index].path);
    await fs.promises.writeFile(outputs[index].path, content, 'utf8');
  }
  throwIfCancelled(taskId);
  if (removeAudio) {
    try {
      await removeAudio();
      logger.info('已清理本次语音识别的 COS 中转音频', taskId);
    } catch {
      logger.warn('语音识别结果已保存，但中转音频清理失败，请检查 COS 删除权限或在云盘 _asr 目录手动清理。', taskId);
    }
  }
  return {outputs};
}

module.exports = {preflightAsr, executeAsr, normalizeAsrParameters, pythonExecutable, normalizeSegments, tencentSegments, aliyunSegments, recognizeLocal};
