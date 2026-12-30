import React, {useEffect, useState} from 'react';
import {Cloud, Download, Folder, RefreshCw, Trash2, X} from 'lucide-react';
import {request} from './api';
import {formatSize} from './graph';
import CosShare, {formatDuration} from './CosShare';
import './cos.css';

export default function CosBrowser({onClose, onSettings, onChanged, busy}) {
  const [data, setData] = useState({files: []});
  const [directory, setDirectory] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState([]);
  const [preview, setPreview] = useState(null);
  const load = async () => {
    setWorking(true); setError('');
    try {setData(await request('/cos')); setSelection([]);}
    catch (failure) {setError(failure.message);}
    finally {setWorking(false);}
  };
  useEffect(() => {load();}, []);
  useEffect(() => {
    const key = event => {if (event.key === 'Escape') preview ? setPreview(null) : !working && onClose();};
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [preview, working, onClose]);
  const remaining = data.files.filter(file => file.name.startsWith(directory));
  const folders = [...new Set(remaining.map(file => file.name.slice(directory.length)).filter(name => name.includes('/')).map(name => name.split('/')[0]))];
  const files = remaining.filter(file => !file.name.slice(directory.length).includes('/'));
  const open = async (file, download = false) => {
    setWorking(true); setError('');
    try {
      const {url} = await request(`/cos/link?key=${encodeURIComponent(file.key)}${download ? '&download=1' : ''}`);
      if (download) {const link = document.createElement('a'); link.href = url; link.rel = 'noreferrer'; link.click();}
      else {
        const text = /\.(md|markdown|txt|srt|json|csv|html|htm)$/i.test(file.key);
        const content = text ? (await request(`/cos/text?key=${encodeURIComponent(file.key)}`)).content : null;
        setPreview({file, url, content});
      }
    } catch (failure) {setError(failure.message);}
    finally {setWorking(false);}
  };
  const remove = async () => {
    if (!selection.length || !window.confirm(`删除选中的 ${selection.length} 个云端文件？本地文件会保留。`)) return;
    setWorking(true); setError('');
    try {
      let failed = 0;
      for (let index = 0; index < selection.length; index += 1000) {
        const result = await request('/cos/files', {method: 'DELETE', body: JSON.stringify({keys: selection.slice(index, index + 1000)})});
        failed += result.failed.length;
      }
      await load();
      await onChanged?.();
      if (failed) setError(`${failed} 个文件删除失败，请刷新后重试`);
    } catch (failure) {setError(failure.message);}
    finally {setWorking(false);}
  };
  const toggle = keys => setSelection(current => keys.every(key => current.includes(key)) ? current.filter(key => !keys.includes(key)) : [...new Set([...current, ...keys])]);
  return <div className="settings-overlay"><section className="cos-browser" role="dialog" aria-modal="true" aria-label="COS 云端文件">
    <header><Cloud size={22}/><div><h2>COS 云端文件</h2><p>{data.bucket ? `${data.bucket} / ${data.root}` : '读取系统设置中的 COS 目录'}</p></div><button aria-label="关闭云端文件" disabled={working} onClick={onClose}><X size={20}/></button></header>
    <div className="cos-toolbar"><button className="button" disabled={working} onClick={load}><RefreshCw size={14}/>刷新</button><button className="button" disabled={working} onClick={onSettings}>COS 设置</button><button className="button" disabled={working || busy || !selection.length} onClick={remove}><Trash2 size={14}/>删除所选{selection.length ? `（${selection.length}）` : ''}</button><span>{data.canShare ? `公网链接有效期 ${formatDuration(data.shareExpires)}，持有者可直接访问文件。` : '删除云端文件会保留本地副本'}</span></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <nav className="cos-breadcrumbs"><button onClick={() => {setDirectory('');setSelection([]);}}>根目录</button>{directory.split('/').filter(Boolean).map((part, index, parts) => <button key={index} onClick={() => {setDirectory(parts.slice(0, index + 1).join('/') + '/');setSelection([]);}}> / {part}</button>)}</nav>
    <div className="cos-files"><p>文件夹和文件分别按最近修改时间排序。{directory === '_asr/' && '此目录中的中转音频将在识别成功并保存结果后自动删除，识别期间请勿手动删除。'}</p>
      {working && <p role="status">正在处理…</p>}
      {!working && !remaining.length && <p>此目录暂无云端文件。在节点「文件存放位置」中开启自动上传，或为已有成果点击上传。</p>}
      {folders.map(folder => {
        const prefix = `${directory}${folder}/`, members = remaining.filter(file => file.name.startsWith(prefix)).map(file => file.key);
        return <div className="cos-file-row" key={folder}><input type="checkbox" aria-label={`选择文件夹 ${folder}`} checked={members.every(key => selection.includes(key))} disabled={working} onChange={() => toggle(members)}/><Folder size={17}/><button className="cos-file-name" onClick={() => {setDirectory(prefix);setSelection([]);}}>{folder}</button><small>{members.length} 个文件</small></div>;
      })}
      {files.map(file => <div className="cos-file-row" key={file.key}><input type="checkbox" aria-label={`选择 ${file.name}`} checked={selection.includes(file.key)} disabled={working} onChange={() => toggle([file.key])}/><button className="cos-file-name" disabled={working} onClick={() => open(file)}>{file.name.slice(directory.length)}</button><small>{formatSize(file.size)}</small>{data.canShare && <CosShare objectKey={file.key} disabled={working}/>}<button aria-label={`下载 ${file.name}`} disabled={working} onClick={() => open(file, true)}><Download size={15}/></button></div>)}
    </div>
    {preview && <section className="cos-preview" aria-label="云端文件预览"><header><strong>{preview.file.name}</strong><button onClick={() => setPreview(null)} aria-label="关闭云端预览"><X size={18}/></button></header>
      {preview.content !== null && preview.file.size > 2097152 && <p>仅预览前 2 MB 内容，完整文件请下载查看。</p>}
      {preview.content !== null ? /\.html?$/i.test(preview.file.key) ? <iframe title="云端网页预览" sandbox="" srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">' + preview.content}/> : <pre>{preview.content}</pre>
        : /\.(png|jpe?g|gif|webp)$/i.test(preview.file.key) ? <img src={preview.url} alt={preview.file.name}/>
          : /\.(mp3|wav|m4a|ogg|flac)$/i.test(preview.file.key) ? <audio src={preview.url} controls/>
            : /\.(mp4|webm|mov)$/i.test(preview.file.key) ? <video src={preview.url} controls/>
              : <p>此格式请下载后查看。</p>}
    </section>}
  </section></div>;
}
