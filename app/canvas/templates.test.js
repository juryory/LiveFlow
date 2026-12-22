const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {normalizeGraph, executionPlan} = require('./graph');
const {templates, buildTemplateGraph} = require('./templates');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-templates-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-canvas-templates-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'),
    execute: async () => {throw new Error('Template tests must not execute media or paid scripts');}});
  const sourceProject = service.store.create('原始直播');
  const bytes = Buffer.from('source-media-fixture');
  function upload(name = '原始直播.mp4') {
    const file = path.join(service.projectDir(sourceProject.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, bytes);
    return service.addFile(sourceProject.id, {path: file, originalname: name, size: bytes.length});
  }
  const options = asset => ({templateKey: 'live', sourceProjectId: sourceProject.id, sourceAssetId: asset.id});
  const uploads = () => fs.existsSync(service.uploadDir) ? fs.readdirSync(service.uploadDir).sort() : [];
  return {root, service, sourceProject, bytes, upload, options, uploads};
}

test('live template preserves the original branches and all 18 default processing nodes', () => {
  const graph = buildTemplateGraph('live');
  assert.equal(templates.find(template => template.key === 'live').scriptCount, 21);
  assert.equal(graph.nodes.length, 21);
  assert.equal(graph.nodes.filter(node => node.kind === 'script').length, 21);
  const parents = new Map(graph.edges.filter(e=>e.targetHandle==='input').map(edge => [edge.target, edge.source]));
  for (const [child, parent] of [
    ['asr', 'transcode'], ['denoise', 'transcode'], ['short-subtitle', 'asr'], ['split', 'asr'],
    ['merge-srt', 'split'], ['full-transcript', 'split'], ['summary', 'split'], ['summary-merge', 'summary'],
    ['timeline', 'merge-srt'], ['clips', 'merge-srt'], ['article', 'summary-merge'], ['article2', 'summary-merge'],
    ['image-article', 'summary-merge'], ['cover', 'article2'], ['image-cover', 'image-article'],
    ['article-html', 'article'], ['article2-html', 'article2']
  ]) assert.equal(parents.get(`live-${child}`), `live-${parent}`, `${child} must consume ${parent}`);
  assert.ok(!graph.nodes.some(node => ['html_article', 'long_image'].includes(node.data.scriptKey)));
  assert.deepEqual(graph.nodes.find(node => node.data.scriptKey === 'short_subtitle').data.parameters, {maxChars: 16});
  assert.ok(graph.nodes.filter(node => !['text_input','short_subtitle'].includes(node.data.scriptKey)).every(node => Object.keys(node.data.parameters).length === 0));
  assert.deepEqual(normalizeGraph(graph, []), graph);
});

test('optional long-image branch adds exactly two nodes and the fully connected graph has a valid execution plan', () => {
  const source = {id: 'input', name: '直播.mp4', type: 'video', format: 'mp4', collection: false};
  const graph = normalizeGraph(buildTemplateGraph('live', {includeLongImage: true}, source), [source]);
  assert.equal(graph.nodes.filter(node => node.kind === 'script').length, 23);
  assert.equal(graph.nodes.filter(node => node.kind === 'media').length, 1);
  assert.equal(graph.edges.find(edge => edge.target === 'live-html-article').source, 'live-article2');
  assert.equal(graph.edges.find(edge => edge.target === 'live-long-image').source, 'live-html-article');
  const plan = executionPlan(graph);
  assert.equal(plan.length, 24);
  for (const edge of graph.edges) assert.ok(plan.indexOf(edge.source) < plan.indexOf(edge.target));
  assert.ok(graph.nodes.every((node, index) => graph.nodes.every((other, otherIndex) => otherIndex === index
    || Math.abs(node.position.x - other.position.x) >= 350 || Math.abs(node.position.y - other.position.y) >= 340)));
});

