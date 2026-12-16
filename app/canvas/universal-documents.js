const fs = require('fs');
const path = require('path');
const {throwIfCancelled} = require('../../utils/cancellation');
const {readCollection} = require('./document-batch');

const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 128 * 1024 * 1024;
const MANIFEST = 'manifest.json';

function noLinks(target) {
  const absolute = path.resolve(target), root = path.parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('文档路径不能包含符号链接');
  }
  return absolute;
}
async function readDocument(file, maximum = MAX_DOCUMENT_BYTES) {
  noLinks(file);
  const stat = await fs.promises.stat(file);
  if (!stat.isFile() || stat.size > maximum) throw new Error('文档过大或不可读取，请先拆分文件');
  const chunks = [];let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) {
    bytes += chunk.length;
    if (bytes > maximum) throw new Error('文档超过允许大小');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const normalizeText = value => String(value).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
function formatParameter(parameters, allowed, fallback) {
  const format = parameters.outputFormat || fallback;
  if (!allowed.includes(format)) throw new Error(`不支持的输出格式：${format}`);
  return format;
}
function integerParameter(value, fallback, min, max, label) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label}必须在 ${min} 至 ${max} 之间`);
  return number;
}
async function outputDirectory(workDir) {
  if (typeof workDir !== 'string' || !workDir) throw new Error('缺少节点工作目录');
  let existing = path.resolve(workDir);
  while (true) {
    try {fs.lstatSync(existing);break;} catch (error) {
      if (error.code !== 'ENOENT' || path.dirname(existing) === existing) throw error;
      existing = path.dirname(existing);
    }
  }
  noLinks(existing);
  await fs.promises.mkdir(workDir, {recursive: true});
  noLinks(workDir);
  return workDir;
}
async function writeDocument(workDir, name, content, format, taskId) {
  if (Buffer.byteLength(content) > MAX_DOCUMENT_BYTES) throw new Error('解析后的文档超过 32 MB，请减少提取内容');
  throwIfCancelled(taskId);
  const directory = await outputDirectory(workDir), file = path.join(directory, `${name}.${format}`);
  if (fs.existsSync(file)) noLinks(file);
  await fs.promises.writeFile(file, content, 'utf8');
  throwIfCancelled(taskId);
  return {path: file, type: 'document', format, collection: false, outputPort: 'output'};
}
async function executeTextInput({workDir, taskId, parameters = {}}) {
  const format = formatParameter(parameters, ['txt', 'md'], 'txt');
  if (typeof parameters.text !== 'string' || !parameters.text.trim()) throw new Error('请输入文字内容');
  return writeDocument(workDir, 'output', normalizeText(parameters.text), format, taskId);
}

// Inspect the ZIP directory before libraries allocate XML or decompress any entry.
// Neither parser extracts archive paths to disk or fetches external resources.
async function inspectOfficeArchive(buffer, taskId) {
  const yauzl = require('yauzl');
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, {lazyEntries: true, validateEntrySizes: true}, (error, zip) => {
      if (error) return reject(new Error('Office 文档不是有效的 ZIP 文件'));
      let entries = 0, expanded = 0, actualExpanded = 0, settled = false;
      const fail = error => {if (!settled) {settled = true;zip.close();reject(error);}};
      zip.on('error', fail);
      zip.on('end', () => {if (!settled) {settled = true;resolve();}});
      zip.on('entry', entry => {
        try {
          throwIfCancelled(taskId);
          entries++;expanded += entry.uncompressedSize;
          const name = entry.fileName;
          if (entries > 5000 || expanded > MAX_EXPANDED_BYTES || entry.uncompressedSize > MAX_DOCUMENT_BYTES
            || (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize / Math.max(1, entry.compressedSize) > 200)) {
            throw new Error('Office 文档解压内容过大，请拆分文件');
          }
          if (entry.generalPurposeBitFlag & 1) throw new Error('不支持加密的 Office 文档');
          if (name.includes('\\') || /^(?:\/|[a-z]:)/i.test(name) || name.split('/').includes('..')
            || ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000) throw new Error('Office 文档包含不安全的归档路径');
          zip.openReadStream(entry, (error, stream) => {
            if (error) return fail(error);
            let entryBytes = 0;
            stream.on('error', fail);
            stream.on('data', chunk => {
              entryBytes += chunk.length;actualExpanded += chunk.length;
              try {
                throwIfCancelled(taskId);
                if (entryBytes > MAX_DOCUMENT_BYTES || actualExpanded > MAX_EXPANDED_BYTES) throw new Error('Office 文档解压内容过大，请拆分文件');
              } catch (error) {stream.destroy();fail(error);}
            });
            stream.on('end', () => {if (!settled) zip.readEntry();});
          });
        } catch (error) {fail(error);}
      });
      zip.readEntry();
    });
  });
}

async function htmlToText(html, format) {
  const {parse} = await import('parse5');
  const tree = parse(html), blocked = new Set(['script', 'style', 'head', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript']);
  let visited = 0;
  const render = (node, depth = 0) => {
    if (++visited > 300000 || depth > 200) throw new Error('HTML 文档结构过于复杂');
    if (node.nodeName === '#text') return node.value;
    const tag = node.tagName || '';
    if (blocked.has(tag)) return '';
    const content = (node.childNodes || []).map(child => render(child, depth + 1)).join('');
    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n\n' + (format === 'md' ? '---\n\n' : '');
    if (/^h[1-6]$/.test(tag)) return `\n\n${format === 'md' ? '#'.repeat(Number(tag[1])) + ' ' : ''}${content.trim()}\n\n`;
    if (tag === 'li') return `\n${format === 'md' ? '- ' : '• '}${content.trim()}\n`;
    if (tag === 'tr') return '\n' + content.trim() + '\n';
    if (tag === 'td' || tag === 'th') return content.trim() + '\t';
    if (['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'blockquote', 'ul', 'ol', 'table', 'pre'].includes(tag)) return `\n\n${content.trim()}\n\n`;
    if (format === 'md' && ['strong', 'b'].includes(tag) && content.trim()) return `**${content.trim()}**`;
    if (format === 'md' && ['em', 'i'].includes(tag) && content.trim()) return `*${content.trim()}*`;
    return content;
  };
  return render(tree).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function selectedColumns(headers, parameters) {
  const names = String(parameters.columns || '').split(/[,，]/).map(value => value.trim()).filter(Boolean);
  if (!names.length) return headers.map((_, index) => index);
  return names.map(name => {
    const index = headers.indexOf(name);
    if (index < 0) throw new Error(`找不到提取列：${name}`);
    return index;
  });
}
function cellText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('result' in value) return cellText(value.result);
    if ('formula' in value || 'sharedFormula' in value) return '';
    if (Array.isArray(value.richText)) return value.richText.map(item => item.text || '').join('');
    if ('text' in value) return String(value.text);
    if ('error' in value) return String(value.error);
    return JSON.stringify(value);
  }
  return String(value);
}
function tableToText(rows, format, parameters, maxRows) {
  if (!rows.length) throw new Error('文档没有可提取的数据行');
  const headers = rows[0].map(cellText), indices = selectedColumns(headers, parameters);
  const selected = [headers, ...rows.slice(1, maxRows + 1).map(row => row.map(cellText))].map(row => indices.map(index => row[index] || ''));
  if (format === 'txt') return selected.map(row => row.map(value => value.replace(/\t/g, ' ').replace(/\n/g, ' ')).join('\t')).join('\n');
  const escape = value => value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  const line = row => `| ${row.map(escape).join(' | ')} |`;
  return [line(selected[0]), line(indices.map(() => '---')), ...selected.slice(1).map(line)].join('\n');
}
async function parseOffice(buffer, extension, format, parameters, maxRows, taskId) {
  await inspectOfficeArchive(buffer, taskId);
  throwIfCancelled(taskId);
  if (extension === 'docx') {
    const result = await require('mammoth').extractRawText({buffer}, {externalFileAccess: false});
    return normalizeText(result.value).trim();
  }
  const workbook = new (require('exceljs').Workbook)();
  await workbook.xlsx.load(buffer, {ignoreNodes: ['drawing', 'picture', 'extLst']});
  throwIfCancelled(taskId);
  const selector = String(parameters.sheet || '').trim();
  const sheet = !selector ? workbook.worksheets[0] : /^\d+$/.test(selector) ? workbook.worksheets[Number(selector) - 1] : workbook.getWorksheet(selector);
  if (!sheet) throw new Error('找不到所选工作表');
  const width = Math.min(sheet.columnCount, 16384);
  const headers = Array.from({length: width}, (_, column) => cellText(sheet.getRow(1).getCell(column + 1).value));
  const indices = selectedColumns(headers, parameters), rowCount = Math.min(sheet.rowCount, maxRows + 1);
  if (indices.length * rowCount > 1000000) throw new Error('工作表提取单元格过多，请指定列名或减少提取行数');
  const rows = [];
  for (let index = 1; index <= rowCount; index++) {
    throwIfCancelled(taskId);
    const row = sheet.getRow(index);
    rows.push(indices.map(column => cellText(row.getCell(column + 1).value)));
  }
  return tableToText(rows, format, {...parameters, columns: ''}, maxRows);
}
function timeToMs(value) {
  const match = /^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(value);
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) throw new Error('字幕时间格式无效');
  const result = ((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
  if (!Number.isSafeInteger(result)) throw new Error('字幕时间超出允许范围');
  return result;
}
function parseSrt(text) {
  const source = normalizeText(text).trim();
  if (!source) throw new Error('字幕没有内容');
  return source.split(/\n[ \t]*\n/).map(block => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const timing = /^(\d{2,}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{2,}:\d{2}:\d{2}[,.]\d{3})(?:\s+.*)?$/.exec(lines.shift()?.trim() || '');
    if (!timing || !lines.join('\n').trim()) throw new Error('文档不是有效的 SRT 字幕，不能直接输出为 SRT');
    const start = timeToMs(timing[1]), end = timeToMs(timing[2]);
    if (end < start) throw new Error('字幕结束时间不能早于开始时间');
    return {start, end, text: lines.join('\n').trim()};
  });
}
function msToTime(ms) {
  const hours = Math.floor(ms / 3600000), minutes = Math.floor(ms / 60000) % 60, seconds = Math.floor(ms / 1000) % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}
const renderSrt = cues => cues.map((cue, index) => `${index + 1}\n${msToTime(cue.start)} --> ${msToTime(cue.end)}\n${cue.text}`).join('\n\n') + '\n';
async function executeParseDocument({input, workDir, taskId, parameters = {}}) {
  throwIfCancelled(taskId);
  if (!input || input.collection) throw new Error('请选择单个待解析文档');
  const format = formatParameter(parameters, ['md', 'txt'], 'md');
  const maxRows = integerParameter(parameters.maxRows, 2000, 1, 10000, '最大提取行数');
  const extension = String(input.format || path.extname(input.path).slice(1)).toLowerCase().replace(/^markdown$/, 'md').replace(/^htm$/, 'html');
  const supported = ['txt', 'md', 'srt', 'html', 'json', 'csv', 'docx', 'xlsx'];
  if (!supported.includes(extension)) throw new Error(`暂不支持解析 ${extension || '此格式'} 文档`);
  const buffer = await readDocument(input.path);
  let content;
  if (['docx', 'xlsx'].includes(extension)) content = await parseOffice(buffer, extension, format, parameters, maxRows, taskId);
  else {
    const text = normalizeText(buffer.toString('utf8'));
    if (extension === 'html') content = await htmlToText(text, format);
    else if (extension === 'csv') {
      const {parse} = require('csv-parse/sync');
      const rows = parse(text, {bom: true, relax_column_count: true, skip_empty_lines: true, max_record_size: 1024 * 1024, to: maxRows + 1});
      content = tableToText(rows, format, parameters, maxRows);
    } else if (extension === 'json') {
      const data = JSON.parse(text);
      if (Array.isArray(data) && data.length && data.every(row => row && typeof row === 'object' && !Array.isArray(row))) {
        const headers = [...new Set(data.slice(0, maxRows).flatMap(row => Object.keys(row)))];
        content = tableToText([headers, ...data.slice(0, maxRows).map(row => headers.map(header => cellText(row[header])))], format, parameters, maxRows);
      } else {
        const pretty = JSON.stringify(data, null, 2);
        content = format === 'md' ? `\`\`\`json\n${pretty}\n\`\`\`` : pretty;
      }
    } else if (extension === 'srt') content = parseSrt(text).map(cue => cue.text).join('\n');
    else content = text;
  }
  if (!content.trim()) throw new Error('文档没有可提取的文字内容');
  return writeDocument(workDir, 'output', content, format, taskId);
}

