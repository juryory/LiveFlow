const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {Readable} = require('stream');
const axios = require('axios');
const {settingsStore} = require('../../config/settingsStore');
const {requestCancel, clearCancel} = require('../../utils/cancellation');
const {invokeConversation, MEDIA_FILE_LIMIT, MEDIA_TOTAL_LIMIT} = require('./universal-model');

const secret = 'universal-model-fixture-secret';
const messages = [
  {role: 'system', content: '只使用材料中的事实。'},
  {role: 'user', content: '第一份材料'},
  {role: 'assistant', content: '上次生成的正文'},
  {role: 'user', content: '按上述会话继续处理新材料。'}
];
const allCapabilities = ['text', 'image', 'vision', 'audio_input', 'video_input'];
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAACAAIDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAE1/f//Z', 'base64');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1cAAAAASUVORK5CYII=', 'base64');
const webp = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(28)]);

function fixture(t, {protocol = 'openai-compatible', capabilities = ['text'], reasoningMode = 'normal', advanced = {}, response, post} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-conversation-'));
  const requests = [];
  const source = {id: 'fixture', name: 'Fixture model source', protocol, baseUrl: 'https://mock.invalid/v1/', apiKey: secret, advanced,
    models: [{id: 'fixture-model', capabilities, supportsReasoning: true}]};
  const overrides = {SETTINGS_SCHEMA_VERSION: '2', MODEL_SOURCES_JSON: JSON.stringify([source]),
    TASK_MODEL_BINDINGS_JSON: JSON.stringify({summary: {sourceId: source.id, modelId: 'fixture-model', reasoningMode},
      timeline: {sourceId: source.id, modelId: 'fixture-model', reasoningMode}}), AI_TEXT_TIMEOUT_MS: '240000',
    AI_TEMPERATURE: '0.3', AI_TOP_P: '0.6', AI_MAX_TOKENS: '2048'};
  t.mock.method(axios, 'post', async (url, body, options) => {
    requests.push({url, body, options});
    if (post) return post(url, body, options);
    return {data: response || (protocol === 'anthropic' ? {content: [{type: 'thinking', thinking: 'hidden'}, {type: 'text', text: '# 正文'}]}
      : protocol === 'gemini' ? {candidates: [{content: {parts: [{thought: true, text: 'hidden'}, {text: '# 正文'}]}}]}
        : {choices: [{message: {content: '# 正文', reasoning_content: 'hidden'}}]})};
  });
  t.after(() => {
    const absolute = path.resolve(directory);
    assert.ok(absolute.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(absolute).startsWith('liveflow-conversation-'));
    fs.rmSync(absolute, {recursive: true, force: true});
  });
  return {requests, source, overrides,
    call: (input = {}, settings = {}) => settingsStore.scopedRun({...overrides, ...settings}, () => invokeConversation({messages, ...input})),
    media: (name, bytes, type, format = path.extname(name).slice(1)) => {
      const file = path.join(directory, name);
      fs.writeFileSync(file, bytes);
      return {path: file, name, type, format};
    }};
}

test('OpenAI-compatible calls preserve real conversation roles, scoped model, numeric settings and headers', async t => {
  const f = fixture(t);
  assert.equal(await f.call({modelTask: 'timeline', parameters: {maxTokens: 3000, temperature: 0.1, topP: 0.5}}), '# 正文');
  const {url, body, options} = f.requests[0];
  assert.equal(url, 'https://mock.invalid/v1/chat/completions');
  assert.equal(body.model, 'fixture-model');
  assert.deepEqual(body.messages, messages);
  assert.equal(body.max_tokens, 3000);
  assert.equal(body.temperature, 0.1);
  assert.equal(body.top_p, 0.5);
  assert.equal(options.timeout, 240000);
  assert.equal(options.headers.Authorization, `Bearer ${secret}`);
  assert.equal(JSON.stringify(body).includes(secret), false);
});

