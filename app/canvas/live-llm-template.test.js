const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {normalizeGraph, executionPlan} = require('./graph');
const {templates, buildTemplateGraph} = require('./templates');
const {promptPreview, normalizeParameters} = require('./parameters');
const {executeScript} = require('./adapters');
const {settingsStore} = require('../../config/settingsStore');
const aiConfig = require('../../config/ai');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-llm-template-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-llm-template-/);
    fs.rmSync(root, {recursive: true, force: true});
  });
  return {root, service: new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'),
    execute: async () => {assert.fail('template construction cannot execute any scripts');}})};
}

test('generic live template preserves all branches with 23 processing nodes and explicit model tasks', () => {
  const source = {id: 'source', name: '直播.mp4', type: 'video', format: 'mp4', collection: false};
  const graph = normalizeGraph(buildTemplateGraph('live_llm', {}, source), [source]);
  assert.equal(templates.find(template=>template.key==='live_llm').scriptCount, 23);
  assert.equal(graph.nodes.filter(node => node.kind === 'script').length, 23);assert.equal(graph.nodes.length, 24);assert.equal(graph.edges.length, 23);
  const expected = {
    'live-summary': ['batch_llm', 'summary_parts', 'summary'],
    'live-timeline-parts': ['batch_llm', 'timeline', 'timeline'],
    'live-clips-parts': ['batch_llm', 'clips', 'clips'],
    'live-article': ['llm', 'article', 'article'],
    'live-article2': ['llm', 'article2', 'article2'],
    'live-image-article': ['llm', 'image_article', 'imageArticle']
  };
  for (const [id, [key, promptKey, modelTask]] of Object.entries(expected)) {
    const node = graph.nodes.find(node => node.id === id);
    assert.equal(node.data.scriptKey, key);assert.equal(node.data.parameters.prompt, promptPreview(promptKey).defaultPrompt);
    assert.ok(node.data.parameters.prompt.length > 0 && node.data.parameters.prompt.length <= 20000);
    assert.equal(node.data.parameters.modelTask, modelTask);assert.equal(node.data.parameters.model, '');
    if (key === 'batch_llm') assert.equal(node.data.parameters.concurrency, 20);
  }
  const parent = target => graph.edges.find(edge => edge.target === `live-${target}`).source;
  for (const [child, source] of [['asr', 'transcode'], ['denoise', 'transcode'], ['short-subtitle', 'asr'], ['split', 'asr'],
    ['summary', 'split'], ['summary-merge', 'summary'], ['full-transcript', 'split'], ['merge-srt', 'split'],
    ['timeline-parts', 'merge-srt'], ['timeline', 'timeline-parts'], ['clips-parts', 'merge-srt'], ['clips', 'clips-parts'],
    ['article', 'summary-merge'], ['article2', 'summary-merge'], ['image-article', 'summary-merge'],
    ['article-html', 'article'], ['article2-html', 'article2'], ['cover', 'article2'], ['image-cover', 'image-article']]) assert.equal(parent(child), `live-${source}`);
  assert.deepEqual(graph.nodes.find(node => node.id === 'live-denoise').data.parameters, {deepfilterSegmentSeconds: 30, deepfilterConcurrency: 2});
  assert.deepEqual(graph.nodes.find(node => node.id === 'live-short-subtitle').data.parameters, {maxChars: 16});
  const plan = executionPlan(graph);assert.equal(plan.length, graph.nodes.length);
  for (const edge of graph.edges) assert.ok(plan.indexOf(edge.source) < plan.indexOf(edge.target));
  for (const [position, node] of graph.nodes.entries()) for (const other of graph.nodes.slice(position + 1)) {
    assert.ok(Math.abs(node.position.x - other.position.x) >= 400 || Math.abs(node.position.y - other.position.y) >= 400, 'columns and rows cannot overlap 290px node cards');
  }
});

test('generic template preserves summary, timeline and clips formatting and absolute-time instructions', () => {
  const graph = buildTemplateGraph('live_llm');
  const parameters = id => graph.nodes.find(node => node.id === `live-${id}`).data.parameters;
  assert.deepEqual(parameters('summary-merge'), {title: '完整总结', sectionHeadings: 'numbered', separator: 'rule'});
  assert.deepEqual(parameters('timeline'), {separator: 'line'});
  assert.deepEqual(parameters('clips'), {title: '短视频打点', sectionHeadings: 'numbered', separator: 'rule'});
  for (const id of ['timeline-parts', 'clips-parts']) assert.match(parameters(id).text, /整场绝对时间.*勿从零重计.*00:00:00–00:02:00（HH:MM:SS）/);
});

test('optional long image keeps the HTML reference adapter and adds precisely two nodes', () => {
  const source = {id: 'source', name: '直播.mp4', type: 'video', format: 'mp4', collection: false};
  const graph = normalizeGraph(buildTemplateGraph('live_llm', {includeLongImage: true}, source), [source]);
  assert.equal(graph.nodes.length, 26);assert.equal(graph.nodes.filter(node => node.kind === 'script').length, 25);
  assert.equal(graph.nodes.find(node => node.id === 'live-html-article').data.scriptKey, 'html_article');
  assert.equal(graph.nodes.find(node => node.id === 'live-long-image').data.scriptKey, 'long_image');
  assert.equal(graph.edges.find(edge => edge.target === 'live-html-article').source, 'live-article2');
  assert.equal(graph.edges.find(edge => edge.target === 'live-long-image').source, 'live-html-article');
  assert.equal(executionPlan(graph).length, 26);
  assert.equal(buildTemplateGraph('live').nodes.length, 21, 'legacy template includes section images');
});

