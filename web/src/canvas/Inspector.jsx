import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { X, Play, Trash2, Download, ExternalLink, FileText, Eye, Save, ArrowDown, ChevronDown, Workflow, Maximize2 } from 'lucide-react';
import { assetArchiveUrl, assetContentUrl, projectPath, request } from './api';
import { describeMedia, formatSize, resolveScriptPorts } from './graph';
import { mediaIcons, StatusBadge } from './CanvasNodes';
import ParameterEditor from './ParameterEditor';
import ProcessingProgress from './ProcessingProgress';
import AttachmentEditor from './AttachmentEditor';
import ArchiveLink from './ArchiveLink';
import CosStatus from './CosStatus';
import {preferredCollectionEntry, previewKind} from './preview-file-types.mjs';
import {outputDirectory} from '../../../shared/file-organization.mjs';
import './file-preview.css';

const LargeFilePreview = lazy(() => import('./FilePreview'));
const FileContentPreview = lazy(() => import('./FilePreview').then(module => ({default: module.FilePreviewContent})));

const defaultInspectorTab = (node) => ['text_input', 'llm', 'vlm', 'iterate_llm', 'refine_llm', 'batch_llm', 'generate_image', 'section_images', 'html_layout'].includes(node?.data.scriptKey) ? '参数' : '节点';

