const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const {CanvasService} = require('./service');
const {createCosStorage, startUpload} = require('./cos-storage');
const {executeScript} = require('./adapters');
const {normalizeGraph} = require('./graph');
const {saveSettings} = require('./settings-router');
const {settingsStore} = require('../../config/settingsStore');

const script = (id, key, parameters = {}, outputCos) => ({id, kind: 'script', position: {x: 0, y: 0}, data: {scriptKey: key, parameters, ...(outputCos ? {outputCos} : {})}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-cos-storage-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-cos-storage-/);
    fs.rmSync(root, {recursive: true, force: true});
  });
  const objects = new Map(), calls = [];
  let failNext = false;
  const storage = {root: 'test/成果', bucket: 'test-bucket', region: 'test-region',
    async upload(file, key, progress) {
      calls.push(key);
      if (failNext) {failNext = false; throw new Error('fake credential must not be exposed');}
      const bytes = fs.readFileSync(file); progress({loaded: bytes.length}); objects.set(key, bytes);
    },
    async list() {return [...objects].map(([key, bytes]) => ({key, name: key.slice(storage.root.length + 1), size: bytes.length}));},
    async link(key) {return `https://example.invalid/${encodeURIComponent(key)}`;},
    async remove(key) {objects.delete(key);}
  };
  const options = {dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'upload'), cosFactory: () => storage,
    execute: async args => {
      if (args.key !== 'llm') return executeScript(args);
      const outputs = [];
      for (const [outputPort, format] of [['output', 'md'], ['context', 'json']]) {
        const file = path.join(args.workDir, `result.${format}`); fs.writeFileSync(file, format === 'md' ? '# 成果' : '{}');
        outputs.push({path: file, type: 'document', format, outputPort});
      }
      return {outputs};
    }};
  const service = new CanvasService(options), project = service.store.create('云端验收');
  const update = graph => service.update(project.id, {graph, revision: service.get(project.id).revision});
  update({nodes: [script('source', 'text_input', {text: '本地材料'}), script('writer', 'llm', {}, {output: true, context: false})], edges: [edge('source', 'writer')]});
  const run = async () => {service.run(project.id); await service.active.get(project.id).promise; return service.get(project.id);};
  const upload = async ids => {startUpload(service, project.id, ids); await service.cloudPromises.get(project.id); return service.get(project.id);};
  return {root, options, service, project, storage, objects, calls, update, run, upload, failNext: () => {failNext = true;}};
}

test('automatic COS selection is per output, preserves local bytes and creates unique version keys', async t => {
  const f = fixture(t);
  const first = await f.run();
  assert.equal(first.run.status, 'completed', first.run.error);
  assert.equal(f.calls.length, 1);
  const output = first.runtime.writer.outputs.find(asset => asset.outputPort === 'output');
  const {serializeArtifactProject} = await import('../../shared/artifact-names.mjs');
  const {buildFileFolders,uploadName} = await import('../../shared/file-organization.mjs');
  const {catalog} = require('./graph');
  const view = serializeArtifactProject(first,catalog);
  const file = view.assets.find(a=>a.id===output.id);
  const index = buildFileFolders(view,catalog);
  const folder = index.folders.find(f=>f.assets.some(a=>a.id===file.id));
  const stamped=uploadName(file.name,Date.parse(folder.source?.createdAt||file.createdAt));
  const expected = [folder.name, index.assetDirectory(file)==='process' && '过程文件',stamped].filter(Boolean).join('/');
  assert.equal(f.calls[0], f.storage.root+'/'+expected);
  assert.equal(output.cos.status, 'completed');
  assert.equal(output.cos.progress, 100);
  assert.equal(first.runtime.writer.outputs.find(asset => asset.outputPort === 'context').cos, undefined);
  assert.equal(first.runtime.source.outputs[0].cos, undefined);
  assert.deepEqual(f.objects.get(f.calls[0]), fs.readFileSync(f.service.resolvePath(first.id, output.relativePath)));
  const second = await f.run();
  assert.equal(second.run.status, 'completed');
  assert.equal(f.calls.length, 2); assert.notEqual(f.calls[0], f.calls[1]);
  assert.equal(f.objects.size, 2);
});

