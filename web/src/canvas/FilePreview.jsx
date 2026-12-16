import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Download, ExternalLink, FileText, LoaderCircle, Minus, Plus, RotateCcw, X} from 'lucide-react';
import {assetArchiveUrl, assetContentUrl, projectPath, request} from './api';
import {htmlPreviewLayout, previewHtml} from './file-preview-model.mjs';
import {markdownUrl, memberContentUrl, preferredCollectionEntry, previewKind} from './preview-file-types.mjs';
import './file-preview.css';
import ArchiveLink from './ArchiveLink';

export function MarkdownPreview({content, asset, projectId, entry = '', compact = false}) {
  const context = {base: assetContentUrl(projectId, asset.id), entry, collection: Boolean(asset.collection)};
  const components = {
    a: ({node, href, children, ...props}) => {
      const safe = markdownUrl(href, context);
      return safe ? <a {...props} href={safe} target={safe.startsWith('#') ? undefined : '_blank'} rel="noreferrer noopener">{children}</a> : <span>{children}</span>;
    },
    img: ({src, alt}) => {
      const safe = markdownUrl(src, {...context, image: true});
      if (safe) return <img src={safe} alt={alt || ''} loading="lazy" />;
      const external = markdownUrl(src, context);
      return <span className="markdown-external-image">图片：{alt || '外部图片'}{external && <a href={external} target="_blank" rel="noreferrer noopener">打开图片 <ExternalLink size={11}/></a>}</span>;
    }
  };
  return <article className={`markdown-preview ${compact ? 'is-compact' : ''}`} aria-label="Markdown 渲染预览">
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={value => value} components={components}>{content || ''}</ReactMarkdown>
  </article>;
}

export function HtmlPreview({content, name, compact = false}) {
  const containerRef = useRef(null);
  const [bounds, setBounds] = useState({width: 800, height: 600});
  const [designWidth, setDesignWidth] = useState('auto');
  const [zoom, setZoom] = useState(1);
  const document = useMemo(() => previewHtml(content), [content]);
  useEffect(() => {
    const element = containerRef.current;
    const update = () => setBounds({width: Math.max(1, element.clientWidth), height: Math.max(200, element.clientHeight)});
    const observer = new ResizeObserver(update);
    observer.observe(element); update();
    return () => observer.disconnect();
  }, []);
  const layout = htmlPreviewLayout({...bounds, designWidth, zoom});
  return <section className={`html-document-preview ${compact ? 'is-compact' : ''}`} aria-label="HTML 页面预览">
    {!compact && <div className="html-preview-controls"><label>页面宽度 <select aria-label="HTML 页面宽度" value={designWidth} onChange={event => setDesignWidth(event.target.value)}><option value="auto">适应窗口</option><option value="720">720 px · 长图</option><option value="1080">1080 px</option><option value="1440">1440 px · 桌面</option></select></label><div><button type="button" aria-label="缩小 HTML 预览" disabled={zoom <= 0.5} onClick={() => setZoom(value => Math.max(0.5, value - 0.1))}><Minus size={13}/></button><span>{Math.round(zoom * 100)}%</span><button type="button" aria-label="放大 HTML 预览" disabled={zoom >= 1.5} onClick={() => setZoom(value => Math.min(1.5, value + 0.1))}><Plus size={13}/></button><button type="button" aria-label="重置 HTML 预览" onClick={() => {setZoom(1); setDesignWidth('auto');}}><RotateCcw size={13}/></button></div></div>}
    <div className="html-preview-stage" ref={containerRef}>
      <div className="html-preview-page" style={{width: layout.width, height: layout.height}}><iframe title={name || 'HTML 文件'} sandbox="" referrerPolicy="no-referrer" srcDoc={document} style={{width: layout.pageWidth, height: layout.pageHeight, transform: `scale(${layout.scale})`}} /></div>
    </div>
  </section>;
}

export function FilePreviewContent({asset, projectId, content = '', entry = '', compact = false, sourceMode = false}) {
  const kind = previewKind(entry || `file.${asset.format || ''}`, asset.type);
  const base = assetContentUrl(projectId, asset.id);
  const url = entry ? memberContentUrl(base, entry) : base;
  if (asset.url) return <div className="file-preview-empty"><ExternalLink size={30}/><strong>网页参考链接</strong><p>{asset.url}</p><a className="button" href={asset.url} target="_blank" rel="noreferrer noopener">打开原网页 <ExternalLink size={12}/></a></div>;
  if (sourceMode || kind === 'text') return <pre className={`file-preview-source ${compact ? 'is-compact' : ''}`} aria-label="文件源码">{content}</pre>;
  if (kind === 'markdown') return <MarkdownPreview content={content} asset={asset} projectId={projectId} entry={entry} compact={compact}/>;
  if (kind === 'html') return <HtmlPreview content={content} name={entry || asset.name} compact={compact}/>;
  if (kind === 'image') return <div className={`file-preview-media ${compact ? 'is-compact' : ''}`}><img src={url || undefined} alt={entry || asset.name}/></div>;
  if (kind === 'video') return <div className={`file-preview-media ${compact ? 'is-compact' : ''}`}><video controls preload="metadata" src={url || undefined}/></div>;
  if (kind === 'audio') return <div className={`file-preview-media file-preview-audio ${compact ? 'is-compact' : ''}`}><audio controls preload="metadata" src={url || undefined}/></div>;
  return <div className="file-preview-empty"><FileText size={30}/><strong>此文件暂不支持在线预览</strong><p>可以下载文件后使用本地工具打开。</p></div>;
}

