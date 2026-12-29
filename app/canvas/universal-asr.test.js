const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const {EventEmitter} = require('events');
const {PassThrough} = require('stream');
const {settingsStore} = require('../../config/settingsStore');
const {requestCancel, clearCancel} = require('../../utils/cancellation');
const {executeAsr, preflightAsr, normalizeSegments} = require('./universal-asr');
const {parseSrt} = require('./universal-documents');

const cloudSettings = {COS_BUCKET: 'mock-bucket', COS_REGION: 'ap-guangzhou', TENCENT_SECRET_ID: 'fake-secret-id', TENCENT_SECRET_KEY: 'fake-secret-key', ALIYUN_ASR_API_KEY: 'fake-aliyun-key', ASR_POLL_INTERVAL_MS: 1, ASR_MAX_WAIT_MS: 2000, ASR_REQ_TIMEOUT_SEC: 1};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-universal-asr-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));assert.match(path.basename(root), /^liveflow-universal-asr-/);
    fs.rmSync(root, {recursive: true, force: true});
  });
  const input = {path: path.join(root, 'audio.wav'), type: 'audio', format: 'wav', collection: false};fs.writeFileSync(input.path, 'synthetic-mock-audio');
  const model = path.join(root, 'whisper'), pyannote = path.join(root, 'pyannote');fs.mkdirSync(model);fs.mkdirSync(pyannote);
  for (const name of ['model.bin', 'config.json', 'tokenizer.json']) fs.writeFileSync(path.join(model, name), 'mock-model-file');
  return {root, input, work: name => path.join(root, name), localSettings: {PYTHON_PATH: process.execPath, WHISPER_MODEL_PATH: model, PYANNOTE_MODEL_PATH: pyannote}};
}
async function serverFixture(t, respond) {
  const calls = [], server = http.createServer(async (req, res) => {
    let body = '';for await (const chunk of req) body += chunk;
    const call = {method: req.method, path: req.url, headers: req.headers, body: body ? JSON.parse(body) : null};calls.push(call);
    const result = respond(call, calls);
    res.writeHead(result.status || 200, {'Content-Type': 'application/json'});res.end(JSON.stringify(result.data));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.closeAllConnections();server.close(resolve);}));
  return {calls, base: `http://127.0.0.1:${server.address().port}/api/v1`, origin: `http://127.0.0.1:${server.address().port}`};
}
function mockUpload(t) {
  const calls = [];
  calls.removed = [];
  t.mock.method(require('../../script/02_upload_cos'), 'uploadAudio', async (...args) => {
    calls.push(args);
    args[5](async () => { calls.removed.push(args[1]); });
    return 'https://mock-cos.invalid/audio.wav?signature=fake';
  });
  return calls;
}

test('concurrent ASR cleanup targets only the successful upload, after local output is saved', async t => {
  const f = fixture(t), asr = require('../../script/03_asr');
  const uploaded = [], removed = [];
  const client = settingsStore.scopedRun(cloudSettings, () => require('../../script/02_upload_cos').getCosClient());
  t.mock.method(client,'putObject',({Body, Key}, callback) => {
    uploaded.push(Key);
    Body.on('end', () => callback(null,{headers:{'x-cos-version-id':'v1'}})).resume();
  });
  t.mock.method(client,'getObjectUrl',({Key}, callback) => callback(null,{Url:'https://mock.invalid/'+Key}));
  t.mock.method(client,'deleteObject',(params, callback) => {
    removed.push({params, saved: ['output.srt','output.txt','transcript.json'].every(name => fs.existsSync(path.join(f.work('ok'), name)))});
    callback(new Error('simulated deletion failure'));
  });
  const warnings = t.mock.method(require('../../utils/logger'), 'warn', () => {});
  let successKey;
  t.mock.method(asr,'submitAsrTask',async (url,id) => {
    if (id === 'ok') successKey = url.slice('https://mock.invalid/'.length);
    return id;
  });
  t.mock.method(asr,'waitForAsrCompletion',async id => {
    if (id !== 'ok') throw new Error('recognition failed');
    return {ResultDetail:[{StartMs:0,EndMs:1000,FinalSentence:'成功'}]};
  });
  const run = taskId => executeAsr({taskId, input:f.input, workDir:f.work(taskId), parameters:{provider:'tencent'}});
  const [result] = await settingsStore.scopedRun({...cloudSettings,COS_OUTPUT_PREFIX:'test/asr'}, () =>
    Promise.all([run('ok'), assert.rejects(run('failed'), /recognition failed/)]));
  assert.equal(result.outputs.length,3);
  assert.equal(new Set(uploaded).size,2);
  assert.ok(uploaded.includes(successKey) && successKey.startsWith('test/asr/_asr/canvas-asr-'));
  assert.deepEqual(removed,[{params:{Bucket:cloudSettings.COS_BUCKET,Region:cloudSettings.COS_REGION,Key:successKey,VersionId:'v1'},saved:true}]);
  assert.ok(warnings.mock.calls.some(call => call.arguments[0].includes('清理失败')));
});

