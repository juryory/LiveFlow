const fs = require('fs');
const path = require('path');
const axios = require('axios');
const zlib = require('zlib');
const crypto = require('crypto');
const {execFile} = require('child_process');
const {Transform} = require('stream');
const {pipeline} = require('stream/promises');
const yauzl = require('yauzl');

const ACTIVE = new Set(['queued', 'checking', 'downloading', 'extracting', 'verifying']);
const MAX_DOWNLOAD = 1024 * 1024 * 1024;
const MAX_EXTRACTED = 3 * 1024 * 1024 * 1024;
const DEFAULT_HOSTS = ['registry.npmmirror.com', 'cdn.npmmirror.com'];
const RECEIPT = '.liveflow-tool.json';
const clone = value => JSON.parse(JSON.stringify(value));
function fail(message, status = 400) { throw Object.assign(new Error(message), {status}); }
function abortError() { return Object.assign(new Error('已取消工具部署'), {name: 'AbortError'}); }
function checkAbort(signal) { if (signal?.aborted) throw abortError(); }
function waitWithAbort(milliseconds, signal) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const finish = () => {signal?.removeEventListener('abort', abort); resolve();};
    const timer = setTimeout(finish, milliseconds);
    const abort = () => {clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(abortError());};
    signal?.addEventListener('abort', abort, {once: true});
  });
}
function inside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}
function validId(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value); }
function validVersion(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value); }
function safeRelative(value, {directory = false} = {}) {
  if (typeof value !== 'string' || !value || /[\\:\x00-\x1f]/.test(value) || value.startsWith('/')) fail('工具包中包含不安全的文件路径');
  const name = directory ? value.replace(/\/$/, '') : value;
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part)
    || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) fail('工具包中包含不安全的文件路径');
  return parts.join(path.sep);
}
function noSymlinks(target) {
  const absolute = path.resolve(target), parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) fail('工具部署目录不能包含符号链接');
    } catch (error) { if (error.code === 'ENOENT') break; throw error; }
  }
  return absolute;
}
function managedPath(root, ...parts) {
  const target = path.resolve(root, ...parts);
  if (!inside(root, target)) fail('工具部署路径超出管理目录');
  noSymlinks(root); noSymlinks(target);
  return target;
}
function removeManaged(root, target) {
  if (!inside(root, target)) fail('工具清理路径超出管理目录');
  noSymlinks(root); noSymlinks(target);
  if (!fs.existsSync(target)) return;
  const walk = file => {
    const stats = fs.lstatSync(file);
    if (stats.isSymbolicLink()) fail('工具清理目录中包含符号链接');
    if (stats.isDirectory()) for (const name of fs.readdirSync(file)) walk(path.join(file, name));
  };
  walk(target);
  fs.rmSync(path.resolve(target), {recursive: true, force: true, maxRetries: 3, retryDelay: 80});
}
async function commitDirectory(root, from, to, signal) {
  const started = Date.now();
  for (;;) {
    checkAbort(signal);
    managedPath(root, from); managedPath(root, to);
    try {
      fs.renameSync(from, to);
      managedPath(root, to);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || Date.now() - started >= 8000) throw error;
      // A just-closed headless browser or Windows Defender can briefly keep a
      // package file open. Retry only our own validated staging directory.
      await waitWithAbort(200, signal);
    }
  }
}
function urlAllowed(value, hosts) {
  let url;
  try { url = new URL(value); } catch (_) { fail('工具下载地址无效'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || !hosts.includes(url.hostname.toLowerCase())) fail('工具下载地址不在允许的下载源中');
  return url;
}
async function openResponse(url, {signal, timeoutMs}) {
  // axios respects an explicitly configured system HTTP(S) proxy. Redirects
  // remain disabled here so every next URL is checked by downloadArtifact.
  const response = await axios.get(url.href, {signal, timeout: timeoutMs, responseType: 'stream', maxRedirects: 0,
    decompress: false, validateStatus: () => true, headers: {'User-Agent': 'LiveFlow-Tool-Installer', 'Accept-Encoding': 'identity'}});
  response.data.statusCode = response.status;
  response.data.headers = response.headers;
  return response.data;
}
async function downloadArtifact(artifact, destination, {signal, progress, open = openResponse, timeoutMs = 30000}) {
  const hosts = artifact.allowedHosts || DEFAULT_HOSTS;
  let url = urlAllowed(artifact.url, hosts), response;
  for (let redirects = 0; ; redirects += 1) {
    checkAbort(signal);
    response = await open(url, {signal, timeoutMs});
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location;
      response.resume();
      if (redirects >= 5 || !location) fail('工具镜像重定向次数过多或地址无效');
      url = urlAllowed(new URL(location, url).href, hosts);
      continue;
    }
    if (response.statusCode !== 200) {response.resume(); fail(`工具镜像下载失败（HTTP ${response.statusCode}）`, 502);}
    break;
  }
  const length = Number(response.headers['content-length']);
  const declared = Number.isSafeInteger(length) && length > 0 ? length : null;
  const maximum = Math.min(artifact.maxDownloadBytes || MAX_DOWNLOAD, MAX_DOWNLOAD);
  if ((declared && declared > maximum) || (artifact.expectedBytes && declared && artifact.expectedBytes !== declared)) {
    response.destroy(); fail('工具镜像文件大小不符合预期');
  }
  if (/\b(text\/html|application\/json)\b/i.test(String(response.headers['content-type'] || ''))) {response.destroy(); fail('工具镜像返回了网页内容，未下载到安装文件');}
  let downloaded = 0;
  const hashes = {sha256: crypto.createHash('sha256'), md5: crypto.createHash('md5')};
  const counter = new Transform({transform(chunk, encoding, callback) {
    downloaded += chunk.length;
    if (downloaded > maximum) return callback(new Error('工具下载文件超过大小限制'));
    for (const hash of Object.values(hashes)) hash.update(chunk);
    progress?.(downloaded, declared || artifact.expectedBytes || null);
    callback(null, chunk);
  }});
  await pipeline(response, counter, fs.createWriteStream(destination, {flags: 'wx'}), {signal});
  checkAbort(signal);
  if (!downloaded || (declared && downloaded !== declared) || (artifact.expectedBytes && downloaded !== artifact.expectedBytes)) fail('工具下载不完整，文件大小不符合预期');
  const sha256 = hashes.sha256.digest('hex'), md5 = hashes.md5.digest('base64');
  if (artifact.sha256 && sha256.toLowerCase() !== artifact.sha256.toLowerCase()) fail('工具文件 SHA-256 校验失败，请重试');
  if (artifact.md5 && md5 !== artifact.md5) fail('工具文件传输校验失败，请重试');
  progress?.(downloaded, declared || downloaded);
  return {bytes: downloaded, sha256, md5};
}
async function limitedCopy(read, destination, maximum, signal, allowEmpty = false) {
  let total = 0;
  const limit = new Transform({transform(chunk, encoding, callback) {
    total += chunk.length;
    callback(total > maximum ? new Error('工具解压内容超过大小限制') : null, chunk);
  }});
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  await pipeline(read, limit, fs.createWriteStream(destination, {flags: 'wx'}), {signal});
  if (!total && !allowEmpty) fail('工具解压结果为空');
  return total;
}
async function extractZip(archive, directory, {signal, maxBytes = MAX_EXTRACTED, maxEntries = 30000} = {}) {
  checkAbort(signal);
  const zip = await new Promise((resolve, reject) => yauzl.open(archive, {lazyEntries: true, strictFileNames: true, validateEntrySizes: true}, (error, value) => error ? reject(error) : resolve(value)));
  return new Promise((resolve, reject) => {
    let failure, ended = false, bytes = 0, entries = 0, active;
    const names = new Set();
    const abort = () => stop(abortError());
    const stop = error => {failure ||= error; active?.destroy(error); zip.close();};
    zip.on('error', stop);
    zip.once('end', () => {ended = true;});
    zip.once('close', () => {
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (!ended) reject(new Error('工具解压中断'));
      else resolve(bytes);
    });
    zip.on('entry', entry => {
      (async () => {
        if (failure) return;
        checkAbort(signal);
        if (++entries > maxEntries) fail('工具包中的文件数量超过限制');
        const isDirectory = entry.fileName.endsWith('/');
        const relative = safeRelative(entry.fileName, {directory: isDirectory});
        const normalized = relative.toLowerCase();
        if (names.has(normalized)) fail('工具包中包含重复文件路径');
        names.add(normalized);
        const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
        const kind = mode & 0xf000;
        if ((kind && kind !== 0x8000 && kind !== 0x4000) || (kind === 0x4000 && !isDirectory) || (entry.generalPurposeBitFlag & 1)) fail('工具包中包含符号链接、特殊文件或加密内容');
        if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || bytes + entry.uncompressedSize > maxBytes) fail('工具解压内容超过大小限制');
        const target = managedPath(directory, relative);
        if (isDirectory) fs.mkdirSync(target, {recursive: true});
        else {
          active = await new Promise((resolveStream, rejectStream) => zip.openReadStream(entry, (error, stream) => error ? rejectStream(error) : resolveStream(stream)));
          const count = await limitedCopy(active, target, maxBytes - bytes, signal, true);
          if (count !== entry.uncompressedSize) fail('工具解压文件大小不符合预期');
          bytes += count; active = null;
        }
        if (!failure) zip.readEntry();
      })().catch(stop);
    });
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) abort(); else zip.readEntry();
  });
}
async function extractArtifact(artifact, archive, directory, signal) {
  const executable = managedPath(directory, safeRelative(artifact.executable));
  const maximum = Math.min(artifact.maxExtractedBytes || MAX_EXTRACTED, MAX_EXTRACTED);
  if (artifact.format === 'zip') await extractZip(archive, directory, {signal, maxBytes: maximum, maxEntries: artifact.maxEntries || 30000});
  else if (artifact.format === 'gzip') {
    const decompressor = zlib.createGunzip();
    const input = fs.createReadStream(archive);
    input.once('error', error => decompressor.destroy(error));
    input.pipe(decompressor);
    try {await limitedCopy(decompressor, executable, maximum, signal);}
    finally {input.destroy(); decompressor.destroy();}
  } else if (artifact.format === 'raw') await limitedCopy(fs.createReadStream(archive), executable, maximum, signal);
  else fail('不支持的工具压缩格式');
  checkAbort(signal);
  const stats = fs.lstatSync(executable);
  if (!stats.isFile() || stats.isSymbolicLink() || !stats.size) fail('工具包中没有有效的可执行文件');
  if (executable.toLowerCase().endsWith('.exe')) {
    const descriptor = fs.openSync(executable, 'r');
    try {const header = Buffer.alloc(2); fs.readSync(descriptor, header, 0, 2, 0); if (header.toString('ascii') !== 'MZ') fail('工具文件不是有效的 Windows 可执行文件');}
    finally {fs.closeSync(descriptor);}
  } else if (process.platform !== 'win32' && artifact.verifyKind !== 'file') fs.chmodSync(executable, 0o755);
  return executable;
}
async function verifyExecutable(executable, artifact, signal) {
  checkAbort(signal);
  let output;
  if (artifact.verifyKind === 'file') return '文件校验完成';
  if (artifact.verifyKind === 'chrome') {
    let browser, child;
    const abortBrowser = () => {browser?.close().catch(() => {});};
    try {
      browser = await require('puppeteer-core').launch({executablePath: executable, headless: true, timeout: 20000, protocolTimeout: 20000,
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
        args: ['--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check']});
      child = browser.process?.();
      signal?.addEventListener('abort', abortBrowser, {once: true});
      checkAbort(signal);
      output = await browser.version();
    } finally {
      signal?.removeEventListener('abort', abortBrowser);
      if (browser) await browser.close();
      if (child && child.exitCode === null && child.signalCode === null) await new Promise(resolve => {
        const finish = () => {clearTimeout(timer); child.removeListener('exit', finish); resolve();};
        const timer = setTimeout(finish, 3000);
        child.once('exit', finish);
      });
    }
  } else {
    if (!Array.isArray(artifact.verifyArgs) || !artifact.verifyArgs.length || artifact.verifyArgs.some(value => typeof value !== 'string')) fail('工具缺少固定的验证命令');
    output = await new Promise((resolve, reject) => execFile(executable, artifact.verifyArgs, {timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true, signal}, (error, stdout, stderr) => error ? reject(new Error('工具启动验证失败，请检查系统兼容性')) : resolve(`${stdout}\n${stderr}`)));
  }
  checkAbort(signal);
  if (artifact.verifyPattern && !new RegExp(artifact.verifyPattern, 'i').test(output)) fail('工具版本验证不符合预期');
  return String(output || '').trim().slice(0, 600);
}

