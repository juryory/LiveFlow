import React, {useEffect, useMemo, useState} from 'react';
import {ArrowLeft, ArrowUpRight, ChevronDown, Download, ExternalLink, FileText, GitBranch, History, Layers, Link2, Trash2, Workflow} from 'lucide-react';
import {buildAssetLineage} from '../../../shared/asset-lineage.mjs';
import {assetContentUrl} from './api';
import {mediaIcons} from './CanvasNodes';
import {describeMedia, formatSize} from './graph';
import './asset-lineage.css';

const timestamp = entry => new Date(entry.asset.createdAt || 0).getTime() || 0;
const newestFirst = (a, b) => Number(b.isCurrent) - Number(a.isCurrent) || timestamp(b) - timestamp(a);
const hasInferredOrigin = entry => entry.provenance === 'inferred' || entry.rootProvenance === 'inferred' || entry.asset.sourceLineage === 'inferred';
function timeLabel(value) {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}) : '生成时间未记录';
}

function FileCard({entry, projectId, root = false, inspected, busy, onInspect, onDelete, onDragAsset}) {
  const {asset} = entry;
  const Icon = mediaIcons[asset.type] || FileText;
  const href = asset.url || (!asset.collection && projectId ? `${assetContentUrl(projectId, asset.id)}?download=1` : null);
  const label = root ? entry.provenance === 'inline' ? '独立生成' : '原始素材' : entry.isCurrent ? '当前成果' : entry.isPrevious ? '上一版 · 待更新' : '历史产物';
  return <article className={`lineage-file-card ${root ? 'is-root' : ''} ${inspected ? 'is-inspected' : ''}`} data-lineage-asset-id={asset.id}>
    <button className="lineage-file-preview" draggable={!busy} onDragStart={event => {if (busy) {event.preventDefault(); return;} onDragAsset?.(event, asset.id);}} onClick={() => onInspect?.(asset)} title={`查看属性：${asset.name}`}>
      <span className={`lineage-file-icon lineage-icon-${asset.type}`}><Icon size={root ? 25 : 20} />{asset.collection && <Layers size={10} className="lineage-collection-icon" />}</span>
      <span className="lineage-file-copy"><span className="lineage-file-topline"><strong title={asset.name}>{asset.name}</strong><span className={`lineage-state ${!root && entry.isCurrent ? 'is-current' : entry.isPrevious ? 'is-stale' : ''}`}>{label}</span></span>
        <span className="lineage-file-meta">{describeMedia(asset)}{!asset.collection && Number.isFinite(asset.size) ? ` · ${formatSize(asset.size)}` : ''}{asset.url ? ' · 参考链接' : ''}</span>
        {!root && <span className="lineage-file-time">{timeLabel(asset.createdAt)}</span>}
      </span><ArrowUpRight size={14} className="lineage-file-open" />
    </button>
    <div className="lineage-file-tools">{href && <a href={href} download={asset.url ? undefined : asset.name} target="_blank" rel="noreferrer" aria-label={`${asset.url ? '打开网页' : '下载文件'} ${asset.name}`} title={asset.url ? '打开原网页' : '下载文件'}>{asset.url ? <ExternalLink size={14} /> : <Download size={14} />}</a>}<button disabled={busy} onClick={() => onDelete?.(asset)} aria-label={`删除素材 ${asset.name}`} title="删除素材"><Trash2 size={14} /></button></div>
  </article>;
}

