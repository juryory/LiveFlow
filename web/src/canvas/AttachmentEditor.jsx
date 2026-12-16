import React, {useEffect, useRef, useState} from 'react';
import {Check, FileText, LoaderCircle, Paperclip, Search, Upload, X} from 'lucide-react';
import {mediaLabels, outputsForPort} from './graph';
import './attachments.css';

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const TEXT_FORMATS = ['md', 'markdown', 'txt', 'srt', 'json', 'csv', 'docx', 'xlsx', 'html', 'htm'];
const MEDIA_FORMATS = [...TEXT_FORMATS, 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'];
const uniqueIds = values => [...new Set((Array.isArray(values) ? values : []).filter(value => typeof value === 'string'))];

export default function AttachmentEditor({node, script, project, graph, catalog, busy = false, onChange, onUpload}) {
  const [query, setQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const aliveRef = useRef(true);
  const selection = uniqueIds(node.data?.attachmentAssetIds);
  const selectedRef = useRef(selection); selectedRef.current = selection;
  const targetRef = useRef({projectId: project.id, nodeId: node.id});
  targetRef.current = {projectId: project.id, nodeId: node.id};
  const uploadRef = useRef(false);
  const port = script?.inputs?.find(port => port.id === 'attachments') || script?.attachments;
  const types = port?.types || ['document', 'webpage'];
  const catalogFormats = catalog?.mediaTypes?.filter(media => types.includes(media.type)).flatMap(media => media.extensions) || [];
  const formats = port?.formats || (catalogFormats.length ? catalogFormats : types.some(type => ['image', 'audio', 'video'].includes(type)) ? MEDIA_FORMATS : TEXT_FORMATS);
  const eligible = asset => types.includes(asset.type) && !asset.collection && !asset.url && Boolean(asset.relativePath)
    && formats.includes(String(asset.format || '').toLowerCase());
  const available = (project.assets || []).filter(eligible);
  const assetMap = new Map((project.assets || []).map(asset => [asset.id, asset]));
  const connectedAttachments = [...new Set((graph?.edges || []).filter(edge => edge.target === node.id && edge.targetHandle === 'attachments').flatMap(edge => {
    const source = graph.nodes.find(candidate => candidate.id === edge.source);
    const outputs = outputsForPort(source, project, catalog, edge.sourceHandle || 'output');
    return outputs.length ? outputs.map(output => assetMap.get(output.id)?.name || output.name || '上游附件')
      : [`${source?.data.label || catalog?.scripts.find(item => item.key === source?.data.scriptKey)?.label || '上游节点'}（待生成）`];
  }))];
  const needle = query.trim().toLowerCase();
  const filtered = available.filter(asset => asset.name.toLowerCase().includes(needle));
  const batch = ['batch_llm', 'iterate_llm'].includes(node.data?.scriptKey);
  const supportLabel = types.map(type => mediaLabels[type] || type).join('、');
  const disabled = busy || uploading;
  useEffect(() => {aliveRef.current = true; return () => {aliveRef.current = false;};}, []);
  useEffect(() => {setQuery(''); setError('');}, [project.id, node.id]);

  const commit = ids => {
    selectedRef.current = uniqueIds(ids);
    onChange(selectedRef.current);
  };
  const selectedBytes = ids => ids.reduce((total, id) => total + (['document', 'webpage'].includes(assetMap.get(id)?.type) ? Number(assetMap.get(id)?.size) || 0 : 0), 0);
  const toggle = id => {
    if (disabled) return;
    setError('');
    const current = selectedRef.current;
    if (current.includes(id)) {commit(current.filter(value => value !== id)); return;}
    if (current.length >= MAX_ATTACHMENTS) {setError(`最多选择 ${MAX_ATTACHMENTS} 个附件，请先移除一个。`); return;}
    if (selectedBytes([...current, id]) > MAX_ATTACHMENT_BYTES) {setError('参考附件总大小最多 2 MB，请先拆分较大的材料。'); return;}
    commit([...current, id]);
  };
  const upload = async event => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length || disabled || uploadRef.current) return;
    setError('');
    if (files.some(file => !formats.includes(file.name.split('.').pop()?.toLowerCase()))) {setError(`附件支持 ${formats.join('、').toUpperCase()}，请重新选择。`); return;}
    if (files.length + selectedRef.current.length > MAX_ATTACHMENTS) {setError(`最多 ${MAX_ATTACHMENTS} 个附件，当前还可添加 ${Math.max(0, MAX_ATTACHMENTS - selectedRef.current.length)} 个。`); return;}
    if (files.reduce((total, file) => total + (TEXT_FORMATS.includes(file.name.split('.').pop()?.toLowerCase()) ? file.size : 0), selectedBytes(selectedRef.current)) > MAX_ATTACHMENT_BYTES) {setError('文档附件总大小最多 2 MB，请先拆分较大的材料。'); return;}
    const target = {...targetRef.current};
    uploadRef.current = true; setUploading(true);
    try {
      const uploaded = await onUpload(files);
      if (!aliveRef.current || target.nodeId !== targetRef.current.nodeId || target.projectId !== targetRef.current.projectId) return;
      const added = (Array.isArray(uploaded) ? uploaded : []).filter(eligible).map(asset => asset.id);
      if (!added.length) throw new Error('上传未返回可用附件，请检查素材库后重新选择。');
      commit(uniqueIds([...selectedRef.current, ...added]).slice(0, MAX_ATTACHMENTS));
    } catch (failure) {
      if (aliveRef.current && target.nodeId === targetRef.current.nodeId && target.projectId === targetRef.current.projectId) setError(failure.message || '附件上传失败，请重试。');
    } finally {
      uploadRef.current = false;
      if (aliveRef.current) setUploading(false);
    }
  };

  return <section className="attachment-editor" aria-label="LLM 附件">
    <header><Paperclip size={15}/><strong>参考附件</strong><span>{selection.length} / {MAX_ATTACHMENTS}</span></header>
    <p className="attachment-intro">{batch ? '这些附件是所有分段共用的参考材料，不会增加分段数量。' : '选择素材库中的材料，作为提示词之外的参考附件。'}支持{supportLabel}；文档会解析为文本，文档合计最多 2 MB。也可向「{port?.label || '参考附件'}」端口连接多个素材，选择后随节点保存。</p>
    {connectedAttachments.length > 0 && <div className="attachment-connected"><strong>端口连接的附件 · {connectedAttachments.length}</strong><ul>{connectedAttachments.map(name => <li key={name}><Paperclip size={11}/><span>{name}</span></li>)}</ul><small>移除画布中的对应连线即可取消引用。</small></div>}
    {node.data?.attachmentMissing && <div className="attachment-missing" role="status"><p>部分附件已删除。请检查当前附件，确认后再运行节点。</p><button type="button" className="button" disabled={disabled} onClick={() => {setError(''); commit(selectedRef.current);}}><Check size={12}/>确认当前附件</button></div>}
    {selection.length > 0 && <ul className="attachment-selected" aria-label="已选择附件">{selection.map(id => <li key={id}><FileText size={12}/><span title={assetMap.get(id)?.name}>{assetMap.get(id)?.name || '附件已不可用'}</span><button type="button" disabled={disabled} aria-label={`移除附件 ${assetMap.get(id)?.name || '已不可用附件'}`} onClick={() => toggle(id)}><X size={12}/></button></li>)}</ul>}
    <div className="attachment-toolbar"><label className="attachment-search"><Search size={13}/><input type="search" aria-label="搜索参考附件" placeholder="搜索素材库附件…" value={query} disabled={disabled} onChange={event => setQuery(event.target.value)}/></label><button type="button" className="button" disabled={disabled || selection.length >= MAX_ATTACHMENTS || !onUpload} onClick={() => fileRef.current?.click()}>{uploading ? <LoaderCircle size={12} className="status-spinner"/> : <Upload size={12}/>}上传附件</button><input ref={fileRef} type="file" multiple accept={formats.map(format => `.${format}`).join(',')} aria-label="上传 LLM 附件" hidden disabled={disabled || !onUpload} onChange={upload}/></div>
    {filtered.length ? <div className="attachment-library" aria-label="可选参考附件">{filtered.map(asset => {
      const checked = selection.includes(asset.id);
      return <label key={asset.id} className={checked ? 'is-selected' : ''}><input type="checkbox" checked={checked} disabled={disabled || !checked && selection.length >= MAX_ATTACHMENTS} onChange={() => toggle(asset.id)}/><FileText size={13}/><span title={asset.name}>{asset.name}<small>{String(asset.format).toUpperCase()}</small></span></label>;
    })}</div> : <p className="attachment-empty">{needle ? '没有找到相符附件。' : '素材库中暂无可用附件，可上传后选择。'}</p>}
    {uploading && <p className="attachment-uploading" role="status">正在上传并加入素材库，完成后自动选中…</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}