function validateArtifact(artifact, {local = false} = {}) {
  if (!['raw', 'gzip', 'zip'].includes(artifact.format)) fail('工具安装清单格式无效');
  safeRelative(artifact.executable);
  if (!local) urlAllowed(artifact.url, artifact.allowedHosts || DEFAULT_HOSTS);
  if (artifact.expectedBytes !== undefined && (!Number.isSafeInteger(artifact.expectedBytes) || artifact.expectedBytes <= 0)) fail('工具安装清单大小无效');
  if (artifact.sha256 && !/^[a-f0-9]{64}$/i.test(artifact.sha256)) fail('工具安装清单校验值无效');
  if (artifact.md5 && (!/^[A-Za-z0-9+/]{22}==$/.test(artifact.md5) || Buffer.from(artifact.md5, 'base64').length !== 16)) fail('工具安装清单校验值无效');
  if (local && !artifact.sha256 && !artifact.md5) fail('该安装包缺少可信校验值，不能导入');
  return artifact;
}
function localVariant(base, variant) {
  // Compressed and raw packages have distinct hashes. Never inherit a digest
  // from a different representation when the catalog supplies an alternative.
  const artifact = {...base, sha256: undefined, md5: undefined, expectedBytes: undefined, ...variant};
  if (artifact.executable !== base.executable) fail('本地安装清单组件路径不匹配');
  return validateArtifact(artifact, {local: true});
}
function matchesDigest(artifact, file) {
  return (!artifact.expectedBytes || artifact.expectedBytes === file.bytes)
    && (!artifact.sha256 || artifact.sha256.toLowerCase() === file.sha256)
    && (!artifact.md5 || artifact.md5 === file.md5);
}
function matchesFormat(artifact, header) {
  if (artifact.format === 'gzip') return header.length >= 3 && header[0] === 0x1f && header[1] === 0x8b && header[2] === 8;
  if (artifact.format === 'zip') return header.length >= 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 3 && header[3] === 4;
  return !artifact.executable.toLowerCase().endsWith('.exe') || header.subarray(0, 2).toString('ascii') === 'MZ';
}
async function inspectLocal(file, maximum, signal, progress) {
  checkAbort(signal); noSymlinks(file);
  const initial = fs.lstatSync(file);
  if (!initial.isFile() || !initial.size || initial.size > maximum) fail('本地安装包为空或超过大小限制');
  const hashes = {sha256: crypto.createHash('sha256'), md5: crypto.createHash('md5')};
  let bytes = 0, header = Buffer.alloc(0);
  const stream = fs.createReadStream(file);
  const abort = () => stream.destroy(abortError());
  signal.addEventListener('abort', abort, {once: true});
  try {
    for await (const chunk of stream) {
      checkAbort(signal); bytes += chunk.length;
      if (bytes > maximum) fail('本地安装包超过大小限制');
      if (header.length < 4) header = Buffer.concat([header, chunk]).subarray(0, 4);
      Object.values(hashes).forEach(hash => hash.update(chunk));
      progress?.(bytes);
    }
  } finally {signal.removeEventListener('abort', abort); stream.destroy();}
  checkAbort(signal); noSymlinks(file);
  const current = fs.lstatSync(file);
  if (!current.isFile() || current.size !== bytes || initial.size !== bytes || initial.ino !== current.ino || initial.mtimeMs !== current.mtimeMs) fail('本地安装包在校验过程中发生变化');
  return {bytes, header, sha256: hashes.sha256.digest('hex'), md5: hashes.md5.digest('base64')};
}

