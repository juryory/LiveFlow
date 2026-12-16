import React, {useEffect, useRef, useState} from 'react';
import {Check, Download, ExternalLink, FolderDown, LoaderCircle, RefreshCw, Square, Upload, Wrench, X} from 'lucide-react';
import {request} from './api';
import './tool-installer.css';

const ACTIVE = new Set(['queued', 'checking', 'downloading', 'extracting', 'verifying']);
const STAGES = {queued: '等待部署', checking: '正在校验安装包', downloading: '正在下载', extracting: '正在解压', verifying: '正在检查工具', completed: '部署完成', failed: '部署失败', cancelled: '已取消'};
const activeJob = job => Boolean(job && ACTIVE.has(job.status));
const MAX_IMPORT_BYTES = 1024 ** 3;
const MAX_IMPORT_FILES = 4;
const defaultSourceId = tool => tool.sources?.length > 1 ? 'auto' : tool.sources?.[0]?.id || '';
const localSourceFor = (tool, selection) => tool.sources?.find(source => source.id === selection)
  || tool.sources?.[0];
const importAccept = source => {
  const localAccepts = (Array.isArray(source?.localFiles) ? source.localFiles : []).flatMap(file => typeof file === 'object' && file.accept ? [file.accept].flat() : []);
  const formats = localAccepts.length ? localAccepts : source?.importFormats || ['exe', 'zip', 'gz'];
  const extensions = (Array.isArray(formats) ? formats : [formats]).flatMap(format => {
    const value = typeof format === 'string' ? format : format.extension || format.format;
    return value ? value.split(',').map(item => item.trim()).filter(Boolean) : [];
  }).map(value => value.startsWith('.') || value.includes('/') ? value : `.${value}`);
  return [...new Set(extensions)].join(',');
};
const localFileHints = (tool, source) => {
  if (source?.localFiles) {
    const files = Array.isArray(source.localFiles) ? source.localFiles : [source.localFiles];
    return files.map(file => typeof file === 'string' ? file : `${file.label || file.name || ''}${file.label && file.name && file.label !== file.name ? `（${file.name}）` : ''}${file.hint ? `：${file.hint}` : ''}`).filter(Boolean);
  }
  if (tool.id === 'ffmpeg') return ['同时选择 ffmpeg 与 ffprobe 两个文件，支持对应版本的 .exe 或 .gz。'];
  if (tool.id === 'chrome') return ['选择对应版本的 chrome-win64.zip 完整安装包。'];
  if (tool.id === 'ytdlp') return ['选择对应版本的 yt-dlp.exe。'];
  if (tool.id === 'deepfilter') return ['选择对应版本的 DeepFilterNet Windows 可执行文件。'];
  return ['选择此下载源对应版本的安装包。'];
};
const bytes = value => {
  if (!Number.isFinite(value) || value < 0) return '0 B';
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
};
const platformLabel = (platform, arch) => `${({win32: 'Windows', darwin: 'macOS', linux: 'Linux'})[platform] || platform || '当前系统'}${arch ? ` · ${arch}` : ''}`;