test('ASR preflight checks cloud credentials and local configured model folders synchronously without downloading', t => {
  const f = fixture(t), original = settingsStore.get;
  let values = {};
  t.mock.method(settingsStore, 'get', (key, fallback) => Object.hasOwn(values, key) ? values[key] : fallback);
  assert.throws(() => preflightAsr({provider: 'tencent'}), error => error.code === 'COS_CONFIGURATION_MISSING');
  values = {...cloudSettings, ALIYUN_ASR_API_KEY: ''};
  assert.throws(() => preflightAsr({provider: 'aliyun'}), /ALIYUN_ASR_API_KEY/);
  values = {...f.localSettings};
  assert.equal(preflightAsr({provider: 'local'}).provider, 'local');
  values.PYANNOTE_MODEL_PATH = f.work('missing');
  assert.throws(() => preflightAsr({provider: 'local', diarization: 'yes'}), /PYANNOTE_MODEL_PATH/);
  values.WHISPER_MODEL_PATH = '';
  assert.throws(() => preflightAsr({provider: 'local'}), /WHISPER_MODEL_PATH/);
  values.WHISPER_MODEL_PATH = f.localSettings.WHISPER_MODEL_PATH;
  fs.unlinkSync(path.join(values.WHISPER_MODEL_PATH, 'model.bin'));
  assert.throws(() => preflightAsr({provider: 'local'}), /model.bin/);
  values = {...cloudSettings};
  assert.throws(() => preflightAsr({provider: 'aliyun', diarization: 'yes', speakerCount: 1}), /至少为 2/);
  assert.throws(() => preflightAsr({provider: 'tencent', diarization: 'yes', speakerCount: 11}), /最多为 10/);
  assert.throws(() => preflightAsr({provider: 'local', minSpeakers: 5, maxSpeakers: 2}), /不能大于/);
  assert.equal(typeof original, 'function');
});

test('Tencent ASR forwards diarization parameters, retains speaker zero and emits valid SRT, TXT and structured transcript', async t => {
  const f = fixture(t), uploads = mockUpload(t), asr = require('../../script/03_asr'), calls = [];
  f.input.name = '直播_转码为音频_v2.wav';
  t.mock.method(asr, 'submitAsrTask', async (...args) => {calls.push(args);return 123;});
  t.mock.method(asr, 'waitForAsrCompletion', async id => {
    assert.equal(id, 123);return {ResultDetail: [{StartMs: 100, EndMs: 1500, FinalSentence: '第一句', SpeakerId: 0}, {StartMs: 1500, EndMs: 2500, FinalSentence: '第二句', SpeakerId: 1}]};
  });
  const result = await settingsStore.scopedRun(cloudSettings, () => executeAsr({input: f.input, workDir: f.work('tencent'), parameters: {diarization: 'yes', speakerCount: 2, engineModelType: '16k_zh_en', hotwords: '腾讯云|5'}}));
  assert.equal(uploads.length, 1);assert.equal(calls[0][2].SpeakerDiarization, 1);assert.equal(calls[0][2].SpeakerNumber, 2);assert.equal(calls[0][2].HotwordList, '腾讯云|5');
  assert.deepEqual(result.outputs.map(output => output.outputPort), ['output', 'text', 'transcript']);
  assert.equal(uploads[0][4],f.input.name);
  assert.deepEqual(uploads.removed, [uploads[0][1]]);
  assert.deepEqual(parseSrt(fs.readFileSync(result.outputs[0].path, 'utf8')).map(cue => cue.text), ['第一句', '第二句']);
  assert.match(fs.readFileSync(result.outputs[1].path, 'utf8'), /\[说话人 0\] 第一句/);
  const transcript = JSON.parse(fs.readFileSync(result.outputs[2].path));
  assert.deepEqual(transcript.segments[0], {index: 1, start: 0.1, end: 1.5, text: '第一句', speaker: '0'});
  await settingsStore.scopedRun(cloudSettings, () => executeAsr({input: f.input, workDir: f.work('tencent-no-speakers')}));
  assert.equal(calls[1][2].SpeakerDiarization, 0);assert.equal(calls[1][2].SpeakerNumber, undefined);
});