function incomingDirectory(root, value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) fail('本地安装包上传目录无效');
  const incoming = managedPath(root, '.incoming'), directory = path.resolve(value);
  if (!inside(incoming, directory)) fail('本地安装包上传目录超出管理范围');
  noSymlinks(directory);
  if (!fs.lstatSync(directory).isDirectory()) fail('本地安装包上传目录无效');
  return directory;
}
function removeIncoming(root, directory) {
  const validated = incomingDirectory(root, directory);
  // Remove links themselves, never their targets. This also cleans a rejected
  // malicious upload while keeping every operation inside this request folder.
  const remove = target => {
    if (!inside(validated, target) && target !== validated) fail('本地安装包清理路径无效');
    const stats = fs.lstatSync(target);
    if (stats.isSymbolicLink()) fs.unlinkSync(target);
    else if (stats.isDirectory()) {
      for (const name of fs.readdirSync(target)) remove(path.join(target, name));
      fs.rmdirSync(target);
    } else fs.unlinkSync(target);
  };
  remove(validated);
}

class ToolInstaller {
  constructor({rootDir, tools = [], getSetting = () => '', saveSettings = () => {}, platform = process.platform, arch = process.arch,
    openResponse: open = openResponse, verify = verifyExecutable, timeoutMs = 20 * 60 * 1000} = {}) {
    if (typeof rootDir !== 'string' || !rootDir) fail('缺少工具管理目录');
    this.rootDir = path.resolve(rootDir); this.tools = tools; this.getSetting = getSetting; this.saveSettings = saveSettings;
    this.platform = platform; this.arch = arch; this.open = open; this.verify = verify; this.timeoutMs = timeoutMs;
    this.jobs = new Map(); this.active = null;
  }
  supports(tool, source) {
    const current = `${this.platform}-${this.arch}`;
    return (!tool.platforms || tool.platforms.includes(current)) && (!source.platforms || source.platforms.includes(current))
      && (!source.platform || source.platform === this.platform) && (!source.arch || source.arch === this.arch);
  }
  artifacts(source) {
    const raw = source.artifacts || [source];
    if (!Array.isArray(raw) || !raw.length || raw.length > 10) fail('工具安装清单无效');
    return raw.map(item => {
      const artifact = {...source, ...item}; delete artifact.artifacts; delete artifact.localArtifacts;
      return validateArtifact(artifact);
    });
  }
  localGroups(source) {
    const artifacts = this.artifacts(source);
    const groups = [artifacts.map(artifact => {
      const choices = [];
      if (artifact.sha256 || artifact.md5) choices.push(validateArtifact(artifact, {local: true}));
      if (artifact.local !== undefined && (!Array.isArray(artifact.local) || artifact.local.length > 10)) fail('本地安装清单无效');
      for (const alternative of artifact.local || []) choices.push(localVariant(artifact, alternative));
      return choices;
    })];
    if (source.localArtifacts !== undefined) {
      if (!Array.isArray(source.localArtifacts) || source.localArtifacts.length !== artifacts.length) fail('本地安装清单组件数量无效');
      groups.push(source.localArtifacts.map((alternative, index) => [localVariant(artifacts[index], alternative)]));
    }
    const usable = groups.filter(group => group.every(choices => choices.length));
    if (!usable.length) fail('该安装包缺少可信校验值，不能导入');
    return usable;
  }
  installed(tool, source) {
    try {
      if (!validId(tool.id) || !validVersion(source.version)) return null;
      const directory = managedPath(this.rootDir, tool.id, source.version);
      const file = managedPath(directory, RECEIPT);
      if (!fs.existsSync(file)) return null;
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
      const artifacts = this.artifacts(source), executable = artifacts[0].executable;
      if (receipt.toolId !== tool.id || receipt.version !== source.version || receipt.executable !== executable) return null;
      if (receipt.sourceId !== source.id) {
        const compatible = this.localGroups(source).some(group => receipt.artifacts?.length === group.length && group.every(choices => {
          const entry = receipt.artifacts.find(item => item.executable === choices[0].executable);
          return entry && choices.some(choice => (choice.sha256 || choice.md5)
            && (!choice.sha256 || choice.sha256.toLowerCase() === entry.sha256?.toLowerCase())
            && (!choice.md5 || choice.md5 === entry.md5));
        }));
        if (!compatible) return null;
      }
      for (const artifact of artifacts) {
        const stats = fs.lstatSync(managedPath(directory, safeRelative(artifact.executable)));
        if (!stats.isFile() || stats.isSymbolicLink() || !stats.size) return null;
      }
      const target = managedPath(directory, safeRelative(executable));
      return {...receipt, path: target};
    } catch (_) {return null;}
  }
  snapshot() {
    return {platform: this.platform, arch: this.arch, installRoot: this.rootDir, tools: this.tools.map(tool => {
      const sources = (tool.sources || []).filter(source => this.supports(tool, source));
      const installed = sources.map(source => this.installed(tool, source)).filter(Boolean).sort((a, b) => String(b.installedAt).localeCompare(a.installedAt))[0] || null;
      return {id: tool.id, name: tool.name, description: tool.description, settingKey: tool.settingKey,
        supported: Boolean(sources.length), unsupportedReason: sources.length ? null : tool.unsupportedReason || '当前系统暂无可自动部署版本，请手动配置路径',
        sources: sources.map(source => ({id: source.id, label: source.label, version: source.version, sourceType: source.sourceType,
          localFiles: source.localFiles ? clone(source.localFiles) : undefined, importFormats: source.importFormats ? clone(source.importFormats) : undefined,
          homeUrl: source.homeUrl, url: source.url || source.artifacts?.[0]?.url,
          expectedBytes: this.artifacts(source).reduce((sum, item) => sum + (item.expectedBytes || 0), 0)})),
        configuredPath: String(this.getSetting(tool.settingKey) || ''), job: this.jobs.has(tool.id) ? clone(this.jobs.get(tool.id).job) : null, installed};
    })};
  }
  start(toolId, {sourceId} = {}) {
    const {tool, sources} = this.selectSources(toolId, sourceId);
    sources.forEach(source => this.artifacts(source));
    return this.enqueue(tool, sources);
  }
  selectSources(toolId, sourceId) {
    const tool = this.tools.find(item => item.id === toolId);
    if (!tool || !validId(tool.id)) fail('本地工具不存在', 404);
    const sources = (tool.sources || []).filter(item => (sourceId === 'auto' || item.id === sourceId) && this.supports(tool, item));
    if (!sources.length || sources.some(source => !validId(source.id) || !validVersion(source.version))) fail('请选择适用于当前系统的安装来源');
    if (this.active) fail('已有工具正在部署，请完成或取消后再试', 409);
    noSymlinks(this.rootDir);
    return {tool, sources};
  }
  importLocal(toolId, {sourceId, files, uploadRoot} = {}) {
    let directory;
    try {
      directory = incomingDirectory(this.rootDir, uploadRoot);
      const {tool, sources} = this.selectSources(toolId, sourceId);
      if (!Array.isArray(files) || !files.length || files.length > 10) fail('请选择完整的本地安装包（最多 10 个文件）');
      const seen = new Set();
      const validated = files.map(file => {
        if (typeof file?.path !== 'string' || !path.isAbsolute(file.path) || !inside(directory, file.path)) fail('本地安装包路径超出上传目录');
        const target = path.resolve(file.path), key = process.platform === 'win32' ? target.toLowerCase() : target;
        if (seen.has(key)) fail('本地安装包包含重复文件');
        seen.add(key); noSymlinks(target);
        const stats = fs.lstatSync(target);
        if (!stats.isFile() || !stats.size || stats.size > MAX_DOWNLOAD || (file.size !== undefined && file.size !== stats.size)) fail('本地安装包为空、超过大小限制或上传不完整');
        return {path: target, size: stats.size};
      });
      sources.forEach(source => this.localGroups(source));
      return this.enqueue(tool, sources, {files: validated, uploadRoot: directory});
    } catch (error) {
      if (directory) try {removeIncoming(this.rootDir, directory);} catch (_) {}
      throw error;
    }
  }
  enqueue(tool, sources, local) {
    const source = sources[0], artifacts = this.artifacts(source);
    const controller = new AbortController();
    const job = {id: crypto.randomUUID(), toolId: tool.id, sourceId: source.id, sourceLabel: source.label, localImport: Boolean(local),
      status: 'queued', downloadedBytes: 0,
      totalBytes: local ? local.files.reduce((sum, file) => sum + file.size, 0) : artifacts.every(item => item.expectedBytes) ? artifacts.reduce((sum, item) => sum + item.expectedBytes, 0) : null,
      percent: 0, message: local ? '等待校验本地安装包' : '等待部署', attempts: [], createdAt: new Date().toISOString()};
    const entry = {job, controller, local, promise: null};
    this.jobs.set(tool.id, entry); this.active = entry;
    entry.promise = Promise.resolve().then(() => this.run(entry, tool, sources));
    return clone(job);
  }
  cancel(toolId, jobId) {
    const entry = this.jobs.get(toolId);
    if (!entry || entry.job.id !== jobId) fail('工具部署任务不存在', 404);
    if (ACTIVE.has(entry.job.status) && entry.committing) fail('工具正在完成路径保存，请稍候', 409);
    if (ACTIVE.has(entry.job.status)) {entry.job.message = '正在取消部署'; entry.controller.abort();}
    return clone(entry.job);
  }
  async bindLocal(entry, sources) {
    const {job, local, controller} = entry, signal = controller.signal;
    job.status = 'checking'; job.message = '正在校验本地安装包';
    const groups = sources.map(source => ({source, groups: this.localGroups(source)}));
    const allChoices = groups.flatMap(value => value.groups.flat(2));
    const maximum = Math.min(MAX_DOWNLOAD, Math.max(...allChoices.map(choice => choice.maxDownloadBytes || MAX_DOWNLOAD)));
    let completed = 0;
    const files = [];
    for (const file of local.files) {
      const result = await inspectLocal(file.path, maximum, signal, bytes => {
        job.downloadedBytes = completed + bytes;
        job.percent = job.totalBytes ? Math.min(100, job.downloadedBytes / job.totalBytes * 100) : null;
      });
      completed += result.bytes; files.push({...file, ...result});
    }
    for (const {source, groups: options} of groups) for (const group of options) {
      if (group.length !== files.length) continue;
      const used = new Set(), bound = [];
      for (const choices of group) {
        let match;
        for (const artifact of choices) {
          const index = files.findIndex((file, i) => !used.has(i) && file.bytes <= Math.min(artifact.maxDownloadBytes || MAX_DOWNLOAD, MAX_DOWNLOAD)
            && matchesDigest(artifact, file) && matchesFormat(artifact, file.header));
          if (index >= 0) {used.add(index); match = {artifact, file: files[index]}; break;}
        }
        if (!match) break;
        bound.push(match);
      }
      if (bound.length === group.length) return {source, bound};
    }
    fail('本地安装包不符合已登记版本的组件数量、格式、大小或校验值；请导入完整且未经修改的安装包');
  }
  async run(entry, tool, sources) {
    const {job, controller} = entry, signal = controller.signal;
    const timeout = setTimeout(() => {entry.timedOut = true; controller.abort();}, this.timeoutMs);
    const transition = (status, message) => {job.status = status; job.message = message;};
    try {
      checkAbort(signal);
      fs.mkdirSync(this.rootDir, {recursive: true}); noSymlinks(this.rootDir);
      const local = entry.local ? await this.bindLocal(entry, sources) : null;
      const candidates = local ? [local.source] : sources;
      for (let index = 0; index < candidates.length; index += 1) {
        const source = candidates[index];
        checkAbort(signal);
        job.sourceId = source.id; job.sourceLabel = source.label;
        const attempt = {sourceId: source.id, sourceLabel: source.label, status: 'running'}; job.attempts.push(attempt);
        try {
          await this.installAttempt(entry, tool, source, local?.bound);
          attempt.status = 'completed'; return;
        } catch (error) {
          attempt.status = signal.aborted ? 'cancelled' : 'failed'; attempt.error = String(error.message || error).slice(0, 600);
          if (signal.aborted || error.noFallback || index === candidates.length - 1) throw error;
          job.warning = `${source.label || source.id} 部署失败，已切换备用下载源`;
          transition('queued', '当前下载源不可用，正在切换备用源');
        }
      }
    } catch (error) {
      if (signal.aborted && !entry.timedOut) transition('cancelled', '工具部署已取消，原路径保持不变');
      else {
        const detail = String(error.message || '工具部署失败').slice(0, 600);
        transition('failed', entry.timedOut ? '工具部署超时，请重试' : job.attempts.length > 1 ? `所有下载源均部署失败：${detail}` : detail);
        job.error = job.message;
      }
    } finally {
      clearTimeout(timeout);
      if (entry.local) try {removeIncoming(this.rootDir, entry.local.uploadRoot);} catch (_) {job.warning = '上传临时文件未能清理，请检查工具管理目录';}
      job.completedAt = new Date().toISOString();
      if (this.active === entry) this.active = null;
    }
  }
  async installAttempt(entry, tool, source, bound) {
    const {job, controller} = entry, signal = controller.signal;
    const artifacts = bound ? bound.map(item => item.artifact) : this.artifacts(source);
    const transition = (status, message) => {job.status = status; job.message = message;};
    let stage, destination, committed = false;
    try {
      destination = managedPath(this.rootDir, tool.id, source.version);
      const existing = this.installed(tool, source);
      if (existing) {
        transition('verifying', '正在验证已部署版本');
        for (const artifact of artifacts) await this.verify(managedPath(destination, safeRelative(artifact.executable)), artifact, signal);
        checkAbort(signal);
        entry.committing = true;
        try {await this.saveSettings({[tool.settingKey]: existing.path});} catch (error) {error.noFallback = true; throw error;}
        job.path = existing.path; job.percent = 100; transition('completed', '已启用已部署版本');
        return;
      }
      if (fs.existsSync(destination)) throw Object.assign(new Error('该版本目录已存在但缺少有效部署记录，请检查工具管理目录'), {status: 409, noFallback: true});
      stage = managedPath(this.rootDir, '.staging', job.id);
      fs.mkdirSync(stage, {recursive: true});
      const unpacked = managedPath(stage, 'unpacked'); fs.mkdirSync(unpacked);
      const totals = artifacts.map(item => item.expectedBytes || null), completedBytes = [];
      const hashes = [];
      if (!bound) {job.downloadedBytes = 0; job.totalBytes = totals.every(Boolean) ? totals.reduce((sum, value) => sum + value, 0) : null; job.percent = 0;}
      for (let index = 0; index < artifacts.length; index += 1) {
        checkAbort(signal);
        const artifact = artifacts[index], file = managedPath(stage, `download-${index}`);
        let result;
        if (bound) {
          const selected = bound[index];
          // Freeze a validated copy before extraction/execution, and hash that
          // copy again so an upload changed after binding can never be executed.
          await limitedCopy(fs.createReadStream(selected.file.path), file, Math.min(artifact.maxDownloadBytes || MAX_DOWNLOAD, MAX_DOWNLOAD), signal);
          result = await inspectLocal(file, Math.min(artifact.maxDownloadBytes || MAX_DOWNLOAD, MAX_DOWNLOAD), signal);
          if (!matchesDigest(artifact, result) || !matchesFormat(artifact, result.header)) fail('本地安装包在校验后发生变化');
        } else {
          transition('downloading', artifacts.length > 1 ? `正在从${source.label || '下载源'}下载组件 ${index + 1}/${artifacts.length}` : `正在从${source.label || '下载源'}下载`);
          result = await downloadArtifact(artifact, file, {signal, open: this.open, progress: (bytes, total) => {
            if (total) totals[index] = total;
            job.downloadedBytes = completedBytes.reduce((sum, value) => sum + value, 0) + bytes;
            job.totalBytes = totals.every(Boolean) ? totals.reduce((sum, value) => sum + value, 0) : null;
            job.percent = job.totalBytes ? Math.min(100, job.downloadedBytes / job.totalBytes * 100) : null;
          }});
        }
        completedBytes.push(result.bytes); hashes.push({executable: artifact.executable, sha256: result.sha256, md5: result.md5});
        transition('extracting', `正在解压${artifacts.length > 1 ? `组件 ${index + 1}/${artifacts.length}` : '工具文件'}`);
        await extractArtifact(artifact, file, unpacked, signal);
      }
      transition('verifying', '正在验证工具是否可运行');
      for (const artifact of artifacts) await this.verify(managedPath(unpacked, safeRelative(artifact.executable)), artifact, signal);
      checkAbort(signal);
      const receipt = {toolId: tool.id, sourceId: source.id, version: source.version, executable: artifacts[0].executable,
        installedAt: new Date().toISOString(), artifacts: hashes};
      fs.writeFileSync(managedPath(unpacked, RECEIPT), JSON.stringify(receipt, null, 2), {flag: 'wx'});
      const toolDirectory = managedPath(this.rootDir, tool.id); fs.mkdirSync(toolDirectory, {recursive: true});
      managedPath(this.rootDir, destination);
      await commitDirectory(this.rootDir, unpacked, destination, signal); committed = true;
      const executable = managedPath(destination, safeRelative(artifacts[0].executable));
      checkAbort(signal);
      entry.committing = true;
      try {await this.saveSettings({[tool.settingKey]: executable});} catch (error) {error.noFallback = true; throw error;}
      job.path = executable; job.percent = 100; transition('completed', '工具已部署并填入路径');
    } catch (error) {
      if (committed) {
        try {removeManaged(this.rootDir, destination);} catch (_) {job.warning = '新版本文件未能清理，请检查工具管理目录';}
      }
      throw error;
    } finally {
      if (stage) try {removeManaged(this.rootDir, stage);} catch (_) {job.warning = '下载临时文件未能清理，请检查工具管理目录';}
    }
  }
}

module.exports = {ToolInstaller, downloadArtifact, extractZip, extractArtifact, verifyExecutable, safeRelative};
