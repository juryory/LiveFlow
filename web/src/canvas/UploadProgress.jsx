import React, {useEffect, useState} from 'react';
import { Check, ChevronDown, ChevronUp, X, RotateCcw, LoaderCircle, UploadCloud } from 'lucide-react';
import { formatSize } from './graph';
import './upload.css';

const labels = {queued:'等待上传', uploading:'正在上传', resuming:'继续上传', retrying:'连接中断，自动重试中', finalizing:'上传完成，正在登记素材', completed:'导入完成', failed:'上传失败', cancelled:'已取消'};
const active = new Set(['uploading', 'resuming', 'retrying', 'finalizing', 'queued']);
export default function UploadProgress({uploads = [], onCancel, onRetry}) {
  const [collapsed, setCollapsed] = useState(false);
  const [hidden, setHidden] = useState(false);
  const running = uploads.some(item => active.has(item.status));
  const failed = uploads.some(item => item.status === 'failed');
  const lastId = uploads.at(-1)?.id;
  useEffect(() => {
    if (running) { setHidden(false); setCollapsed(false); }
    if (!lastId || running || failed) return;
    const timer = setTimeout(() => setHidden(true), 4000);
    return () => clearTimeout(timer);
  }, [running, failed, lastId]);
  if (!uploads.length || hidden) return null;
  const total = uploads.reduce((sum,item) => sum + item.size, 0);
  const loaded = uploads.reduce((sum,item) => sum + item.loaded, 0);
  const percent = total ? Math.min(100, Math.floor(loaded / total * 100)) : 0;
  const title = uploads.every(item => /\.(mp4|mov|mkv|avi|webm|m4v|flv|ts)$/i.test(item.fileName)) ? '视频上传' : '素材上传';
  const completed = uploads.filter(item => item.status === 'completed').length;
  const Toggle = collapsed ? ChevronUp : ChevronDown;
  return <section className="upload-list" aria-label="素材上传进度">
    <header>
      <button aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
        <strong>{title}</strong><span role="status">{running ? percent + '%' : failed ? '上传失败' : completed === uploads.length ? '已完成' : '已取消'}</span>
        {uploads.length > 1 && <small>已完成 {completed}/{uploads.length}</small>}<Toggle size={16}/>
      </button>
      {!running && <button aria-label="关闭上传提示" onClick={() => setHidden(true)}><X size={15}/></button>}
    </header>
    {!collapsed && <div className="upload-body">{uploads.map(item => {
      const percent = item.size ? Math.min(100, Math.floor(item.loaded / item.size * 100)) : 0;
      return <div className={`upload-item upload-${item.status}`} key={item.id}>
        <div className="upload-heading"><UploadCloud size={14}/><strong title={item.fileName}>{item.fileName}</strong>
          {active.has(item.status) && <button title={`取消上传 ${item.fileName}`} onClick={()=>onCancel(item.id)}><X size={13}/></button>}
          {item.status==='failed' && <button title={`重试上传 ${item.fileName}`} disabled={uploads.some(upload=>active.has(upload.status))} onClick={()=>onRetry(item.id)}><RotateCcw size={13}/></button>}
          {item.status==='completed' && <Check size={13}/>}
        </div>
        <div className="upload-meter" role="progressbar" aria-label={`${item.fileName} 上传进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{width:`${percent}%`}}/></div>
        <div className="upload-numbers"><span>{formatSize(item.loaded)} / {formatSize(item.size)}</span><strong>{percent}%</strong></div>
        <div className="upload-state">{item.status==='finalizing'&&<LoaderCircle className="status-spinner" size={10}/>}<span>{labels[item.status] || item.status}</span>{item.speed>0 && item.status==='uploading'&&<span>{formatSize(item.speed)}/s</span>}</div>
        {item.error&&<p className="upload-error">{item.error}</p>}
      </div>;
    })}</div>}
  </section>;
}
