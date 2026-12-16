import {uuid} from './uuid.js';
export const mediaLabels = {
  document: '文档', image: '图片', video: '视频', audio: '音频', webpage: '网页',
};

export function describeMedia(value) {
  if (!value) return '媒体';
  const types = value.types || [value.type];
  const label = types.map((type) => mediaLabels[type] || type).join(' / ');
  const formats = value.type ? (value.format ? [value.format] : []) : value.formats || (value.format ? [value.format] : []);
  return `${label}${formats.length ? ` · ${formats.join('/').toUpperCase()}` : ''}${value.collection ? ' 集合' : ''}`;
}

export function portId(port, direction = 'input') {
  return port?.id || (direction === 'output' ? 'output' : 'input');
}

/** Resolve the format the node will actually produce, not every format it could produce. */
export function resolveScriptPorts(script, parameters = {}) {
  if (!script) return null;
  return {...script,
    inputs: (script.inputs || []).map(port => ({...port, id: portId(port)})),
    outputs: (script.outputs || []).map(port => ({...port, id: portId(port, 'output'),
      format: port.formatParameter ? parameters[port.formatParameter] || port.format : port.format}))
  };
}

export function outputsForPort(node, project, catalog, handle = 'output') {
  if (!node || !project) return [];
  if (node.kind === 'media') {
    const asset = project.assets.find(asset => asset.id === node.data.assetId);
    return handle === 'output' && asset ? [asset] : [];
  }
  const outputs = project.runtime?.[node.id]?.outputs || [];
  return outputs.filter((output) => {
    const explicit = output.outputPort || output.portId || output.outputHandle;
    if (explicit) return explicit === handle;
    return handle === 'output';
  });
}

export function outputFor(node, project, catalog, handle = 'output') {
  if (node?.kind === 'media') {
    return handle === 'output' ? project.assets.find((asset) => asset.id === node.data.assetId) : null;
  }
  return resolveScriptPorts(catalog.scripts.find((script) => script.key === node?.data.scriptKey), node?.data.parameters)
    ?.outputs.find((output) => output.id === (handle || 'output'));
}

export function connectionProblem(connection, graph, project, catalog) {
  const source = graph.nodes.find((node) => node.id === connection.source);
  const target = graph.nodes.find((node) => node.id === connection.target);
  if (!source || !target) return '请选择有效的起点和终点';
  if (source.id === target.id) return '节点不能连接到自己';
  if (target.kind !== 'script') return '请将媒体连接到处理节点的输入端口';
  const targetHandle = connection.targetHandle || 'input', sourceHandle = connection.sourceHandle || 'output';
  const input = resolveScriptPorts(catalog.scripts.find((script) => script.key === target.data.scriptKey), target.data.parameters)
    ?.inputs.find((port) => port.id === targetHandle);
  const output = outputFor(source, project, catalog, sourceHandle);
  if (!input || !output) return '找不到对应的输入或输出端口';
  if (!input.types.includes(output.type)) return `类型不匹配：此输入需要${describeMedia(input)}`;
  if (input.formats?.length && !input.formats.includes(output.format)) {
    return `格式不匹配：此输入需要 ${input.formats.join(' / ').toUpperCase()}`;
  }
  if ((input.collectionFormats ? input.collectionFormats.includes(output.format) : Boolean(input.collection)) !== Boolean(output.collection)) {
    return input.collection ? '此节点需要文档集合，请先连接拆分或分段处理节点' : '此节点需要单个文件，请先合并文档集合';
  }
  if (output.url && !output.relativePath && output.type === 'webpage') {
    return '网页链接只能作为参考；参与本地处理请导入 HTML 文件';
  }
  if (graph.edges.some(edge => edge.source === source.id && edge.target === target.id
    && (edge.sourceHandle || 'output') === sourceHandle && (edge.targetHandle || 'input') === targetHandle)) return '这两个端口已经连接';
  if (!input.multiple && graph.edges.some((edge) => edge.target === target.id && (edge.targetHandle || 'input') === targetHandle)) {
    return '该输入已有连线，请先删除原连线';
  }
  const next = [target.id];
  const seen = new Set();
  while (next.length) {
    const id = next.pop();
    if (id === source.id) return '这条连线会形成循环，请保持流程单向流动';
    if (seen.has(id)) continue;
    seen.add(id);
    graph.edges.filter((edge) => edge.source === id).forEach((edge) => next.push(edge.target));
  }
  return null;
}

export function newNode(kind, data, position) {
  return { id: uuid(), kind, position, data };
}

// Keep a newly added card close to its drop point without hiding existing ports.
export function findFreePosition(graph, kind, desired = { x: 100, y: 120 }) {
  const sizeFor = (nodeKind) => ({ width: nodeKind === 'media' ? 235 : 290, height: 300 });
  const size = sizeFor(kind);
  const gap = 24;
  const available = (position) => graph.nodes.every((node) => {
    const other = sizeFor(node.kind);
    return position.x + size.width + gap <= node.position.x
      || position.x >= node.position.x + other.width + gap
      || position.y + size.height + gap <= node.position.y
      || position.y >= node.position.y + other.height + gap;
  });
  if (available(desired)) return desired;
  const step = 80;
  for (let ring = 1; ring <= 24; ring += 1) {
    const candidates = [];
    for (let dx = -ring; dx <= ring; dx += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        candidates.push({ x: desired.x + dx * step, y: desired.y + dy * step, dx, dy });
      }
    }
    // Equal-distance candidates favor adding to the right/downward reading order.
    candidates.sort((a, b) => (a.dx * a.dx + a.dy * a.dy) - (b.dx * b.dx + b.dy * b.dy)
      || b.dx - a.dx || b.dy - a.dy);
    const free = candidates.find(available);
    if (free) return { x: free.x, y: free.y };
  }
  const right = Math.max(desired.x, ...graph.nodes.map((node) => node.position.x + sizeFor(node.kind).width));
  return { x: right + gap, y: desired.y };
}

export function formatSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
