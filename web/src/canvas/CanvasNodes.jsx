import React, {useEffect} from 'react';
import { Handle, Position, useStore, useUpdateNodeInternals } from '@xyflow/react';
import { Check, FileText, Image, Video, AudioLines, Globe, Workflow, LoaderCircle, Clock, AlertCircle, Layers, Pencil, GripVertical } from 'lucide-react';
import { assetContentUrl } from './api';
import { describeMedia, formatSize, mediaLabels } from './graph';
import ProcessingProgress from './ProcessingProgress';
import {nodePrompt} from './node-prompt.mjs';
import './node-prompt.css';

export const mediaIcons = { document: FileText, image: Image, video: Video, audio: AudioLines, webpage: Globe };
export const statusLabels = {
  queued: '排队中', review: '待审核', pending: '待运行', running: '生成中', completed: '已完成', failed: '执行失败', stale: '待更新', blocked: '上游未完成', ready: '已导入', cancelled: '已取消',
};

export function StatusBadge({ status = 'pending', label }) {
  return <span className={`status status-${status}`}>
    {status === 'running' ? <LoaderCircle size={11} className="status-spinner" />
      : status === 'completed' ? <span className="status-check"><Check size={8} strokeWidth={3} /></span>
        : status === 'failed' || status === 'blocked' ? <AlertCircle size={11} />
          : status === 'stale' ? <Clock size={10} /> : <span className="status-dot" />}
    {label || statusLabels[status] || status}
  </span>;
}

