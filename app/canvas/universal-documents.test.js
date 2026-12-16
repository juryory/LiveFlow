const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ExcelJS = require('exceljs');
const {executeTextInput, executeParseDocument, executeGroupDocuments, executeCollectionItem, readDocumentCollection, parseSrt} = require('./universal-documents');
const {executeIterateLlm} = require('./universal-iteration');
const {requestCancel, clearCancel} = require('../../utils/cancellation');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-universal-documents-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-universal-documents-/);
    fs.rmSync(root, {recursive: true, force: true});
  });
  const upload = (name, text) => {const file = path.join(root, name);fs.writeFileSync(file, text);return {path: file, name, format: path.extname(name).slice(1), type: 'document', collection: false};};
  const work = name => path.join(root, name);
  const collection = (texts, format = 'md', metadata = []) => {
    const directory = work('collection');fs.mkdirSync(directory);
    const items = texts.map((text, position) => {
      const file = `part-${position + 1}.${format}`;fs.writeFileSync(path.join(directory, file), text);
      return {index: position + 1, file, label: `段 ${position + 1}`, ...metadata[position]};
    });
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({version: 1, items}));
    return {path: directory, name: '材料集合', type: 'document', format, collection: true};
  };
  return {root, upload, work, collection};
}
const textOf = artifact => fs.readFileSync(artifact.path, 'utf8');
const cue = (index, start, end, text) => `${index}\n00:00:${start} --> 00:00:${end}\n${text}`;

test('text input writes real Unicode document artifacts and rejects empty text or unsupported formats', async t => {
  const f = fixture(t);
  const artifact = await executeTextInput({workDir: f.work('text'), parameters: {text: '你好 😀\r\n第二行', outputFormat: 'md'}});
  assert.deepEqual({...artifact, path: undefined}, {path: undefined, type: 'document', format: 'md', collection: false, outputPort: 'output'});
  assert.equal(textOf(artifact), '你好 😀\n第二行');
  await assert.rejects(executeTextInput({workDir: f.work('empty'), parameters: {text: '  '}}), /请输入/);
  await assert.rejects(executeTextInput({workDir: f.work('bad'), parameters: {text: 'x', outputFormat: 'srt'}}), /格式/);
});