test('creating a generic workflow hard-links only its original media and starts with no results or execution', t => {
  const f = fixture(t), original = f.service.createProject({name: '原工作流'});
  const file = path.join(f.service.projectDir(original.id), 'assets', 'original.mp4');
  fs.mkdirSync(path.dirname(file), {recursive: true});fs.writeFileSync(file, 'isolated media bytes');
  const source = f.service.addFile(original.id, {path: file, originalname: '原始录播.mp4', size: 20});
  const before = f.service.get(original.id);
  before.runtime = {old: {status: 'completed', outputs: []}};before.run = {id: 'old-run', status: 'completed'};
  f.service.store.save(before);
  const created = f.service.createProject({templateKey: 'live_llm', sourceProjectId: original.id, sourceAssetId: source.id});
  assert.equal(created.name, '直播工作流 · 通用 LLM');
  assert.deepEqual(created.template, {key: 'live_llm', includeLongImage: false});
  assert.equal(created.assets.length, 1);assert.notEqual(created.assets[0].id, source.id);
  const linked = f.service.resolvePath(created.id, created.assets[0].relativePath);
  assert.equal(fs.statSync(linked).ino, fs.statSync(file).ino);assert.ok(fs.statSync(linked).nlink >= 2);
  assert.deepEqual(created.runtime, {});assert.equal(created.run, null);assert.equal(created.graph.nodes.length, 24);
  assert.deepEqual(f.service.get(original.id), before);
  const unbound = f.service.createProject({templateKey: 'live_llm'});
  assert.equal(unbound.graph.nodes.length, 23);assert.deepEqual(unbound.assets, []);
  assert.throws(() => f.service.run(unbound.id), /缺少输入素材/);
});

test('template model task follows current system binding and reasoning mode without freezing credentials or model IDs', async t => {
  const f = fixture(t), node = buildTemplateGraph('live_llm').nodes.find(node => node.id === 'live-article');
  const observations = [];
  t.mock.method(require('./universal-model'), 'invokeConversation', async ({modelTask:task}) => {
    const model = aiConfig.getTaskModel(task);
    observations.push({task, model: model.modelId, reasoningMode: model.reasoningMode});
    return '# 本机模拟输出';
  });
  const sources = JSON.stringify([{id: 'local-source', name: 'Local fixture', protocol: 'openai-compatible', baseUrl: 'https://example.invalid/v1', apiKey: 'never-export-this-credential',
    models: [{id: 'first', capabilities: ['text'], supportsReasoning: true}, {id: 'second', capabilities: ['text'], supportsReasoning: true}]}]);
  for (const [index, [modelId, reasoningMode]] of [['first', 'deep'], ['second', 'normal']].entries()) {
    await settingsStore.scopedRun({SETTINGS_SCHEMA_VERSION: 2, MODEL_SOURCES_JSON: sources,
      TASK_MODEL_BINDINGS_JSON: JSON.stringify({article: {sourceId: 'local-source', modelId, reasoningMode}})},
    () => executeScript({key: 'llm', parameters: {...node.data.parameters, text: '本机材料'}, workDir: path.join(f.root, `model-${index}`)}));
  }
  assert.deepEqual(observations, [{task: 'article', model: 'first', reasoningMode: 'deep'}, {task: 'article', model: 'second', reasoningMode: 'normal'}]);
  assert.equal(node.data.parameters.model, '');
  assert.ok(!JSON.stringify(node).includes('never-export-this-credential'));
  assert.throws(() => normalizeParameters('llm', {modelTask: 'cover'}), /选项无效/);
});

test('ordered merge preserves the old default and supports title, section headings and a line-only separator', async t => {
  const f = fixture(t), inputPath = path.join(f.root, 'parts');fs.mkdirSync(inputPath);
  fs.writeFileSync(path.join(inputPath, 'part2.md'), '第二段');fs.writeFileSync(path.join(inputPath, 'part1.md'), '第一段');
  const input = {path: inputPath, type: 'document', format: 'md', collection: true};
  const run = async (parameters, directory) => {
    const result = await executeScript({key: 'merge_documents', input, parameters, workDir: path.join(f.root, directory)});
    return fs.readFileSync(result.path, 'utf8');
  };
  assert.equal(await run({}, 'default'), '第一段\n\n第二段');
  assert.equal(await run({separator: 'line'}, 'timeline'), '第一段\n第二段');
  assert.equal(await run({title: '完整总结', sectionHeadings: 'numbered', separator: 'rule'}, 'summary'), '# 完整总结\n\n## 第1部分\n\n第一段\n\n---\n\n## 第2部分\n\n第二段');
  assert.throws(() => normalizeParameters('merge_documents', {separator: 'invalid'}), /选项无效/);
  assert.throws(() => normalizeParameters('merge_documents', {title: 'x'.repeat(201)}), /长度/);
});