test('template without source persists unbound nodes and reports missing input before execution', t => {
  const f = fixture(t);
  const project = f.service.createProject({templateKey: 'live'});
  assert.equal(project.name, '直播工作流');
  assert.deepEqual(project.template, {key: 'live', includeLongImage: false});
  assert.deepEqual(project.assets, []);
  assert.deepEqual(project.runtime, {});
  assert.equal(project.run, null);
  assert.throws(() => f.service.run(project.id), /转码为音频.*缺少输入素材/);
  assert.equal(f.service.active.size, 0);
  assert.deepEqual(f.service.get(project.id), project);
});

test('blank project creation stays compatible and invalid template requests do not create projects', t => {
  const f = fixture(t);
  const blank = f.service.createProject({name: '空白画布'});
  assert.equal(blank.name, '空白画布');
  assert.deepEqual(blank.graph, {nodes: [], edges: []});
  assert.equal(blank.template, undefined);
  const before = f.service.store.list().length;
  for (const options of [null, [], {templateKey: 'unknown'}, {templateKey: 'live', templateOptions: null},
    {templateKey: 'live', templateOptions: {includeLongImage: 'true'}}, {templateKey: 'live', templateOptions: {unknown: true}},
    {sourceProjectId: f.sourceProject.id}, {templateOptions: {}}, {templateKey: 'live', sourceProjectId: f.sourceProject.id}]) {
    assert.throws(() => f.service.createProject(options), error => error.status === 400);
  }
  assert.equal(f.service.store.list().length, before);
});

test('reusing media creates a new independent asset hard link and never copies producer history', t => {
  const f = fixture(t), source = f.upload();
  const original = f.service.get(f.sourceProject.id);
  Object.assign(original.assets[0], {sourceNodeId: 'old-node', sourceRunId: 'old-run', inputAssetIds: ['old-input'], sourceAssetIds: ['old-root']});
  f.service.store.save(original);
  const project = f.service.createProject({...f.options(source), name: '直播节点版', templateOptions: {includeLongImage: true}});
  const asset = project.assets[0];
  assert.notEqual(project.id, f.sourceProject.id);
  assert.notEqual(asset.id, source.id);
  for (const key of ['name', 'size', 'type', 'format']) assert.equal(asset[key], source[key]);
  for (const key of ['sourceNodeId', 'sourceRunId', 'inputAssetIds', 'sourceAssetIds']) assert.equal(asset[key], undefined);
  const sourcePath = f.service.resolvePath(f.sourceProject.id, source.relativePath);
  const linkedPath = f.service.resolvePath(project.id, asset.relativePath);
  assert.notEqual(linkedPath, sourcePath);
  assert.deepEqual(fs.readFileSync(linkedPath), f.bytes);
  assert.equal(fs.statSync(linkedPath).ino, fs.statSync(sourcePath).ino);
  assert.ok(fs.statSync(linkedPath).nlink >= 2);
  assert.equal(project.graph.nodes.find(node => node.kind === 'media').data.assetId, asset.id);
  assert.equal(executionPlan(project.graph).length, 24);
  assert.deepEqual(f.service.get(project.id).template, {key: 'live', includeLongImage: true});
  assert.deepEqual(f.service.get(f.sourceProject.id), original, 'source project metadata remains unchanged');
});

test('deleting a reused asset or its original never deletes the other project file', t => {
  const f = fixture(t), source = f.upload('原始声音.mp3');
  const sourcePath = f.service.resolvePath(f.sourceProject.id, source.relativePath);
  const first = f.service.createProject(f.options(source));
  const firstPath = f.service.resolvePath(first.id, first.assets[0].relativePath);
  f.service.deleteAsset(first.id, first.assets[0].id, {revision: first.revision});
  assert.ok(!fs.existsSync(firstPath));
  assert.deepEqual(fs.readFileSync(sourcePath), f.bytes);
  const second = f.service.createProject(f.options(source));
  const secondPath = f.service.resolvePath(second.id, second.assets[0].relativePath);
  f.service.deleteAsset(f.sourceProject.id, source.id, {revision: f.service.get(f.sourceProject.id).revision});
  assert.ok(!fs.existsSync(sourcePath));
  assert.deepEqual(fs.readFileSync(secondPath), f.bytes);
});

