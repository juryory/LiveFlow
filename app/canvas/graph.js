const catalog = require('../../shared/canvas-catalog.json');
const {normalizeParameters} = require('./parameters');

const definitions = new Map(catalog.scripts.map(script => [script.key, script]));
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)
  && !['__proto__', 'constructor', 'prototype'].includes(value);
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
function accepts(port, output) {
  if (!port || !output) return false;
  const outputTypes = output.type ? [output.type] : output.types || [];
  const outputFormats = output.format ? [output.format] : output.formats || [];
  return (port.types || (port.type ? [port.type] : [])).some(type => outputTypes.includes(type))
    && (!port.formats?.length || outputFormats.some(format => port.formats.includes(format)))
    && (port.collectionFormats ? port.collectionFormats.includes(output.format) : Boolean(port.collection)) === Boolean(output.collection)
    && !output.url;
}

const inputHandle = edge => edge.targetHandle || 'input';
const outputHandle = edge => edge.sourceHandle || 'output';
const textAttachmentFormats = ['md', 'markdown', 'txt', 'srt', 'json', 'csv', 'docx', 'xlsx', 'html', 'htm'];
function acceptsAttachment(scriptKey, asset) {
  if (!asset || asset.collection || asset.url || !asset.relativePath) return false;
  if (scriptKey === 'vlm') return ['image', 'audio', 'video', 'document', 'webpage'].includes(asset.type);
  return ['llm', 'batch_llm', 'iterate_llm', 'refine_llm', 'html_layout'].includes(scriptKey)
    && (asset.type === 'document' || asset.type === 'webpage' && ['html', 'htm'].includes(asset.format))
    && textAttachmentFormats.includes(asset.format);
}
function nodePorts(node, direction) {
  if (node.kind === 'media') return direction === 'outputs' ? [{id: 'output'}] : [];
  return (definitions.get(node.data?.scriptKey)?.[direction] || []).map(port => ({...port, id: port.id || (direction === 'inputs' ? 'input' : 'output')}));
}
function outputDefinition(node, handle = 'output', assets = []) {
  if (node.kind === 'media') return handle === 'output' ? assets.find(asset => asset.id === node.data.assetId) : null;
  const port = nodePorts(node, 'outputs').find(port => port.id === handle);
  if (!port) return null;
  return port.formatParameter ? {...port, format: node.data?.parameters?.[port.formatParameter] || port.format} : port;
}

