const test = require('node:test');
const assert = require('node:assert/strict');
let buildSourceFolders;
test.before(async () => ({buildSourceFolders} = await import('../../web/src/canvas/folder-model.mjs')));

const raw = (id, name = `${id}.mp4`) => ({id, name, type: 'video', format: 'mp4', origin: 'import', createdAt: '2026-11-09T01:00:00Z'});
const output = (id, rootIds, extra = {}) => ({id, name: `${id}.md`, type: 'document', format: 'md', lineageVersion: 1,
  origin: 'generated', inputAssetIds: rootIds, sourceAssetIds: rootIds, sourceLineage: 'recorded', runId: `run-${id}`,
  producerNodeId: `producer-${id}`, producerNode: {id: `producer-${id}`, scriptKey: 'llm', label: '文章生成'},
  createdAt: '2026-11-09T02:00:00Z', ...extra});
const node = id => ({id, kind: 'script', data: {scriptKey: 'llm'}});
const ids = assets => assets.map(asset => asset.id).sort();

test('source folders isolate original media, current results and every historical version', () => {
  const a1 = output('a1', ['A']);
  const a2 = output('a2', ['A'], {producerNodeId: 'producer-a1', producerNode: a1.producerNode});
  const b1 = output('b1', ['B']);
  const project = {assets: [raw('A', 'A.mp4'), raw('B', 'B.mp4'), a1, a2, b1],
    graph: {nodes: [node('producer-a1'), node('producer-b1')], edges: []},
    runtime: {'producer-a1': {status: 'completed', outputs: [a2]}, 'producer-b1': {status: 'stale', outputs: [b1]}}};
  const before = JSON.stringify(project);
  const index = buildSourceFolders(project);
  const a = index.folders.find(folder => folder.id === 'source:A');
  const b = index.folders.find(folder => folder.id === 'source:B');
  assert.deepEqual(ids(a.assets), ['A', 'a1', 'a2']);
  assert.deepEqual(ids(a.current), ['a2']);
  assert.deepEqual(ids(a.history), ['a1']);
  assert.deepEqual(ids(a.inputs), ['A']);
  assert.deepEqual(ids(b.assets), ['B', 'b1']);
  assert.deepEqual(ids(b.previous), ['b1']);
  assert.equal(index.history.length, 2);
  assert.equal(JSON.stringify(project), before, 'indexing cannot rename or mutate source data');
});

test('prompt-only generations share their own producer folder with downstream results', () => {
  const inline = id => output(id, [], {origin: 'inline', inputAssetIds: [], sourceAssetIds: [id], producerNodeId: 'prompt', producerNode: {id: 'prompt', label: '观点总结', scriptKey: 'llm'}});
  const first = inline('p1'), next = inline('p2');
  const downstream = output('html', ['p1'], {inputAssetIds: ['p1'], type: 'webpage', format: 'html'});
  const index = buildSourceFolders({assets: [raw('A'), first, next, downstream], graph: {nodes: [node('prompt'), node('producer-html')], edges: []},
    runtime: {prompt: {status: 'completed', outputs: [next]}, 'producer-html': {status: 'completed', outputs: [downstream]}}});
  const folder = index.folders.find(folder => folder.id === 'inline:prompt');
  assert.equal(folder.name, '独立生成 · 观点总结');
  assert.deepEqual(ids(folder.assets), ['html', 'p1', 'p2']);
  assert.deepEqual(ids(folder.current), ['html', 'p2']);
  assert.deepEqual(ids(folder.history), ['p1']);
  assert.equal(folder.inputs.length, 0);
  assert.deepEqual(ids(index.folders.find(folder => folder.id === 'source:A').assets), ['A']);
});

test('missing recorded sources and ambiguous legacy outputs stay in an unresolved folder', () => {
  const missing = output('missing', ['deleted']);
  const partial = output('partial', ['A', 'deleted']);
  const legacy = {id: 'old', name: 'output.md', producerNodeId: 'producer-old', runId: 'old'};
  const project = {assets: [raw('A'), raw('B'), missing, partial, legacy], graph: {nodes: [node('producer-old')], edges: []}, runtime: {}};
  const index = buildSourceFolders(project);
  assert.deepEqual(ids(index.folders.find(folder => folder.kind === 'unresolved').assets), ['missing', 'old', 'partial']);
  assert.deepEqual(ids(index.folders.find(folder => folder.id === 'source:A').assets), ['A']);
  assert.deepEqual(ids(index.folders.find(folder => folder.id === 'source:B').assets), ['B']);
});

test('text inputs wired exclusively as system prompts have an explicit prompt folder label', () => {
  const prompt = output('prompt-file', [], {origin: 'inline', inputAssetIds: [], sourceAssetIds: ['prompt-file'],
    producerNodeId: 'prompt', producerNode: {id: 'prompt', label: '文字输入', scriptKey: 'text_input'}});
  const graph = {nodes: [{id: 'prompt', kind: 'script', data: {scriptKey: 'text_input'}}, node('writer')],
    edges: [{source: 'prompt', target: 'writer', targetHandle: 'prompt'}]};
  const project = {assets: [prompt], graph, runtime: {prompt: {status: 'completed', outputs: [prompt]}}};
  assert.equal(buildSourceFolders(project).folders.find(folder => folder.id === 'inline:prompt').name, '提示词 · 文字输入');
  graph.edges.push({source: 'prompt', target: 'writer', targetHandle: 'input'});
  assert.equal(buildSourceFolders(project).folders.find(folder => folder.id === 'inline:prompt').name, '独立生成 · 文字输入');
});

test('a result with recorded multiple sources is visible in each corresponding folder without duplication inside one folder', () => {
  const shared = output('shared', ['A', 'B', 'A']);
  const index = buildSourceFolders({assets: [raw('A'), raw('B'), shared], graph: {nodes: [], edges: []}, runtime: {}});
  assert.deepEqual(ids(index.folders.find(folder => folder.id === 'source:A').assets), ['A', 'shared']);
  assert.deepEqual(ids(index.folders.find(folder => folder.id === 'source:B').assets), ['B', 'shared']);
  assert.equal(index.generated.length, 1, 'project statistics count one stored result');
  assert.equal(index.folders.length, 2);
});

test('legacy single-source inference stays visible and is explicitly marked', () => {
  const project = {assets: [raw('A'), {id: 'old', name: 'output.mp3', producerNodeId: 'transcode', runId: 'old'}],
    graph: {nodes: [{id: 'media', kind: 'media', data: {assetId: 'A'}}, node('transcode')], edges: [{source: 'media', target: 'transcode'}]}, runtime: {}};
  const index = buildSourceFolders(project);
  assert.deepEqual(ids(index.folders[0].assets), ['A', 'old']);
  assert.equal(index.folders[0].inferredCount, 1);
  assert.equal(index.folders[0].history.length, 1);
});

test('removed producers retain recorded process names and collection outputs in the same source folder', () => {
  const collection = output('collection', ['A'], {name: 'A_拆分字幕_v1', collection: true, producerNode: {id: 'removed', label: '拆分字幕', scriptKey: 'split_srt'}, producerNodeId: 'removed'});
  const index = buildSourceFolders({assets: [raw('A'), collection], graph: {nodes: [], edges: []}, runtime: {}});
  assert.deepEqual(ids(index.folders[0].assets), ['A', 'collection']);
  assert.deepEqual(index.source(collection), {label: '拆分字幕', removed: true});
  assert.equal(index.folders[0].history[0].collection, true);
});