async function readDocumentCollection(input) {
  if (!input?.path) throw new Error('缺少文档集合');
  const items = await readCollection(input);
  const manifest = path.join(input.path, MANIFEST);
  if (!fs.existsSync(manifest)) return items.map(item => ({...item, sourceIndices: [item.index]}));
  const data = JSON.parse((await readDocument(manifest, 1024 * 1024)).toString('utf8'));
  const original = new Map(data.items.map(item => [item.index, item]));
  return items.map(item => {
    const metadata = original.get(item.index);
    const sourceIndices = Array.isArray(metadata.sourceIndices) && metadata.sourceIndices.every(value => Number.isInteger(value) && value > 0) ? metadata.sourceIndices : [item.index];
    return {...metadata, ...item, sourceIndices};
  });
}
function mergedSourceIndices(items) { return [...new Set(items.flatMap(item => item.sourceIndices || [item.index]))]; }
function metadataTimeRange(items, cues = []) {
  if (cues.length) return {start: Math.min(...cues.map(cue => cue.start)), end: Math.max(...cues.map(cue => cue.end)), unit: 'ms'};
  const ranges = items.map(item => item.timeRange).filter(range => range && Number.isFinite(range.start) && Number.isFinite(range.end));
  if (ranges.length) return {start: Math.min(...ranges.map(range => range.start)), end: Math.max(...ranges.map(range => range.end)), ...(ranges[0].unit ? {unit: ranges[0].unit} : {})};
  const starts = items.map(item => item.startMs).filter(Number.isFinite), ends = items.map(item => item.endMs).filter(Number.isFinite);
  return starts.length && ends.length ? {start: Math.min(...starts), end: Math.max(...ends), unit: 'ms'} : undefined;
}
function mergeSrtParts(parts, deduplicate) {
  const merged = [];
  // Only compare cues against the overlap at a source-part boundary. A repeated
  // phrase later in the recording, or twice inside one part, remains untouched.
  for (const cues of parts) {
    const previous = merged.slice();
    for (const cue of cues) {
      const duplicate = deduplicate && previous.find(candidate => candidate.text.replace(/\s+/g, ' ').trim() === cue.text.replace(/\s+/g, ' ').trim()
        && candidate.start <= cue.end && cue.start <= candidate.end);
      if (duplicate) {duplicate.start = Math.min(duplicate.start, cue.start);duplicate.end = Math.max(duplicate.end, cue.end);}
      else merged.push({...cue});
    }
  }
  return merged.sort((left, right) => left.start - right.start || left.end - right.end);
}
async function executeGroupDocuments({input, workDir, taskId, parameters = {}}) {
  throwIfCancelled(taskId);
  const format = formatParameter(parameters, ['md', 'txt', 'srt'], 'md');
  const size = integerParameter(parameters.groupSize, 2, 0, 100, '每组合并数量');
  const items = await readDocumentCollection(input), groupSize = size || items.length;
  const directory = path.join(await outputDirectory(workDir), 'output');
  await outputDirectory(directory);
  const manifestPath = path.join(directory, MANIFEST);
  if (fs.existsSync(manifestPath)) {noLinks(manifestPath);await fs.promises.unlink(manifestPath);}
  const result = [];
  for (let offset = 0; offset < items.length; offset += groupSize) {
    throwIfCancelled(taskId);
    const group = items.slice(offset, offset + groupSize), texts = [];let groupBytes = 0;
    for (const item of group) {
      const buffer = await readDocument(item.path, 2 * 1024 * 1024);groupBytes += buffer.length;
      if (groupBytes > MAX_DOCUMENT_BYTES) throw new Error('每组合并内容超过 32 MB，请减少每组文档数量');
      texts.push(normalizeText(buffer.toString('utf8')));
    }
    const parsed = texts.map((text, index) => /\.srt$/i.test(group[index].file) ? parseSrt(text) : null);
    let content, cues = [];
    if (format === 'srt') {
      if (parsed.some(cues => !cues)) throw new Error('只有 SRT 字幕文档可以合并为 SRT');
      cues = mergeSrtParts(parsed, parameters.deduplicate !== 'no');
      content = renderSrt(cues);
    } else {
      const separator = parameters.separator === 'line' ? '\n' : parameters.separator === 'rule' ? '\n\n---\n\n' : '\n\n';
      // Subtitle overlap also disappears when the requested document is MD/TXT.
      // Keep headings attached to their source sections without creating cues.
      const seenCues = [];
      const pieces = texts.map((text, index) => {
        let sourceCues = parsed[index];
        if (sourceCues && parameters.deduplicate !== 'no') {
          const previous = seenCues.slice();
          sourceCues = sourceCues.filter(cue => !previous.some(candidate => candidate.text.replace(/\s+/g, ' ').trim() === cue.text.replace(/\s+/g, ' ').trim()
            && candidate.start <= cue.end && cue.start <= candidate.end));
          seenCues.push(...parsed[index]);
        }
        let piece = sourceCues ? sourceCues.map(cue => cue.text).join('\n') : text.trim();
        if (parameters.sectionHeadings === 'numbered') piece = `${format === 'md' ? '## ' : ''}第 ${group[index].index} 部分\n\n${piece}`;
        return piece;
      });
      const title = typeof parameters.title === 'string' ? parameters.title.trim() : '';
      content = `${title ? `${format === 'md' ? '# ' : ''}${title}\n\n` : ''}${pieces.join(separator)}`;
      cues = parsed.filter(Boolean).flat();
    }
    const index = result.length + 1, file = `part-${String(index).padStart(3, '0')}.${format}`;
    await writeDocument(directory, path.basename(file, `.${format}`), content, format, taskId);
    const timeRange = metadataTimeRange(group, cues);
    result.push({index, file, label: `第 ${index} 组`, sourceIndices: mergedSourceIndices(group), ...(timeRange ? {timeRange} : {})});
  }
  throwIfCancelled(taskId);
  await fs.promises.writeFile(manifestPath, JSON.stringify({version: 1, kind: 'document-groups', sourceName: input.name || '', items: result}, null, 2));
  return {path: directory, type: 'document', format, collection: true, itemCount: result.length, outputPort: 'output'};
}
async function executeCollectionItem({input, workDir, taskId, parameters = {}}) {
  throwIfCancelled(taskId);
  const format = formatParameter(parameters, ['md', 'txt', 'srt'], 'md');
  const index = integerParameter(parameters.index, 1, 1, 100, '集合项序号');
  const items = await readDocumentCollection(input), item = items.find(item => item.index === index);
  if (!item) throw new Error(`集合中不存在第 ${index} 项`);
  let content = normalizeText((await readDocument(item.path, 2 * 1024 * 1024)).toString('utf8'));
  const sourceFormat = path.extname(item.file).slice(1).toLowerCase();
  if (format === 'srt') {
    if (sourceFormat !== 'srt') throw new Error('普通文本不能直接输出为 SRT 字幕');
    content = renderSrt(parseSrt(content));
  } else if (sourceFormat === 'srt') content = parseSrt(content).map(cue => cue.text).join('\n');
  const artifact = await writeDocument(workDir, 'output', content, format, taskId);
  return {...artifact, sourceIndices: item.sourceIndices, ...(item.timeRange ? {timeRange: item.timeRange} : {})};
}

module.exports = {executeTextInput, executeParseDocument, executeGroupDocuments, executeCollectionItem,
  readDocumentCollection, readDocument, noLinks, integerParameter, formatParameter, outputDirectory,
  writeDocument, parseSrt, renderSrt, inspectOfficeArchive, MAX_DOCUMENT_BYTES};
