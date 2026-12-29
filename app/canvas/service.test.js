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

const subtitle = '1\n00:00:00,000 --> 00:00:05,000\n今天我们一起观察市场变化，理解长期价值。\n\n2\n00:00:05,000 --> 00:00:09,000\n保持耐心，关注资金流向。\n';
const media = (id, assetId) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = (id, scriptKey) => ({id, kind: 'script', position: {x: 200, y: 0}, data: {scriptKey}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});

function fixture(t, execute) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-service-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-canvas-service-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const options = {dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'), ...(execute ? {execute} : {})};
  const service = new CanvasService(options);
  const project = service.store.create('字幕工作流');
  function upload(name = '直播.srt', content = subtitle) {
    const file = path.join(service.projectDir(project.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, content);
    return service.addFile(project.id, {path: file, originalname: name, size: Buffer.byteLength(content)});
  }
  function update(graph, revision = service.get(project.id).revision) {
    return service.update(project.id, {graph, revision, name: '字幕工作流'});
  }
  async function run(targetNodeId) {
    service.run(project.id, targetNodeId);
    const pending = service.active.get(project.id).promise;
    await pending;
    return service.get(project.id);
  }
  return {root, options, service, project, upload, update, run};
}

test('real subtitle workflow persists graph, outputs and runtime across service restart', async t => {
  const f = fixture(t);
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id), script('split', 'split_srt'), script('text', 'full_transcript')], edges: [edge('source', 'split'), edge('split', 'text')]});
  const result = await f.run();
  assert.equal(result.run.status, 'completed');
  assert.equal(result.runtime.split.outputs[0].collection, true);
  const output = result.runtime.text.outputs[0];
  assert.match(f.service.text(f.project.id, output.id), /理解长期价值/);
  assert.match(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath), 'utf8'), /00:00:00,000/);
  const restarted = new CanvasService(f.options);
  assert.deepEqual(restarted.get(f.project.id), result);
});

test('revision conflicts reject stale saves and moving nodes preserves completed results', async t => {
  const f = fixture(t);
  const asset = f.upload();
  const graph = {nodes: [media('source', asset.id), script('short', 'short_subtitle')], edges: [edge('source', 'short')]};
  const revision = f.service.get(f.project.id).revision;
  f.update(graph);
  assert.throws(() => f.update(graph, revision), error => error.status === 409);
  await f.run();
  const moved = structuredClone(f.service.get(f.project.id).graph);
  moved.nodes[1].position.x += 120;
  const result = f.update(moved);
  assert.equal(result.runtime.short.status, 'completed');
});

test('saved subtitle parameters affect real output and invalidate current and downstream results only on changes', async t => {
  const {parseSrt} = require('../../utils/helpers');
  const f = fixture(t);
  const asset = f.upload('参数字幕.srt', '1\n00:00:00,000 --> 00:00:09,000\n一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十\n');
  const first = script('short', 'short_subtitle');
  first.data.parameters = {maxChars: 8};
  f.update({nodes: [media('source', asset.id), first, script('downstream', 'short_subtitle')], edges: [edge('source', 'short'), edge('short', 'downstream')]});
  let result = await f.run();
  const originalOutput = result.runtime.short.outputs[0];
  const cues = parseSrt(f.service.text(f.project.id, originalOutput.id));
  assert.ok(cues.length > 1);
  assert.ok(cues.every(cue => Array.from(cue.text).length <= 8), 'saved maxChars must reach the actual subtitle script');
  assert.deepEqual(result.graph.nodes.find(node => node.id === 'short').data.parameters, {maxChars: 8});
  assert.equal(result.runtime.downstream.status, 'completed');

  const changed = structuredClone(result.graph);
  changed.nodes.find(node => node.id === 'short').data.parameters.maxChars = 12;
  result = f.update(changed);
  assert.equal(result.runtime.short.status, 'stale');
  assert.equal(result.runtime.downstream.status, 'stale');
  const persisted = new CanvasService(f.options).get(f.project.id);
  assert.deepEqual(persisted.graph.nodes.find(node => node.id === 'short').data.parameters, {maxChars: 12});

  result = await f.run('downstream');
  const updatedCues = parseSrt(f.service.text(f.project.id, result.runtime.short.outputs[0].id));
  assert.ok(updatedCues.every(cue => Array.from(cue.text).length <= 12));
  assert.ok(updatedCues.some(cue => Array.from(cue.text).length > 8), 'new parameter must change the output rather than just the graph label');
  assert.ok(parseSrt(f.service.text(f.project.id, originalOutput.id)).every(cue => Array.from(cue.text).length <= 8), 'rerun must preserve the prior artifact');

  const outputIds = ['short', 'downstream'].map(id => result.runtime[id].outputs[0].id);
  const moved = structuredClone(result.graph);
  moved.nodes.find(node => node.id === 'short').position.x += 120;
  result = f.update(moved);
  assert.ok(['short', 'downstream'].every(id => result.runtime[id].status === 'completed'));
  assert.deepEqual(['short', 'downstream'].map(id => result.runtime[id].outputs[0].id), outputIds);
});