export function AssetEditor({ asset, projectId, busy, onSave, onMessage, onDirtyChange }) {
  const [content, setContent] = useState('');
  const [original, setOriginal] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(true);
  const [largePreview, setLargePreview] = useState(false);
  const [entries, setEntries] = useState([]);
  const [entry, setEntry] = useState('');
  const [entryContent, setEntryContent] = useState('');
  const [entryLoading, setEntryLoading] = useState(false);
  const contentRef = useRef('');
  const originalRef = useRef('');
  const editable = !asset.collection && !asset.url && ['document', 'webpage'].includes(asset.type);
  const dirty = content !== original;
  useEffect(() => { onDirtyChange?.(contentRef.current !== originalRef.current); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!asset.collection) return;
    let stopped = false;
    setError('');
    setLoading(true);
    request(`${projectPath(projectId)}/assets/${encodeURIComponent(asset.id)}/content`)
      .then((value) => { if (!stopped) { setEntries(value.files || []); setEntry(preferredCollectionEntry(value.files, asset.format)); setEntryContent(''); } })
      .catch((failure) => { if (!stopped) setError(failure.message); })
      .finally(() => {if (!stopped) setLoading(false);});
    return () => { stopped = true; };
  }, [projectId, asset.id, asset.collection, asset.format]);
  useEffect(() => {
    if (!entry) return;
    let stopped = false;
    setEntryContent('');
    setEntryLoading(false);
    if (!['markdown', 'html', 'text'].includes(previewKind(entry))) return;
    setEntryLoading(true);
    request(`${projectPath(projectId)}/assets/${encodeURIComponent(asset.id)}/text?file=${encodeURIComponent(entry)}`)
      .then((value) => { if (!stopped) setEntryContent(value.content); })
      .catch((failure) => { if (!stopped) setError(failure.message); })
      .finally(() => {if (!stopped) setEntryLoading(false);});
    return () => { stopped = true; };
  }, [projectId, asset.id, entry]);
  useEffect(() => {
    let stopped = false;
    setError('');
    contentRef.current = '';
    originalRef.current = '';
    setContent('');
    setOriginal('');
    setPreview(true);
    if (!editable) return;
    setLoading(true);
    request(`${projectPath(projectId)}/assets/${encodeURIComponent(asset.id)}/text`)
      .then((value) => { if (!stopped) { contentRef.current = value.content; originalRef.current = value.content; setContent(value.content); setOriginal(value.content); } })
      .catch((failure) => { if (!stopped) setError(failure.message); })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, [projectId, asset.id, editable]);
  const source = asset.url || assetContentUrl(projectId, asset.id);
  const kind = previewKind(`file.${asset.format || ''}`, asset.type);
  const richDocument = kind === 'markdown' || kind === 'html';
  const changeContent = (next) => {
    contentRef.current = next;
    setContent(next);
    onDirtyChange?.(next !== originalRef.current);
  };
  const save = async () => {
    const savedContent = contentRef.current;
    try {
      await onSave(asset.id, savedContent);
      originalRef.current = savedContent;
      setOriginal(savedContent);
      onDirtyChange?.(contentRef.current !== savedContent);
      onMessage('内容已保存，依赖此素材的处理节点已标记为待更新');
    } catch { /* Parent displays the request error. */ }
  };
  return <div className="asset-editor">
    <div className="asset-meta"><button type="button" className="asset-preview-open" aria-label={`预览文件 ${asset.name}`} title="点击打开大窗口预览" onClick={() => setLargePreview(true)}><strong>{asset.name}</strong><Maximize2 size={13}/></button><small>{describeMedia(asset)} {formatSize(asset.size)}</small></div>
    <button type="button" className="button asset-preview-expand" onClick={() => setLargePreview(true)}><Maximize2 size={13}/>大窗口预览</button>
    {asset.collection ? <><div className="collection-note"><FileText size={28} /><p>共 {entries.length} 份文件，可继续连接到接受集合的处理节点。</p></div>{error && <p className="inline-error">{error}</p>}{entries.length > 0 && <><select className="collection-select" aria-label="选择集合文件" value={entry} onChange={(event) => { setError(''); setEntry(event.target.value); }}><option value="">选择文件以查看内容</option>{entries.map((file) => <option value={file.name} key={file.name}>{file.name}</option>)}</select>{entry && <><button type="button" className="asset-entry-preview-open" onClick={() => setLargePreview(true)}>{entry} · 大窗口预览</button>{entryLoading ? <p className="muted">正在读取文件…</p> : !error && <Suspense fallback={<p className="muted">正在加载预览…</p>}><FileContentPreview asset={asset} projectId={projectId} content={entryContent} entry={entry} compact/></Suspense>}</>}</>}</>
      : asset.url ? <div className="link-preview"><ExternalLink size={26} /><a href={asset.url} target="_blank" rel="noreferrer">{asset.url}</a><p>链接作为参考素材保存。需参与本地处理时，请导入 HTML 文件。</p></div>
        : asset.type === 'image' ? <img className="asset-preview image-preview" src={source} alt={asset.name} />
          : asset.type === 'video' ? <video className="asset-preview" controls preload="metadata" src={source} />
            : asset.type === 'audio' ? <audio className="audio-preview" controls preload="metadata" src={source} />
              : editable ? <>
                <div className="document-toolbar"><span>{loading ? '读取中…' : dirty ? '有未保存的修改' : `${content.length} 字符`}</span>{richDocument && <button type="button" onClick={() => setPreview((value) => !value)}><Eye size={13} />{preview ? kind === 'markdown' ? '编辑 Markdown' : '编辑源码' : kind === 'markdown' ? '渲染预览' : '预览网页'}</button>}</div>
                {error ? <p className="inline-error">{error}</p> : richDocument && preview
                  ? <div className="asset-document-render"><Suspense fallback={<p className="muted">正在加载预览…</p>}><FileContentPreview asset={asset} projectId={projectId} content={content} compact/></Suspense></div>
                  : <textarea aria-label="素材内容" className="asset-textarea" value={content} onChange={(event) => changeContent(event.target.value)} disabled={busy || loading} spellCheck={false} />}
                {!error && <button className="button save-asset" disabled={busy || !dirty || loading} onClick={save}><Save size={14} />保存内容</button>}
              </> : null}
    {asset.collection ? <ArchiveLink className="button asset-download" href={assetArchiveUrl(projectId, asset.id)} download={`${asset.name}.zip`}><Download size={14}/>打包下载集合</ArchiveLink> : <a className="button asset-download" href={asset.url ? source : `${source}?download=1`} download={asset.url ? undefined : asset.name} target="_blank" rel="noreferrer"><Download size={14} />{asset.url ? '打开原网页' : '下载文件'}</a>}
    {largePreview && <Suspense fallback={<p className="muted">正在打开预览…</p>}><LargeFilePreview asset={asset} projectId={projectId} content={content} loading={loading} error={error} dirty={dirty} entries={entries} initialEntry={entry} onClose={() => setLargePreview(false)}/></Suspense>}
  </div>;
}

