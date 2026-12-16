const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const logBus = require('../../utils/logBus');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}

function fixture(t, downstream = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-progress-'));
  const entry = new Map(), activeControls = [];
  const entered = id => {
    if (!entry.has(id)) entry.set(id, deferred());
    return entry.get(id);
  };
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'),
    execute: async args => {
      const done = deferred();
      const control = {taskId: args.taskId, finish: done.resolve, fail: done.reject,
        emit: event => logBus.emit(args.taskId, {type: 'progress', ...event})};
      activeControls.push(control);
      entered(path.basename(args.workDir)).resolve(control);
      await done.promise;
      const output = path.join(args.workDir, 'output.srt');
      fs.copyFileSync(args.input.path, output);
      return {path: output, type: 'document', format: 'srt', collection: false};
    }
  });
  const project = service.store.create('处理进度测试');
  const file = path.join(service.projectDir(project.id), 'assets', 'source.srt');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, '1\n00:00:00,000 --> 00:00:05,000\n验证真实处理进度\n');
  const asset = service.addFile(project.id, {path: file, originalname: 'source.srt', size: fs.statSync(file).size});
  const nodes = [{id: 'source', kind: 'media', position: {x: 0, y: 0}, data: {assetId: asset.id}},
    {id: 'a', kind: 'script', position: {x: 200, y: 0}, data: {scriptKey: 'short_subtitle'}}];
  const edges = [{id: 'source-a', source: 'source', target: 'a', sourceHandle: 'output', targetHandle: 'input'}];
  if (downstream) {
    nodes.push({id: 'b', kind: 'script', position: {x: 400, y: 0}, data: {scriptKey: 'short_subtitle'}});
    edges.push({id: 'a-b', source: 'a', target: 'b', sourceHandle: 'output', targetHandle: 'input'});
  }
  service.update(project.id, {revision: service.get(project.id).revision, graph: {nodes, edges}});
  let pending;
  t.after(async () => {
    if (service.active.has(project.id)) {
      service.cancel(project.id);
      activeControls.forEach(control => control.finish());
      await pending;
    }
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-canvas-progress-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  return {service, project,
    start() {service.run(project.id); pending = service.active.get(project.id).promise; return pending;},
    enter: id => entered(id).promise,
    current: () => service.get(project.id),
    wait: () => pending
  };
}

test('live progress follows logger events only for the active run/node; only registered outputs reach 100%', async t => {
  const f = fixture(t, true);
  f.start();
  const first = await f.enter('a');
  assert.equal(f.current().runtime.a.status, 'running');
  assert.equal(f.current().runtime.a.progress.mode, 'indeterminate');
  assert.equal(f.current().runtime.a.progress.percent, null);
  first.emit({mode: 'percent', progress: 42, stepName: '转码', detail: '已处理 42 秒', processedSeconds: 42, totalSeconds: 100});
  let progress = f.current().runtime.a.progress;
  assert.equal(progress.mode, 'percent');
  assert.equal(progress.percent, 42);
  assert.equal(progress.stage, '转码');
  assert.equal(progress.detail, '已处理 42 秒');
  assert.equal(progress.processedSeconds, 42);
  assert.equal(progress.totalSeconds, 100);
  assert.ok(Number.isFinite(Date.parse(progress.updatedAt)));
  assert.equal(f.current().runtime.b?.progress, undefined);
  logBus.emit('another-unrelated-run', {type: 'progress', mode: 'percent', progress: 87, stepName: '其他任务'});
  assert.equal(f.current().runtime.a.progress.percent, 42);

  first.emit({mode: 'percent', progress: 100, stepName: '转码', detail: '编码完成，正在落盘'});
  assert.equal(f.current().runtime.a.status, 'running');
  assert.ok(f.current().runtime.a.progress.percent >= 0 && f.current().runtime.a.progress.percent < 100);
  first.finish();
  const second = await f.enter('b');
  assert.equal(f.current().runtime.a.status, 'completed');
  assert.equal(f.current().runtime.a.progress.percent, 100);
  assert.equal(f.current().runtime.b.progress.percent, null);
  second.emit({mode: 'percent', progress: 35, stepName: '后续处理'});
  assert.equal(f.current().runtime.a.progress.percent, 100);
  assert.equal(f.current().runtime.b.progress.percent, 35);
  second.finish();
  await f.wait();
  const completed = f.current();
  assert.equal(completed.run.status, 'completed');
  assert.equal(completed.runtime.b.progress.percent, 100);
  assert.equal(f.service.store.get(f.project.id).runtime.b.progress.percent, 100);
});

test('invalid numeric telemetry cannot leak NaN or Infinity into persisted progress', async t => {
  const f = fixture(t);
  f.start();
  const control = await f.enter('a');
  for (const value of [NaN, Infinity, -Infinity]) {
    control.emit({mode: 'percent', progress: value, stepName: '未知处理', processedSeconds: value, totalSeconds: value});
    const progress = f.current().runtime.a.progress;
    assert.equal(progress.mode, 'indeterminate');
    assert.equal(progress.percent, null);
    for (const field of ['processedSeconds', 'totalSeconds', 'completed', 'total']) {
      if (progress[field] !== undefined) assert.ok(Number.isFinite(progress[field]), `${field} must remain finite`);
    }
  }
  control.emit({mode: 'percent', progress: 125, stepName: '处理收尾'});
  assert.ok(f.current().runtime.a.progress.percent >= 0 && f.current().runtime.a.progress.percent < 100);
  control.finish(); await f.wait();
  assert.equal(f.current().runtime.a.progress.percent, 100);
});

test('stage/count telemetry reports exact counts without inventing a percentage', async t => {
  const f = fixture(t);
  f.start();
  const control = await f.enter('a');
  control.emit({mode: 'percent', progress: 78, stepName: '读取输入'});
  control.emit({mode: 'stages', progress: 40, stepName: '分段总结', detail: '已完成 2 / 5 段', completed: 2, total: 5});
  let progress = f.current().runtime.a.progress;
  assert.equal(progress.mode, 'stages');
  assert.equal(progress.percent, null);
  assert.equal(progress.completed, 2);
  assert.equal(progress.total, 5);
  control.emit({mode: 'stages', stepName: '分段总结', detail: '已完成 3 / 5 段', completed: 3, total: 5});
  progress = f.current().runtime.a.progress;
  assert.equal(progress.completed, 3);
  assert.equal(progress.total, 5);
  assert.equal(progress.percent, null);
  control.emit({mode: 'stages', stepName: '分段总结', completed: 3.5, total: Infinity});
  progress = f.current().runtime.a.progress;
  assert.equal(progress.percent, null);
  if (progress.completed !== undefined) assert.ok(Number.isSafeInteger(progress.completed));
  if (progress.total !== undefined) assert.ok(Number.isSafeInteger(progress.total));
  control.emit({mode: 'indeterminate', progress: 90, stepName: '等待模型响应', detail: '服务端正在生成'});
  progress = f.current().runtime.a.progress;
  assert.equal(progress.mode, 'indeterminate');
  assert.equal(progress.percent, null);
  assert.equal(progress.stage, '等待模型响应');
  control.finish(); await f.wait();
});

test('measured DeepFilterNet audio-piece percentages preserve exact time and count metadata', async t => {
  const f = fixture(t);
  f.start();
  const control = await f.enter('a');
  control.emit({mode: 'percent', progress: 30 / 125 * 100, stage: 'DeepFilterNet 分片降噪', engine: 'deepfilter',
    progressBasis: 'completed-audio', segmentSeconds: 30, completed: 1, total: 5, processedSeconds: 30, totalSeconds: 125});
  const progress = f.current().runtime.a.progress;
  assert.equal(progress.mode, 'percent');
  assert.equal(progress.percent, 24);
  assert.equal(progress.progressBasis, 'completed-audio');
  assert.equal(progress.segmentSeconds, 30);
  assert.equal(progress.completed, 1);
  assert.equal(progress.total, 5);
  assert.equal(progress.processedSeconds, 30);
  assert.equal(progress.totalSeconds, 125);
  control.emit({mode: 'percent', progress: 10, stage: 'RNNoise', engine: 'rnnoise'});
  assert.equal(f.current().runtime.a.progress.progressBasis, undefined);
  assert.equal(f.current().runtime.a.progress.completed, undefined);
  control.finish(); await f.wait();
});

test('batch item telemetry exposes only bounded filename/status entries and clears them for an unrelated phase', async t => {
  const f = fixture(t);
  f.start();
  const control = await f.enter('a');
  control.emit({mode: 'stages', stage: '批量LLM', progressBasis: 'batch-items', completed: 2, total: 300,
    items: Array.from({length: 300}, (_, index) => ({index: index + 1, label: `part-${index + 1}.md`,
      status: ['completed', 'running', 'queued', 'failed'][index % 4], apiKey: 'private', response: 'private'}))});
  const progress = f.current().runtime.a.progress;
  assert.equal(progress.progressBasis, 'batch-items');
  assert.equal(progress.items.length, 200);
  assert.equal(progress.completed, 2);
  assert.equal(progress.total, 300);
  assert.deepEqual(progress.items[0], {index: 1, label: 'part-1.md', status: 'completed'});
  assert.equal(JSON.stringify(progress).includes('private'), false);
  control.emit({mode: 'indeterminate', stage: '收尾'});
  assert.equal(f.current().runtime.a.progress.items, undefined);
  assert.equal(f.current().runtime.a.progress.progressBasis, undefined);
  control.finish(); await f.wait();
});

test('a new processing phase or fallback engine may reset its own measured percentage', async t => {
  const f = fixture(t);
  f.start();
  const control = await f.enter('a');
  control.emit({mode: 'percent', progress: 84, stepName: '音频降噪', engine: 'DeepFilterNet'});
  assert.equal(f.current().runtime.a.progress.percent, 84);
  control.emit({mode: 'percent', progress: 12, stepName: '音频降噪', engine: 'RNNoise'});
  assert.equal(f.current().runtime.a.progress.percent, 12);
  assert.equal(f.current().runtime.a.progress.engine, 'RNNoise');
  control.emit({mode: 'percent', progress: 5, stepName: '响度处理', engine: 'RNNoise'});
  assert.equal(f.current().runtime.a.progress.percent, 5);
  assert.equal(f.current().runtime.a.progress.stage, '响度处理');
  control.finish(); await f.wait();
});

test('failed processing retains the last real progress and never reports completion', async t => {
  const f = fixture(t, true);
  f.start();
  const control = await f.enter('a');
  control.emit({mode: 'percent', progress: 63, stepName: '媒体处理', detail: '已处理 63 秒', processedSeconds: 63, totalSeconds: 100});
  control.fail(new Error('处理引擎异常退出'));
  await f.wait();
  const result = f.current();
  assert.equal(result.run.status, 'failed');
  assert.equal(result.runtime.a.status, 'failed');
  assert.equal(result.runtime.a.progress.percent, 63);
  assert.equal(result.runtime.b.status, 'blocked');
  assert.notEqual(result.runtime.b.progress?.percent, 100);
  assert.match(result.runtime.a.error, /处理引擎异常/);
});

test('late progress cannot overwrite completed or missing node results', async t => {
  const f = fixture(t);
  f.start();
  const control = await f.enter('a');
  control.finish(); await f.wait();
  const result = f.current();
  const before = structuredClone(result.runtime.a.progress);
  assert.equal(f.service.captureProgress(result, 'missing', {mode: 'percent', progress: 10}), undefined);
  assert.equal(f.service.captureProgress(result, 'a', {mode: 'percent', progress: 10}), undefined);
  assert.deepEqual(result.runtime.a.progress, before);
  assert.equal(result.runtime.missing, undefined);
});
