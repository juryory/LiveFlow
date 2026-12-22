import {outputsForPort} from './graph.js';

export function nodePrompt(script, parameters = {}, attachments = [], connectedPrompt = null) {
  const info = script?.promptPreview;
  const textInput = script?.key === 'text_input';
  const fieldKey = textInput ? 'text' : script?.key === 'section_images' && parameters.engine !== 'ai' ? 'copyPrompt' : 'prompt';
  const promptField = script?.parameters?.find(field => field.key === fieldKey);
  if (!info && !promptField) return null;
  const override = typeof parameters[fieldKey] === 'string' ? parameters[fieldKey].trim() : '';
  const defaultPrompt = info?.defaultPrompt || promptField?.default || '';
  const text = connectedPrompt ? connectedPrompt.text || `运行时读取：${connectedPrompt.names.join('；')}` : override || defaultPrompt;
  const userText = !textInput && typeof parameters.text === 'string' ? parameters.text.trim() : '';
  return {
    text, userText, fieldKey, label: textInput ? '文字内容' : info?.label || promptField?.label || '提示词',
    source: connectedPrompt ? `端口 · ${connectedPrompt.names.join('；')}` : override ? '节点自定义' : info?.template ? `模板 · ${info.template}` : text ? '系统默认' : textInput ? '待填写文字' : '使用连接材料',
    attachments: attachments.filter(Boolean), attachmentLabel: info?.attachmentLabel,
    referenceLabel: script?.key==='html_layout'&&parameters.useReference==='no'?undefined:info?.referenceLabel
  };
}

export function nodePromptInput(node, graph, project, catalog) {
  const port = node.data.scriptKey === 'section_images' && node.data.parameters?.engine !== 'ai' ? 'copyPrompt' : 'prompt';
  const edge = graph.edges.find(edge => edge.target === node.id && edge.targetHandle === port);
  if (!edge) return null;
  const source = graph.nodes.find(candidate => candidate.id === edge.source);
  const names = outputsForPort(source, project, catalog, edge.sourceHandle || 'output').map(asset => asset.name);
  if (!names.length) names.push(source?.data.label || catalog.scripts.find(script => script.key === source?.data.scriptKey)?.label || '上游提示词');
  return {names, text: source?.data.scriptKey === 'text_input' ? source.data.parameters?.text || '' : ''};
}

export function nodeAttachments(node, graph, project, catalog) {
  const inputs = [];
  for (const id of node.data?.attachmentAssetIds || []) {
    const asset = project?.assets.find(candidate => candidate.id === id);
    if (asset) inputs.push(asset.name);
  }
  for (const edge of graph.edges.filter(edge => edge.target === node.id)) {
    if (['prompt', 'context'].includes(edge.targetHandle)) continue;
    const source = graph.nodes.find(candidate => candidate.id === edge.source);
    if (!source) continue;
    const outputs = outputsForPort(source, project, catalog, edge.sourceHandle || 'output');
    if (outputs.length) inputs.push(...outputs.map(output => project.assets.find(asset => asset.id === output.id)?.name || output.name));
    else inputs.push(`${source.data.label || catalog.scripts.find(script => script.key === source.data.scriptKey)?.label || '上游节点'}（待生成）`);
  }
  return [...new Set(inputs)];
}

export function batchItemCount(node, graph, project, catalog, seen = new Set()) {
  if (seen.has(node.id)) return null;
  const visited = new Set(seen).add(node.id);
  const runtime = project?.runtime?.[node.id];
  if (runtime?.status !== 'stale' && Number.isInteger(runtime?.progress?.total) && runtime.progress.total > 0) return runtime.progress.total;
  const edge = graph.edges.find(edge => edge.target === node.id && (edge.targetHandle || 'input') === 'input');
  const source = graph.nodes.find(candidate => candidate.id === edge?.source);
  const asset = outputsForPort(source, project, catalog, edge?.sourceHandle || 'output')[0];
  if ((source?.kind === 'media' || project?.runtime?.[source?.id]?.status === 'completed') && Number.isInteger(asset?.itemCount) && asset.itemCount > 0) return asset.itemCount;
  if (source?.data.scriptKey === 'split_document') return source.data.parameters?.parts || catalog.scripts.find(script => script.key === 'split_document')?.parameters?.find(field => field.key === 'parts')?.default || 5;
  if (source?.data.scriptKey === 'group_documents') {
    const count = batchItemCount(source, graph, project, catalog, visited);
    const size = source.data.parameters?.groupSize ?? catalog.scripts.find(script => script.key === 'group_documents')?.parameters?.find(field => field.key === 'groupSize')?.default ?? 2;
    if (Number.isInteger(count) && Number.isInteger(size) && size >= 0) return size === 0 ? 1 : Math.ceil(count / size);
  }
  if (['batch_llm', 'iterate_llm'].includes(source?.data.scriptKey)) return batchItemCount(source, graph, project, catalog, visited);
  return null;
}