test('failed uploads retain completed processing and retry the same destination without regenerating', async t => {
  const f = fixture(t); f.failNext();
  const first = await f.run();
  assert.equal(first.run.status, 'completed');
  assert.equal(first.runtime.writer.status, 'completed');
  const asset = first.runtime.writer.outputs[0];
  assert.equal(asset.cos.status, 'failed');
  assert.doesNotMatch(asset.cos.error, /credential/);
  const final = await f.upload([asset.id]);
  assert.equal(final.assets.find(item => item.id === asset.id).cos.status, 'completed');
  assert.equal(f.calls[0], f.calls[1]);
  assert.equal(final.runtime.writer.outputs[0].id, asset.id);
  assert.equal(final.cloudTransfer.status, 'completed');
  assert.equal(f.service.cloudActive.size, 0);
});

test('changing output upload options does not invalidate results and manual uploads skip completed files', async t => {
  const f = fixture(t); const first = await f.run();
  const graph = structuredClone(first.graph); graph.nodes[1].data.outputCos = {output: false, context: true};
  const updated = f.update(graph);
  assert.deepEqual(updated.runtime, first.runtime);
  await f.upload(first.runtime.writer.outputs.map(asset => asset.id));
  assert.equal(f.calls.length, 2);
  assert.throws(() => normalizeGraph({...graph, nodes: [script('bad', 'text_input', {text: 'x'}, {unknown: true})]}, []), /COS/);
});

test('edited local files upload as new cloud copies and destination settings changes cannot redirect retries', async t => {
  const f = fixture(t); const first = await f.run();
  const asset = first.runtime.writer.outputs[0], oldKey = f.calls[0];
  f.service.editText(first.id, asset.id, '新内容');
  assert.equal(f.service.get(first.id).assets.find(item => item.id === asset.id).cos.status, 'stale');
  await f.upload([asset.id]);
  assert.notEqual(f.calls[1], oldKey);
  assert.equal(f.objects.size, 2);
  assert.equal(f.objects.get(oldKey).toString(), '# 成果');
  assert.equal(f.objects.get(f.calls[1]).toString(), '新内容');
  f.failNext(); const second = await f.run(); const failed = second.runtime.writer.outputs[0];
  f.storage.root = 'another/root';
  const retried = await f.upload([failed.id]);
  assert.equal(retried.cloudTransfer.status, 'failed');
  assert.match(retried.assets.find(item => item.id === failed.id).cos.error, /配置已变更/);
});

test('collection uploads include nested members and resume only unfinished objects after failure', async t => {
  const f = fixture(t); const project = f.service.get(f.project.id);
  const directory = path.join(f.service.projectDir(project.id), 'assets', 'collection');
  fs.mkdirSync(path.join(directory, 'nested'), {recursive: true});
  fs.writeFileSync(path.join(directory, 'first.txt'), '第一份');
  fs.writeFileSync(path.join(directory, 'nested', 'second.txt'), '第二份');
  const asset = {id: 'collection', name: '文本集合', type: 'document', format: 'txt', collection: true, relativePath: 'assets/collection'};
  project.assets.push(asset); f.service.store.save(project);
  const upload = f.storage.upload; let attempt = 0;
  f.storage.upload = async (...args) => {if (++attempt === 2) throw new Error('interrupted'); return upload(...args);};
  const failed = await f.upload([asset.id]);
  assert.equal(failed.cloudTransfer.status, 'failed');
  assert.equal(f.objects.size, 1);
  const firstKey = [...f.objects.keys()][0];
  const renamed = f.service.get(f.project.id);
  f.service.update(renamed.id, {name: '重命名工作流', graph: renamed.graph, revision: renamed.revision});
  const final = await f.upload([asset.id]);
  assert.equal(final.cloudTransfer.status, 'completed');
  assert.equal(f.objects.size, 2);
  assert.equal(f.calls.filter(key => key === firstKey).length, 1);
  assert.ok([...f.objects.keys()].some(key => key.endsWith('/nested/second.txt')));
});