test('each invocation resolves its scoped model binding without changing other concurrent runs', async t => {
  const f = fixture(t);
  const sources = ['first', 'second'].map(id => ({...f.source, id, models: [{id: `${id}-model`, capabilities: ['text']}]}));
  const run = id => f.call({}, {MODEL_SOURCES_JSON: JSON.stringify(sources), TASK_MODEL_BINDINGS_JSON: JSON.stringify({summary: {sourceId: id, modelId: `${id}-model`}})});
  await Promise.all([run('first'), run('second')]);
  assert.deepEqual(f.requests.map(request => request.body.model).sort(), ['first-model', 'second-model']);
});

test('deep mode preserves the existing system instruction supplement and leaves input messages untouched', async t => {
  const f = fixture(t, {reasoningMode: 'deep'});
  const before = JSON.stringify(messages);
  await f.call();
  assert.match(f.requests[0].body.messages[0].content, /更充分的分析和推敲/);
  assert.equal(JSON.stringify(messages), before);
  await f.call({parameters: {reasoningMode: 'normal'}});
  assert.deepEqual(f.requests[1].body.messages, messages);
});

test('OpenAI media use actual image format and WAV/MP3 input_audio in the newest user turn', async t => {
  const f = fixture(t, {capabilities: allCapabilities});
  const image = f.media('mislabeled.png', jpeg, 'image', 'png');
  const audio = f.media('sound.wav', wav, 'audio');
  await f.call({media: [image, audio]});
  const turns = f.requests[0].body.messages;
  assert.deepEqual(turns.slice(0, 3), messages.slice(0, 3));
  const parts = turns[3].content;
  assert.deepEqual(parts.map(part => part.type), ['text', 'image_url', 'input_audio']);
  assert.equal(parts[0].text, messages[3].content);
  assert.equal(parts[1].image_url.url, `data:image/jpeg;base64,${jpeg.toString('base64')}`);
  assert.deepEqual(parts[2].input_audio, {data: wav.toString('base64'), format: 'wav'});
  await f.call({media: [f.media('sound.mp3', Buffer.from('ID3audio'), 'audio')]});
  assert.equal(f.requests[1].body.messages[3].content[1].input_audio.format, 'mp3');
});