export default function FilePreviewDialog({asset, projectId, content = '', loading = false, error = '', dirty = false, entries = [], initialEntry = '', onClose}) {
  const dialogRef = useRef(null);
  const [entry, setEntry] = useState(initialEntry || preferredCollectionEntry(entries, asset.format));
  const [member, setMember] = useState({loading: false, content: '', error: ''});
  const [sourceMode, setSourceMode] = useState(false);
  const onCloseRef = useRef(onClose); onCloseRef.current = onClose;
  const kind = previewKind(entry || `file.${asset.format || ''}`, asset.type);
  const textual = ['markdown', 'html', 'text'].includes(kind);
  useEffect(() => {if (asset.collection && !entry && entries.length) setEntry(preferredCollectionEntry(entries, asset.format));}, [asset.collection, asset.format, entry, entries]);
  useEffect(() => {
    const dialog = dialogRef.current, previous = document.activeElement, overflow = document.body.style.overflow;
    dialog.showModal(); dialog.focus(); document.body.style.overflow = 'hidden';
    const onKey = event => {
      // Keep canvas Delete/Space shortcuts out of this native modal dialog.
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {event.preventDefault(); onCloseRef.current();}
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      dialog.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    if (!asset.collection || !entry || !textual) return;
    const controller = new AbortController();
    setMember({loading: true, content: '', error: ''});
    request(`${projectPath(projectId)}/assets/${encodeURIComponent(asset.id)}/text?file=${encodeURIComponent(entry)}`, {signal: controller.signal})
      .then(value => setMember({loading: false, content: value.content, error: ''}))
      .catch(failure => {if (failure.name !== 'AbortError') setMember({loading: false, content: '', error: failure.message});});
    return () => controller.abort();
  }, [projectId, asset.id, asset.collection, entry, textual]);
  const activeLoading = asset.collection ? loading && !entries.length || textual && member.loading : loading;
  const activeError = asset.collection ? member.error || (!entries.length ? error : '') : error;
  const activeContent = asset.collection ? member.content : content;
  const fileUrl = entry ? memberContentUrl(assetContentUrl(projectId, asset.id), entry) : assetContentUrl(projectId, asset.id);
  const downloadUrl = asset.url || (asset.collection ? assetArchiveUrl(projectId, asset.id) : `${fileUrl}?download=1`);
  const DownloadLink = asset.collection ? ArchiveLink : 'a';
  return createPortal(<dialog className="file-preview-dialog" ref={dialogRef} aria-label="文件预览" tabIndex={-1} onCancel={event => {event.preventDefault(); onCloseRef.current();}} onClick={event => {const rect = event.currentTarget.getBoundingClientRect(); if (event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) onCloseRef.current();}}>
    <header className="file-preview-header"><div><span>文件预览{dirty ? ' · 当前未保存草稿' : ''}</span><h2 title={asset.name}>{asset.name}</h2></div><DownloadLink className="button" href={downloadUrl} download={asset.url ? undefined : asset.collection ? `${asset.name}.zip` : asset.name} target="_blank" rel="noreferrer noopener"><Download size={14}/>{asset.url ? '打开网页' : asset.collection ? '打包下载集合' : '下载文件'}</DownloadLink><button type="button" className="file-preview-close" aria-label="关闭文件预览" onClick={onClose}><X size={20}/></button></header>
    <div className="file-preview-toolbar">{asset.collection && <label>集合文件 <select aria-label="大窗口选择集合文件" value={entry} onChange={event => {setEntry(event.target.value); setMember({loading: false, content: '', error: ''}); setSourceMode(false);}}>{entries.map(file => <option value={file.name} key={file.name}>{file.name}</option>)}</select></label>}{textual && !asset.url && <div className="file-preview-modes"><button type="button" className={!sourceMode ? 'active' : ''} aria-pressed={!sourceMode} onClick={() => setSourceMode(false)}>阅读预览</button><button type="button" className={sourceMode ? 'active' : ''} aria-pressed={sourceMode} onClick={() => setSourceMode(true)}>源码</button></div>}<small>{dirty ? '预览不会保存或修改原文件。' : asset.collection ? `${entries.length} 个文件` : '只读预览'}</small></div>
    <div className="file-preview-content">{activeLoading ? <div className="file-preview-empty" role="status"><LoaderCircle size={24} className="status-spinner"/>正在读取文件…</div> : activeError ? <div className="file-preview-empty" role="alert"><FileText size={30}/><strong>无法读取文件内容</strong><p>{activeError}</p></div> : asset.collection && !entry ? <div className="file-preview-empty"><FileText size={30}/><strong>集合中还没有文件</strong></div> : <FilePreviewContent asset={asset} projectId={projectId} content={activeContent} entry={asset.collection ? entry : ''} sourceMode={sourceMode}/>}</div>
  </dialog>, document.body);
}
