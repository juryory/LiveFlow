const test = require('node:test');
const assert = require('node:assert/strict');

let buildResultGraph;
test.before(async () => {
  ({buildResultGraph} = await import('../../web/src/canvas/result-graph-model.mjs'));
});

const raw = id => ({id, name: `${id}.mp4`, type: 'video', format: 'mp4', relativePath: `assets/${id}.mp4`});
function fixture(rootIds = ['A']) {
  return {assets: rootIds.map(raw), graph: {nodes: rootIds.map(id => ({id: `media-${id}`, kind: 'media', data: {assetId: id}})), edges: []}, runtime: {}};
}
function result(project, id, producer, parents, roots = ['A'], overrides = {}) {
  if (!project.graph.nodes.some(node => node.id === producer)) project.graph.nodes.push({id: producer, kind: 'script', data: {scriptKey: 'llm', label: `Operation ${producer}`}});
  const asset = {id, name: 'output.md', type: 'document', format: 'md', producerNodeId: producer, runId: `run-${id}`,
    createdAt: new Date(Date.UTC(2026, 10, 9, 0, project.assets.length)).toISOString(), lineageVersion: 1,
    inputAssetIds: parents, sourceAssetIds: roots, sourceLineage: 'recorded', ...overrides};
  project.assets.push(asset);
  return asset;
}
function current(project, producer, assetId) {
  project.runtime[producer] = {status: 'completed', outputs: [{id: assetId}]};
}
const nodeIds = model => model.nodes.map(node => node.id).sort();
const edge = (model, source, target) => model.edges.find(edge => edge.source === source && edge.target === target);

test('current graph reuses earlier-run inputs and keeps obsolete outputs in the result history', () => {
  const p = fixture();
  result(p, 'a1', 'a', ['A']);
  result(p, 'b1', 'b', ['a1']);
  result(p, 'b2', 'b', ['a1']);
  current(p, 'a', 'a1'); current(p, 'b', 'b2');
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A', 'a1', 'b2']);
  assert.equal(edge(model, 'a1', 'b2').data.kind, 'input');
  assert.equal(edge(model, 'a1', 'b2').data.inferred, false);
  assert.deepEqual(model.historyFor('b2').versions.map(entry => entry.id), ['b2', 'b1']);
  assert.equal(model.nodes.find(node => node.id === 'b2').data.historyCount, 1);
  assert.equal(model.historyFor('A').versions.length, 0, 'a source file does not acquire fake edit versions');
  assert.deepEqual(model.historyFor('A').historyItems.map(entry => entry.id), ['b1']);
});

test('a current downstream keeps its actual historical input bridge and remains current inside that version tree', () => {
  const p = fixture();
  result(p, 'a1', 'a', ['A']);
  result(p, 'a2', 'a', ['A']);
  result(p, 'b2', 'b', ['a1']);
  current(p, 'a', 'a2'); current(p, 'b', 'b2');
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A', 'a1', 'a2', 'b2']);
  assert.equal(model.nodes.find(node => node.id === 'a1').data.isBridge, true);
  assert.ok(edge(model, 'a1', 'b2'));
  assert.equal(edge(model, 'a2', 'b2'), undefined, 'latest output cannot replace the recorded historical input');
  const bundle = model.historyFor('a2');
  assert.ok(bundle.rootEntries.some(entry => entry.id === 'a1'));
  assert.equal(bundle.children.get('a1').find(entry => entry.id === 'b2').isCurrent, true);
  assert.ok(bundle.derivedEntries.some(entry => entry.id === 'b2'));
  assert.equal(bundle.descendants.length, 0, 'current downstream must not be counted as a historical file');
  assert.deepEqual(bundle.historyItems.map(entry => entry.id), ['a1']);
  assert.equal(bundle.versionCount, 1);
});