function normalizeGraph(raw, assets) {
  if (!raw || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) fail('画布数据格式不正确');
  if (raw.nodes.length > 200 || raw.edges.length > 500) fail('单张画布最多支持 200 个节点和 500 条连线');
  const ids = new Set();
  const nodes = raw.nodes.map(node => {
    if (!validId(node.id) || ids.has(node.id)) fail('节点标识无效或重复');
    ids.add(node.id);
    if (!['media', 'script'].includes(node.kind)) fail('未知节点类型');
    if (!Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) fail('节点位置无效');
    const data = {label: String(node.data?.label || '').slice(0, 150)};
    if (node.kind === 'media') {
      if (!assets.some(asset => asset.id === node.data?.assetId)) fail('媒体节点引用的素材不存在');
      data.assetId = node.data.assetId;
    } else {
      if (!definitions.has(node.data?.scriptKey)) fail('脚本节点不在注册列表中');
      data.scriptKey = node.data.scriptKey;
      if (!require('./capabilities').supportsScript(data.scriptKey)) fail('服务器版不支持桌面拆条节点，请使用基础节点版的智能打点流程');
      data.parameters = normalizeParameters(data.scriptKey, node.data.parameters ?? {});
      if (node.data.outputCos !== undefined) {
        const choices = node.data.outputCos;
        const ports = nodePorts({kind: 'script', data}, 'outputs').map(port => port.id);
        if (!choices || typeof choices !== 'object' || Array.isArray(choices)
          || Object.entries(choices).some(([port, value]) => !ports.includes(port) || typeof value !== 'boolean')) fail('节点 COS 上传选项无效');
        data.outputCos = {...choices};
      }
      if (node.data.outputDirectories !== undefined) {
        const locations = node.data.outputDirectories;
        const ports = definitions.get(data.scriptKey).outputs.map(port => port.id || 'output');
        if (!locations || typeof locations !== 'object' || Array.isArray(locations)
          || Object.entries(locations).some(([port, value]) => !ports.includes(port) || !['root', 'process'].includes(value))) fail('节点文件存放位置无效');
        data.outputDirectories = {...locations};
      }
      if (node.data.attachmentAssetIds !== undefined) {
        const attached = node.data.attachmentAssetIds;
        if (!['llm', 'batch_llm', 'iterate_llm', 'refine_llm', 'vlm', 'html_layout'].includes(data.scriptKey) || !Array.isArray(attached) || attached.length > 10
          || attached.some(id => !validId(id)) || new Set(attached).size !== attached.length) fail('节点附件列表无效，最多选择 10 份文档');
        for (const id of attached) {
          const asset = assets.find(item => item.id === id);
          if (!acceptsAttachment(data.scriptKey, asset)) fail('附件必须是当前项目中可读取的本地文件，且类型受节点支持');
        }
        data.attachmentAssetIds = [...attached];
      }
      if (node.data.attachmentMissing !== undefined && typeof node.data.attachmentMissing !== 'boolean') fail('附件缺失状态无效');
      if (node.data.attachmentMissing) data.attachmentMissing = true;
    }
    return {id: node.id, kind: node.kind, position: {x: node.position.x, y: node.position.y}, data};
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edgeIds = new Set();
  const incoming = new Set();
  const connections = new Set();
  const edges = raw.edges.map(edge => {
    if (!validId(edge.id) || edgeIds.has(edge.id)) fail('连线标识无效或重复');
    edgeIds.add(edge.id);
    const source = byId.get(edge.source), target = byId.get(edge.target);
    if (!source || !target || source === target || target.kind !== 'script') fail('连线起点或终点无效');
    const sourceHandle = outputHandle(edge), targetHandle = inputHandle(edge);
    const input = nodePorts(target, 'inputs').find(port => port.id === targetHandle);
    const output = outputDefinition(source, sourceHandle, assets);
    if (!input || !output) fail('连线端口无效');
    const slot = JSON.stringify([target.id, targetHandle]);
    if (!input.multiple && incoming.has(slot)) fail('每个输入端口只能连接一个来源');
    incoming.add(slot);
    const connection = JSON.stringify([source.id, sourceHandle, target.id, targetHandle]);
    if (connections.has(connection)) fail('不能重复连接同一输入来源');
    connections.add(connection);
    if (!accepts(input, output)) fail(`「${definitions.get(target.data.scriptKey).label}」不接受此素材的类型、格式或集合`);
    return {id: edge.id, source: source.id, target: target.id, sourceHandle, targetHandle};
  });
  const graph = {nodes, edges};
  topologicalOrder(graph);
  return graph;
}

function topologicalOrder(graph) {
  const incoming = new Map(graph.nodes.map(node => [node.id, 0]));
  const next = new Map(graph.nodes.map(node => [node.id, []]));
  for (const edge of graph.edges) {
    incoming.set(edge.target, incoming.get(edge.target) + 1);
    next.get(edge.source).push(edge.target);
  }
  const queue = graph.nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const target of next.get(id)) {
      incoming.set(target, incoming.get(target) - 1);
      if (incoming.get(target) === 0) queue.push(target);
    }
  }
  if (order.length !== graph.nodes.length) fail('画布不能包含循环依赖');
  return order;
}

function descendants(graph, seeds) {
  const found = new Set(seeds);
  const queue = [...found];
  while (queue.length) {
    const id = queue.shift();
    for (const edge of graph.edges) if (edge.source === id && !found.has(edge.target)) {
      found.add(edge.target); queue.push(edge.target);
    }
  }
  return found;
}

function canRunWithoutInput(node) {
  const parameters = node.data.parameters || {};
  const hasText = value => typeof value === 'string' && Boolean(value.trim());
  if (node.data.scriptKey === 'text_input') return hasText(parameters.text);
  const ports = nodePorts(node, 'inputs');
  if (ports.some(port => !port.optional)) return false;
  if (!ports.length) return true;
  return ['llm', 'vlm', 'refine_llm'].includes(node.data.scriptKey) ? hasText(parameters.text) || hasText(parameters.prompt) || Boolean(node.data.attachmentAssetIds?.length)
    : node.data.scriptKey === 'generate_image' && hasText(parameters.prompt);
}

