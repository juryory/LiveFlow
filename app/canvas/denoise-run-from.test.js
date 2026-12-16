const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');

test('denoise can start from a completed transcode without rerunning the video or its other branch', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-denoise-start-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-denoise-start-/);
    fs.rmSync(root, {recursive: true, force: true});
  });
  const calls = [];
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'), execute: async args => {
    calls.push({key: args.key, input: args.input.path, parameters: args.parameters});
    const output = path.join(args.workDir, 'output.mp3');
    fs.writeFileSync(output, 'isolated typed audio fixture');
    return {path: output, name: 'output.mp3', type: 'audio', format: 'mp3', collection: false};
  }});
  const project = service.store.create('独立降噪验收');
  const videoPath = path.join(service.projectDir(project.id), 'assets', 'source.mp4');
  fs.mkdirSync(path.dirname(videoPath), {recursive: true});
  fs.writeFileSync(videoPath, 'fixture video');
  const source = service.addFile(project.id, {path: videoPath, originalname: '直播回放.mp4', size: 13});
  const script = (id, scriptKey) => ({id, kind: 'script', position: {x: 200, y: 0}, data: {scriptKey}});
  const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
  const graph = {nodes: [{id: 'media', kind: 'media', position: {x: 0, y: 0}, data: {assetId: source.id}},
    script('transcode', 'transcode'), script('denoise', 'denoise'), script('other', 'denoise')],
    edges: [edge('media', 'transcode'), edge('transcode', 'denoise'), edge('transcode', 'other')]};
  service.update(project.id, {graph, revision: service.get(project.id).revision});
  service.run(project.id, 'transcode');
  await service.active.get(project.id).promise;
  const upstream = structuredClone(service.get(project.id).runtime.transcode);
  const edited = structuredClone(service.get(project.id).graph);
  edited.nodes.find(node => node.id === 'denoise').data.parameters = {denoiseEngine: 'deepfilter'};
  service.update(project.id, {graph: edited, revision: service.get(project.id).revision});
  const started = service.run(project.id, undefined, 'denoise');
  assert.equal(started.run.startNodeId, 'denoise');
  await service.active.get(project.id).promise;
  const result = service.get(project.id);
  assert.equal(result.run.status, 'completed');
  assert.deepEqual(calls.map(call => call.key), ['transcode', 'denoise']);
  assert.equal(calls[1].input, service.resolvePath(project.id, upstream.outputs[0].relativePath));
  assert.deepEqual(calls[1].parameters, {denoiseEngine: 'deepfilter'});
  assert.deepEqual(result.runtime.transcode, upstream);
  assert.equal(result.runtime.other, undefined);
  assert.equal(result.runtime.denoise.status, 'completed');
});