test('unknown and invalid script parameters are rejected before persisted graph changes', t => {
  const f = fixture(t);
  const asset = f.upload();
  const graph = {nodes: [media('source', asset.id), script('short', 'short_subtitle')], edges: [edge('source', 'short')]};
  graph.nodes[1].data.parameters = {maxChars: 8};
  const saved = f.update(graph);
  for (const parameters of [{unknownOption: true}, {maxChars: 3}, {maxChars: 81}, {maxChars: 8.5}, {maxChars: '8'}]) {
    const changed = structuredClone(saved.graph);
    changed.nodes[1].data.parameters = parameters;
    assert.throws(() => f.update(changed), error => error.status === 400);
    const current = f.service.get(f.project.id);
    assert.equal(current.revision, saved.revision);
    assert.deepEqual(current.graph, saved.graph);
  }
});

test('target reruns reuse completed ancestors; rerunning an ancestor invalidates only its descendants', async t => {
  const calls = [];
  const f = fixture(t, args => { calls.push(path.basename(args.workDir)); return executeScript(args); });
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id), script('a', 'short_subtitle'), script('b', 'short_subtitle'), script('c', 'short_subtitle')], edges: [edge('source', 'a'), edge('a', 'b'), edge('source', 'c')]});
  const original = await f.run();
  const priorA = original.runtime.a.outputs[0].id, priorB = original.runtime.b.outputs[0].id, priorC = original.runtime.c.outputs[0].id;
  calls.length = 0;
  const rerunB = await f.run('b');
  assert.deepEqual(calls, ['b']);
  assert.equal(rerunB.runtime.a.outputs[0].id, priorA);
  assert.notEqual(rerunB.runtime.b.outputs[0].id, priorB);
  assert.equal(rerunB.runtime.c.outputs[0].id, priorC);
  calls.length = 0;
  const rerunA = await f.run('a');
  assert.deepEqual(calls, ['a']);
  assert.equal(rerunA.runtime.b.status, 'stale');
  assert.equal(rerunA.runtime.c.status, 'completed');
});

test('editing source text preserves prior file and marks all dependent outputs stale', async t => {
  const f = fixture(t);
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id), script('a', 'short_subtitle'), script('b', 'short_subtitle')], edges: [edge('source', 'a'), edge('a', 'b')]});
  await f.run();
  const oldFile = f.service.resolvePath(f.project.id, asset.relativePath);
  const updated = f.service.editText(f.project.id, asset.id, subtitle.replace('保持耐心', '关注长期'));
  assert.equal(fs.readFileSync(oldFile, 'utf8'), subtitle);
  assert.notEqual(updated.assets.find(item => item.id === asset.id).relativePath, asset.relativePath);
  assert.match(f.service.text(f.project.id, asset.id), /关注长期/);
  assert.equal(updated.runtime.a.status, 'stale');
  assert.equal(updated.runtime.b.status, 'stale');
});

test('script failure is persisted and downstream nodes are blocked', async t => {
  const f = fixture(t, async () => {throw new Error('无法解析输入字幕');});
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id), script('a', 'short_subtitle'), script('b', 'short_subtitle')], edges: [edge('source', 'a'), edge('a', 'b')]});
  const result = await f.run();
  assert.equal(result.run.status, 'failed');
  assert.equal(result.runtime.a.status, 'failed');
  assert.equal(result.runtime.b.status, 'blocked');
  assert.match(result.runtime.a.error, /无法解析输入字幕/);
  assert.equal(f.service.active.has(f.project.id), false);
});

