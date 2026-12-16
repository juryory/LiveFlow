const aiConfig = require('../../config/ai');

const managed=require('./managed');
function present(entries) {
  return !managed.policy() ? entries : entries.map((entry,index)=>({
    value:managed.alias(JSON.parse(entry.value)),label:'授权模型 '+(index+1)
  }));
}
function modelOptions(capability) {
  return present(aiConfig.getModelSources().flatMap(source => source.models
    .filter(model => model.capabilities.includes(capability))
    .map(model => ({value: JSON.stringify([source.id, model.id]), label: `${source.name} / ${model.label || model.id}`}))));
}

function resolveTextTask(modelTask = 'summary') {
  if (typeof modelTask !== 'string' || !aiConfig.TASK_DEFINITIONS.some(task => task.key === modelTask && task.capability === 'text')) {
    throw Object.assign(new Error('文本任务配置无效，请重新选择任务'), {status: 400});
  }
  return modelTask;
}

function modelOverrides(key, selection, modelTask = 'summary') {
  const textNode = ['llm', 'batch_llm'].includes(key);
  const task = textNode ? resolveTextTask(modelTask) : 'cover';
  if (!selection) return {};
  const capability = textNode ? 'text' : 'image';
  let pair;
  if (managed.policy()) {
    pair=aiConfig.getModelSources().flatMap(s=>s.models.map(m=>[s.id,m.id])).find(ids=>managed.alias(ids)===selection);
  } else try { pair = JSON.parse(selection); } catch (_) { /* validated below */ }
  if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => typeof value !== 'string' || !value)) {
    throw Object.assign(new Error('节点模型选项无效，请重新选择模型'), {status: 400});
  }
  const source = aiConfig.getModelSources().find(source => source.id === pair[0]);
  const model = source?.models.find(model => model.id === pair[1]);
  if (!model?.capabilities.includes(capability)) {
    throw Object.assign(new Error('节点模型不存在或能力不匹配，请重新选择模型'), {status: 400});
  }
  const bindings = aiConfig.getTaskBindings();
  const old = bindings[task];
  const reasoningMode = model.supportsReasoning && old?.reasoningMode === 'deep' ? 'deep' : 'normal';
  return {[aiConfig.TASK_BINDINGS_KEY]: JSON.stringify({...bindings, [task]: {sourceId: source.id, modelId: model.id, reasoningMode}})};
}

function multimodalModelOptions() {
  return present(aiConfig.getModelSources().flatMap(source => source.models.filter(model=>model.capabilities.includes('text') && model.capabilities.some(capability=>['vision','audio_input','video_input'].includes(capability)))
    .map(model=>({value:JSON.stringify([source.id,model.id]),label:`${source.name} / ${model.label || model.id}`}))));
}
module.exports = {modelOptions, modelOverrides, resolveTextTask, multimodalModelOptions};
