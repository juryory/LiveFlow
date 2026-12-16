const modelDefaults = require('../../shared/model-defaults.json');
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/logger');
const {throwIfCancelled} = require('../../utils/cancellation');
const {INPUT_TEXT_LIMIT, readInputText, readAttachments, executeLlm} = require('./ai-nodes');

const MANIFEST = 'manifest.json';
const MAX_PARTS = 100;
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
function noLinks(target) {
  const absolute = path.resolve(target), parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('文档集合路径不能包含符号链接');
  }
}
function collectionFile(root, name) {
  if (typeof name !== 'string' || path.basename(name) !== name || /[\\/:\u0000-\u001f]/.test(name)
    || name === '.' || name === '..') throw new Error('分段清单包含不安全的文件引用');
  noLinks(root);
  const target = path.join(root, name);
  noLinks(target);
  if (!fs.lstatSync(target).isFile()) throw new Error('分段清单引用的文档不存在');
  if (!fs.realpathSync(target).startsWith(fs.realpathSync(root) + path.sep)) throw new Error('分段文件不在集合目录内');
  return target;
}
async function readBounded(file, maximum = MAX_DOCUMENT_BYTES) {
  noLinks(file);
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > maximum) throw new Error('文档过大或不可读取，请先拆成更小的文件');
  let bytes = 0;const chunks = [];
  for await (const chunk of fs.createReadStream(file)) {
    bytes += chunk.length;if (bytes > maximum) throw new Error('文档超过允许大小');chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}
