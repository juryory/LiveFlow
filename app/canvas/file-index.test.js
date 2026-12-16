const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const {CanvasService} = require('./service');
const {createCanvasRouter} = require('../routes/canvas');

test('file index includes references across workflows without exposing project data', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-file-index-'));
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'upload')});
  const app = express(); app.use(express.json()); app.use(createCanvasRouter({service}));
  const server = await new Promise(resolve => {const server = app.listen(0, '127.0.0.1', () => resolve(server));});
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const ids = ['first', 'second'].map(name => service.createProject({name}).id);
  const files = ids.map(id => service.addLink(id, {name: 'reference', url: 'https://example.com/private'}));
  const url = `http://127.0.0.1:${server.address().port}/projects`;
  const {projects} = await (await fetch(url + '?include=files')).json();
  assert.equal(projects.length, 2);
  ids.forEach((id, i) => {
    const owner = projects.find(item => item.id === id);
    assert.deepEqual(owner.assets.map(item => item.id), [files[i].id]);
    assert.deepEqual(owner.folders[0].assetIds, [files[i].id]);
    assert.match(owner.folders[0].name, /^\d{8}_\d{4}_reference$/);
    assert.equal(owner.graph, undefined);
    assert.equal(owner.assets[0].url, undefined);
  });
  const summary = await (await fetch(url)).json();
  assert.ok(summary.projects.every(item => !item.assets));
});