test('manual COS upload starts directly with the timestamped original video folder', async t => {
  const f = fixture(t);
  const id = f.project.id;
  const originalname = '2026-12-18 18-32-08.导播电脑02.美颜.mp4';
  const file = path.join(f.service.projectDir(id),'sample.mp4');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'test');
  const asset = f.service.addFile(id,{path:file,originalname,size:4});
  const project = f.service.get(id);
  project.assets.find(a=>a.id===asset.id).createdAt = '2026-12-20T12:27:00Z';
  f.service.store.save(project);
  await f.upload([asset.id]);
  assert.ok(f.calls[0]?.startsWith(f.storage.root+'/20261220_2027_'+originalname+'/'),f.calls[0]);
});

test('manual cancellation stops SDK task and queue, ignores late progress and allows retry', async t => {
  const f = fixture(t);
  const project = await f.run();
  const ids = project.assets.filter(a=>!a.url && !a.cos).map(a=>a.id);
  assert.ok(ids.length >= 2);
  let progress, started = 0;
  const cancelled = [];
  const client = {
    uploadFile(params) {
      started++;
      progress = params.onProgress;
      params.onTaskReady('in-flight');
      progress({loaded:1});
    },
    cancelTask(id) {cancelled.push(id);}
  };
  const original = f.storage.upload;
  f.storage.upload = createCosStorage({client,configuration:f.storage,prefix:f.storage.root}).upload;
  const active = startUpload(f.service,project.id,ids);
  const {cancelUpload} = require('./cos-storage');
  await assert.rejects(cancelUpload(f.service,project.id,'old-batch'),/批次/);
  while (!progress && f.service.cloudActive.has(project.id)) await new Promise(resolve=>setImmediate(resolve));
  const asset = active.assets.find(a=>a.id===ids[0]);
  assert.ok(asset.cos.progress>0);
  const result = await cancelUpload(f.service,project.id,active.cloudTransfer.id);
  assert.deepEqual(cancelled,['in-flight']);
  assert.equal(started,1);
  assert.equal(result.cloudTransfer.status,'cancelled');
  assert.equal(asset.cos.status,'cancelled');
  const before = asset.cos.progress;
  progress({loaded:999});
  assert.equal(asset.cos.progress,before);
  f.storage.upload = original;
  assert.equal((await f.upload(ids)).cloudTransfer.status,'completed');
});

test('manual transfer locks mutations until completion and interrupted transfers recover as retryable', async t => {
  const f = fixture(t); const first = await f.run();
  const asset = first.runtime.writer.outputs.find(asset => asset.outputPort === 'context');
  let release;
  const upload = f.storage.upload;
  f.storage.upload = async (...args) => {await new Promise(resolve => {release = resolve;}); return upload(...args);};
  startUpload(f.service, first.id, [asset.id]);
  assert.throws(() => f.service.run(first.id), /COS 上传/);
  assert.throws(() => f.service.deleteAsset(first.id, asset.id), /COS 上传/);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  release(); await f.service.cloudPromises.get(first.id);
  assert.equal(f.service.cloudActive.size, 0);
  const interrupted = f.service.get(first.id);
  interrupted.cloudTransfer.status = 'uploading';
  interrupted.assets.find(item => item.id === asset.id).cos.status = 'uploading';
  f.service.store.save(interrupted);
  const restarted = new CanvasService(f.options).get(first.id);
  assert.equal(restarted.cloudTransfer.status, 'failed');
  assert.equal(restarted.assets.find(item => item.id === asset.id).cos.status, 'failed');
  assert.equal(restarted.runtime.writer.outputs.find(item => item.id === asset.id).cos.status, 'failed');
});

test('COS transport paginates complete listings and rejects sibling prefix access before network calls', async () => {
  const requests = [];
  const client = {getBucket(args, callback) {
    requests.push(args);
    callback(null, args.Marker ? {Contents: [{Key: 'test/root/b.md', Size: '2'}], IsTruncated: false}
      : {Contents: [{Key: 'test/root/a.md', Size: '1'}], IsTruncated: 'true', NextMarker: 'next'});
  }};
  const storage = createCosStorage({client, prefix: 'test/root', configuration: {bucket: 'b', region: 'r'}});
  assert.equal((await storage.list()).length, 2);
  assert.equal(requests[1].Marker, 'next');
  for (const key of ['test/root-evil/a', 'test/root/../secret', 'test/root/a\\b']) assert.throws(() => storage.remove(key), /路径/);
  assert.equal(requests.length, 2);
});