test('legacy Tencent submission defaults remain compatible and optional overrides are allow-listed', async t => {
  const Client = require('tencentcloud-sdk-nodejs').asr.v20190614.Client, calls = [];
  t.mock.method(Client.prototype, 'CreateRecTask', async params => {calls.push(params);return {Data: {TaskId: 7}, RequestId: 'mock-request'};});
  await settingsStore.scopedRun(cloudSettings, async () => {
    const {submitAsrTask} = require('../../script/03_asr');
    await submitAsrTask('https://mock-cos.invalid/audio.wav');
    await submitAsrTask('https://mock-cos.invalid/audio.wav', null, {SpeakerDiarization: 0, SpeakerNumber: 2, SourceType: 1, Url: 'bad'});
  });
  assert.equal(calls[0].SpeakerDiarization, 1);assert.equal(calls[1].SpeakerDiarization, 0);
  assert.equal(calls[1].SpeakerNumber, 2);assert.equal(calls[1].SourceType, 0);assert.equal(calls[1].Url, 'https://mock-cos.invalid/audio.wav');
});

test('Aliyun loopback async submission and polling honor official body fields and never forward API keys to transcript downloads', async t => {
  const f = fixture(t), uploads = mockUpload(t);let polls = 0, server;
  server = await serverFixture(t, call => {
    if (call.path.endsWith('/transcription')) return {data: {output: {task_id: 'loop-task', task_status: 'PENDING'}}};
    if (call.path.endsWith('/tasks/loop-task')) return {data: {output: ++polls < 2 ? {task_status: 'PENDING'} : {task_status: 'SUCCEEDED', results: [{subtask_status: 'SUCCEEDED', transcription_url: `${server.origin}/result.json`}]}}};
    return {data: {transcripts: [{sentences: [{begin_time: 200, end_time: 1700, text: '阿里转写内容', speaker_id: 0}]}]}};
  });
  const result = await settingsStore.scopedRun({...cloudSettings, ALIYUN_ASR_BASE_URL: server.base}, () => executeAsr({input: f.input, workDir: f.work('aliyun'), parameters: {provider: 'aliyun', diarization: 'yes', speakerCount: 2, language: 'zh'}}));
  const submission = server.calls[0];
  assert.deepEqual(uploads.removed,[uploads[0][1]]);
  assert.equal(submission.method, 'POST');assert.equal(submission.headers['x-dashscope-async'], 'enable');
  assert.equal(submission.body.model, 'paraformer-v2');assert.deepEqual(submission.body.parameters, {channel_id: [0], diarization_enabled: true, speaker_count: 2, language_hints: ['zh']});
  assert.ok(server.calls.filter(call => call.path.includes('/tasks/')).every(call => call.method === 'GET'));
  assert.equal(server.calls.at(-1).headers.authorization, undefined);
  assert.equal(JSON.parse(fs.readFileSync(result.outputs[2].path)).segments[0].speaker, '0');
});

test('Aliyun supports method rejection fallback and refuses failed or empty subtasks without output artifacts', async t => {
  const f = fixture(t), uploads = mockUpload(t);let server;
  server = await serverFixture(t, call => {
    if (call.path.endsWith('/transcription')) return {data: {output: {task_id: 'fallback'}}};
    if (call.method === 'GET') return {status: 405, data: {message: 'Use POST'}};
    return {data: {output: {task_status: 'SUCCEEDED', results: [{subtask_status: 'FAILED', message: '测试下载失败'}]}}};
  });
  await settingsStore.scopedRun({...cloudSettings, ALIYUN_ASR_BASE_URL: server.base}, () => assert.rejects(executeAsr({input: f.input, workDir: f.work('ali-fail'), parameters: {provider: 'aliyun'}}), /子任务失败/));
  assert.deepEqual(server.calls.map(call => call.method), ['POST', 'GET', 'POST']);
  assert.equal(fs.existsSync(path.join(f.work('ali-fail'), 'transcript.json')), false);
  assert.deepEqual(uploads.removed, []);
  assert.throws(() => normalizeSegments([]), /没有返回有效/);
  assert.throws(() => normalizeSegments([{start: 2, end: 1, text: 'bad'}]), /无效的分段时间/);
});