function executionPlan(graph, targetNodeId, startNodeId, startPort) {
  const hasTarget = targetNodeId !== undefined && targetNodeId !== null;
  const hasStart = startNodeId !== undefined && startNodeId !== null;
  if (hasTarget && hasStart) fail('不能同时指定运行终点和运行起点');
  if (hasTarget && !validId(targetNodeId)) fail('运行终点标识无效');
  if (hasStart && !validId(startNodeId)) fail('运行起点标识无效');
  const required = new Set();
  if (hasStart) {
    if (!graph.nodes.some(node => node.id === startNodeId)) fail('运行起点不存在，请重新选择节点');
    const seeds = startPort ? graph.edges.filter(edge => edge.source === startNodeId && outputHandle(edge) === startPort).map(edge => edge.target) : [startNodeId];
    descendants(graph, seeds).forEach(id => required.add(id));
    // Inline text is a local source, even though it materializes as a script
    // output. Prepare connected text sources without expanding into processing
    // ancestors (which may invoke cloud services or expensive model calls).
    for (const edge of graph.edges) {
      if (!required.has(edge.target)) continue;
      const source = graph.nodes.find(node => node.id === edge.source);
      if (source.kind === 'script' && source.data.scriptKey === 'text_input') required.add(source.id);
    }
  } else if (hasTarget) {
    if (!graph.nodes.some(node => node.id === targetNodeId && node.kind === 'script')) fail('请选择一个脚本节点运行');
    const visit = id => {
      if (required.has(id)) return;
      required.add(id);
      graph.edges.filter(edge => edge.target === id).forEach(edge => visit(edge.source));
    };
    visit(targetNodeId);
  } else graph.nodes.forEach(node => required.add(node.id));
  const scripts = graph.nodes.filter(node => required.has(node.id) && node.kind === 'script');
  if (!scripts.length) fail(hasStart ? '该节点没有可运行的下游处理节点' : '请先添加脚本节点并连接素材');
  for (const node of scripts) {
    if (node.data.attachmentMissing) fail(`「${definitions.get(node.data.scriptKey).label}」的附件已删除，请重新选择或确认附件后再运行`);
    const edges = graph.edges.filter(edge => edge.target === node.id);
    const missing = nodePorts(node, 'inputs').filter(port => !port.optional && !edges.some(edge => inputHandle(edge) === port.id));
    if (missing.length) fail(`「${definitions.get(node.data.scriptKey).label}」缺少输入素材${missing[0].id !== 'input' ? `（${missing[0].label || missing[0].id}）` : ''}`);
    if (!edges.length && !canRunWithoutInput(node)) fail(`「${definitions.get(node.data.scriptKey).label}」缺少输入素材`);
  }
  // Prepare auxiliary sources when their consumer needs them, instead of
  // running every independent prompt before the primary media pipeline.
  topologicalOrder(graph); // Retain cycle validation for direct callers.
  const auxiliaryPorts = new Set(['prompt', 'attachments', 'context']);
  const auxiliary = new Set(graph.nodes.filter(node => {
    const outgoing = graph.edges.filter(edge => edge.source === node.id);
    return outgoing.length && outgoing.every(edge => auxiliaryPorts.has(inputHandle(edge)));
  }).map(node => node.id));
  const order = [], visited = new Set();
  const visit = id => {
    if (!required.has(id) || visited.has(id)) return;
    visited.add(id);
    const incoming = graph.edges.filter(edge => edge.target === id);
    incoming.sort((a, b) => Number(inputHandle(a) !== 'input') - Number(inputHandle(b) !== 'input'));
    for (const edge of incoming) visit(edge.source);
    order.push(id);
  };
  for (const node of graph.nodes) if (!auxiliary.has(node.id)) visit(node.id);
  for (const node of graph.nodes) visit(node.id);
  return order;
}

module.exports = {catalog, definitions, validId, fail, accepts, normalizeGraph, topologicalOrder, descendants, executionPlan, canRunWithoutInput,
  nodePorts, outputDefinition, inputHandle, outputHandle, acceptsAttachment};