test('failed hard-link creation reports the error and leaves no new project or file without copying', t => {
  const f = fixture(t), source = f.upload();
  const before = f.service.get(f.sourceProject.id), directories = f.uploads();
  t.mock.method(fs, 'linkSync', () => {throw Object.assign(new Error('cross-device'), {code: 'EXDEV'});});
  t.mock.method(fs, 'copyFileSync', () => {assert.fail('must never copy a large source as fallback');});
  assert.throws(() => f.service.createProject(f.options(source)), error => error.status === 409 && /硬链接失败/.test(error.message));
  assert.equal(f.service.store.list().length, 1);
  assert.deepEqual(f.uploads(), directories);
  assert.deepEqual(f.service.get(f.sourceProject.id), before);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.sourceProject.id, source.relativePath)), f.bytes);
});

test('failed project persistence rolls back only the newly linked file and project metadata', async t => {
  for (const failure of ['temporary-write', 'after-save']) await t.test(failure, child => {
    const f = fixture(child), source = f.upload();
    const before = f.service.get(f.sourceProject.id), directories = f.uploads();
    const save = f.service.store.save.bind(f.service.store);
    child.mock.method(f.service.store, 'save', project => {
      if (failure === 'temporary-write') fs.writeFileSync(`${f.service.store.file(project.id)}.tmp`, '{}');
      else save(project);
      throw new Error('模拟保存失败');
    });
    assert.throws(() => f.service.createProject(f.options(source)), /模拟保存失败/);
    assert.deepEqual(fs.readdirSync(f.service.store.root), [`${f.sourceProject.id}.json`]);
    assert.deepEqual(f.uploads(), directories);
    assert.deepEqual(f.service.get(f.sourceProject.id), before);
    assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.sourceProject.id, source.relativePath)), f.bytes);
    assert.equal(fs.statSync(f.service.resolvePath(f.sourceProject.id, source.relativePath)).nlink, 1);
  });
});

test('source reuse refuses documents, URLs, collections, path escape and missing files', t => {
  const f = fixture(t), source = f.upload();
  const initial = f.service.get(f.sourceProject.id);
  for (const patch of [{type: 'document'}, {url: 'https://example.com/video.mp4'}, {collection: true},
    {relativePath: '../outside.mp4'}, {relativePath: 'assets/missing.mp4'}, {format: 'wav'}]) {
    const project = structuredClone(initial);
    Object.assign(project.assets[0], patch);
    f.service.store.save(project);
    assert.throws(() => f.service.createProject(f.options(source)), error => [400, 404].includes(error.status));
    assert.equal(f.service.store.list().length, 1);
  }
});

test('source reuse rejects symbolic intermediate directories even when they lead inside the source project', t => {
  const f = fixture(t), source = f.upload();
  const sourceRoot = f.service.projectDir(f.sourceProject.id), alias = path.join(sourceRoot, 'alias');
  fs.symlinkSync(path.join(sourceRoot, 'assets'), alias, 'junction');
  const project = f.service.get(f.sourceProject.id);
  project.assets[0].relativePath = path.join('alias', source.name);
  f.service.store.save(project);
  assert.throws(() => f.service.createProject(f.options(source)), /符号链接/);
  assert.equal(f.service.store.list().length, 1);
});

test('catalog and project HTTP routes expose templates and preserve blank project creation', async t => {
  const f = fixture(t);
  const express = require('express'), {createCanvasRouter} = require('../routes/canvas');
  const app = express();
  app.use(express.json());
  app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas`;
  const catalog = await fetch(`${base}/catalog`).then(response => response.json());
  assert.deepEqual(catalog.templates, templates);
  const post = body => fetch(`${base}/projects`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  let response = await post({name: '旧客户端空白'});
  assert.equal(response.status, 201);
  assert.deepEqual((await response.json()).graph, {nodes: [], edges: []});
  const source = f.upload();
  response = await post({...f.options(source), templateOptions: {includeLongImage: true}});
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(created.graph.nodes.length, 24);
  assert.deepEqual(created.template, {key: 'live', includeLongImage: true});
  response = await post({templateKey: 'bad'});
  assert.equal(response.status, 400);
});