function fakeWorker(t, behavior) {
  const calls = [];
  t.mock.method(require('child_process'), 'spawn', (command, args, options) => {
    const child = new EventEmitter();child.stdin = new PassThrough();child.stdout = new PassThrough();child.stderr = new PassThrough();
    child.kill = () => {child.killed = true;setImmediate(() => child.emit('close', null));return true;};
    let stdin = '';child.stdin.on('data', chunk => stdin += chunk);
    child.stdin.on('finish', () => setImmediate(() => behavior(child, JSON.parse(stdin))));
    calls.push({command, args, options, child});return child;
  });
  return calls;
}

test('local defaults are shared by the execution and parameter UI, with explicit node overrides taking priority', async t => {
  const f = fixture(t);
  const defaults = {...f.localSettings, ASR_PROVIDER: 'local', ASR_LOCAL_DEVICE: 'cpu', ASR_LOCAL_COMPUTE_TYPE: 'int8'};
  await settingsStore.scopedRun(defaults, async () => {
    const normalized = preflightAsr();
    assert.equal(normalized.provider, 'local');assert.equal(normalized.device, 'cpu');assert.equal(normalized.computeType, 'int8');
    const schema = require('./universal-parameters').universalSchema('asr');
    for (const key of ['provider', 'device', 'computeType']) assert.equal(schema.find(field => field.key === key).default, normalized[key]);
    const override = preflightAsr({provider: 'local', device: 'cuda', computeType: 'int8_float16'});
    assert.equal(override.device, 'cuda');assert.equal(override.computeType, 'int8_float16');
    let received;
    fakeWorker(t, (child, configuration) => {
      received = configuration;
      child.stdout.end(JSON.stringify({type: 'result', segments: [{start: 0, end: 1, text: '离线识别'}]}) + '\n');
      child.emit('close', 0);
    });
    t.mock.method(require('../../script/02_upload_cos'), 'uploadAudio', () => {throw new Error('offline must never upload');});
    const result = await executeAsr({input: f.input, workDir: f.work('defaults')});
    assert.equal(received.device, 'cpu');assert.equal(received.computeType, 'int8');
    assert.equal(result.outputs.length, 3);
  });
});

test('local worker uses offline stdin configuration, handles split UTF-8 NDJSON, and preserves speaker mapping', async t => {
  const f = fixture(t);let received;
  t.mock.method(require('../../script/02_upload_cos'), 'uploadAudio', async () => {throw new Error('本地识别不能上传');});
  const calls = fakeWorker(t, (child, configuration) => {
    received = configuration;
    const bytes = Buffer.from(JSON.stringify({type: 'result', segments: [{index: 1, start: 0, end: 1.25, text: '本地转写 😀', speaker: 'SPEAKER_00'}]}) + '\n');
    const chinese = bytes.indexOf(Buffer.from('本地'));child.stdout.write(bytes.subarray(0, chinese + 1));child.stdout.write(bytes.subarray(chinese + 1));child.stdout.end();child.emit('close', 0);
  });
  const result = await settingsStore.scopedRun(f.localSettings, () => executeAsr({input: f.input, workDir: f.work('local'), parameters: {provider: 'local', diarization: 'yes', speakerCount: 2, language: 'zh', hotwords: '机密提示词', device: 'cpu', computeType: 'int8'}}));
  assert.equal(calls[0].options.shell, false);assert.equal(calls[0].options.windowsHide, true);assert.equal(calls[0].options.env.HF_HUB_OFFLINE, '1');
  assert.equal(calls[0].args.includes('机密提示词'), false);assert.equal(received.hotwords, '机密提示词');assert.equal(received.modelPath, f.localSettings.WHISPER_MODEL_PATH);
  assert.equal(received.pyannoteModelPath, f.localSettings.PYANNOTE_MODEL_PATH);assert.equal(received.computeType, 'int8');
  assert.match(fs.readFileSync(result.outputs[1].path, 'utf8'), /本地转写 😀/);
});