test('rewiring one operator to another original does not merge its unrelated historical versions', () => {
  const p = fixture(['A', 'B']);
  result(p, 'from-a', 'same-operator', ['A'], ['A']);
  result(p, 'from-b', 'same-operator', ['B'], ['B']);
  current(p, 'same-operator', 'from-b');
  const a = buildResultGraph(p, {}, 'A'), b = buildResultGraph(p, {}, 'B');
  assert.deepEqual(nodeIds(a), ['A']);
  assert.deepEqual(a.historyFor('from-a').versions.map(entry => entry.id), ['from-a']);
  assert.deepEqual(a.history.map(entry => entry.id), ['from-a']);
  assert.deepEqual(nodeIds(b), ['B', 'from-b']);
  assert.equal(b.historyFor('from-b').versionCount, 0);
});

test('explicit inline roots expose other independent generations without pretending they share an original file', () => {
  const p = fixture([]);
  result(p, 'inline-1', 'generator', [], ['inline-1'], {origin: 'inline'});
  result(p, 'inline-2', 'generator', [], ['inline-2'], {origin: 'inline'});
  result(p, 'html-1', 'html', ['inline-1'], ['inline-1']);
  current(p, 'generator', 'inline-2'); current(p, 'html', 'html-1');
  const model = buildResultGraph(p, {}, 'inline-2');
  assert.deepEqual(nodeIds(model), ['inline-2']);
  const bundle = model.historyFor('inline-2');
  assert.equal(bundle.historyKind, 'independent');
  assert.deepEqual(bundle.versions.map(entry => entry.id), ['inline-2']);
  assert.deepEqual(bundle.independentVersions.map(entry => entry.id), ['inline-1']);
  assert.ok(bundle.rootEntries.some(entry => entry.id === 'inline-1'));
  assert.equal(bundle.children.get('inline-1').find(entry => entry.id === 'html-1').isCurrent, true);
  assert.deepEqual(bundle.historyItems.map(entry => entry.id), ['inline-1']);
});

test('producer snapshots group removed operators while identical filenames from another operator remain distinct', () => {
  const p = fixture();
  result(p, 'old-1', 'removed', ['A'], ['A'], {producerNode: {id: 'removed', label: 'Original operation', scriptKey: 'llm'}});
  result(p, 'old-2', 'removed', ['A'], ['A'], {producerNode: {id: 'removed', label: 'Original operation', scriptKey: 'llm'}});
  result(p, 'other', 'other-operation', ['A']);
  p.graph.nodes = p.graph.nodes.filter(node => node.id !== 'removed');
  const model = buildResultGraph(p, {}, 'A');
  const bundle = model.historyFor('old-2');
  assert.deepEqual(bundle.versions.map(entry => entry.id), ['old-2', 'old-1']);
  assert.ok(bundle.versions.every(entry => entry.nodeLabel === 'Original operation' && entry.sourceNode.removed));
  assert.deepEqual(nodeIds(model), ['A']);
});

test('legacy partial-run membership is dashed and cannot invent an edge from the latest upstream output', () => {
  const p = fixture();
  p.graph.nodes.push({id: 'a', kind: 'script', data: {}}, {id: 'b', kind: 'script', data: {}});
  p.graph.edges = [{source: 'media-A', target: 'a'}, {source: 'a', target: 'b'}];
  p.assets.push({id: 'a1', producerNodeId: 'a', runId: 'old', name: 'output.md'}, {id: 'b1', producerNodeId: 'b', runId: 'old', name: 'output.md'}, {id: 'b2', producerNodeId: 'b', runId: 'new', name: 'output.md'});
  current(p, 'a', 'a1'); current(p, 'b', 'b2');
  const model = buildResultGraph(p, {}, 'A');
  assert.equal(edge(model, 'a1', 'b2'), undefined);
  const membership = edge(model, 'A', 'b2');
  assert.equal(membership.data.membership, true);
  assert.equal(membership.data.inferred, true);
  assert.ok(membership.label.includes('推断'));
  assert.equal(edge(model, 'A', 'a1').data.inferred, true);
});

test('a deleted intermediate retains confirmed source membership and surviving current/history descendants', () => {
  const p = fixture();
  result(p, 'c', 'c', ['deleted-input']);
  result(p, 'd', 'd', ['c']);
  current(p, 'c', 'c');
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A', 'c']);
  const membership = edge(model, 'A', 'c');
  assert.equal(membership.data.membership, true);
  assert.equal(membership.data.detached, true);
  assert.equal(membership.data.inferred, false);
  assert.equal(model.nodes.some(node => node.id === 'deleted-input'), false);
  const bundle = model.historyFor('A');
  assert.ok(bundle.children.get('A').some(entry => entry.id === 'c'));
  assert.ok(bundle.children.get('c').some(entry => entry.id === 'd'));
  assert.deepEqual(bundle.historyItems.map(entry => entry.id), ['d']);
});

