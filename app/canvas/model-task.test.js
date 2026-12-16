const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const {settingsStore} = require('../../config/settingsStore');
const aiConfig = require('../../config/ai');
const modelDefaults = require('../../shared/model-defaults.json');
const {executeScript} = require('./adapters');
const {executeLlm} = require('./ai-nodes');
const {modelOverrides, resolveTextTask} = require('./ai-models');

const selection = (source, model) => JSON.stringify([source, model]);
const deepPrompt = /更充分的分析和推敲/;
const systemPrompt = request => request.body.messages.find(message => message.role === 'system')?.content || '';
const content = request => request.body.messages.map(message => message.content).join('\n');

async function fixture(t, operation) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-model-task-'));
  const previousProxy = {NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy};
  process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1,localhost';
  const requests = [], app = express();
  app.use(express.json({limit: '3mb'}));
  app.post(['/primary/v1/chat/completions', '/secondary/v1/chat/completions'], (req, res) => {
    requests.push({path: req.path, body: req.body});
    res.json({choices: [{message: {content: `# Result from ${req.body.model}`}}]});
  });
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(async () => {
    await new Promise(resolve => {server.closeAllConnections(); server.close(resolve);});
    for (const [key, value] of Object.entries(previousProxy)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-model-task-/);
    fs.rmSync(root, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const textTasks = aiConfig.TASK_DEFINITIONS.filter(task => task.capability === 'text');
  const sources = [
    {id: 'primary', name: 'Local primary', protocol: 'openai-compatible', baseUrl: `${base}/primary/v1`, apiKey: 'local-test-primary',
      models: [...textTasks.map(task => ({id: `${task.key}-model`, capabilities: ['text'], supportsReasoning: true})),
        {id: 'image-model', capabilities: ['image']}]},
    {id: 'secondary', name: 'Local secondary', protocol: 'openai-compatible', baseUrl: `${base}/secondary/v1`, apiKey: 'local-test-secondary',
      models: [{id: 'selected-reasoning-model', capabilities: ['text'], supportsReasoning: true},
        {id: 'selected-plain-model', capabilities: ['text'], supportsReasoning: false},
        {id: 'selected-image-model', capabilities: ['image']}]}
  ];
  const bindings = Object.fromEntries(textTasks.map(task => [task.key, {sourceId: 'primary', modelId: `${task.key}-model`,
    reasoningMode: ['clips', 'article', 'imageArticle'].includes(task.key) ? 'deep' : 'normal'}]));
  bindings.cover = {sourceId: 'primary', modelId: 'image-model', reasoningMode: 'normal'};
  const settings = {SETTINGS_SCHEMA_VERSION: 2, MODEL_SOURCES_JSON: JSON.stringify(sources),
    TASK_MODEL_BINDINGS_JSON: JSON.stringify(bindings), AI_RETRY_COUNT: 1, AI_RETRY_DELAY: 0,
    AI_MAX_TOKENS: 4096, HTML_MAX_TOKENS: 16000};
  const before = settingsStore.getAll();
  let serial = 0;
  const f = {root, requests, settings, bindings,
    execute(parameters = {}, input, key = 'llm') {
      return executeScript({key, input, parameters, workDir: path.join(root, `result-${serial++}`), taskId: `model-task-${serial}`});
    },
    input(name, text) {
      const file = path.join(root, name);fs.writeFileSync(file, text, 'utf8');
      return {name, path: file, type: 'document', format: path.extname(name).slice(1), collection: false};
    }
  };
  await settingsStore.scopedRun(settings, () => operation(f));
  assert.deepEqual(settingsStore.getAll(), before, 'task/model overrides must never persist globally');
}

test('generic text nodes dynamically inherit each text task model and reasoning mode while preserving the old summary default', async t => {
  await fixture(t, async f => {
    for (const task of aiConfig.TASK_DEFINITIONS.filter(task => task.capability === 'text')) {
      await f.execute({modelTask: task.key, model: '', prompt: 'Only use the supplied material.', text: `Task ${task.key}`});
      const request = f.requests.at(-1);
      assert.equal(request.body.model, `${task.key}-model`);
      assert.equal(request.path, '/primary/v1/chat/completions');
      assert.equal(deepPrompt.test(systemPrompt(request)), f.bindings[task.key].reasoningMode === 'deep');
      assert.equal(request.body.max_tokens, modelDefaults.output, 'task selection changes model/reasoning only, not generic generation defaults');
    }
    await f.execute({text: 'Legacy generic node without a task setting.'});
    assert.equal(f.requests.at(-1).body.model, 'summary-model');
    assert.equal(deepPrompt.test(systemPrompt(f.requests.at(-1))), false);
    const updated = {...f.bindings, article: {sourceId: 'secondary', modelId: 'selected-plain-model', reasoningMode: 'normal'}};
    await settingsStore.scopedRun({TASK_MODEL_BINDINGS_JSON: JSON.stringify(updated)},
      () => f.execute({modelTask: 'article', text: 'Use the updated global task binding.'}));
    assert.equal(f.requests.at(-1).body.model, 'selected-plain-model');
    assert.equal(f.requests.at(-1).path, '/secondary/v1/chat/completions');
  });
});

test('explicit model selection overrides only its own task and inherits that task reasoning policy when supported', async t => {
  await fixture(t, async f => {
    const selected = selection('secondary', 'selected-reasoning-model');
    const patch = modelOverrides('llm', selected, 'article');
    const local = JSON.parse(patch[aiConfig.TASK_BINDINGS_KEY]);
    assert.equal(local.article.modelId, 'selected-reasoning-model');
    assert.equal(local.article.reasoningMode, 'deep');
    assert.deepEqual(local.summary, f.bindings.summary);
    assert.deepEqual(local.clips, f.bindings.clips);
    await f.execute({modelTask: 'article', model: selected, text: 'Article override'});
    assert.equal(f.requests.at(-1).body.model, 'selected-reasoning-model');
    assert.match(systemPrompt(f.requests.at(-1)), deepPrompt);
    await f.execute({modelTask: 'summary', model: selected, text: 'Summary stays normal'});
    assert.equal(deepPrompt.test(systemPrompt(f.requests.at(-1))), false, 'article deep reasoning cannot leak into summary');
    await f.execute({modelTask: 'article', model: selection('secondary', 'selected-plain-model'), text: 'Plain model override'});
    assert.equal(deepPrompt.test(systemPrompt(f.requests.at(-1))), false, 'models without reasoning support use normal mode');
    assert.deepEqual(aiConfig.getTaskBindings().article, f.bindings.article);
    const image = JSON.parse(modelOverrides('generate_image', selection('secondary', 'selected-image-model'), 'article')[aiConfig.TASK_BINDINGS_KEY]);
    assert.equal(image.cover.modelId, 'selected-image-model');
    assert.deepEqual(image.article, f.bindings.article);
    assert.deepEqual(image.summary, f.bindings.summary);
  });
});

test('parallel single and batch LLM execution keeps task/model selection isolated and preserves absolute SRT timestamps', async t => {
  await fixture(t, async f => {
    const directory = path.join(f.root, 'subtitle-parts');fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'part1.srt'), '1\n01:03:00,000 --> 01:03:05,000\n第一段材料\n', 'utf8');
    fs.writeFileSync(path.join(directory, 'part2.srt'), '1\n01:43:00,000 --> 01:43:05,000\n第二段材料\n', 'utf8');
    const collection = {name: '字幕集合', path: directory, type: 'document', format: 'srt', collection: true};
    const selected = selection('secondary', 'selected-reasoning-model');
    const [batch] = await Promise.all([
      f.execute({modelTask: 'clips', model: selected, prompt: '保留全场绝对时间戳。', concurrency: 5}, collection, 'batch_llm'),
      f.execute({modelTask: 'timeline', prompt: '按时间顺序整理。', text: 'Parallel timeline'}),
      f.execute({text: 'Parallel legacy summary'})
    ]);
    const batchRequests = f.requests.filter(request => request.body.model === 'selected-reasoning-model');
    assert.equal(batchRequests.length, 2);
    assert.ok(batchRequests.every(request => deepPrompt.test(systemPrompt(request))));
    assert.ok(batchRequests.some(request => /01:03:00,000 --> 01:03:05,000/.test(content(request))));
    assert.ok(batchRequests.some(request => /01:43:00,000 --> 01:43:05,000/.test(content(request))));
    assert.ok(f.requests.some(request => request.body.model === 'timeline-model' && !deepPrompt.test(systemPrompt(request))));
    assert.ok(f.requests.some(request => request.body.model === 'summary-model' && !deepPrompt.test(systemPrompt(request))));
    assert.match(fs.readFileSync(path.join(batch.path, 'part-001.md'), 'utf8'), /selected-reasoning-model/);
    assert.match(fs.readFileSync(path.join(batch.path, 'part-002.md'), 'utf8'), /selected-reasoning-model/);
    assert.deepEqual(aiConfig.getTaskBindings(), f.bindings);
  });
});

test('invalid or image-only task bindings fail before a provider request and generation overrides remain explicit', async t => {
  await fixture(t, async f => {
    for (const key of ['cover', 'missing', '__proto__', 1, null]) assert.throws(() => resolveTextTask(key), error => error.status === 400);
    assert.throws(() => modelOverrides('llm', undefined, 'cover'), error => error.status === 400);
    for (const task of ['cover', 'missing']) {
      await assert.rejects(executeLlm({parameters: {modelTask: task, text: 'Invalid task'}, outputPath: path.join(f.root, 'never.md')}), /文本任务配置无效/);
    }
    assert.equal(f.requests.length, 0);
    await f.execute({modelTask: 'htmlArticle', maxTokens: 2048, text: 'Explicit output limit'});
    assert.equal(f.requests.at(-1).body.model, 'htmlArticle-model');
    assert.equal(f.requests.at(-1).body.max_tokens, 2048);
  });
});