function splitText(content, parts) {
  if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) throw new Error('拆分份数必须在 1 至 100 之间');
  const characters = Array.from(content);
  if (!content.trim()) throw new Error('输入文档没有可拆分的内容');
  const count = Math.min(parts, characters.length), result = [];
  let start = 0;
  for (let index = 0; index < count; index++) {
    const remaining = count - index;
    let end = index === count - 1 ? characters.length : start + Math.round((characters.length - start) / remaining);
    if (remaining > 1) {
      const distance = Math.min(400, Math.floor((end - start) * .15));
      const lower = Math.max(start + 1, end - distance), upper = Math.min(characters.length - remaining + 1, end + distance);
      let preferred = null;
      for (let at = lower; at <= upper; at++) if (characters[at - 1] === '\n'
        && (preferred === null || Math.abs(at - end) < Math.abs(preferred - end))) preferred = at;
      if (preferred !== null) end = preferred;
    }
    const text = characters.slice(start, end).join('');
    if (Buffer.byteLength(text) > INPUT_TEXT_LIMIT) throw new Error('单段超过 2 MB，请增加拆分份数');
    result.push(text);start = end;
  }
  for (let position = result.length - 1; position >= 0; position--) if (!result[position].trim()) {
    if (position > 0) result[position - 1] += result[position];
    else if (result.length > 1) result[1] = result[0] + result[1];
    result.splice(position, 1);
  }
  if (result.some(text => Buffer.byteLength(text) > INPUT_TEXT_LIMIT)) throw new Error('单段超过 2 MB，请增加拆分份数');
  return result;
}
async function splitDocument({input, outputPath, parameters, taskId}) {
  throwIfCancelled(taskId);
  const content = await readBounded(input.path);
  const pieces = splitText(content, parameters.parts || 5);
  const items = [];
  for (let position = 0; position < pieces.length; position++) {
    throwIfCancelled(taskId);
    const index = position + 1, file = `part-${String(index).padStart(3, '0')}.txt`;
    await fs.promises.writeFile(path.join(outputPath, file), pieces[position], 'utf8');
    items.push({index, file, label: `第 ${index}/${pieces.length} 段`});
  }
  await fs.promises.writeFile(path.join(outputPath, MANIFEST), JSON.stringify({version: 1, kind: 'document-parts', sourceName: input.name || '', items}, null, 2));
  return outputPath;
}
async function readCollection(input) {
  noLinks(input.path);
  if (!fs.lstatSync(input.path).isDirectory()) throw new Error('输入必须为文档集合');
  const manifest = path.join(input.path, MANIFEST);
  let items;
  if (fs.existsSync(manifest)) {
    const data = JSON.parse(await readBounded(collectionFile(input.path, MANIFEST), 1024 * 1024));
    if (data.version !== 1 || !Array.isArray(data.items) || !data.items.length || data.items.length > MAX_PARTS) throw new Error('文档集合的分段清单无效');
    items = data.items.map(item => ({index: item.index, file: item.file,
      label: typeof item.label === 'string' ? item.label.slice(0, 160) : `第 ${item.index} 段`}));
    const indexes = new Set(), files = new Set();
    for (const item of items) {
      const fileKey = typeof item.file === 'string' && process.platform === 'win32' ? item.file.toLowerCase() : item.file;
      if (!Number.isInteger(item.index) || item.index < 1 || item.index > items.length || indexes.has(item.index) || files.has(fileKey)) throw new Error('分段清单的序号或文件重复');
      indexes.add(item.index);files.add(fileKey);
    }
    items.sort((a, b) => a.index - b.index);
  } else {
    const format = String(input.format || '').toLowerCase().replace(/^markdown$/, 'md');
    const files = fs.readdirSync(input.path).filter(name => {
      if (!/\.(?:txt|md|markdown|srt)$/i.test(name)) return false;
      const extension = path.extname(name).slice(1).toLowerCase().replace(/^markdown$/, 'md');
      // Legacy subtitle collections contain paired SRT and TXT files. Consume
      // only their declared type, rather than charging for each segment twice.
      return !format || extension === format;
    }).sort((a, b) => a.localeCompare(b, 'zh-CN', {numeric: true}));
    if (!files.length || files.length > MAX_PARTS) throw new Error('文档集合必须包含 1 至 100 份文档');
    items = files.map((file, position) => ({index: position + 1, file, label: file}));
  }
  return items.map(item => {
    if (!/\.(?:txt|md|markdown|srt)$/i.test(item.file || '')) throw new Error('分段清单仅支持 TXT、Markdown 或 SRT 文档');
    const file = collectionFile(input.path, item.file);
    if (fs.statSync(file).size > INPUT_TEXT_LIMIT) throw new Error('单段文档超过 2 MB，请进一步拆分');
    return {...item, path: file};
  });
}
async function batchLlm({input, attachments = [], outputPath, parameters, taskId, execute = executeLlm}) {
  const items = await readCollection(input);
  const attachmentTexts = await readAttachments(attachments);
  const concurrency = parameters.concurrency ?? modelDefaults.parallel;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20) throw new Error('批量并发数必须在 1 至 20 之间');
  const states = items.map(item => ({index: item.index, label: item.label, status: 'queued'}));
  let next = 0, completed = 0, failure;
  const report = () => logger.progress('批量 LLM', null, taskId, `已完成 ${completed}/${items.length} 段`,
    {mode: 'stages', stage: '批量LLM', progressBasis: 'batch-items', completed, total: items.length, items: states.map(state => ({...state}))});
  report();
  const outputs = new Array(items.length);
  const worker = async () => {
    while (!failure) {
      throwIfCancelled(taskId);
      const position = next++;
      if (position >= items.length) return;
      const item = items[position], state = states[position];
      state.status = 'running';report();
      try {
        const file = `part-${String(item.index).padStart(3, '0')}.md`;
        await execute({input: {name: item.file, path: item.path}, attachmentTexts, attachments, parameters, outputPath: path.join(outputPath, file), taskId});
        throwIfCancelled(taskId);
        outputs[position] = {index: item.index, file, label: item.label};
        state.status = 'completed';completed += 1;report();
      } catch (error) {state.status = 'failed';failure ||= error;report();return;}
    }
  };
  const results = await Promise.allSettled(Array.from({length: Math.min(concurrency, items.length)}, worker));
  throwIfCancelled(taskId);
  if (failure) throw failure;
  const rejected = results.find(result => result.status === 'rejected');
  if (rejected) throw rejected.reason;
  await fs.promises.writeFile(path.join(outputPath, MANIFEST), JSON.stringify({version: 1, kind: 'llm-results', sourceName: input.name || '', items: outputs}, null, 2));
  return outputPath;
}
async function mergeDocuments({input, outputPath, taskId, parameters = {}}) {
  const items = await readCollection(input);
  const pieces = [];
  for (const item of items) {
    throwIfCancelled(taskId);
    const content = await readInputText({path: item.path});
    pieces.push(parameters.sectionHeadings === 'numbered' ? `## 第${item.index}部分\n\n${content}` : content);
  }
  throwIfCancelled(taskId);
  const separator = parameters.separator === 'line' ? '\n' : parameters.separator === 'rule' ? '\n\n---\n\n' : '\n\n';
  const title = typeof parameters.title === 'string' ? parameters.title.trim() : '';
  await fs.promises.writeFile(outputPath, `${title ? `# ${title}\n\n` : ''}${pieces.join(separator)}`, 'utf8');
  return outputPath;
}

module.exports = {MANIFEST, MAX_PARTS, splitText, readCollection, splitDocument, batchLlm, mergeDocuments};