test('multi-input DAGs show a shared result once, keep both real input edges and label the other source', () => {
  const p = fixture(['A', 'B']);
  result(p, 'a', 'op-a', ['A'], ['A']);
  result(p, 'b', 'op-b', ['B'], ['B']);
  result(p, 'joined', 'join', ['a', 'b', 'a'], ['A', 'B']);
  current(p, 'op-a', 'a'); current(p, 'op-b', 'b'); current(p, 'join', 'joined');
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A', 'B', 'a', 'b', 'joined']);
  assert.ok(edge(model, 'a', 'joined')); assert.ok(edge(model, 'b', 'joined'));
  assert.equal(model.nodes.find(node => node.id === 'B').data.isRoot, true);
  assert.equal(model.nodes.find(node => node.id === 'B').data.isOtherSource, true);
  assert.equal(model.nodes.filter(node => node.id === 'joined').length, 1);
  assert.equal(new Set(model.nodes.map(node => `${node.position.x},${node.position.y}`)).size, model.nodes.length);
});

test('damaged cyclic input records cannot create graph cycles, duplicate nodes or unbounded history traversal', () => {
  const p = fixture();
  result(p, 'x', 'x', ['y']); result(p, 'y', 'y', ['x']); current(p, 'x', 'x');
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A', 'x', 'y']);
  assert.ok(model.cycleEdgesSkipped > 0);
  const indegree = new Map(model.nodes.map(node => [node.id, 0]));
  for (const item of model.edges) indegree.set(item.target, indegree.get(item.target) + 1);
  const pending = model.nodes.filter(node => !indegree.get(node.id)).map(node => node.id);
  let visited = 0;
  while (pending.length) {
    const id = pending.shift(); visited++;
    for (const item of model.edges.filter(item => item.source === id)) {
      indegree.set(item.target, indegree.get(item.target) - 1);
      if (!indegree.get(item.target)) pending.push(item.target);
    }
  }
  assert.equal(visited, model.nodes.length);
  assert.ok(model.historyFor('x').treeEntries.length <= p.assets.length);
});

test('ambiguous legacy files stay outside source graphs and read-only building never rewrites project data', () => {
  const p = fixture(['A', 'B']);
  p.graph.nodes.push({id: 'old', kind: 'script', data: {}});
  p.graph.edges.push({source: 'media-A', target: 'old'});
  p.assets.push({id: 'unknown', producerNodeId: 'old', runId: 'old', name: 'output.md'});
  const before = JSON.stringify(p);
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A']);
  assert.equal(model.unresolved[0].id, 'unknown');
  assert.equal(model.historyFor('A').historyItems.length, 0);
  model.historyFor('unknown');
  assert.equal(JSON.stringify(p), before);
  assert.equal(buildResultGraph(p, {}, 'missing-root').nodes.length, 0);
});

test('editing one asset does not fabricate an independently recoverable version and flags the recorded input snapshot', () => {
  const p = fixture();
  result(p, 'a1', 'a', ['A'], ['A'], {relativePath: 'assets/edited-a1.md'});
  result(p, 'b1', 'b', ['a1'], ['A'], {inputSnapshots: [{id: 'a1', relativePath: 'runs/original-a1.md'}]});
  current(p, 'a', 'a1'); current(p, 'b', 'b1');
  const before = JSON.stringify(p);
  const model = buildResultGraph(p, {}, 'A');
  assert.deepEqual(nodeIds(model), ['A', 'a1', 'b1']);
  assert.equal(model.historyFor('a1').versionCount, 0);
  assert.equal(edge(model, 'a1', 'b1').data.inputVersionChanged, true);
  assert.equal(edge(model, 'a1', 'b1').data.inputSnapshot.relativePath, 'runs/original-a1.md');
  assert.equal(JSON.stringify(p), before);
});