test('static parsing supports HTML, JSON, CSV, text, Markdown and subtitles without preserving active HTML', async t => {
  const f = fixture(t);
  const html = f.upload('page.html', '<html><head><title>不提取</title></head><body><h1>标题</h1><p>内容 &amp; 示例 <strong>重点</strong></p><script>fetch("https://example.invalid")</script><iframe src="https://example.invalid">隐藏</iframe></body></html>');
  const parsedHtml = await executeParseDocument({input: html, workDir: f.work('html')});
  assert.match(textOf(parsedHtml), /# 标题/);assert.match(textOf(parsedHtml), /内容 & 示例 \*\*重点\*\*/);
  assert.doesNotMatch(textOf(parsedHtml), /fetch|iframe|不提取|隐藏/);
  const csv = f.upload('rows.csv', '\uFEFF姓名,备注,年龄\r\n小李,"含,逗号",28\r\n小王,第二行,30\r\n小赵,第三行,31');
  const parsedCsv = await executeParseDocument({input: csv, workDir: f.work('csv'), parameters: {columns: '姓名,年龄', maxRows: 2}});
  assert.equal(textOf(parsedCsv), '| 姓名 | 年龄 |\n| --- | --- |\n| 小李 | 28 |\n| 小王 | 30 |');
  await assert.rejects(executeParseDocument({input: csv, workDir: f.work('missing'), parameters: {columns: '不存在'}}), /找不到提取列/);
  const json = f.upload('array.json', JSON.stringify([{name: 'A', count: 0}, {name: 'B', count: 2}]));
  assert.match(textOf(await executeParseDocument({input: json, workDir: f.work('json'), parameters: {outputFormat: 'txt', maxRows: 1}})), /name\tcount\nA\t0/);
  const object = f.upload('object.json', '{"enabled":true}');
  assert.match(textOf(await executeParseDocument({input: object, workDir: f.work('object')})), /^```json/);
  for (const extension of ['txt', 'md']) {
    const input = f.upload(`original.${extension}`, '# 原文\n完整正文');
    assert.equal(textOf(await executeParseDocument({input, workDir: f.work(extension)})), '# 原文\n完整正文');
  }
  const srt = f.upload('subtitle.srt', cue(1, '01,000', '02,000', '说话内容'));
  assert.equal(textOf(await executeParseDocument({input: srt, workDir: f.work('srt')})), '说话内容');
  await assert.rejects(executeParseDocument({input: csv, workDir: f.work('limit'), parameters: {maxRows: 10001}}), /10000/);
});

test('Office parsing reads named or indexed XLSX sheets, cached formula values and DOCX paragraphs', async t => {
  const f = fixture(t), workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('首页').addRows([['名字', '数量'], ['首表', 1]]);
  workbook.addWorksheet('数据').addRows([['名字', '数量', '备注'], ['小李', {formula: '1+2', result: 3}, {text: '链接文字', hyperlink: 'https://example.invalid'}], ['小王', 4, '其余']]);
  const xlsx = f.upload('table.xlsx', await workbook.xlsx.writeBuffer());
  for (const selector of ['数据', '2']) {
    const parsed = await executeParseDocument({input: xlsx, workDir: f.work(`sheet-${selector}`), parameters: {sheet: selector, columns: '名字,数量', maxRows: 1}});
    assert.equal(textOf(parsed), '| 名字 | 数量 |\n| --- | --- |\n| 小李 | 3 |');
  }
  assert.match(textOf(await executeParseDocument({input: xlsx, workDir: f.work('first')})), /首表/);
  await assert.rejects(executeParseDocument({input: xlsx, workDir: f.work('missing-sheet'), parameters: {sheet: '不存在'}}), /工作表/);
  const JSZip = require('jszip'), zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word 正文</w:t></w:r></w:p></w:body></w:document>');
  const docx = f.upload('document.docx', await zip.generateAsync({type: 'nodebuffer'}));
  assert.equal(textOf(await executeParseDocument({input: docx, workDir: f.work('docx')})), 'Word 正文');
  zip.file('oversized.xml', '0'.repeat(2 * 1024 * 1024));
  const bomb = f.upload('bomb.docx', await zip.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'}));
  await assert.rejects(executeParseDocument({input: bomb, workDir: f.work('bomb')}), /解压内容过大/);
});

test('adjacent grouping keeps the remainder, source indices, time metadata and explicit collection extraction', async t => {
  const f = fixture(t);
  const input = f.collection(['一', '二', '三', '四', '五'], 'md', Array.from({length: 5}, (_, index) => ({sourceIndices: [index + 11], timeRange: {start: index * 10, end: index * 10 + 9, unit: 'ms'}})));
  const artifact = await executeGroupDocuments({input, workDir: f.work('grouped'), parameters: {groupSize: 2, title: '标题', sectionHeadings: 'numbered'}});
  assert.equal(artifact.collection, true);assert.equal(artifact.itemCount, 3);
  const items = await readDocumentCollection(artifact);
  assert.deepEqual(items.map(item => item.sourceIndices), [[11, 12], [13, 14], [15]]);
  assert.deepEqual(items[0].timeRange, {start: 0, end: 19, unit: 'ms'});
  assert.match(fs.readFileSync(items[2].path, 'utf8'), /第 5 部分\n\n五/);
  const single = await executeCollectionItem({input: artifact, workDir: f.work('single'), parameters: {index: 2, outputFormat: 'txt'}});
  assert.match(textOf(single), /三/);assert.doesNotMatch(textOf(single), /五/);assert.deepEqual(single.sourceIndices, [13, 14]);
  await assert.rejects(executeCollectionItem({input: artifact, workDir: f.work('fake-srt'), parameters: {outputFormat: 'srt'}}), /不能直接输出/);
  const all = await executeGroupDocuments({input, workDir: f.work('all'), parameters: {groupSize: 0}});
  assert.equal(all.itemCount, 1);
  await assert.rejects(executeCollectionItem({input: artifact, workDir: f.work('absent'), parameters: {index: 4}}), /不存在/);
});

test('subtitle grouping deduplicates matching overlapping boundary cues, retains later speech and produces valid SRT despite headings', async t => {
  const f = fixture(t);
  const input = f.collection([
    [cue(1, '01,000', '02,000', '你好'), cue(2, '03,000', '04,000', '交叠句')].join('\n\n'),
    [cue(1, '03,500', '04,500', '交叠句'), cue(2, '05,000', '06,000', '你好')].join('\n\n')
  ], 'srt');
  const output = await executeGroupDocuments({input, workDir: f.work('srt-groups'), parameters: {outputFormat: 'srt', sectionHeadings: 'numbered', title: '不能破坏字幕'}});
  const items = await readDocumentCollection(output), result = fs.readFileSync(items[0].path, 'utf8');
  const cues = parseSrt(result);
  assert.deepEqual(cues.map(item => item.text), ['你好', '交叠句', '你好']);
  assert.deepEqual(items[0].timeRange, {start: 1000, end: 6000, unit: 'ms'});
  assert.equal(cues[1].end, 4500);assert.doesNotMatch(result, /部分|不能破坏/);
  const keep = await executeGroupDocuments({input, workDir: f.work('srt-keep'), parameters: {outputFormat: 'srt', deduplicate: 'no'}});
  assert.equal(parseSrt(fs.readFileSync((await readDocumentCollection(keep))[0].path, 'utf8')).length, 4);
  const markdown = await executeGroupDocuments({input, workDir: f.work('srt-md')});
  const markdownText = fs.readFileSync((await readDocumentCollection(markdown))[0].path, 'utf8');
  assert.equal(markdownText.match(/交叠句/g).length, 1);assert.equal(markdownText.match(/你好/g).length, 2);
  const extracted = await executeCollectionItem({input: output, workDir: f.work('srt-single'), parameters: {outputFormat: 'srt'}});
  assert.equal(parseSrt(textOf(extracted)).length, 3);
});

test('collection and parsing reject traversal manifests, directories and oversized input before reading content', async t => {
  const f = fixture(t), input = f.collection(['内容']);
  fs.writeFileSync(path.join(input.path, 'manifest.json'), JSON.stringify({version: 1, items: [{index: 1, file: '../outside.md'}]}));
  await assert.rejects(executeCollectionItem({input, workDir: f.work('traversal')}));
  await assert.rejects(executeParseDocument({input: {path: input.path, format: 'txt'}, workDir: f.work('directory')}), /不可读取/);
  const huge = f.upload('huge.txt', '');fs.truncateSync(huge.path, 32 * 1024 * 1024 + 1);
  await assert.rejects(executeParseDocument({input: huge, workDir: f.work('huge')}), /过大/);
});

function mockModel(f, options = {}) {
  const calls = [];let active = 0, maximum = 0;
  const execute = async args => {
    const index = Number(path.basename(args.workDir).replace('part-', ''));
    calls.push(args);active++;maximum = Math.max(maximum, active);
    try {
      await new Promise(resolve => setTimeout(resolve, (6 - index) * 3));
      if (options.fail === index) throw new Error('模拟失败');
      if (options.cancel === index) requestCancel(args.taskId);
      const main = path.join(args.workDir, 'output.md'), context = path.join(args.workDir, 'context.json');
      fs.writeFileSync(main, `结果 ${index}`);fs.writeFileSync(context, JSON.stringify({version: 1, kind: 'llm-context', messages: [{role: 'user', content: '不应反复汇总的共享背景'}, {role: 'assistant', content: `旧结果 ${index}`}, {role: 'assistant', content: `上下文 ${index}${options.longContext ? '长'.repeat(650) : ''}`}]}));
      return {outputs: [{path: main, type: 'document', format: 'md', outputPort: 'output'}, {path: context, type: 'document', format: 'json', outputPort: 'context'}]};
    } finally {active--;}
  };
  return {execute, calls, maximum: () => maximum};
}

test('independent iteration limits concurrency, preserves original ordering and metadata, and isolates contexts', async t => {
  const f = fixture(t), input = f.collection(['一', '二', '三', '四', '五'], 'md', [{sourceIndices: [12], timeRange: {start: 1, end: 2, unit: 'ms'}}]);
  const model = mockModel(f), context = f.upload('context.json', '{}'), prompt = f.upload('prompt.md', '共同指令'), attachment = f.upload('attachment.txt', '共同附件');
  const progress = [];t.mock.method(require('../../utils/logger'), 'progress', (...args) => progress.push(args[4]));
  const result = await executeIterateLlm({input, inputs: {context, prompt}, attachments: [attachment], workDir: f.work('iteration'), parameters: {concurrency: 2, prompt: '逐段处理'}, execute: model.execute});
  assert.equal(model.maximum(), 2);assert.equal(result.outputs.length, 2);
  const items = await readDocumentCollection(result.outputs[0]);
  assert.deepEqual(items.map(item => fs.readFileSync(item.path, 'utf8')), ['结果 1', '结果 2', '结果 3', '结果 4', '结果 5']);
  assert.deepEqual(items[0].sourceIndices, [12]);assert.deepEqual(items[0].timeRange, {start: 1, end: 2, unit: 'ms'});
  for (const call of model.calls) {assert.equal(call.inputs.context, context);assert.equal(call.inputs.prompt, prompt);assert.deepEqual(call.attachments, [attachment]);assert.equal(call.parameters.prompt, '逐段处理');assert.equal(call.input.collection, false);}
  const manifest = JSON.parse(fs.readFileSync(path.join(result.outputs[0].path, 'manifest.json')));
  assert.equal(manifest.items.length, 5);assert.ok(manifest.items.every(item => !item.file.endsWith('.json')));
  const contextOutput = JSON.parse(textOf(result.outputs[1]));
  assert.equal(contextOutput.kind, 'llm-context');assert.equal(contextOutput.messages.length, 5);
  assert.match(contextOutput.messages[0].content, /来源 12；集合项 1/);
  assert.ok(contextOutput.messages.every(message => message.role === 'assistant' && !/共享背景|旧结果/.test(message.content)));
  assert.equal(progress.at(-1).completed, 5);assert.ok(progress.at(-1).items.every(item => item.status === 'completed'));
});

test('independent iteration context keeps the most recent complete messages within its character limit', async t => {
  const f = fixture(t), input = f.collection(['一', '二', '三']), model = mockModel(f, {longContext: true});
  const result = await executeIterateLlm({input, workDir: f.work('limited'), parameters: {contextLimit: 1000}, execute: model.execute});
  const context = JSON.parse(textOf(result.outputs[1]));
  assert.equal(context.messages.length, 1);assert.match(context.messages[0].content, /集合项 3/);
  assert.ok(context.messages.reduce((sum, message) => sum + message.content.length, 0) <= 1000);
  assert.equal(context.messages[0].content.match(/长/g).length, 650);
});

test('sequence iteration forces one worker and passes each immediately prior context to the next item', async t => {
  const f = fixture(t), input = f.collection(['一', '二', '三']), model = mockModel(f), initial = f.upload('initial.json', '{}');
  const result = await executeIterateLlm({input, inputs: {context: initial}, workDir: f.work('sequence'), parameters: {mode: 'sequence', concurrency: 10, contextMode: 'full', contextLimit: 1000}, execute: model.execute});
  assert.equal(model.maximum(), 1);assert.equal(model.calls[0].inputs.context, initial);
  assert.match(model.calls[1].inputs.context.path, /part-1[\\/]context.json$/);assert.match(model.calls[2].inputs.context.path, /part-2[\\/]context.json$/);
  assert.equal(JSON.parse(textOf(result.outputs[1])).messages.at(-1).content, '上下文 3');
  assert.ok(model.calls.every(call => call.parameters.contextMode === 'full' && call.parameters.contextLimit === 1000));
});

test('iteration failure and cancellation never publish a success manifest', async t => {
  const f = fixture(t), input = f.collection(['一', '二']);
  for (const kind of ['fail', 'cancel']) {
    const taskId = `universal-documents-${kind}-${Date.now()}`, model = mockModel(f, {[kind]: 1});
    try {
      await assert.rejects(executeIterateLlm({input, workDir: f.work(kind), taskId, parameters: {mode: 'sequence'}, execute: model.execute}), kind === 'fail' ? /模拟失败/ : error => error.cancelled);
      assert.equal(fs.existsSync(path.join(f.work(kind), 'output', 'manifest.json')), false);
      assert.equal(model.calls.length, 1);
    } finally {clearCancel(taskId);}
  }
});
