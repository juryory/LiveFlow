const modelDefaults = require('../../shared/model-defaults.json');
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/logger');
const {throwIfCancelled, isCancellation} = require('../../utils/cancellation');
const {readDocumentCollection, readDocument, noLinks, integerParameter, formatParameter, outputDirectory} = require('./universal-documents');

function contextArtifact(result) {
  return result?.outputs?.find(artifact => artifact.outputPort === 'context');
}
function mainArtifact(result) {
  if (Array.isArray(result?.outputs)) return result.outputs.find(artifact => artifact.outputPort !== 'context' && !artifact.collection && artifact.type === 'document');
  return result?.type === 'document' && !result.collection ? result : null;
}
function independentContext(items, contexts, limit) {
  const messages = items.map((item, position) => {
    const assistant = [...(contexts[position]?.messages || [])].reverse().find(message => message?.role === 'assistant' && typeof message.content === 'string');
    if (!assistant?.content.trim()) throw new Error(`第 ${item.index} 项没有可汇总的模型上下文`);
    return {role: 'assistant', content: `【来源 ${item.sourceIndices.join(', ')}；集合项 ${item.index}】\n${assistant.content}`};
  });
  let characters = 0, start = messages.length;
  for (let position = messages.length - 1; position >= 0; position--) {
    const length = messages[position].content.length;
    if (characters + length > limit) break;
    characters += length;start = position;
  }
  return {version: 1, kind: 'llm-context', messages: messages.slice(start)};
}
async function executeIterateLlm({input, inputs = {}, attachments = [], workDir, taskId, parameters = {}, execute}) {
  throwIfCancelled(taskId);
  const mode = parameters.mode || 'independent';
  if (!['independent', 'sequence'].includes(mode)) throw new Error('不支持的遍历模式');
  const requestedConcurrency = integerParameter(parameters.concurrency, modelDefaults.parallel, 1, 20, '并发数量');
  const contextLimit = integerParameter(parameters.contextLimit, 1000000, 1000, 1000000, '上下文最大字符数');
  const concurrency = mode === 'sequence' ? 1 : requestedConcurrency;
  const format = formatParameter(parameters, ['md', 'txt'], 'md');
  const invoke = execute || require('./universal-ai').executeUniversalLlm;
  const items = await readDocumentCollection(input);
  await outputDirectory(workDir);
  const collectionDir = path.join(workDir, 'output');
  await outputDirectory(collectionDir);
  const manifestPath = path.join(collectionDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {noLinks(manifestPath);await fs.promises.unlink(manifestPath);}
  const states = items.map(item => ({index: item.index, label: item.label, status: 'queued'}));
  const results = new Array(items.length), contexts = new Array(items.length);
  let next = 0, completed = 0, failure, previousContext = inputs.context;
  const report = () => logger.progress('遍历 LLM', null, taskId, `已完成 ${completed}/${items.length} 项`,
    {mode: 'stages', stage: '遍历 LLM', progressBasis: 'batch-items', completed, total: items.length, items: states.map(state => ({...state}))});
  report();
  const worker = async () => {
    while (!failure) {
      throwIfCancelled(taskId);
      const position = next++;
      if (position >= items.length) return;
      const item = items[position], state = states[position];
      state.status = 'running';report();
      try {
        const partDir = path.join(workDir, `part-${item.index}`);
        await outputDirectory(partDir);
        const itemInput = {...input, ...item, name: item.file, type: 'document', collection: false,
          format: path.extname(item.file).slice(1).toLowerCase(), path: item.path};
        const callInputs = {...inputs, input: itemInput, ...(mode === 'sequence' ? {context: previousContext} : {})};
        const result = await invoke({input: itemInput, inputs: callInputs, attachments, workDir: partDir, taskId, parameters: {...parameters}});
        throwIfCancelled(taskId);
        const artifact = mainArtifact(result), context = contextArtifact(result);
        if (!artifact?.path) throw new Error(`第 ${item.index} 项没有返回主文档`);
        const outputFormat = String(artifact.format || path.extname(artifact.path).slice(1)).toLowerCase();
        if (!['md', 'txt'].includes(outputFormat)) throw new Error('遍历 LLM 只能返回 Markdown 或 TXT 文档');
        const text = await readDocument(artifact.path, 2 * 1024 * 1024);
        if (!text.toString('utf8').trim()) throw new Error(`第 ${item.index} 项返回了空文档`);
        const file = `part-${String(item.index).padStart(3, '0')}.${format}`;
        const target = path.join(collectionDir, file);
        if (fs.existsSync(target)) noLinks(target);
        await fs.promises.writeFile(target, text);
        if (!context?.path) throw new Error(`第 ${item.index} 项没有返回上下文文档`);
        const parsedContext = JSON.parse((await readDocument(context.path, 8 * 1024 * 1024)).toString('utf8'));
        contexts[position] = parsedContext;
        if (mode === 'sequence') previousContext = context;
        const {path: ignoredPath, file: ignoredFile, ...metadata} = item;
        results[position] = {...metadata, index: item.index, file, label: item.label, sourceIndices: item.sourceIndices};
        state.status = 'completed';completed++;report();
      } catch (error) {
        state.status = isCancellation(error) ? 'cancelled' : 'failed';failure ||= error;report();return;
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({length: Math.min(concurrency, items.length)}, worker));
  throwIfCancelled(taskId);
  if (failure) throw failure;
  const rejected = settled.find(result => result.status === 'rejected');
  if (rejected) throw rejected.reason;
  if (!completed || results.some(result => !result)) throw new Error('没有可保存的遍历结果');
  const contextPath = path.join(workDir, 'context.json');
  if (fs.existsSync(contextPath)) noLinks(contextPath);
  const combinedContext = mode === 'sequence' ? contexts[contexts.length - 1] : independentContext(items, contexts, contextLimit);
  await fs.promises.writeFile(contextPath, JSON.stringify(combinedContext, null, 2));
  throwIfCancelled(taskId);
  await fs.promises.writeFile(manifestPath, JSON.stringify({version: 1, kind: 'llm-results', mode, sourceName: input.name || '', items: results}, null, 2));
  return {outputs: [
    {path: collectionDir, type: 'document', format, collection: true, itemCount: results.length, outputPort: 'output'},
    {path: contextPath, type: 'document', format: 'json', collection: false, outputPort: 'context'}
  ]};
}

module.exports = {executeIterateLlm};
