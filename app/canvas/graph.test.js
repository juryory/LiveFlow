const test = require('node:test');
const assert = require('node:assert/strict');
const {normalizeGraph, executionPlan, descendants} = require('./graph');

const media = (id, assetId) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = (id, scriptKey) => ({id, kind: 'script', position: {x: 200, y: 0}, data: {scriptKey}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
const srt = {id: 'srt-file', type: 'document', format: 'srt', collection: false};

test('whole workflow starts with media processing and prepares prompt-only roots at their consumer', () => {
  const prompt = script('prompt', 'text_input');prompt.data.parameters = {text: 'Generate transcript and title'};
  const source = {id: 'video', type: 'video', format: 'mp4', collection: false};
  const graph = normalizeGraph({nodes: [prompt, script('transcode', 'transcode'), script('asr', 'asr'),
    script('denoise', 'denoise'), script('writer', 'llm'), media('source', source.id)],
    edges: [{...edge('prompt', 'writer'), targetHandle: 'prompt'}, edge('asr', 'writer'),
      edge('source', 'transcode'), edge('transcode', 'asr'), edge('transcode', 'denoise')]}, [source]);
  assert.deepEqual(executionPlan(graph), ['source', 'transcode', 'asr', 'denoise', 'prompt', 'writer']);
  assert.deepEqual(executionPlan(graph, 'writer'), ['source', 'transcode', 'asr', 'prompt', 'writer']);
  assert.deepEqual(executionPlan(graph, undefined, 'asr'), ['asr', 'prompt', 'writer']);
  assert.equal(new Set(executionPlan(graph)).size, graph.nodes.length);
});

test('typed graph normalizes persisted fields and plans upstream closure only', () => {
  const graph = normalizeGraph({nodes: [media('source', srt.id), script('split', 'split_srt'), script('text', 'full_transcript'), script('short', 'short_subtitle')],
    edges: [edge('source', 'split'), edge('split', 'text'), edge('source', 'short')]}, [srt]);
  assert.deepEqual(executionPlan(graph, 'text'), ['source', 'split', 'text']);
  assert.deepEqual([...descendants(graph, ['split'])], ['split', 'text']);
  assert.equal(graph.nodes[0].data.label, '');
});

test('incompatible media types, formats, collections and webpage links are rejected', () => {
  for (const asset of [
    {...srt, type: 'image'},
    {...srt, format: 'txt'},
    {...srt, collection: true},
    {...srt, url: 'https://example.com/subtitle.srt'}
  ]) {
    assert.throws(() => normalizeGraph({nodes: [media('source', asset.id), script('target', 'short_subtitle')], edges: [edge('source', 'target')]}, [asset]), /不接受/);
  }
});

test('cycles and multiple providers to a single input are rejected', () => {
  assert.throws(() => normalizeGraph({nodes: [script('a', 'short_subtitle'), script('b', 'short_subtitle')], edges: [edge('a', 'b'), edge('b', 'a')]}, []), /循环/);
  assert.throws(() => normalizeGraph({nodes: [media('a', srt.id), media('b', srt.id), script('target', 'short_subtitle')], edges: [edge('a', 'target'), edge('b', 'target')]}, [srt]), /只能连接一个/);
});

test('unknown scripts, missing assets, duplicate IDs and invalid ports cannot be saved', () => {
  assert.throws(() => normalizeGraph({nodes: [script('a', 'cleanup')], edges: []}, []), /注册列表/);
  assert.throws(() => normalizeGraph({nodes: [media('source', 'missing')], edges: []}, []), /素材不存在/);
  assert.throws(() => normalizeGraph({nodes: [script('a', 'short_subtitle'), script('a', 'short_subtitle')], edges: []}, []), /重复/);
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => normalizeGraph({nodes: [script(id, 'short_subtitle')], edges: []}, []), /标识无效/);
  }
  assert.throws(() => normalizeGraph({nodes: [media('source', srt.id), script('target', 'short_subtitle')], edges: [{...edge('source', 'target'), targetHandle: 'unknown'}]}, [srt]), /端口无效/);
});

test('incomplete drafts can be saved but cannot execute without required inputs', () => {
  const graph = normalizeGraph({nodes: [script('a', 'short_subtitle')], edges: []}, []);
  assert.throws(() => executionPlan(graph), /缺少输入素材/);
  assert.throws(() => executionPlan(graph, 'missing'), /请选择/);
  assert.throws(() => executionPlan({nodes: [], edges: []}), /请先添加/);
});
