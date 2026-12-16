const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {executeScript} = require('./adapters');

test.before(() => {
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});

const subtitle = '1\n00:00:00,000 --> 00:00:09,000\n一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十\n';
const media = (id, assetId) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = id => ({id, kind: 'script', position: {x: 200, y: 0}, data: {scriptKey: 'short_subtitle'}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-run-from-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-run-from-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const calls = [];
  let failingNode = null;
  const options = {dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'), execute: async args => {
    const id = path.basename(args.workDir);
    calls.push({id, input: args.input.path});
    if (id === failingNode) throw new Error('Run-from test failure');
    return executeScript(args);
  }};
  const service = new CanvasService(options);
  const project = service.store.create('Run from node');
  function upload(name) {
    const file = path.join(service.projectDir(project.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, subtitle);
    return service.addFile(project.id, {path: file, originalname: name, size: Buffer.byteLength(subtitle)});
  }
  const source = upload('source.srt'), other = upload('other.srt');
  function update(graph) {
    return service.update(project.id, {graph, revision: service.get(project.id).revision});
  }
  update({
    nodes: [media('source', source.id), media('other', other.id), ...['a', 'b', 'c', 'e', 'unrelated'].map(script)],
    edges: [edge('source', 'a'), edge('a', 'b'), edge('b', 'c'), edge('b', 'e'), edge('other', 'unrelated')],
  });
  async function run(startNodeId) {
    service.run(project.id, undefined, startNodeId);
    await service.active.get(project.id).promise;
    return service.get(project.id);
  }
  return {root, options, project, service, source, other, calls, update, run,
    failAt: id => { failingNode = id; }};
}

function rejectedWithoutStarting(f, startNodeId) {
  const before = f.service.get(f.project.id);
  const callsBefore = f.calls.length;
  assert.throws(() => f.service.run(f.project.id, undefined, startNodeId), error => error.status === 400 && error.message.length > 0);
  assert.equal(f.service.active.has(f.project.id), false);
  assert.equal(f.calls.length, callsBefore);
  assert.deepEqual(f.service.get(f.project.id), before, 'rejected local runs must preserve prior run, revision and runtime');
}

test('run from a script reuses its boundary input and regenerates all reachable branches with saved parameters', async t => {
  const {parseSrt} = require('../../utils/helpers');
  const f = fixture(t);
  const original = await f.run();
  const oldOutput = original.runtime.b.outputs[0];
  const changed = structuredClone(original.graph);
  changed.nodes.find(node => node.id === 'b').data.parameters = {maxChars: 4};
  f.update(changed);
  f.calls.length = 0;

  const result = await f.run('b');
  assert.equal(result.run.status, 'completed');
  assert.equal(result.run.startNodeId, 'b');
  assert.ok(!result.run.targetNodeId);
  assert.deepEqual(f.calls.map(call => call.id), ['b', 'c', 'e']);
  assert.equal(f.calls[0].input, f.service.resolvePath(f.project.id, original.runtime.a.outputs[0].relativePath));
  assert.ok(f.calls.slice(1).every(call => call.input === f.service.resolvePath(f.project.id, result.runtime.b.outputs[0].relativePath)));
  for (const id of ['a', 'unrelated']) assert.deepEqual(result.runtime[id], original.runtime[id], `${id} must be reused untouched`);
  for (const id of ['b', 'c', 'e']) {
    assert.equal(result.runtime[id].status, 'completed');
    assert.notEqual(result.runtime[id].outputs[0].id, original.runtime[id].outputs[0].id);
  }
  const cues = parseSrt(f.service.text(f.project.id, result.runtime.b.outputs[0].id));
  assert.ok(cues.length > 1);
  assert.ok(cues.every(cue => Array.from(cue.text).length <= 4), 'start node must actually execute with the new parameters');
  assert.ok(parseSrt(f.service.text(f.project.id, oldOutput.id)).some(cue => Array.from(cue.text).length > 4), 'prior artifacts must remain available');
  assert.deepEqual(new CanvasService(f.options).get(f.project.id), result, 'completed run-from state must survive a service restart');
});

test('run from source media executes only its reachable scripts without requiring prior outputs', async t => {
  const f = fixture(t);
  const result = await f.run('source');
  assert.equal(result.run.status, 'completed');
  assert.equal(result.run.startNodeId, 'source');
  assert.deepEqual(f.calls.map(call => call.id), ['a', 'b', 'c', 'e']);
  assert.equal(f.calls[0].input, f.service.resolvePath(f.project.id, f.source.relativePath));
  assert.equal(result.runtime.unrelated, undefined);
  assert.ok(['a', 'b', 'c', 'e'].every(id => result.runtime[id].status === 'completed'));
});

test('run from a script rejects an upstream that has not produced valid output', t => {
  const f = fixture(t);
  rejectedWithoutStarting(f, 'b');
});

test('run-from prepares inline text, reuses valid shared prompts and refreshes edited or missing snapshots', async t => {
  const f = fixture(t);
  const prompt = {id: 'prompt', kind: 'script', position: {x: 0, y: 0},
    data: {scriptKey: 'text_input', parameters: {text: '原始提示词', outputFormat: 'md'}}};
  const writer = id => ({id, kind: 'script', position: {x: 0, y: 0}, data: {scriptKey: 'llm'}});
  const promptEdge = target => ({...edge('prompt', target), targetHandle: 'prompt'});
  const graph = {nodes: [media('source', f.source.id), prompt, writer('writer'), writer('other-writer')],
    edges: [edge('source', 'writer'), promptEdge('writer'), edge('source', 'other-writer'), promptEdge('other-writer')]};
  f.update(graph);
  const calls = [], prompts = [];
  f.service.execute = async args => {
    calls.push(path.basename(args.workDir));
    if (args.key === 'text_input') return executeScript(args);
    prompts.push(fs.readFileSync(args.inputs.prompt.path, 'utf8'));
    const file = path.join(args.workDir, 'result.md');
    fs.writeFileSync(file, '本地模拟模型输出');
    return {path: file, type: 'document', format: 'md'};
  };
  const first = await f.run('source');
  assert.equal(first.run.status, 'completed', first.run.error);
  assert.deepEqual(calls, ['prompt', 'writer', 'other-writer']);
  assert.ok(prompts.every(text => text.includes('原始提示词')));

  calls.length = 0;
  const reused = await f.run('writer');
  assert.equal(reused.run.status, 'completed', reused.run.error);
  assert.deepEqual(calls, ['writer']);
  assert.deepEqual(reused.runtime.prompt, first.runtime.prompt);
  assert.deepEqual(reused.runtime['other-writer'], first.runtime['other-writer']);

  for (const mode of ['edited', 'missing-file']) {
    if (mode === 'edited') {
      const changed = structuredClone(reused.graph);
      changed.nodes.find(node => node.id === 'prompt').data.parameters.text = '更新后的提示词';
      f.update(changed);
    } else {
      const snapshot = f.service.get(f.project.id).runtime.prompt.outputs[0];
      fs.unlinkSync(f.service.resolvePath(f.project.id, snapshot.relativePath));
    }
    calls.length = 0;
    const refreshed = await f.run('writer');
    assert.equal(refreshed.run.status, 'completed', refreshed.run.error);
    assert.deepEqual(calls, ['prompt', 'writer']);
    assert.match(prompts.at(-1), /更新后的提示词/);
    assert.equal(refreshed.runtime['other-writer'].status, 'stale');
  }
});

test('run-from still requires existing outputs for model-generated prompts', t => {
  const f = fixture(t);
  const writer = id => ({id, kind: 'script', position: {x: 0, y: 0},
    data: {scriptKey: 'llm', parameters: {text: '生成提示词'}}});
  f.update({nodes: [media('source', f.source.id), writer('prompt'), writer('writer')],
    edges: [edge('source', 'writer'), {...edge('prompt', 'writer'), targetHandle: 'prompt'}]});
  rejectedWithoutStarting(f, 'source');
});

test('run from a script refuses stale, unregistered or missing boundary outputs before changing the run', async t => {
  for (const invalidity of ['stale', 'unregistered', 'missing-file', 'directory-instead-of-file']) {
    await t.test(invalidity, async subtest => {
      const f = fixture(subtest);
      const original = await f.run();
      const output = original.runtime.a.outputs[0];
      if (invalidity === 'stale') {
        f.service.editText(f.project.id, f.source.id, subtitle.replace('一二三四', '长期价值'));
      } else if (invalidity === 'unregistered') {
        const changed = f.service.get(f.project.id);
        changed.assets = changed.assets.filter(asset => asset.id !== output.id);
        f.service.store.save(changed);
      } else {
        const file = f.service.resolvePath(f.project.id, output.relativePath);
        fs.unlinkSync(file);
        if (invalidity === 'directory-instead-of-file') fs.mkdirSync(file);
      }
      rejectedWithoutStarting(f, 'b');
    });
  }
});

test('missing media files and media without downstream scripts cannot start a run', t => {
  const f = fixture(t);
  fs.unlinkSync(f.service.resolvePath(f.project.id, f.source.relativePath));
  rejectedWithoutStarting(f, 'source');
  const graph = structuredClone(f.service.get(f.project.id).graph);
  graph.nodes.push(media('leaf', f.other.id));
  f.update(graph);
  rejectedWithoutStarting(f, 'leaf');
});

test('an incomplete unrelated branch does not prevent starting a valid local branch', async t => {
  const f = fixture(t);
  const original = await f.run();
  const graph = structuredClone(original.graph);
  graph.nodes.push(script('unfinished'));
  f.update(graph);
  f.calls.length = 0;
  const result = await f.run('b');
  assert.equal(result.run.status, 'completed');
  assert.deepEqual(f.calls.map(call => call.id), ['b', 'c', 'e']);
  assert.deepEqual(result.runtime.unrelated, original.runtime.unrelated);
  assert.equal(result.runtime.unfinished, undefined);
});

test('run-from failure blocks only the selected downstream while preserving valid upstream and unrelated results', async t => {
  const f = fixture(t);
  const original = await f.run();
  f.calls.length = 0;
  f.failAt('b');
  const result = await f.run('b');
  assert.equal(result.run.status, 'failed');
  assert.deepEqual(f.calls.map(call => call.id), ['b']);
  assert.equal(result.runtime.b.status, 'failed');
  assert.equal(result.runtime.c.status, 'blocked');
  assert.equal(result.runtime.e.status, 'blocked');
  for (const id of ['a', 'unrelated']) assert.deepEqual(result.runtime[id], original.runtime[id]);
});

test('HTTP start-node mode validates requests atomically and executes the selected downstream', async t => {
  const express = require('express');
  const {createCanvasRouter} = require('../routes/canvas');
  const f = fixture(t);
  const original = await f.run();
  f.calls.length = 0;
  const app = express();
  app.use(express.json());
  app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}/run`;
  const post = body => fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  try {
    for (const body of [
      {targetNodeId: 'a', startNodeId: 'b'}, {startNodeId: 'missing'}, {startNodeId: 42},
      {startNodeId: {}}, {startNodeId: []}, {startNodeId: false}, {startNodeId: ''},
    ]) {
      const response = await post(body);
      assert.equal(response.status, 400, `invalid mode must not silently run the whole graph: ${JSON.stringify(body)}`);
      assert.equal(typeof (await response.json()).error, 'string');
      assert.equal(f.service.active.has(f.project.id), false);
      assert.deepEqual(f.service.get(f.project.id), original);
    }
    const response = await post({startNodeId: 'b'});
    assert.equal(response.status, 202);
    assert.equal((await response.json()).run.startNodeId, 'b');
    if (f.service.active.has(f.project.id)) await f.service.active.get(f.project.id).promise;
    const result = f.service.get(f.project.id);
    assert.equal(result.run.status, 'completed');
    assert.deepEqual(f.calls.map(call => call.id), ['b', 'c', 'e']);
    assert.equal(result.runtime.a.outputs[0].id, original.runtime.a.outputs[0].id);
    assert.equal(result.runtime.unrelated.outputs[0].id, original.runtime.unrelated.outputs[0].id);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