test('snapshots isolate files and parameters, queue in order, and release slots on cancellation', {timeout: 8000}, async t => {
  const gates = new Map();
  const f = fixture(t, async args => {
    const id = path.basename(path.dirname(path.dirname(path.dirname(args.workDir))));
    await new Promise(resolve => gates.set(id, resolve));
    return executeScript(args);
  });
  const asset = f.upload();
  f.upload('unused.srt');
  const short = script('short', 'short_subtitle');
  short.data.parameters = {maxChars: 8};
  const graph = {nodes:[media('source',asset.id),short], edges:[edge('source','short')]};
  const original = f.update(graph);
  const {service} = f;
  const submit = () => service.submitSnapshot(original.id, service.get(original.id).revision);
  const first = submit();
  short.data.parameters.maxChars = 14;
  f.update(graph);
  service.editText(original.id,asset.id,subtitle.replace('市场','行业'));
  assert.throws(() => service.submitSnapshot(original.id, original.revision), e => e.status === 409);
  const jobs = [first, submit(), submit(), submit(), submit()];
  const done = jobs.map(job => service.active.get(job.id).promise);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...gates.keys()],jobs.slice(0,3).map(job => job.id));
  assert.equal(first.assets.length,1);
  assert.equal(first.graph.nodes[1].data.parameters.maxChars,8);
  assert.equal(jobs[1].graph.nodes[1].data.parameters.maxChars,14);
  assert.equal(service.text(first.id,first.assets[0].id),subtitle);
  assert.match(service.text(jobs[1].id,jobs[1].assets[0].id),/行业/);
  assert.equal(service.get(original.id).run,null);
  assert.equal(jobs[3].run.status,'queued');
  assert.throws(() => service.idle(jobs[3].id), e => e.status === 409);
  service.cancel(jobs[4].id);
  service.cancel(first.id);
  gates.get(first.id)();
  await done[0];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs[3].run.status,'running');
  for (const job of jobs.slice(1,4)) gates.get(job.id)();
  await Promise.all(done);
  assert.deepEqual(jobs.map(j => j.run.status), ['cancelled','completed','completed','completed','cancelled']);
  assert.equal(gates.size,4);
  assert.equal(service.active.size,0);
  const restarted = new CanvasService(f.options);
  assert.equal(restarted.snapshotList().tasks.filter(j => j.status === 'completed').length,3);
});

test('snapshot remaps attached files and preserves a queued prompt after the original is deleted', async t => {
  const f = fixture(t, async () => {throw new Error('queued task must not execute');});
  const attachment = f.upload('brief.txt', 'original brief');
  const llm = script('writer', 'llm');
  llm.data.parameters = {prompt: '提取金句'};
  llm.data.attachmentAssetIds = [attachment.id];
  const source = f.update({nodes:[llm], edges:[]});
  f.service.snapshotLimit = 0;
  const task = f.service.submitSnapshot(source.id, source.revision);
  const data = task.graph.nodes[0].data;
  assert.notEqual(data.attachmentAssetIds[0], attachment.id);
  assert.equal(data.attachmentAssetIds[0], task.assets[0].id);
  f.service.deleteProject(source.id, {revision:source.revision});
  assert.equal(data.parameters.prompt,'提取金句');
  assert.equal(f.service.text(task.id,task.assets[0].id),'original brief');
  const restarted = new CanvasService(f.options);
  assert.equal(restarted.get(task.id).run.status,'failed');
  assert.equal(restarted.snapshotList().tasks[0].status,'failed');
  restarted.deleteProject(task.id, {revision:restarted.get(task.id).revision});
  assert.equal(restarted.snapshotList().tasks.length,0);
});

test('two projects run identical graphs concurrently and cancellation stays local', async t => {
  let release;
  const gate = new Promise(resolve => {release = resolve;});
  const f = fixture(t, async args => {await gate; return executeScript(args);});
  const asset = f.upload();
  const first = f.update({nodes: [media('source', asset.id), script('a', 'short_subtitle')], edges: [edge('source', 'a')]});
  const second = f.service.duplicateProject(first.id, {revision: first.revision});
  const runs = [first, second].map(({id}) => {
    f.service.run(id);
    return f.service.active.get(id).promise;
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    for (const {id} of [first, second]) {
      assert.equal(f.service.get(id).runtime.a.status, 'running');
      assert.throws(() => f.service.run(id), error => error.status === 409);
    }
    f.service.cancel(first.id);
  } finally {
    release();
    await Promise.all(runs);
  }
  assert.equal(f.service.get(first.id).run.status, 'cancelled');
  assert.equal(f.service.get(second.id).run.status, 'completed');
});

test('cancellation keeps the running project locked until its current handler settles', async t => {
  let release, started;
  const gate = new Promise(resolve => {release = resolve;});
  const entered = new Promise(resolve => {started = resolve;});
  const f = fixture(t, async args => {started(); await gate; return executeScript(args);});
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id), script('a', 'short_subtitle'), script('b', 'short_subtitle')], edges: [edge('source', 'a'), edge('a', 'b')]});
  f.service.run(f.project.id);
  const pending = f.service.active.get(f.project.id).promise;
  await entered;
  f.service.cancel(f.project.id);
  assert.throws(() => f.service.idle(f.project.id), error => error.status === 409);
  release();
  await pending;
  const result = f.service.get(f.project.id);
  assert.equal(result.run.status, 'cancelled');
  assert.equal(result.runtime.a.status, 'stale');
  assert.equal(result.runtime.b.status, 'blocked');
  assert.equal(f.service.active.has(f.project.id), false);
});