export default function Inspector({ node, onReplaceMedia, project, graph, catalog, busy, onClose, onRemove, onRun, onRunFrom, onSave, onMessage, onDirtyChange, onParametersChange, onOutputDirectoriesChange, onOutputCosChange, onUploadCos, promptEditToken, onAttachmentsChange, onUploadAttachments }) {
  const [tab, setTab] = useState(() => defaultInspectorTab(node));
  const [assetId, setAssetId] = useState(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const reportDirty = useCallback((next) => {
    dirtyRef.current = next;
    setDirty(next);
    onDirtyChange(next);
  }, [onDirtyChange]);
  useEffect(() => { onDirtyChange(dirtyRef.current); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {
    const beforeUnload = (event) => { if (dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  useEffect(() => { setTab(defaultInspectorTab(node)); setAssetId(null); }, [node?.id, node?.data.scriptKey]);
  useEffect(() => {if (promptEditToken) setTab('参数');}, [promptEditToken]);
  if (!node) return null;
  const script = resolveScriptPorts(catalog.scripts.find((item) => item.key === node.data.scriptKey), node.data.parameters);
  const runtime = project.runtime?.[node.id] || {};
  const mediaAsset = project.assets.find((item) => item.id === node.data.assetId);
  const outputs = runtime.outputs || [];
  const previewAsset = mediaAsset || outputs.find((item) => item.id === assetId) || outputs[0];
  const Icon = node.kind === 'media' ? mediaIcons[mediaAsset?.type] || FileText : Workflow;
  const title = node.data.label || mediaAsset?.name || script?.label || '节点详情';
  const isCopySource = script?.key === 'text_input' && graph.edges.some(edge =>
    edge.source === node.id && edge.targetHandle === 'copyPrompt' &&
    graph.nodes.some(n => n.id === edge.target && n.data.scriptKey === 'section_images'));
  const copyRules = isCopySource && catalog.scripts.find(s => s.key === 'section_images')
    ?.parameters?.find(f => f.key === 'copyPrompt')?.outputRules;
  const incoming = graph.edges.filter((edge) => edge.target === node.id);
  const canRunFrom = node.kind === 'script' || graph.edges.some((edge) => edge.source === node.id);
  const activeLabel = graph.nodes.filter(candidate => project.runtime?.[candidate.id]?.status === 'running')
    .map(candidate => candidate.data.label || catalog.scripts.find(item => item.key === candidate.data.scriptKey)?.label)
    .filter(Boolean).join('」「');
  const runBlockedReason = dirty ? '当前节点有未保存的参数或内容，请先保存后运行。'
    : busy ? project.run?.status === 'running'
      ? `当前工作流正在运行${activeLabel ? `「${activeLabel}」` : ''}，完成或停止后可从此节点运行。`
      : '素材上传或项目操作正在进行，请完成后再运行。'
    : !canRunFrom ? '连接下游处理节点后，可从此素材开始运行。' : '';
  return <aside className="inspector product-inspector">
    <header><Icon size={18} /><strong title={title}>{title}</strong><button title="关闭面板" onClick={onClose}><X size={17} /></button></header>
    {node.kind === 'script' && <div className="inspector-tabs">{['节点', '参数', '成果'].map((value) => <button key={value} className={tab === value ? 'active' : ''} onClick={() => { if (dirtyRef.current && !window.confirm('修改尚未保存，放弃修改并切换？')) return; setTab(value); }}>{value}{value === '成果' && outputs.length ? ` · ${outputs.length}` : ''}</button>)}</div>}
    <div className="inspector-content">
      {mediaAsset && ['video','audio'].includes(mediaAsset.type) && !mediaAsset.collection &&
        <div className="media-replace">替换素材（保留连线）
          <select aria-label="替换素材" disabled={busy || dirty} value={mediaAsset.id} onChange={event => onReplaceMedia(event.target.value).catch(error => onMessage(error.message))}>
            {project.assets.filter(asset => asset.type === mediaAsset.type && !asset.collection).map(asset =>
              <option key={asset.id} value={asset.id}>{asset.name}</option>)}
          </select>
          <label>上传并替换
            <input type="file" disabled={busy || dirty} accept={catalog.mediaTypes.find(item => item.type === mediaAsset.type || item.key === mediaAsset.type)?.extensions.map(ext => '.' + ext.replace(/^\./, '')).join(',') || mediaAsset.type + '/*'}
              onChange={event => {
                const file = event.target.files[0];
                event.target.value = '';
                if (file) onReplaceMedia(null, file).catch(error => onMessage(error.message));
              }}/>
          </label>
        </div>}
      {node.kind === 'media' ? mediaAsset ? <AssetEditor key={mediaAsset.id} asset={mediaAsset} projectId={project.id} busy={busy} onSave={onSave} onMessage={onMessage} onDirtyChange={reportDirty} /> : <p className="inline-error">素材不存在，请重新导入。</p>
        : tab === '成果' ? outputs.length ? <>
          {outputs.length > 1 && <select aria-label="选择成果" value={previewAsset?.id || ''} onChange={(event) => setAssetId(event.target.value)}>{outputs.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select>}
          <AssetEditor key={previewAsset.id} asset={previewAsset} projectId={project.id} busy={busy} onSave={onSave} onMessage={onMessage} onDirtyChange={reportDirty} />
        </> : <div className="inspector-empty"><FileText size={30} /><strong>成果将在这里出现</strong><p>连接相应素材，运行节点后即可预览和下载。</p></div>
          : tab === '参数' ? <><ParameterEditor copyRules={copyRules} connectedPorts={incoming.map(edge=>edge.targetHandle)} key={node.id} script={script} parameters={node.data.parameters || {}} busy={busy} onSave={onParametersChange} onDirtyChange={reportDirty} promptEditToken={promptEditToken}/>{(script?.inputs?.some(port => port.id === 'attachments') || node.data.scriptKey === 'batch_llm') && <AttachmentEditor node={node} script={script} project={project} graph={graph} catalog={catalog} busy={busy} onChange={onAttachmentsChange} onUpload={onUploadAttachments}/>}</> : <>
            <div className="node-status-row"><span>当前状态</span><StatusBadge status={runtime.status || 'pending'} /></div>
            <ProcessingProgress status={runtime.status} progress={runtime.progress} fallbackStage={script?.billable ? '等待模型或云服务返回' : '执行中'} />
            <p className="script-description">{script?.description}</p>
            {script?.billable && <div className="service-note">此节点会调用已配置的模型或云服务，费用由对应服务商收取。</div>}
            <div className="field-label">输入</div>
            {script?.inputs.map((input) => <div className="io-detail" key={input.id}><strong>{input.label}{input.optional && '（可选）'}{input.multiple && ' · 多来源'}</strong><span>{describeMedia(input)}</span><small>{incoming.some((edge) => (edge.targetHandle || 'input') === input.id) ? '已连接' : input.optional ? '未连接 · 可按节点参数运行' : '尚未连接'}</small></div>)}
            <div className="io-arrow"><ArrowDown size={17} /></div>
            <div className="field-label">输出</div>
            {script?.outputs.map((output) => <div className="io-detail" key={output.id}><strong>{output.label}</strong><span>{describeMedia(output)}</span></div>)}
            {runtime.error && <p className="inline-error">{runtime.error}</p>}
            <div className="config-note"><strong>处理配置</strong><p>使用节点参数及系统默认配置。模型、云服务和本地工具路径可在左下角「系统设置」中修改。</p></div>
          </>}
    </div>
    {node.kind === 'script' && <section className="node-file-locations" aria-label="文件存放位置">
      <details>
      <summary><h3>文件存放位置</h3><ChevronDown size={16} aria-hidden="true"/></summary>
      <div className="node-file-locations-content"><p>按原素材归档。修改后整理该输出的已有文件与历史版本，无需重新运行。</p>
      {(script?.outputs || []).map(port => <label key={port.id || 'output'}><span>{port.label || '输出文件'}</span><select aria-label={`${port.label || '输出文件'}存放位置`} disabled={busy || dirty} value={outputDirectory(node, port.id || 'output')}
        onChange={event => onOutputDirectoriesChange?.({...node.data.outputDirectories, [port.id || 'output']: event.target.value})}>
        <option value="root">原素材文件夹根目录</option><option value="process">过程文件</option>
      </select></label>)}
      {(script?.outputs || []).map(port => <label className="cos-output-choice" key={`cos-${port.id || 'output'}`}><span>{port.label || '输出文件'} · 云端副本</span><select aria-label={`${port.label || '输出文件'}上传 COS`} disabled={busy || dirty} value={node.data.outputCos?.[port.id || 'output'] ? 'yes' : 'no'} onChange={event => onOutputCosChange?.({...node.data.outputCos, [port.id || 'output']: event.target.value === 'yes'})}><option value="no">仅保存在本地</option><option value="yes">产出后自动上传 COS</option></select></label>)}
      <p>上传目录统一在「系统设置 → 腾讯云」配置。更改上传选项不重新计算成果。</p>
      {outputs.map(asset => <CosStatus key={asset.id} asset={asset} busy={busy} onUpload={onUploadCos}/>)}
      {outputs.length > 1 && <button className="button" disabled={busy || dirty || outputs.every(asset => asset.cos?.status === 'completed')} onClick={() => onUploadCos?.(outputs.filter(asset => asset.cos?.status !== 'completed').map(asset => asset.id)).catch(() => {})}>上传该节点尚未同步的成果</button>}
      </div>
      </details>
    </section>}
    <footer className="inspector-footer">
      {runBlockedReason && <p className="run-unavailable-reason" role="status">{runBlockedReason}</p>}
      <button className="button primary run-from-node" disabled={Boolean(runBlockedReason)} onClick={() => onRunFrom(node.id)} title={runBlockedReason || (node.kind === 'script' ? '复用有效上游成果，重新执行当前节点及其下游' : '以此素材为输入，重新执行下游处理节点')}><Play size={13} />从此节点运行</button>
      <p className="inspector-footnote run-from-note">{node.kind === 'script' ? '复用有效上游成果，重新执行当前节点及其下游。' : canRunFrom ? '以此素材为输入，重新执行下游处理节点。' : '连接下游处理节点后，可从此素材开始运行。'}</p>
      <div className="node-secondary-actions">
      <button className="button remove-node" disabled={busy} onClick={onRemove}><Trash2 size={14} />移出画布</button>
      {node.kind === 'script' && <button className="button" disabled={busy || dirty} onClick={() => onRun(node.id)} title="补齐所需上游并运行到当前节点，不执行下游"><Play size={13} />运行到此节点</button>}
      </div><p className="inspector-footnote">{node.kind === 'script' ? '运行到此节点：补齐所需上游，不执行下游。' : '移出节点后，素材仍保留在素材库。'}</p>
    </footer>
  </aside>;
}