/** A file-centric lineage tree. Relationships come only from the shared provenance index. */
export default function AssetLineage({project, catalog = {}, rootAssetId, busy = false, inspectedAssetId, onInspect, onDelete, onDragAsset, onBack, onRootChange}) {
  const index = useMemo(() => buildAssetLineage(project, catalog), [project, catalog]);
  const root = index.entries.get(rootAssetId);
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => {setShowHistory(false);}, [project?.id, rootAssetId]);

  const family = useMemo(() => {
    if (!root) return [];
    const found = new Map();
    const pending = [...(index.children.get(root.asset.id) || [])];
    while (pending.length) {
      const entry = pending.shift();
      if (!entry || entry.asset.id === root.asset.id || found.has(entry.asset.id)) continue;
      found.set(entry.asset.id, entry);
      pending.push(...(index.children.get(entry.asset.id) || []));
    }
    return [...found.values()];
  }, [index, root]);
  const current = family.filter(entry => entry.isCurrent);
  const history = family.filter(entry => !entry.isCurrent);
  const inferred = family.filter(hasInferredOrigin);
  const currentPathMemo = new Map();
  const hasCurrent = (id, visited = new Set()) => {
    if (visited.has(id)) return false;
    if (currentPathMemo.has(id)) return currentPathMemo.get(id);
    const entry = index.entries.get(id);
    const path = new Set(visited).add(id);
    const result = Boolean(entry?.isCurrent) || (index.children.get(id) || []).some(child => hasCurrent(child.asset.id, path));
    currentPathMemo.set(id, result);
    return result;
  };

  const file = (entry, isRoot = false) => <FileCard entry={entry} root={isRoot} projectId={project?.id} inspected={entry.asset.id === inspectedAssetId} busy={busy} onInspect={onInspect} onDelete={onDelete} onDragAsset={onDragAsset} />;
  // A shared asset may have several parents. Expand its subtree only once.
  const renderedIds = new Set(root ? [root.asset.id] : []);
  const renderChildren = (parentId, path, depth) => {
    const children = (index.children.get(parentId) || []).filter(entry => !path.has(entry.asset.id));
    if (!children.length) return null;
    const groups = new Map();
    for (const entry of children) {
      const detached = entry.relation === 'source-only';
      const key = `${entry.relation === 'root-only' || detached ? `${entry.relation}:` : ''}${entry.sourceNode?.id || entry.nodeLabel || entry.asset.id}`;
      if (!groups.has(key)) groups.set(key, {key, label: entry.nodeLabel || entry.sourceNode?.label || '生成节点未记录', entries: [], rootOnly: entry.relation === 'root-only', detached});
      groups.get(key).entries.push(entry);
    }
    const renderVersion = entry => {
      const repeated = renderedIds.has(entry.asset.id);
      renderedIds.add(entry.asset.id);
      if (repeated) return <li className="lineage-version" key={entry.asset.id}><button className="lineage-shared-reference" data-lineage-reference={entry.asset.id} onClick={() => onInspect?.(entry.asset)}><Link2 size={15} /><span><strong>{entry.asset.name}</strong><small>同一文件 · 已在其他分支展示</small></span><ArrowUpRight size={13} /></button></li>;
      return <li className="lineage-version" key={entry.asset.id}>
        {file(entry)}
        {hasInferredOrigin(entry) && <p className="lineage-relation-note"><Link2 size={11} /><span>{entry.provenance === 'recorded' ? '实际输入已记录，较早的原始来源为推断' : entry.relation === 'root-only' ? '可推断原始来源，历史输入版本未记录' : '关联按已有批次与连接推断'}{entry.reason && <span title={entry.reason}> · 来源推断</span>}</span></p>}
        {!!entry.missingParentIds?.length && entry.relation !== 'source-only' && <p className="lineage-relation-note"><Link2 size={11} /><span>部分上游素材已删除；保留仍可确认的来源关系。</span></p>}
        {depth < 64 ? renderChildren(entry.asset.id, new Set(path).add(entry.asset.id), depth + 1) : <p className="lineage-relation-note">分支较深，请通过文件属性查看后续来源。</p>}
      </li>;
    };
    return <ol className={`lineage-children ${depth >= 5 ? 'is-compressed' : ''}`}>
      {[...groups.values()].map(group => {
        const sorted = group.entries.sort(newestFirst);
        const primary = sorted.filter(entry => entry.isCurrent || hasCurrent(entry.asset.id));
        const older = sorted.filter(entry => !primary.includes(entry));
        const inferredGroup = group.rootOnly || sorted.every(entry => entry.provenance === 'inferred');
        return <li key={group.key} className={`lineage-stage ${inferredGroup || group.detached ? 'is-inferred' : ''}`}>
          <div className="lineage-stage-heading"><span className="lineage-stage-icon"><Workflow size={15} /></span><strong>{group.label}</strong>{group.rootOnly && <span className="lineage-inference-badge">推断归属</span>}{group.detached && <span className="lineage-inference-badge">上游已删除</span>}<small>{sorted.length} 份产物</small></div>
          {group.rootOnly && <p className="lineage-stage-explanation">历史记录只支持归属到此原始素材，未连接成已确认的处理链。</p>}
          {group.detached && <p className="lineage-stage-explanation">{sorted.some(hasInferredOrigin) ? '直接上游文件已删除，原始归属包含推断信息，按生成节点归组。' : '保留已记录的原始归属；直接上游文件已删除，按生成节点归组。'}</p>}
          {!!primary.length && <ol className="lineage-version-list">{primary.map(renderVersion)}</ol>}
          {!!older.length && <details className="lineage-history" key={`${rootAssetId}:${group.key}:${showHistory}`} open={showHistory || undefined}>
            <summary><History size={12} /><span>历史产物</span><b>{older.length}</b><ChevronDown size={13} /></summary>
            <ol className="lineage-version-list">{older.map(renderVersion)}</ol>
          </details>}
        </li>;
      })}
    </ol>;
  };

  return <section className="asset-lineage" aria-label="素材派生树">
    <header className="lineage-heading"><div className="lineage-kicker"><GitBranch size={14} /><span>素材派生树</span><span>以原始素材查看全部关联文件</span></div>
      <div className="lineage-title-row"><div><h1>{root?.asset.name || '选择一份原始素材'}</h1><p>从素材出发，沿处理节点查看成果与历史版本。</p></div>{onBack && <button className="lineage-back" onClick={onBack}><ArrowLeft size={13} />全部文件</button>}</div>
      {!!index.roots.length && onRootChange && <label className="lineage-root-picker"><span>素材来源</span><select aria-label="切换素材来源" value={rootAssetId || ''} onChange={event => onRootChange(event.target.value)}>{!root && <option value="">请选择素材</option>}{index.roots.map(entry => <option value={entry.asset.id} key={entry.asset.id}>{entry.asset.name}{entry.provenance === 'inline' ? ' · 独立生成' : ''}</option>)}</select></label>}
      {root && <div className="lineage-overview"><span><b>{family.length}</b> 份派生文件</span><span><b>{current.length}</b> 份当前成果</span><span><b>{history.length}</b> 份历史产物</span><label><input type="checkbox" checked={showHistory} onChange={event => setShowHistory(event.target.checked)} />展开历史版本</label></div>}
    </header>

    {!root ? <div className="lineage-empty"><GitBranch size={32} /><h2>从左侧选择原始素材</h2><p>点击 A.mp4 等导入素材后，这里会展示它派生出的成果和历史产物。</p></div> : <>
      {inferred.length > 0 && <div className="lineage-inference-note"><Link2 size={15} /><p>有 {inferred.length} 份产物包含推断的来源，树中标注“来源推断”；无法确认的历史处理链以虚线或“推断归属”区分。</p></div>}
      <div className="lineage-tree" role="group" aria-label={`${root.asset.name} 的派生文件`}>
        <div className="lineage-root-card">{file(root, true)}</div>
        {family.length ? renderChildren(root.asset.id, new Set([root.asset.id]), 0) : <div className="lineage-empty is-small"><GitBranch size={25} /><h2>还没有可确认的派生文件</h2><p>把素材连接到处理节点并运行后，产物会沿来源关系出现在这里。</p></div>}
      </div>
    </>}
    {index.unresolved.length > 0 && <div className="lineage-unresolved"><Layers size={14} /><span>另有 {index.unresolved.length} 份产物来源待确认，未归入这棵树。</span>{onBack && <button onClick={onBack}>查看全部文件 <ArrowUpRight size={12} /></button>}</div>}
    <p className="lineage-footnote">点击文件查看属性 · 拖拽可加入画布 · 历史产物保留原文件</p>
  </section>;
}