export default function ToolInstallerPanel({onInstalled, beforeInstall, onActiveChange, onAuthRequired, busy = false}) {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [action, setAction] = useState(null);
  const [sources, setSources] = useState({});
  const [imports, setImports] = useState({});
  const [upload, setUpload] = useState(null);
  const aliveRef = useRef(true);
  const snapshotRef = useRef(null);
  const actionRef = useRef(null);
  const timerRef = useRef(null);
  const inFlightRef = useRef(null);
  const controllerRef = useRef(null);
  const completedRef = useRef(new Set());
  const uploadRef = useRef(null);
  const callbacksRef = useRef({onInstalled, beforeInstall, onActiveChange, onAuthRequired});
  callbacksRef.current = {onInstalled, beforeInstall, onActiveChange, onAuthRequired};

  const reportActive = data => {
    const keys = new Set((data?.tools || []).filter(tool => activeJob(tool.job)).map(tool => tool.settingKey));
    if (actionRef.current?.settingKey) keys.add(actionRef.current.settingKey);
    callbacksRef.current.onActiveChange?.([...keys]);
  };
  const accept = data => {
    snapshotRef.current = data;
    setSnapshot(data);
    reportActive(data);
    for (const tool of data.tools || []) {
      const job = tool.job;
      if (job?.status !== 'completed' || !job.path || !tool.settingKey || completedRef.current.has(job.id)) continue;
      // A later manual path must take precedence over an older completed job.
      if (tool.configuredPath !== job.path) continue;
      completedRef.current.add(job.id);
      callbacksRef.current.onInstalled?.({toolId: tool.id, settingKey: tool.settingKey, path: job.path, job});
    }
  };
  const refresh = () => {
    if (inFlightRef.current) return inFlightRef.current;
    clearTimeout(timerRef.current);
    const controller = new AbortController();
    controllerRef.current = controller;
    const operation = (async () => {
      try {
        const data = await request('/settings/tools', {signal: controller.signal});
        if (!aliveRef.current || controllerRef.current !== controller) return;
        accept(data); setError('');
      } catch (failure) {
        if (!aliveRef.current || controllerRef.current !== controller || failure.name === 'AbortError') return;
        setError(failure.message);
        if (failure.status === 401) callbacksRef.current.onAuthRequired?.();
      } finally {
        if (controllerRef.current !== controller) return;
        inFlightRef.current = null;
        if (aliveRef.current) {
          setLoading(false);
          if (actionRef.current || snapshotRef.current?.tools.some(tool => activeJob(tool.job))) timerRef.current = setTimeout(refresh, 800);
        }
      }
    })();
    inFlightRef.current = operation;
    return operation;
  };
  useEffect(() => {
    aliveRef.current = true;
    refresh();
    return () => {
      aliveRef.current = false;
      clearTimeout(timerRef.current);
      controllerRef.current?.abort();
      controllerRef.current = null;
      inFlightRef.current = null;
      // Once the bytes have arrived the server can finish deploying without this panel.
      if (uploadRef.current && !uploadRef.current.transferred) uploadRef.current.xhr.abort();
      callbacksRef.current.onActiveChange?.([]);
    };
  }, []);

  const changeAction = value => {
    actionRef.current = value;
    setAction(value);
    reportActive(snapshotRef.current);
  };
  const install = async (tool, sourceId) => {
    if (busy || actionRef.current || !sourceId || snapshotRef.current?.tools.some(item => activeJob(item.job))) return;
    if (await callbacksRef.current.beforeInstall?.(tool) === false || !aliveRef.current || actionRef.current
      || snapshotRef.current?.tools.some(item => activeJob(item.job))) return;
    changeAction({toolId: tool.id, settingKey: tool.settingKey, type: 'install'});
    setError('');
    try {
      const response = await request(`/settings/tools/${encodeURIComponent(tool.id)}/install`, {method: 'POST', body: JSON.stringify({sourceId})});
      if (!aliveRef.current) return;
      if (response.job) accept({...snapshotRef.current, tools: snapshotRef.current.tools.map(item => item.id === tool.id ? {...item, job: response.job} : item)});
      await refresh();
    } catch (failure) {
      if (!aliveRef.current) return;
      setError(failure.message);
      if (failure.status === 401) callbacksRef.current.onAuthRequired?.();
    } finally {
      if (aliveRef.current) {changeAction(null); refresh();}
    }
  };
  const cancel = async tool => {
    if (!tool.job?.id || actionRef.current) return;
    changeAction({toolId: tool.id, settingKey: tool.settingKey, type: 'cancel'});
    setError('');
    try {
      const response = await request(`/settings/tools/${encodeURIComponent(tool.id)}/cancel`, {method: 'POST', body: JSON.stringify({jobId: tool.job.id})});
      if (!aliveRef.current) return;
      if (response.job) accept({...snapshotRef.current, tools: snapshotRef.current.tools.map(item => item.id === tool.id ? {...item, job: response.job} : item)});
      await refresh();
    } catch (failure) {
      if (!aliveRef.current) return;
      setError(failure.message);
      if (failure.status === 401) callbacksRef.current.onAuthRequired?.();
    } finally {
      if (aliveRef.current) {changeAction(null); refresh();}
    }
  };
  const updateImport = (toolId, patch) => setImports(current => ({...current, [toolId]: {...current[toolId], ...patch}}));
  const importPackage = async (tool, source) => {
    const files = imports[tool.id]?.files || [];
    if (busy || actionRef.current || !source || !files.length || snapshotRef.current?.tools.some(item => activeJob(item.job))) return;
    if (files.length > MAX_IMPORT_FILES) {updateImport(tool.id, {error: `每次最多选择 ${MAX_IMPORT_FILES} 个文件。`}); return;}
    if (files.some(file => file.size > MAX_IMPORT_BYTES)) {updateImport(tool.id, {error: '单个安装包不能超过 1 GiB。'}); return;}
    if (files.some(file => file.size === 0)) {updateImport(tool.id, {error: '安装包为空，请重新选择文件。'}); return;}
    if (await callbacksRef.current.beforeInstall?.(tool) === false || !aliveRef.current || actionRef.current
      || snapshotRef.current?.tools.some(item => activeJob(item.job))) return;
    changeAction({toolId: tool.id, settingKey: tool.settingKey, type: 'import'});
    updateImport(tool.id, {error: ''});
    setError('');
    const total = files.reduce((sum, file) => sum + file.size, 0);
    setUpload({toolId: tool.id, loaded: 0, total, transferred: false});
    const xhr = new XMLHttpRequest();
    const transfer = {xhr, transferred: false};
    uploadRef.current = transfer;
    const finish = () => {
      if (uploadRef.current === transfer) uploadRef.current = null;
      if (!aliveRef.current) return;
      setUpload(null);
      changeAction(null);
      refresh();
    };
    const fail = (message, status) => {
      if (aliveRef.current) {
        updateImport(tool.id, {error: message});
        if (status === 401) callbacksRef.current.onAuthRequired?.();
      }
      finish();
    };
    xhr.upload.onprogress = event => {
      if (!aliveRef.current) return;
      setUpload({toolId: tool.id, loaded: event.loaded, total: event.lengthComputable ? event.total : total, transferred: false});
    };
    xhr.upload.onload = () => {
      transfer.transferred = true;
      if (aliveRef.current) setUpload({toolId: tool.id, loaded: total, total, transferred: true});
    };
    xhr.onload = () => {
      let response;
      try {response = JSON.parse(xhr.responseText);} catch {response = null;}
      if (xhr.status < 200 || xhr.status >= 300) {fail(response?.error || response?.message || `导入请求失败（${xhr.status}）`, xhr.status); return;}
      if (!response?.job) {fail('服务未返回部署任务，请重新检查工具状态。'); return;}
      if (aliveRef.current) {
        accept({...snapshotRef.current, tools: snapshotRef.current.tools.map(item => item.id === tool.id ? {...item, job: response.job} : item)});
        updateImport(tool.id, {error: ''});
      }
      finish();
    };
    xhr.onerror = () => fail('安装包上传失败，请检查与 LiveFlow 服务的连接后重试。');
    xhr.onabort = () => fail('上传已取消，所选文件已保留，可重新导入。');
    try {
      const form = new FormData();
      form.append('sourceId', source.id);
      for (const file of files) form.append('files', file);
      xhr.open('POST', `/api/canvas/settings/tools/${encodeURIComponent(tool.id)}/import?sourceId=${encodeURIComponent(source.id)}`);
      // The browser supplies the multipart boundary and streams the File objects.
      xhr.send(form);
    } catch (failure) {fail(failure.message || '无法开始上传，请重新选择安装包。');}
  };
  const tools = snapshot?.tools || [];
  const installing = tools.some(tool => activeJob(tool.job)) || Boolean(action);

  return <section className="tool-installer" aria-label="本地工具在线部署">
    <header><FolderDown size={18}/><div><h3>下载或导入本地工具</h3><p>支持国内镜像、官方源与本地安装包；成功后自动保存工具路径。</p></div>{snapshot && <span>{platformLabel(snapshot.platform, snapshot.arch)}</span>}</header>
    {error && <div className="tool-installer-error" role="alert"><span>{error}</span><button type="button" onClick={() => {setLoading(!snapshot); refresh();}} disabled={Boolean(action)}><RefreshCw size={12}/>重新检查</button></div>}
    {loading ? <p className="tool-installer-loading"><LoaderCircle size={15} className="status-spinner"/>正在读取可用工具…</p> : <div className="tool-install-list">{tools.map(tool => {
      const job = tool.job;
      const active = activeJob(job);
      const selectedId = active ? job.sourceId : sources[tool.id] || defaultSourceId(tool);
      const source = tool.sources?.find(item => item.id === selectedId) || tool.sources?.[0];
      const displayedSourceId = tool.sources?.some(item => item.id === selectedId) || selectedId === 'auto' && tool.sources?.length > 1 ? selectedId : source?.id;
      const local = imports[tool.id] || {};
      const localSource = localSourceFor(tool, local.sourceId);
      const uploading = upload?.toolId === tool.id;
      const progress = Number.isFinite(job?.percent) ? Math.max(0, Math.min(100, job.percent)) : null;
      const failed = job?.status === 'failed';
      const deployed = Boolean(tool.installed?.path || job?.status === 'completed');
      const state = uploading ? upload.transferred ? '正在提交部署' : '正在上传' : active ? STAGES[job.status] : deployed ? '已部署' : tool.configuredPath ? '已配置' : '未配置';
      const supported = tool.supported !== false && Boolean(source);
      const currentAction = action?.toolId === tool.id;
      return <article className={`tool-install-card ${active || uploading ? 'is-active' : ''}`} data-tool-id={tool.id} key={tool.id}>
        <div className="tool-install-heading"><Wrench size={15}/><h4>{tool.name}</h4><span className={deployed && !active && !uploading ? 'is-completed' : ''}>{active || uploading ? <LoaderCircle size={10} className="status-spinner"/> : deployed ? <Check size={10}/> : null}{state}</span></div>
        {tool.description && <p className="tool-install-description">{tool.description}</p>}
        {supported ? <div className="tool-install-source"><label><span>下载源</span><select aria-label={`${tool.name}下载源`} value={displayedSourceId} disabled={busy || installing} onChange={event => setSources(current => ({...current, [tool.id]: event.target.value}))}>{tool.sources.length > 1 && <option value="auto">国内优先，官方备用</option>}{tool.sources.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label><span className="tool-install-version">版本 {source.version || '固定版本'}</span>{source.homeUrl && <a href={source.homeUrl} target="_blank" rel="noreferrer" aria-label={`${tool.name}下载源说明`}><ExternalLink size={12}/></a>}</div>
          : <p className="tool-install-unsupported">{tool.unsupportedReason || '当前系统暂无可用的安装包，可继续手动填写路径。'}</p>}
        {uploading && <div className="tool-install-job tool-install-upload" aria-live="polite"><div><strong>{upload.transferred ? '上传完成，正在提交部署任务' : '正在上传安装包'}</strong><span>{bytes(upload.loaded)} / {bytes(upload.total)} · {(upload.total > 0 ? Math.min(100, upload.loaded / upload.total * 100) : 0).toFixed(1)}%</span></div><div className="tool-install-progress" role="progressbar" aria-label={`${tool.name}上传进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={upload.total > 0 ? Math.min(100, upload.loaded / upload.total * 100) : 0}><span style={{width: `${upload.total > 0 ? Math.min(100, upload.loaded / upload.total * 100) : 0}%`}}/></div><p>{upload.transferred ? '安装包已上传，可关闭设置；校验与部署会在后台继续。' : '关闭设置会取消尚未完成的上传。'}</p></div>}
        {job && !uploading && <div className={`tool-install-job ${failed ? 'is-failed' : ''}`} aria-live="polite">
          <div><strong>{STAGES[job.status] || job.status}</strong>{['checking', 'downloading'].includes(job.status) && <span>{bytes(job.downloadedBytes)}{job.totalBytes > 0 ? ` / ${bytes(job.totalBytes)}` : ''}{progress !== null && ` · ${progress.toFixed(1)}%`}</span>}</div>
          {active && <div className={`tool-install-progress ${progress === null ? 'is-indeterminate' : ''}`} role="progressbar" aria-label={`${tool.name}部署进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ?? undefined} aria-valuetext={job.message || STAGES[job.status]}><span style={progress === null ? undefined : {width: `${progress}%`}}/></div>}
          {job.sourceLabel && <p className="tool-install-job-source">来源：{job.localImport ? '本地安装包 · ' : ''}{job.sourceLabel}</p>}
          {(job.error || job.message) && <p>{job.error || job.message}</p>}
          {job.warning && <p className="tool-install-warning">{job.warning}</p>}
        </div>}
        {tool.configuredPath && <p className="tool-install-current"><span>当前路径</span><code>{tool.configuredPath}</code></p>}
        <footer>{uploading ? <button type="button" className="button" disabled={upload.transferred} onClick={() => uploadRef.current?.xhr.abort()} aria-label={`取消上传 ${tool.name}`}><Square size={11}/>取消上传</button>
          : active ? <button type="button" className="button" disabled={busy || Boolean(action)} onClick={() => cancel(tool)} aria-label={`取消部署 ${tool.name}`}>{currentAction ? <LoaderCircle size={12} className="status-spinner"/> : <Square size={11}/>}取消部署</button>
          : <button type="button" className="button" disabled={busy || installing || !supported} onClick={() => install(tool, displayedSourceId)} aria-label={`${tool.name}${failed || job?.status === 'cancelled' ? '重试部署' : '下载并部署'}`}>{currentAction && action.type === 'install' ? <LoaderCircle size={12} className="status-spinner"/> : failed || job?.status === 'cancelled' ? <RefreshCw size={12}/> : <Download size={12}/>} {currentAction && action.type === 'install' ? '正在启动…' : failed || job?.status === 'cancelled' ? '重试部署' : deployed ? '重新部署' : '下载并部署'}</button>}
          {!uploading && !active && <button type="button" className="button" disabled={busy || installing || !supported} aria-label={`导入本地安装包 ${tool.name}`} aria-expanded={Boolean(local.open)} onClick={() => updateImport(tool.id, {open: !local.open})}><Upload size={12}/>导入本地安装包</button>}
          {active && <small>关闭设置后仍会在后台继续。</small>}</footer>
        {local.open && supported && <div className="tool-import-panel">
          <div className="tool-import-heading"><strong>导入本地安装包</strong><button type="button" aria-label={`收起 ${tool.name}本地导入`} disabled={uploading} onClick={() => updateImport(tool.id, {open: false})}><X size={12}/></button></div>
          <label className="tool-import-source"><span>安装包对应版本</span><select aria-label={`${tool.name}本地安装包版本`} value={localSource.id} disabled={busy || installing} onChange={event => updateImport(tool.id, {sourceId: event.target.value, error: ''})}>{tool.sources.map(item => <option key={item.id} value={item.id}>{item.label} · {item.version || '固定版本'}</option>)}</select></label>
          <ul className="tool-import-hints">{localFileHints(tool, localSource).map((hint, index) => <li key={index}>{hint}</li>)}</ul>
          <p className="tool-import-notice">请选择上方对应版本的原始安装包，部署前会校验文件。单个文件最大 1 GiB，最多 {MAX_IMPORT_FILES} 个文件。</p>
          <input type="file" multiple accept={importAccept(localSource)} aria-label={`${tool.name}本地安装包`} disabled={busy || installing} onChange={event => updateImport(tool.id, {files: Array.from(event.target.files || []), error: ''})}/>
          {local.files?.length > 0 && <ul className="tool-import-files">{local.files.map((file, index) => <li key={`${file.name}-${index}`}><span>{file.name}</span><small>{bytes(file.size)}</small></li>)}</ul>}
          {local.error && <p className="tool-import-error" role="alert">{local.error}</p>}
          <button type="button" className="button" disabled={busy || installing || !local.files?.length} onClick={() => importPackage(tool, localSource)} aria-label={`${tool.name}导入并部署`}><Upload size={12}/>导入并部署</button>
        </div>}
      </article>;
    })}{!loading && !error && !tools.length && <p className="tool-installer-loading">当前暂无可在线部署的工具，可手动配置下方路径。</p>}</div>}
    {snapshot?.installRoot && <p className="tool-install-root"><span>部署目录</span><code>{snapshot.installRoot}</code></p>}
  </section>;
}