test('local worker dependency errors, empty results, timeout and cancellation fail without success artifacts', async t => {
  const f = fixture(t), taskId = `local-asr-cancel-${Date.now()}`;
  const calls = fakeWorker(t, (child, configuration) => {
    const name = path.basename(configuration.audioPath);
    if (name === 'missing.wav') {child.stdout.write(JSON.stringify({type: 'error', message: '缺少 faster-whisper，请安装本地依赖'}) + '\n');return;}
    if (name === 'protocol.wav') {child.stdout.write('null\n');return;}
    if (name === 'empty.wav') {child.stdout.write(JSON.stringify({type: 'result', segments: []}) + '\n');child.emit('close', 0);return;}
    if (name === 'cancel.wav') requestCancel(taskId);
  });
  try {
    for (const [name, expression] of [['missing', /faster-whisper/], ['protocol', /未知的协议事件/], ['empty', /没有返回有效/], ['timeout', /运行超时/], ['cancel', error => error.cancelled]]) {
      const input = {...f.input, path: path.join(f.root, `${name}.wav`)};fs.writeFileSync(input.path, 'fake-audio');
      await settingsStore.scopedRun({...f.localSettings, ASR_MAX_WAIT_MS: name === 'cancel' ? 1000 : 30}, () => assert.rejects(executeAsr({input, taskId, workDir: f.work(name), parameters: {provider: 'local'}}), expression));
      assert.equal(fs.existsSync(path.join(f.work(name), 'transcript.json')), false);
    }
    assert.ok(calls.every(call => call.child.killed));
  } finally {clearCancel(taskId);}
});

test('automatic GPU out-of-memory retries on CPU once, manual CUDA stays explicit', async t=>{
  const f=fixture(t), modes=[];
  fakeWorker(t,(child,config)=>{
    modes.push(config.device);
    if (config.device==='cpu') {
      child.stdout.write(JSON.stringify({type:'result',segments:[{start:0,end:1,text:'恢复'}]})+'\n');
      child.emit('close',0);
    } else {
      child.stdout.write(JSON.stringify({type:'progress',device:'cuda',stage:'loading'})+'\n');
      child.stdout.write(JSON.stringify({type:'error',message:'CUDA out of memory'})+'\n');
    }
  });
  const run=device=>settingsStore.scopedRun(f.localSettings,()=>executeAsr({input:f.input,workDir:f.work(device),parameters:{provider:'local',device,computeType:'default'}}));
  await run('auto');
  await assert.rejects(run('cuda'),/CUDA out of memory/);
  assert.deepEqual(modes,['auto','cpu','cuda']);
});

test('Tencent word offsets and finance terms reach reviewed cut timing with sentence fallback',async t=>{
  const f=fixture(t),asr=require('../../script/03_asr');
  mockUpload(t);
  t.mock.method(asr,'submitAsrTask',async (_,id,params)=>{
    assert.equal(params.HotwordList,'科创板|8,创业板|5');
    return 1;
  });
  t.mock.method(asr,'waitForAsrCompletion',async()=>({ResultDetail:[
    {StartMs:10000,EndMs:12000,FinalSentence:'看，呃，科创板。',Words:[
      {Word:'看',OffsetStartMs:0,OffsetEndMs:600},{Word:'，',OffsetStartMs:0,OffsetEndMs:600},{Word:'呃',OffsetStartMs:600,OffsetEndMs:1000},
      {Word:'科创板',OffsetStartMs:1000,OffsetEndMs:2000},{Word:'。',OffsetStartMs:1000,OffsetEndMs:2000}]},
    {StartMs:12000,EndMs:13000,FinalSentence:'回调',Words:[{Word:'回调',OffsetStartMs:500,OffsetEndMs:1500}]}
  ]}));
  const result=await settingsStore.scopedRun({...cloudSettings,ASR_FINANCE_HOTWORDS:'科创板\n创业板'},()=>executeAsr({
    input:f.input,workDir:f.work('words'),parameters:{provider:'tencent',hotwords:'科创板|8'}}));
  const transcript=JSON.parse(fs.readFileSync(result.outputs[2].path,'utf8'));
  assert.equal(transcript.segments[0].words[2].start,11);
  assert.equal(transcript.segments[1].words,undefined);
  const doc={duration:13,lines:[[10,12,'看，呃，科创板。'],[12,13,'回调']],candidates:[{start:10,end:13,first:0,last:1}]};
  const {attachWords,expandWords}=require('./cut-words');
  attachWords(doc,transcript);expandWords(doc);
  assert.equal(doc.candidates[0].last,3);
  assert.equal(doc.lines[2][2],'科创板。');
  const clip=require('./smart-cut').compile(doc,{start:10,end:13,omit:[1],breaks:[[2,1]]});
  assert.deepEqual(clip.drop,[[10.6,11]]);
  assert.equal(clip.duration,2.6);
  assert.deepEqual(clip.lines,[[10,10.6,'看，'],[11,12,'科创板。'],[12,13,'回调']]);
  assert.throws(()=>require('./finance-hotwords').financeHotwords(Array.from({length:129},(_,i)=>'词'+i).join(',')),/128/);
});
