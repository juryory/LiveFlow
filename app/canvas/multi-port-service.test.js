const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {randomUUID} = require('crypto');
const {CanvasService} = require('./service');
const {normalizeGraph} = require('./graph');

const media = (id, asset) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId: asset.id}});
const script = (id, scriptKey = 'llm', data = {}) => ({id, kind: 'script', position: {x: 200, y: 0},
  data: {scriptKey, parameters: {prompt: 'Mock task'}, ...data}});
const edge = (source, target, sourceHandle = 'output', targetHandle = 'input') => ({
  id: `${source}-${sourceHandle}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle,
});

function output(args, format = 'md', outputPort = 'output', collection = false) {
  const file = path.join(args.workDir, collection ? `${outputPort}-parts` : `${outputPort}.${format}`);
  if (collection) {
    fs.mkdirSync(file, {recursive: true});
    fs.writeFileSync(path.join(file, `part-001.${format}`), 'Mock collection output');
  } else fs.writeFileSync(file, format === 'json' ? '{"messages":[]}' : 'Mock output');
  return {path: file, type: 'document', format, collection, outputPort};
}

function fixture(t, execute = args => output(args)) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-multi-port-'));
  t.after(() => {
    const resolved = path.resolve(root), temporaryRoot = path.resolve(os.tmpdir());
    assert.ok(resolved.startsWith(temporaryRoot + path.sep));
    assert.ok(path.basename(resolved).startsWith('liveflow-multi-port-'));
    fs.rmSync(resolved, {recursive: true, force: true});
  });
  const calls = [];
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'),
    execute: args => { calls.push(args); return execute(args); }});
  const project = service.store.create('Multiple port mock workflow');
  const asset = (format, overrides = {}) => {
    const id = randomUUID(), relativePath = path.join('assets', `${id}.${format}`);
    const file = service.resolvePath(project.id, relativePath);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, format === 'json' ? '{"messages":[]}' : 'Mock source');
    const value = {id, name: `source.${format}`, type: 'document', format, collection: false, relativePath,
      size: fs.statSync(file).size, createdAt: new Date().toISOString(), ...overrides};
    const current = service.get(project.id);
    current.assets.push(value);service.store.save(current);
    return value;
  };
  const update = graph => service.update(project.id, {graph, revision: service.get(project.id).revision});
  const run = async (targetNodeId, startNodeId) => {
    service.run(project.id, targetNodeId, startNodeId);
    await service.active.get(project.id).promise;
    return service.get(project.id);
  };
  return {root, service, project, calls, asset, update, run};
}

test('all input ports carry local artifacts and every actual input is recorded in lineage', async t => {
  const f = fixture(t, args => ({outputs: [output(args), output(args, 'json', 'context')]}));
  const material = f.asset('md'), prompt = f.asset('txt'), first = f.asset('csv'), second = f.asset('html');
  const context = f.asset('json'), legacy = f.asset('txt');
  f.update({nodes: [media('material', material), media('prompt', prompt), media('first', first), media('second', second),
    media('context', context), script('llm', 'llm', {attachmentAssetIds: [legacy.id]})],
  edges: [edge('material', 'llm'), edge('prompt', 'llm', 'output', 'prompt'),
    edge('first', 'llm', 'output', 'attachments'), edge('second', 'llm', 'output', 'attachments'),
    edge('context', 'llm', 'output', 'context')]});

  const result = await f.run();
  assert.equal(result.run.status, 'completed', result.run.error);
  const [args] = f.calls;
  assert.strictEqual(args.input, args.inputs.input);
  assert.equal(args.input.id, material.id);
  assert.equal(args.inputs.prompt.id, prompt.id);
  assert.equal(args.inputs.context.id, context.id);
  assert.deepEqual(args.inputs.attachments.map(item => item.id), [first.id, second.id]);
  assert.deepEqual(args.attachments.map(item => item.id), [legacy.id]);
  for (const item of [args.input, args.inputs.prompt, args.inputs.context, ...args.inputs.attachments, ...args.attachments]) {
    assert.equal(item.path, f.service.resolvePath(f.project.id, item.relativePath));
    assert.ok(fs.statSync(item.path).isFile());
  }
  const expectedIds = [material, prompt, first, second, context, legacy].map(item => item.id).sort();
  assert.deepEqual(result.runtime.llm.outputs.map(item => item.outputPort), ['output', 'context']);
  for (const item of result.runtime.llm.outputs) {
    assert.deepEqual([...item.inputAssetIds].sort(), expectedIds);
    assert.deepEqual(item.inputSnapshots.map(snapshot => snapshot.id).sort(), expectedIds);
    assert.ok(result.assets.some(asset => asset.id === item.id && asset.outputPort === item.outputPort));
  }
});

test('context and primary output edges select distinct artifacts from one upstream node', async t => {
  const f = fixture(t, args => ({outputs: [output(args), output(args, 'json', 'context')]}));
  f.update({nodes: [script('producer'), script('consumer')], edges: [edge('producer', 'consumer'),
    edge('producer', 'consumer', 'context', 'context')]});
  const result = await f.run();
  assert.equal(result.run.status, 'completed', result.run.error);
  const consumer = f.calls.find(args => path.basename(args.workDir) === 'consumer');
  const outputs = result.runtime.producer.outputs;
  assert.equal(consumer.inputs.input.id, outputs.find(item => item.outputPort === 'output').id);
  assert.equal(consumer.inputs.context.id, outputs.find(item => item.outputPort === 'context').id);
  assert.notEqual(consumer.inputs.input.id, consumer.inputs.context.id);
  assert.deepEqual(consumer.inputs.attachments, []);
});

test('plain legacy Artifact returns remain the default output port', async t => {
  const f = fixture(t, args => {
    const artifact = output(args);
    delete artifact.outputPort;
    return artifact;
  });
  f.update({nodes: [script('producer'), script('consumer')], edges: [edge('producer', 'consumer')]});
  const result = await f.run();
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.equal(result.runtime.producer.outputs[0].outputPort, 'output');
  assert.equal(f.calls[1].inputs.input.id, result.runtime.producer.outputs[0].id);
});

test('editing material, prompt, context, wired attachments or selected attachments invalidates their consumers', async t => {
  for (const port of ['input', 'prompt', 'context', 'attachments', 'legacy']) await t.test(port, async subtest => {
    const f = fixture(subtest);
    const source = f.asset(port === 'context' ? 'json' : 'txt');
    f.update({nodes: [media('source', source), script('consumer', 'llm',
      port === 'legacy' ? {attachmentAssetIds: [source.id]} : {}), script('child')],
    edges: [...(port === 'legacy' ? [] : [edge('source', 'consumer', 'output', port)]), edge('consumer', 'child')]});
    const complete = await f.run();
    assert.equal(complete.run.status, 'completed', complete.run.error);
    const changed = f.service.editText(f.project.id, source.id, 'Changed source content');
    assert.equal(changed.runtime.consumer.status, 'stale');
    assert.equal(changed.runtime.child.status, 'stale');
  });
});

test('text model attachment selections support richer document formats on legacy and new LLM nodes', t => {
  const f = fixture(t);
  const documents = ['md', 'markdown', 'txt', 'srt', 'json', 'csv', 'docx', 'xlsx', 'html'].map(format => f.asset(format));
  const localPages = ['html', 'htm'].map(format => f.asset(format, {type: 'webpage'}));
  for (const key of ['llm', 'batch_llm', 'iterate_llm', 'refine_llm']) {
    const graph = normalizeGraph({nodes: [script('consumer', key, {attachmentAssetIds: documents.map(item => item.id)})],
      edges: []}, documents);
    const attachments = f.service.nodeAttachments(f.service.get(f.project.id), graph.nodes[0]);
    assert.deepEqual(attachments.map(item => item.format), documents.map(item => item.format));
    assert.ok(attachments.every(item => fs.statSync(item.path).isFile()));
    for (const localPage of localPages) {
      const pageGraph = normalizeGraph({nodes: [script('consumer', key, {attachmentAssetIds: [localPage.id]})],
        edges: []}, [localPage]);
      assert.equal(f.service.nodeAttachments(f.service.get(f.project.id), pageGraph.nodes[0])[0].id, localPage.id);
    }
  }
});

test('VLM selections accept local media and documents while rejecting URL and collection selections', t => {
  const f = fixture(t);
  const accepted = [['image', 'png'], ['audio', 'mp3'], ['video', 'mp4'], ['document', 'docx'], ['webpage', 'html']]
    .map(([type, format]) => f.asset(format, {type}));
  const node = script('consumer', 'vlm', {attachmentAssetIds: accepted.map(item => item.id)});
  const graph = normalizeGraph({nodes: [node], edges: []}, accepted);
  assert.deepEqual(f.service.nodeAttachments(f.service.get(f.project.id), graph.nodes[0]).map(item => item.type),
    ['image', 'audio', 'video', 'document', 'webpage']);
  for (const invalid of [f.asset('url', {type: 'webpage', url: 'https://example.com/'}),
    f.asset('png', {type: 'image', collection: true})]) {
    const badNode = script('consumer', 'vlm', {attachmentAssetIds: [invalid.id]});
    assert.throws(() => normalizeGraph({nodes: [badNode], edges: []}, [invalid]), error => error.status === 400);
    assert.throws(() => f.service.nodeAttachments(f.service.get(f.project.id), badNode), error => error.status === 400);
  }
});

test('changing either edge handle invalidates consumers and their descendants', async t => {
  for (const changedHandle of ['sourceHandle', 'targetHandle']) await t.test(changedHandle, async subtest => {
    const f = fixture(subtest, args => ({outputs: [output(args), output(args, 'json', 'context')]}));
    f.update({nodes: [script('producer'), script('consumer'), script('child')],
      edges: [edge('producer', 'consumer'), edge('consumer', 'child')]});
    const complete = await f.run();
    assert.equal(complete.run.status, 'completed', complete.run.error);
    const graph = structuredClone(complete.graph);
    const changed = graph.edges.find(item => item.target === 'consumer');
    changed[changedHandle] = changedHandle === 'sourceHandle' ? 'context' : 'prompt';
    const updated = f.update(graph);
    assert.equal(updated.runtime.producer.status, 'completed');
    assert.equal(updated.runtime.consumer.status, 'stale');
    assert.equal(updated.runtime.child.status, 'stale');
  });
});

test('run-from validates every boundary input before changing project state', async t => {
  for (const invalidity of ['missing-port', 'missing-file']) await t.test(invalidity, async subtest => {
    const f = fixture(subtest);
    const material = f.asset('txt'), main = f.asset('md', {outputPort: 'output', producerNodeId: 'producer'});
    const context = f.asset('json', {outputPort: 'context', producerNodeId: 'producer'});
    f.update({nodes: [media('material', material), script('producer'), script('consumer')],
      edges: [edge('material', 'consumer'), edge('producer', 'consumer', 'context', 'context')]});
    const current = f.service.get(f.project.id);
    current.runtime.producer = {status: 'completed', outputs: invalidity === 'missing-port' ? [main] : [main, context]};
    f.service.store.save(current);
    if (invalidity === 'missing-file') fs.unlinkSync(f.service.resolvePath(f.project.id, context.relativePath));
    const before = f.service.get(f.project.id);
    assert.throws(() => f.service.run(f.project.id, undefined, 'consumer'), error => error.status === 400);
    assert.equal(f.calls.length, 0);
    assert.equal(f.service.active.has(f.project.id), false);
    assert.deepEqual(f.service.get(f.project.id), before);
  });
});

test('old ASR caches without a consumed text port are regenerated instead of routing SRT as text', async t => {
  const asr = require('./universal-asr');
  const preflight = t.mock.method(asr, 'preflightAsr', () => {});
  const f = fixture(t, args => args.key === 'asr'
    ? {outputs: [output(args, 'srt'), output(args, 'txt', 'text'), output(args, 'json', 'transcript')]}
    : output(args));
  const audio = f.asset('mp3', {type: 'audio'}), oldSubtitle = f.asset('srt', {producerNodeId: 'asr'});
  f.update({nodes: [media('audio', audio), script('asr', 'asr', {parameters: {}}), script('consumer')],
    edges: [edge('audio', 'asr'), edge('asr', 'consumer', 'text')]});
  const stored = f.service.get(f.project.id);
  stored.runtime.asr = {status: 'completed', outputs: [oldSubtitle]};
  f.service.store.save(stored);
  const result = await f.run('consumer');
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.ok(preflight.mock.callCount() > 0);
  assert.deepEqual(f.calls.map(args => args.key), ['asr', 'llm']);
  assert.equal(f.calls[1].inputs.input.format, 'txt');
  assert.equal(f.calls[1].inputs.input.outputPort, 'text');
  assert.notEqual(f.calls[1].inputs.input.id, oldSubtitle.id);
});

test('an ASR cache invalidated by a fresh planned ancestor still preflights before any execution', t => {
  const asr = require('./universal-asr');
  t.mock.method(asr, 'preflightAsr', () => { throw Object.assign(new Error('Mock missing ASR prerequisite'),
    {status: 400, code: 'MOCK_ASR_PREREQUISITE'}); });
  const f = fixture(t);
  const video = f.asset('mp4', {type: 'video'});
  const cachedOutputs = [f.asset('srt', {producerNodeId: 'asr', outputPort: 'output'}),
    f.asset('txt', {producerNodeId: 'asr', outputPort: 'text'}),
    f.asset('json', {producerNodeId: 'asr', outputPort: 'transcript'})];
  f.update({nodes: [media('video', video), script('transcode', 'transcode', {parameters: {}}),
    script('asr', 'asr', {parameters: {}}), script('consumer')],
  edges: [edge('video', 'transcode'), edge('transcode', 'asr'), edge('asr', 'consumer', 'text')]});
  const stored = f.service.get(f.project.id);
  stored.runtime.asr = {status: 'completed', outputs: cachedOutputs};
  f.service.store.save(stored);
  const before = f.service.get(f.project.id);
  assert.throws(() => f.service.run(f.project.id, 'consumer'), error => error.code === 'MOCK_ASR_PREREQUISITE');
  assert.equal(f.calls.length, 0);
  assert.equal(f.service.active.has(f.project.id), false);
  assert.deepEqual(f.service.get(f.project.id), before);
});

test('manifest SRT collections work for new consumers while legacy subtitle tools still require metadata', async t => {
  for (const key of ['iterate_llm', 'merge_srt', 'full_transcript']) await t.test(key, async subtest => {
    const f = fixture(subtest, args => output(args, 'md', 'output', true));
    const collection = f.asset('srt', {collection: true});
    const directory = f.service.resolvePath(f.project.id, collection.relativePath);
    fs.unlinkSync(directory);fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'part-001.srt'), '1\n00:00:00,000 --> 00:00:01,000\nMock subtitle\n');
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({version: 1, kind: 'document-parts',
      items: [{index: 1, file: 'part-001.srt'}]}));
    f.update({nodes: [media('collection', collection), script('consumer', key, {parameters: {}})],
      edges: [edge('collection', 'consumer')]});
    if (key === 'iterate_llm') {
      const result = await f.run(undefined, 'consumer');
      assert.equal(result.run.status, 'completed', result.run.error);
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].inputs.input.collection, true);
    } else {
      const before = f.service.get(f.project.id);
      assert.throws(() => f.service.run(f.project.id, undefined, 'consumer'), error => error.status === 400);
      assert.equal(f.calls.length, 0);
      assert.deepEqual(f.service.get(f.project.id), before);
    }
  });
});