// A resize alone cannot repair an incomplete handle cache if the card keeps
// its dimensions. Watch the measured ports, including their direction.
function usePortMeasurements(id, inputs, outputs) {
  const update = useUpdateNodeInternals();
  const missing = useStore(state => {
    const bounds = state.nodeLookup.get(id)?.internals.handleBounds;
    if (!bounds) return 'pending';
    const absent = (ports, handles) => ports?.some(port =>
      !handles?.some(handle => handle.id === port.id && handle.width > 0 && handle.height > 0));
    return absent(inputs, bounds.target) || absent(outputs, bounds.source) ? 'missing' : 'ready';
  });
  const signature = JSON.stringify([inputs?.map(port => port.id), outputs?.map(port => port.id)]);
  useEffect(() => {update(id);}, [id, signature, update]);
  useEffect(() => {
    if (missing === 'ready') return;
    const refresh = () => {if (!document.hidden) update(id);};
    // Bound retries for hidden canvases. A restored tab can retry later.
    const timers = [60, 250, 1000].map(delay => setTimeout(refresh, delay));
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [id, signature, missing, update]);
  return update;
}

export function MediaNode({ id, data, selected }) {
  const asset = data.asset;
  usePortMeasurements(id, [], asset ? [{id: 'output'}] : []);
  const Icon = mediaIcons[asset?.type] || FileText;
  return <article className={`content-node media-node ${selected ? 'chosen' : ''}`} data-state={asset ? 'ready' : 'failed'}>
    <header className="node-drag-header" title="拖动标题以移动节点"><GripVertical size={13} className="node-drag-grip"/><Icon size={16} /><strong>{mediaLabels[asset?.type] || '素材'}</strong><StatusBadge status={asset ? 'ready' : 'failed'} label={asset ? '已导入' : '素材缺失'} /></header>
    {asset?.type === 'image' && !asset.collection && <div className="media-thumbnail"><img src={assetContentUrl(data.projectId, asset.id)} alt={asset.name} loading="lazy" /></div>}
    {asset?.type === 'video' && <div className="media-thumbnail video-thumbnail"><Video size={32} /><span>视频素材</span></div>}
    {asset?.type === 'audio' && <div className="audio-thumbnail"><AudioLines size={35} /><span>声音，也可以成为内容的起点。</span></div>}
    {asset?.type === 'document' && <div className="document-thumbnail"><FileText size={28} /><span>{asset.format?.toUpperCase()}</span></div>}
    {asset?.type === 'webpage' && <div className="webpage-thumbnail"><Globe size={28} /><span>{asset.url ? '网页链接' : 'HTML 网页'}</span></div>}
    <div className="media-node-title">{data.label || asset?.name || '请重新选择素材'}<small>{describeMedia(asset)}{asset?.size != null ? ` · ${formatSize(asset.size)}` : ''}</small></div>
    <footer><span>原始素材</span><span>输出 <span className="port-mark" /></span></footer>
    {asset && <Handle type="source" position={Position.Right} id="output" style={{ top: 'calc(100% - 18px)' }} />}
  </article>;
}

export function ScriptNode({ id, data, selected }) {
  const script = data.script;
  const runtime = data.runtime || {};
  const status = runtime.status === 'completed' && runtime.reviewPending ? 'review' : runtime.status || 'pending';
  const prompt = nodePrompt(script, data.parameters, data.attachments, data.connectedPrompt);
  const iterate = script?.key === 'iterate_llm';
  const mode = data.parameters?.mode || 'independent';
  const concurrency = mode === 'sequence' ? 1 : data.parameters?.concurrency || 20;
  const updateNodeInternals = usePortMeasurements(id, script?.inputs, script?.outputs);
  return <article className={`content-node script-node ${iterate ? 'iterate-node' : ''} ${prompt ? 'has-prompt' : ''} ${selected ? 'chosen' : ''}`} data-state={status} onToggle={() => requestAnimationFrame(() => updateNodeInternals(id))}>
    <header className="node-drag-header" title="拖动标题以移动节点"><GripVertical size={13} className="node-drag-grip"/><Workflow size={16} /><strong>{data.label || script?.label || '未知处理节点'}</strong><StatusBadge status={status} /></header>
    <div className="script-node-body">
      {!prompt && <p>{script?.description || '当前版本暂不支持此节点。'}</p>}
      <div className="script-tags"><span>{script?.billable ? '模型 / 云服务' : '本地处理'}</span>{script?.inputs?.[0]?.collection && <span><Layers size={10} />{['batch_llm', 'iterate_llm'].includes(script?.key) ? `分段处理${data.batchCount ? ` × ${data.batchCount}` : ''}` : '文档集合'}</span>}{script?.legacy && <span>兼容节点</span>}</div>
      {iterate && <div className="iteration-container-heading"><Layers size={16}/><div><strong>{mode === 'sequence' ? '按原序逐段处理' : '独立处理每一段'}</strong><span>{mode === 'sequence' ? '每段接收上一段会话上下文 · 并发 1' : `共用提示词与附件 · 并发 ${concurrency}`}</span></div></div>}
      {prompt && <section className="node-prompt-preview" aria-label="节点提示词">
        <header title="拖动以移动节点"><strong>{prompt.label}</strong><span title={prompt.source}>{prompt.source}</span>{!data.connectedPrompt && data.onEditPrompt && script?.parameters?.some(field => field.key === 'prompt') && <button type="button" className="node-edit-prompt nodrag" aria-label={`编辑提示词 ${data.label || script?.label || ''}`} disabled={data.busy} onClick={event => {event.stopPropagation(); data.onEditPrompt();}}><Pencil size={10}/>编辑</button>}</header>
        {prompt.text ? <details className="nodrag nowheel"><summary title="展开查看完整提示词"><span>{prompt.text.slice(0, 180)}{prompt.text.length > 180 ? '…' : ''}</span></summary><pre>{prompt.text}</pre></details> : <div className="node-prompt-materials"><span>使用连接的文档内容</span></div>}
        {prompt.userText && <details className="node-prompt-user-input nodrag nowheel"><summary title="展开查看完整用户输入"><span>用户输入 · {prompt.userText.slice(0, 90)}{prompt.userText.length > 90 ? '…' : ''}</span></summary><pre>{prompt.userText}</pre></details>}
        {(prompt.attachments.length > 0 || prompt.referenceLabel) && <div className="node-prompt-materials" title={[prompt.attachmentLabel, ...prompt.attachments, prompt.referenceLabel].filter(Boolean).join('\n')}><small>附件{prompt.referenceLabel ? ' / 参考' : ''}</small><span>{prompt.attachments.join('；') || prompt.referenceLabel}</span></div>}
      </section>}
      <div className={iterate ? 'iteration-progress' : undefined}><ProcessingProgress compact={!iterate} status={status} progress={runtime.progress} fallbackStage={script?.billable ? '等待模型或云服务返回' : '执行中'} /></div>
      {iterate && !runtime.progress?.items?.length && <details className="iteration-plan nodrag nowheel"><summary>{data.batchCount ? `${data.batchCount} 段材料 · 查看处理列表` : '分段处理列表'}<span>{status === 'pending' ? '待运行' : '等待分段'}</span></summary>{data.batchCount ? <ol>{Array.from({length: Math.min(data.batchCount, 200)}, (_, index) => <li key={index}><span>第 {index + 1} 段</span><small>等待处理</small></li>)}</ol> : <p>连接的集合生成后，按原始顺序显示每段进度与成果。</p>}</details>}
      {script?.key==='asr' && data.onRefine && runtime.status==='completed' &&
        <button className="button nodrag" disabled={data.busy} onClick={event=>{event.stopPropagation();data.onRefine();}}>字幕精校</button>}
      {script?.key==='cut_board'&&runtime.status==='completed'&&<button className="button primary nodrag" onClick={event=>{event.stopPropagation();data.onOpenBoard();}}>打开选片台</button>}
      {runtime.error && <div className="node-error" title={runtime.error}>{runtime.error}</div>}
      {!!runtime.outputs?.length && <div className="output-summary"><Check size={12} /><span title={runtime.outputs[0].name || '处理成果'}>{runtime.outputs[0].name || '处理成果'}</span><small>{runtime.outputs[0].collection && runtime.outputs[0].itemCount ? `${runtime.outputs[0].itemCount} 份文件` : `${runtime.outputs.length} 项`}</small></div>}
    </div>
    <div className="node-ports">
      {script?.inputs?.map((port) => <div className="node-port input-port" key={`input-${port.id}`}>
        <Handle type="target" position={Position.Left} id={port.id} />
        <span className="port-mark" /><span><strong>{port.label || port.id}</strong><small>{describeMedia(port)}{port.optional && ' · 可选'}{port.multiple && ' · 多来源'}</small></span>
      </div>)}
      {script?.outputs?.map((port) => <div className="node-port output-port" key={`output-${port.id}`}>
        <span><strong>{port.label || port.id}</strong><small>{describeMedia(port)}</small></span><span className="port-mark" />
        <Handle type="source" position={Position.Right} id={port.id} />
      </div>)}
    </div>
  </article>;
}

export const nodeTypes = { media: MediaNode, script: ScriptNode };
