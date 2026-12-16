import React from 'react';
import {FileText, FolderOpen, GitBranch, GripVertical, Trash2} from 'lucide-react';
import {mediaIcons} from './CanvasNodes';
import {describeMedia, formatSize} from './graph';
import './library-sources.css';

function descendants(index, rootId) {
  const visited = new Set([rootId]);
  const result = [];
  const queue = [rootId];
  while (queue.length) {
    for (const child of index.children.get(queue.shift()) || []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push(child);
      queue.push(child.id);
    }
  }
  return result;
}

export default function LibrarySources({index, graph, hiddenAssetIds = new Set(), query = '', busy, activeRootId, inspectedAssetId, onOpenRoot, onInspect, onDelete, onDragAsset, onShowAll}) {
  const needle = query.trim().toLowerCase();
  const matches = entry => `${entry.asset.name} ${entry.nodeLabel || ''} ${describeMedia(entry.asset)}`.toLowerCase().includes(needle);
  const roots = index.roots.map(entry => ({entry, derived: descendants(index, entry.id)}))
    .filter(({entry, derived}) => !hiddenAssetIds.has(entry.id) && (!needle || matches(entry) || derived.some(matches)));
  const unresolved = index.unresolved.filter(entry => !hiddenAssetIds.has(entry.id) && (!needle || matches(entry)));
  const isPromptSource = entry => {
    const id = entry.sourceNode?.id;
    const key = graph?.nodes?.find(node => node.id === id)?.data?.scriptKey || entry.asset.producerNode?.scriptKey;
    const outgoing = (graph?.edges || []).filter(edge => edge.source === id);
    return entry.provenance === 'inline' && key === 'text_input' && outgoing.length > 0 && outgoing.every(edge => edge.targetHandle === 'prompt');
  };
  const promptRoots = roots.filter(({entry}) => isPromptSource(entry));
  const row = (entry, derived = null) => {
    const asset = entry.asset;
    const Icon = mediaIcons[asset.type] || FileText;
    const isRoot = derived !== null;
    return <div key={entry.id} className={`library-asset-row library-source-row ${activeRootId === entry.id || inspectedAssetId === entry.id ? 'inspecting' : ''}`}>
      <button className="library-asset" draggable={!busy} onDragStart={event => onDragAsset(event, asset.id)} onClick={() => isRoot ? onOpenRoot(asset) : onInspect(asset)} title={isRoot ? `查看相关文件：${asset.name}` : `查看属性：${asset.name}`}>
        <Icon size={19} /><span><strong title={asset.name}>{asset.name}</strong><small>{describeMedia(asset)}{!asset.collection && asset.size != null ? ` · ${formatSize(asset.size)}` : ''}</small>
          {isRoot && <span className="library-source-descendants"><GitBranch size={11} />{derived.length ? `${derived.length} 项派生文件` : entry.provenance === 'inline' ? '独立生成 · 暂无下游' : '暂无派生文件'}</span>}
        </span><GripVertical size={13} />
      </button>
      <button className="asset-row-delete" disabled={busy} title={`删除素材 ${asset.name}`} aria-label={`删除素材 ${asset.name}`} onClick={() => onDelete(asset)}><Trash2 size={13} /></button>
    </div>;
  };
  return <div className="library-source-list">
    {['original', 'inline'].map(kind => {
      const items = roots.filter(({entry}) => entry.provenance === kind && !isPromptSource(entry));
      return items.length ? <section className="library-source-group" key={kind}>
        <header><strong>{kind === 'original' ? '原始素材' : '独立生成'}</strong><span>{items.length}</span></header>
        {items.map(({entry, derived}) => row(entry, derived))}
      </section> : null;
    })}
    {promptRoots.length > 0 && <details className="library-unresolved-sources" open={needle ? true : undefined}>
      <summary>提示词 <span>{promptRoots.length}</span></summary>
      <p>文字输入节点保存的提示词快照。</p>
      <div>{promptRoots.map(({entry, derived}) => row(entry, derived))}</div>
    </details>}
    {unresolved.length > 0 && <details className="library-unresolved-sources" open={needle ? true : undefined}>
      <summary>来源待确认 <span>{unresolved.length}</span></summary>
      <p>这些产物暂时无法确认原始来源，可单独查看。</p>
      <div>{unresolved.map(entry => row(entry))}</div>
    </details>}
    {!roots.length && !unresolved.length && <div className="library-empty"><FolderOpen size={25} /><p>{needle ? '没有找到相符素材或派生文件' : '导入原始素材，开始建立派生树。'}</p></div>}
    <button className="library-all-files" onClick={onShowAll}><FolderOpen size={13} />查看全部文件</button>
  </div>;
}