test('Anthropic separates system instructions, preserves user/assistant turns and sends base64 images', async t => {
  const f = fixture(t, {protocol: 'anthropic', capabilities: allCapabilities});
  const image = f.media('wrong-extension.png', jpeg, 'image', 'png');
  assert.equal(await f.call({media: [image]}), '# 正文');
  const {url, body, options} = f.requests[0];
  assert.equal(url, 'https://mock.invalid/v1/messages');
  assert.equal(body.system, messages[0].content);
  assert.deepEqual(body.messages.map(message => message.role), ['user', 'assistant', 'user']);
  assert.deepEqual(body.messages.slice(0, 2), messages.slice(1, 3));
  assert.deepEqual(body.messages[2].content[0], {type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64')}});
  assert.equal(options.headers['x-api-key'], secret);
  assert.equal(options.headers['anthropic-version'], '2023-06-01');
  assert.equal(body.max_tokens, 2048);
});

test('Anthropic detects PNG, JPEG, WebP and GIF by bytes rather than a declared format', async t => {
  const f = fixture(t, {protocol: 'anthropic', capabilities: allCapabilities});
  const values = [[png, 'image/png'], [jpeg, 'image/jpeg'], [webp, 'image/webp'], [gif, 'image/gif']];
  for (let index = 0; index < values.length; index++) {
    await f.call({media: [f.media(`image-${index}.txt`, values[index][0], 'image', 'wrong')]});
    assert.equal(f.requests[index].body.messages[2].content[0].source.media_type, values[index][1]);
  }
});

test('Gemini maps assistant to model, separates system, sends inline image/audio/video, and hides thoughts', async t => {
  const f = fixture(t, {protocol: 'gemini', capabilities: allCapabilities});
  const media = [f.media('image.png', jpeg, 'image', 'png'), f.media('audio.flac', Buffer.from('fLaCaudio'), 'audio'), f.media('video.mp4', Buffer.from('video-content'), 'video')];
  assert.equal(await f.call({media}), '# 正文');
  const {url, body, options} = f.requests[0];
  assert.equal(url, 'https://mock.invalid/v1/models/fixture-model:generateContent');
  assert.equal(url.includes(secret), false);
  assert.equal(options.headers['x-goog-api-key'], secret);
  assert.deepEqual(body.systemInstruction, {parts: [{text: messages[0].content}]});
  assert.deepEqual(body.contents.map(turn => turn.role), ['user', 'model', 'user']);
  assert.deepEqual(body.contents[1], {role: 'model', parts: [{text: messages[2].content}]});
  assert.deepEqual(body.contents[2].parts.slice(1).map(part => part.inlineData.mimeType), ['image/jpeg', 'audio/flac', 'video/mp4']);
  assert.deepEqual(body.generationConfig, {temperature: 0.3, topP: 0.6, maxOutputTokens: 2048});
});

test('Gemini supports media with no earlier user turn and adds a valid user media request', async t => {
  const f = fixture(t, {protocol: 'gemini', capabilities: allCapabilities});
  await f.call({messages: [{role: 'assistant', content: '已有会话'}], media: [f.media('image.png', png, 'image')]});
  assert.deepEqual(f.requests[0].body.contents.map(turn => turn.role), ['model', 'user']);
  assert.equal(f.requests[0].body.contents[1].parts[1].inlineData.mimeType, 'image/png');
});

test('missing understanding capabilities are rejected before reading files or contacting a provider', async t => {
  const f = fixture(t, {capabilities: ['text', 'image']});
  t.mock.method(fs, 'createReadStream', () => {throw new Error('must not read media');});
  for (const [type, label] of [['image', '图片理解'], ['audio', '音频理解'], ['video', '视频理解']]) {
    await assert.rejects(f.call({media: [{path: 'not-read', type, format: 'mp4'}]}), new RegExp(label));
  }
  assert.equal(f.requests.length, 0);
});

test('unsupported protocol media are explicitly rejected even when the model has a capability flag', async t => {
  for (const [protocol, type, pattern] of [['openai-compatible', 'video', /Gemini/], ['anthropic', 'audio', /Anthropic/], ['anthropic', 'video', /Anthropic/]]) {
    const f = fixture(t, {protocol, capabilities: allCapabilities});
    await assert.rejects(f.call({media: [{path: 'not-read', type, format: 'mp4'}]}), pattern);
    assert.equal(f.requests.length, 0);
    t.mock.restoreAll();
  }
});

test('OpenAI rejects other audio formats, and image inputs reject invalid actual bytes', async t => {
  const f = fixture(t, {capabilities: allCapabilities});
  await assert.rejects(f.call({media: [f.media('audio.flac', Buffer.from('fLaCaudio'), 'audio')]}), /WAV 和 MP3/);
  await assert.rejects(f.call({media: [f.media('fake.png', Buffer.from('not an image'), 'image')]}), /图片实际内容/);
  await assert.rejects(f.call({media: [f.media('empty.png', Buffer.alloc(0), 'image')]}), /媒体文件为空/);
  assert.equal(f.requests.length, 0);
});

test('oversize single files and combined media are refused by stat before any body allocation', async t => {
  const f = fixture(t, {protocol: 'gemini', capabilities: allCapabilities});
  let streamReads = 0;
  t.mock.method(fs, 'createReadStream', () => {streamReads++; throw new Error('must not read oversized media');});
  const originalStat = fs.promises.stat;
  let sizes = [8 * 1024 ** 3];
  t.mock.method(fs.promises, 'stat', async file => ({...(await originalStat(file)), size: sizes.shift(), isFile: () => true}));
  const item = f.media('large.png', png, 'image');
  await assert.rejects(f.call({media: [item]}), /20 MB.*40 MB.*剪辑/);
  sizes = [MEDIA_FILE_LIMIT, MEDIA_FILE_LIMIT, 1];
  await assert.rejects(f.call({media: [item, item, item]}), /20 MB.*40 MB/);
  assert.equal(MEDIA_TOTAL_LIMIT, MEDIA_FILE_LIMIT * 2);
  assert.equal(streamReads, 0);
  assert.equal(f.requests.length, 0);
});

test('stream limits still stop a file that grows after size inspection', async t => {
  const f = fixture(t, {capabilities: allCapabilities});
  const item = f.media('growing.png', png, 'image');
  t.mock.method(fs, 'createReadStream', () => Readable.from([Buffer.alloc(MEDIA_FILE_LIMIT), Buffer.alloc(1)]));
  await assert.rejects(f.call({media: [item]}), /20 MB.*剪辑/);
  assert.equal(f.requests.length, 0);
});

test('model proxy configuration uses HTTP(S), and failures never expose keys or Axios request details', async t => {
  const f = fixture(t, {advanced: {proxyUrl: 'http://proxy-user:proxy-password@proxy.invalid:8088'},
    post: async (_url, _body, options) => {
      assert.deepEqual(options.proxy, {protocol: 'http', host: 'proxy.invalid', port: 8088, auth: {username: 'proxy-user', password: 'proxy-password'}});
      throw Object.assign(new Error(`provider echoed ${secret}`), {isAxiosError: true, response: {status: 401, data: {apiKey: secret}}, config: {headers: options.headers, proxy: options.proxy}});
    }});
  await assert.rejects(f.call(), error => {
    assert.match(error.message, /HTTP 401/);
    assert.deepEqual(error.response, {status: 401});
    const visible = `${error.stack} ${JSON.stringify(error)}`;
    assert.equal(visible.includes(secret), false);
    assert.equal(visible.includes('proxy-password'), false);
    assert.equal(error.config, undefined);
    return true;
  });
});

test('invalid proxy addresses do not echo their credentials or make a request', async t => {
  const f = fixture(t, {advanced: {proxyUrl: 'socks5://hidden-user:hidden-password@proxy.invalid:1080'}});
  await assert.rejects(f.call(), error => {assert.match(error.message, /HTTP\/HTTPS/); assert.equal(error.message.includes('hidden-password'), false); return true;});
  assert.equal(f.requests.length, 0);
});

test('empty provider output and malformed messages produce clear errors', async t => {
  const f = fixture(t, {response: {choices: [{message: {content: '  '}}]}});
  await assert.rejects(f.call(), /模型没有返回有效文本/);
  await assert.rejects(f.call({messages: [{role: 'developer', content: 'not supported here'}]}), /会话消息/);
  await assert.rejects(f.call({messages: [{role: 'user', content: {text: 'wrong type'}}]}), /会话消息/);
  assert.equal(f.requests.length, 1);
});

test('cancelled tasks never contact a provider and in-flight requests receive an AbortSignal', async t => {
  const taskId = 'universal-conversation-cancel-fixture';
  const f = fixture(t, {post: (_url, _body, options) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({data: {choices: [{message: {content: 'too late'}}]}}), 1000);
    options.signal.addEventListener('abort', () => {clearTimeout(timer); reject(Object.assign(new Error('aborted'), {isAxiosError: true}));}, {once: true});
    requestCancel(taskId);
  })});
  requestCancel(taskId);
  t.after(() => clearCancel(taskId));
  await assert.rejects(f.call({taskId}), error => error.cancelled === true);
  assert.equal(f.requests.length, 0);
  clearCancel(taskId);
  await assert.rejects(f.call({taskId}), error => error.cancelled === true);
  assert.equal(f.requests.length, 1);
});
