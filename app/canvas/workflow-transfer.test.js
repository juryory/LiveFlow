const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const {CanvasService} = require('./service');
const {createCanvasRouter} = require('../routes/canvas');

test('workflow transfer strips file references and runtime, retains processing graph and marks missing attachments', async () => {
  const {portableWorkflow} = await import('../../shared/workflow-transfer.mjs');
  const source = {name: '测试流程', runtime: {secret: 'private'}, assets: [{relativePath: 'private.txt'}], graph: {
    nodes: [{id: 'input', kind: 'media', data: {assetId: 'file'}},
      {id: 'model', kind: 'script', position: {x: 200, y: 0}, data: {scriptKey: 'llm', parameters: {prompt: '测试提示词'}, attachmentAssetIds: ['file']}}],
    edges: [{id: 'edge', source: 'input', target: 'model'}]}};
  const portable = portableWorkflow(source);
  assert.equal(portable.graph.nodes.length, 1);
  assert.equal(portable.graph.nodes[0].data.attachmentMissing, true);
  assert.equal(portable.graph.nodes[0].data.attachmentAssetIds, undefined);
  assert.equal(portable.graph.nodes[0].data.parameters.prompt, '测试提示词');
  assert.deepEqual(portable.graph.edges, []);
  assert.equal(portable.assets, undefined);
  assert.equal(portable.runtime, undefined);
  assert.deepEqual(source.graph.nodes[1].data.attachmentAssetIds, ['file']);
});

test('workflow HTTP import creates independent projects and rejects invalid graphs without writing', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-transfer-'));
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'upload')});
  const app = express(); app.use(express.json()); app.use(createCanvasRouter({service}));
  const server = await new Promise(resolve => {const server = app.listen(0, '127.0.0.1', () => resolve(server));});
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const post = payload => fetch(`http://127.0.0.1:${server.address().port}/projects/import`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
  const payload = {format: 'liveflow-workflow', version: 1, name: '导入测试', id: 'untrusted', assets: [{relativePath: '../../private'}],
    graph: {nodes: [{id: 'model', kind: 'script', position: {x: 1, y: 2}, data: {scriptKey: 'llm', parameters: {prompt: '测试'}}}], edges: []}};
  const first = await post(payload); assert.equal(first.status, 201);
  const one = await first.json();
  const second = await post(payload); assert.equal(second.status, 201);
  const two = await second.json();
  assert.notEqual(one.id, two.id); assert.notEqual(one.id, 'untrusted');
  assert.deepEqual(one.assets, []); assert.deepEqual(one.runtime, {});
  assert.equal(one.graph.nodes[0].data.parameters.prompt, '测试');
  for (const invalid of [{...payload, version: 2}, {...payload, graph: {}},
    {...payload, graph: {nodes: [{...payload.graph.nodes[0], data: {scriptKey: 'unregistered'}}], edges: []}}]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal(service.store.list().length, 2);
});