test('COS directory settings reject absolute paths and traversal', () => {
  for (const prefix of ['/root', '../root', 'root//child', 'C:\\secret', 'root/../other', '']) {
    assert.throws(() => saveSettings({settings: {COS_OUTPUT_PREFIX: prefix}}), /COS 目录/);
  }
});

test('cloud HTTP delete removes only selected objects, leaves local bytes and updates cloud status', async t => {
  const f = fixture(t); const first = await f.run();
  const {createCanvasRouter} = require('../routes/canvas');
  const originalPassword = settingsStore.get('SETTINGS_ACCESS_PASSWORD', ''); settingsStore.set('SETTINGS_ACCESS_PASSWORD', '');
  t.after(() => settingsStore.set('SETTINGS_ACCESS_PASSWORD', originalPassword));
  const app = express(); app.use(express.json()); app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/cos`;
  const listed = await (await fetch(base)).json(); assert.equal(listed.files.length, 1);
  assert.equal(listed.canShare,true);
  const originalList = f.storage.list;
  f.storage.list = async () => [
    {name:'A/old.txt', modified:'2026-01-01T00:00:00Z'},
    {name:'Z/sub/new.txt', modified:'2026-02-01T00:00:00Z'},
    {name:'A/middle.txt', modified:'2026-01-10T00:00:00Z'},
    {name:'B/unknown.txt'}
  ];
  const sorted = await (await fetch(base)).json();
  assert.deepEqual(sorted.files.map(file => file.name), ['Z/sub/new.txt','A/middle.txt','A/old.txt','B/unknown.txt']);
  f.storage.list = originalList;
  const share = base+'/link?share=1&key='+encodeURIComponent(f.calls[0]);
  assert.equal((await (await fetch(share)).json()).url,await f.storage.link(f.calls[0]));
  assert.equal((await fetch(share+'&bucket=wrong&region=wrong')).status,400);
  const remove = keys => fetch(`${base}/files`, {method: 'DELETE', headers: {'content-type': 'application/json'}, body: JSON.stringify({keys})});
  assert.equal((await remove([f.calls[0], 'test/成果-evil/a'])).status, 400);
  assert.equal(f.objects.size, 1);
  assert.equal((await remove([f.calls[0]])).status, 200);
  const asset = f.service.get(first.id).runtime.writer.outputs[0];
  assert.equal(asset.cos.status, 'deleted');
  assert.ok(fs.existsSync(f.service.resolvePath(first.id, asset.relativePath)));
  settingsStore.set('SETTINGS_ACCESS_PASSWORD', 'protected');
  assert.equal((await fetch(share)).status,401);
  assert.equal((await fetch(base)).status, 401);
});

test('COS links sign only the requested object with configurable expiry',async () => {
  let expected=7*24*60*60;
  const client = {getObjectUrl(params,done) {
    assert.equal(params.Key,'root/直播_字幕_v1.srt');
    assert.equal(params.Sign,true);
    assert.equal(params.Expires,expected);
    done(null,{Url:'https://example.invalid/signed'});
  }};
  const storage=createCosStorage({client,prefix:'root',configuration:{bucket:'b',region:'r'}});
  assert.equal(await storage.link('root/直播_字幕_v1.srt'),'https://example.invalid/signed');
  settingsStore.set('COS_SHARE_EXPIRES_SEC','3600'); expected=3600;
  assert.equal(await storage.link('root/直播_字幕_v1.srt'),'https://example.invalid/signed');
  settingsStore.set('COS_SHARE_EXPIRES_SEC','99999999'); expected=30*24*60*60;
  assert.equal(await storage.link('root/直播_字幕_v1.srt'),'https://example.invalid/signed');
  settingsStore.set('COS_SHARE_EXPIRES_SEC','');
  assert.throws(()=>storage.link('root/../private'),/路径/);
});