test('restart marks an interrupted run failed and permits a new run', async t => {
  const f = fixture(t);
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id), script('a', 'short_subtitle')], edges: [edge('source', 'a')]});
  const stored = f.service.get(f.project.id);
  stored.run = {id: 'interrupted', status: 'running', logs: []};
  stored.runtime = {a: {status: 'running', outputs: []}};
  f.service.store.save(stored);
  const restarted = new CanvasService(f.options);
  assert.equal(restarted.get(f.project.id).run.status, 'failed');
  assert.equal(restarted.get(f.project.id).runtime.a.status, 'failed');
  assert.match(restarted.get(f.project.id).run.error, /服务重启/);
  restarted.run(f.project.id);
  await restarted.active.get(f.project.id).promise;
  assert.equal(restarted.get(f.project.id).run.status, 'completed');
});

test('path traversal and out-of-project file registration are rejected', t => {
  const f = fixture(t);
  assert.throws(() => f.service.resolvePath(f.project.id, '../outside.srt'), /路径无效/);
  assert.throws(() => f.service.resolvePath('../project', 'assets/subtitle.srt'), /项目标识无效/);
  const external = path.join(f.root, 'outside.srt');
  fs.writeFileSync(external, subtitle);
  assert.throws(() => f.service.addFile(f.project.id, {path: external, originalname: 'outside.srt', size: subtitle.length}), /路径无效/);
});

