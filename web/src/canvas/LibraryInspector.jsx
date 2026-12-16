import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Workflow, FileText, Trash2, GripVertical, ArrowDown } from 'lucide-react';
import { AssetEditor } from './Inspector';
import CosStatus from './CosStatus';
import { mediaIcons } from './CanvasNodes';
import { describeMedia } from './graph';

function parameterDefault(field) {
  if (field.type === 'textarea') return field.default || '未填写';
  if (field.type === 'select') return field.options?.find((option) => option.value === field.default)?.label || field.default || '系统默认';
  return field.default ?? '系统默认';
}

export default function LibraryInspector({ inspection, project, catalog, busy, onClose, onDelete, onSave, onMessage, onDirtyChange, onUploadCos }) {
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

  const asset = inspection.kind === 'asset' ? project.assets.find((value) => value.id === inspection.assetId) : null;
  const script = inspection.kind === 'script' ? catalog.scripts.find((value) => value.key === inspection.scriptKey) : null;
  const Icon = asset ? mediaIcons[asset.type] || FileText : Workflow;
  const title = asset?.name || script?.label || '素材属性';
  return <aside className="inspector product-inspector library-inspector">
    <header><Icon size={18} /><strong title={title}>{title}</strong><button title="关闭属性面板" onClick={onClose}><X size={17} /></button></header>
    <div className="library-inspector-context"><span>{asset ? project.name : '节点库 / 能力说明'}</span><span>属性预览</span></div>
    <div className="inspector-content">
      {asset && <CosStatus asset={asset} busy={busy || dirty} onUpload={onUploadCos}/>}
      {asset ? <AssetEditor key={asset.id} asset={asset} projectId={project.id} busy={busy} onSave={onSave} onMessage={onMessage} onDirtyChange={reportDirty} />
        : script ? <>
          <p className="script-description">{script.description}</p>
          {script.billable && <div className="service-note">运行此节点会调用已配置的模型或云服务，费用由对应服务商收取。</div>}
          <div className="field-label">输入要求</div>
          {script.inputs.map((port) => <div className="io-detail" key={port.id}><strong>{port.label}{port.optional && '（可选）'}</strong><span>{describeMedia(port)}</span>{port.optional && <small>也可在节点参数中填写内容，无需连接素材。</small>}</div>)}
          <div className="io-arrow"><ArrowDown size={17} /></div>
          <div className="field-label">输出成果</div>
          {script.outputs.map((port) => <div className="io-detail" key={port.id}><strong>{port.label}</strong><span>{describeMedia(port)}</span></div>)}
          <div className="library-default-parameters"><div className="field-label">默认参数</div>{script.parameters?.length ? <dl>{script.parameters.map((field) => <div key={field.key}><dt>{field.label}</dt><dd>{String(parameterDefault(field))}</dd>{field.help && <p>{field.help}</p>}</div>)}</dl> : <p className="muted">此节点按固定规则处理，无需配置参数。</p>}<small>拖入画布后，可为每个节点单独调整参数。</small></div>
        </> : <p className="inline-error">此项目已不存在，请重新选择。</p>}
    </div>
    <footer className="inspector-footer">
      {asset && <button className="button library-delete-button" disabled={busy} onClick={() => onDelete(asset)}><Trash2 size={14} />删除素材</button>}
      {!asset && <p className="library-drag-reminder"><GripVertical size={13} />从左侧拖拽到画布以添加</p>}
    </footer>
  </aside>;
}