test('HTTP upload → save → real HTML run exposes sandboxed artifact and editable source', async t => {
  const express = require('express');
  const {createCanvasRouter} = require('../routes/canvas');
  const f = fixture(t);
  const app = express();
  app.use(express.json());
  app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/canvas`;
  try {
    const catalogResponse = await fetch(`${base}/catalog`);
    assert.equal(catalogResponse.status, 200);
    const catalog = await catalogResponse.json();
    const shortParameters = catalog.scripts.find(item => item.key === 'short_subtitle').parameters;
    const maxChars = shortParameters.find(field => field.key === 'maxChars');
    assert.equal(maxChars.type, 'number');
    assert.equal(maxChars.min, 4);
    assert.equal(maxChars.max, 80);
    assert.equal(maxChars.default, 16);
    const parameterKeys = catalog.scripts.flatMap(item => item.parameters.map(field => field.key));
    assert.ok(!parameterKeys.some(key => /secret|api.?key|credential/i.test(key)), 'public parameter schema must not expose credential fields');
    const form = new FormData();
    form.append('file', new Blob(['# Market notes\n\nLong-term value.']), 'market.md');
    let response = await fetch(`${base}/projects/${f.project.id}/assets`, {method: 'POST', body: form});
    assert.equal(response.status, 201);
    const asset = await response.json();
    assert.equal(asset.type, 'document');
    assert.equal(asset.format, 'md');
    response = await fetch(`${base}/projects/${f.project.id}`);
    const current = await response.json();
    response = await fetch(`${base}/projects/${f.project.id}`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({revision: current.revision, graph: {nodes: [media('source', asset.id), script('html', 'render_html')], edges: [edge('source', 'html')]}})
    });
    assert.equal(response.status, 200);
    response = await fetch(`${base}/projects/${f.project.id}/run`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
    assert.equal(response.status, 202);
    if (f.service.active.has(f.project.id)) await f.service.active.get(f.project.id).promise;
    response = await fetch(`${base}/projects/${f.project.id}`);
    const complete = await response.json();
    assert.equal(complete.run.status, 'completed');
    const summary = await (await fetch(`${base}/projects/${f.project.id}?include=run-status`)).json();
    assert.deepEqual(summary, {id: complete.id, name: complete.name, revision: complete.revision,
      run: {id: complete.run.id, status: 'completed'}});
    const output = complete.runtime.html.outputs[0];
    response = await fetch(`${base}/projects/${f.project.id}/assets/${output.id}/content`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /sandbox/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await response.text(), /<h1>Market notes<\/h1>/);
    response = await fetch(`${base}/projects/${f.project.id}/assets/${asset.id}/text`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({content: '# Updated market notes'})
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).runtime.html.status, 'stale');
    response = await fetch(`${base}/projects/${f.project.id}/assets/${asset.id}/text`);
    assert.equal((await response.json()).content, '# Updated market notes');
    response = await fetch(`${base}/projects/${f.project.id}/tasks`, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:f.service.get(f.project.id).revision})
    });
    assert.equal(response.status,202);
    const job = await response.json();
    await f.service.active.get(job.id)?.promise;
    assert.equal((await (await fetch(base+'/tasks')).json()).tasks[0].status,'completed');
    assert.deepEqual((await (await fetch(base+'/projects')).json()).projects.map(p => p.id),[f.project.id]);
    assert.equal(f.service.get(job.id).snapshot.sourceId,f.project.id);
    const listed = (await (await fetch(base+'/tasks')).json()).tasks[0];
    const remove = revision => fetch(`${base}/projects/${job.id}`, {
      method:'DELETE', headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision})
    });
    assert.equal((await remove(listed.taskRevision - 1)).status,409);
    assert.equal((await remove(listed.taskRevision)).status,200);
    assert.equal((await (await fetch(base+'/tasks')).json()).tasks.length,0);
    assert.equal(fs.existsSync(f.service.projectDir(job.id)),false);
    assert.equal(f.service.text(f.project.id,asset.id),'# Updated market notes');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('subtitle branches and both articles overlap, fan-in waits, node progress is isolated', {timeout:5000}, async t=>{
  const bus = require('../../utils/logBus');
  const gates = new Map(['summary','scan','article1','article2'].map(id=>[id,Promise.withResolvers()]));
  const entered = new Map([...gates.keys()].map(id=>[id,Promise.withResolvers()]));
  const started=[];
  const f=fixture(t,async args=>{
    const id=path.basename(args.workDir);
    started.push(id);
    if(gates.has(id)){
      entered.get(id).resolve(args.taskId);
      await gates.get(id).promise;
    }
    const collection=['split','summary','scan'].includes(id);
    const output=path.join(args.workDir,'output');
    if(collection)fs.mkdirSync(output);else fs.writeFileSync(output,id);
    return {path:output,type:'document',format:id==='split'?'srt':'md',collection};
  });
  const asset=f.upload();
  f.update({nodes:[media('source',asset.id),script('split','split_srt'),script('summary','iterate_llm'),
    script('scan','iterate_llm'),script('item','collection_item'),...['article1','article2','join'].map(id=>script(id,'llm'))],
    edges:[edge('source','split'),edge('split','summary'),edge('split','scan'),edge('summary','item'),
      edge('item','article1'),edge('item','article2'),edge('article1','join'),{...edge('article2','join'),targetHandle:'prompt'}]});
  const run=f.run();
  const wait=id=>entered.get(id).promise;
  const [a,b]=await Promise.all([wait('summary'),wait('scan')]);
  bus.emit(a,{type:'progress',progress:20});
  bus.emit(b,{type:'progress',progress:65});
  const runtime=f.service.get(f.project.id).runtime;
  assert.equal(runtime.summary.progress.percent,20);
  assert.equal(runtime.scan.progress.percent,65);
  gates.get('summary').resolve();
  await Promise.all([wait('article1'),wait('article2')]);
  gates.get('article1').resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(!started.includes('join'));
  gates.get('article2').resolve();
  gates.get('scan').resolve();
  const result=await run;
  assert.equal(result.run.status,'completed',result.run.error);
  assert.equal(started.filter(x=>x==='join').length,1);
});

for(const cancel of [false,true])test('parallel branches drain on '+(cancel?'cancel':'failure'),{timeout:5000},async t=>{
  const both=Promise.withResolvers(),release=Promise.withResolvers(),tasks=[];
  const f=fixture(t,async args=>{
    const id=path.basename(args.workDir);
    tasks.push(args.taskId);
    if(tasks.length===2)both.resolve();
    await both.promise;
    if(!cancel&&id==='a')throw Error('分支失败');
    await release.promise;
    return executeScript(args);
  });
  const asset=f.upload();
  f.update({nodes:[media('src',asset.id),...['a','b','c'].map(id=>script(id,'short_subtitle'))],
    edges:[edge('src','a'),edge('src','b'),edge('a','c')]});
  const run=f.run();
  await both.promise;
  if(cancel){
    f.service.cancel(f.project.id);
    assert.ok(tasks.every(require('../../utils/cancellation').isCancelled));
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.service.active.has(f.project.id));
  release.resolve();
  const result=await run;
  assert.equal(result.run.status,cancel?'cancelled':'failed');
  assert.equal(result.runtime.a.status,cancel?'stale':'failed');
  assert.equal(result.runtime.b.status,cancel?'stale':'completed');
  assert.equal(result.runtime.c.status,'blocked');
  assert.ok(!tasks.some(require('../../utils/cancellation').isCancelled));
});
