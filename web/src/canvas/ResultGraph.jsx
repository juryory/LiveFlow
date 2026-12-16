import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {ReactFlow, Background, Controls, ControlButton, Handle, Position, SelectionMode, getViewportForBounds} from '@xyflow/react';
import {ArrowLeft, ArrowUpRight, Check, Clock3, Download, ExternalLink, FileText, GitBranch, GripVertical, History, Layers, Link2, Scan, Trash2, X} from 'lucide-react';
import {buildResultGraph} from './result-graph-model.mjs';
import {assetContentUrl} from './api';
import {mediaIcons} from './CanvasNodes';
import {describeMedia, formatSize} from './graph';
import './result-graph.css';

const NODE_WIDTH = 270;
const NODE_HEIGHT = 170;
const HANDLE_SIZE = 10;
const handles = [
  {id: 'input', type: 'target', position: 'left', x: -5, y: 80, width: HANDLE_SIZE, height: HANDLE_SIZE},
  {id: 'output', type: 'source', position: 'right', x: 265, y: 80, width: HANDLE_SIZE, height: HANDLE_SIZE},
];
const isInferred = entry => entry.provenance === 'inferred' || entry.rootProvenance === 'inferred' || entry.asset.sourceLineage === 'inferred';
const dateLabel = value => {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}) : '时间未记录';
};
const fileState = entry => entry.provenance === 'original' ? '原始素材' : entry.provenance === 'inline' ? entry.isCurrent ? '独立生成 · 当前' : '独立生成记录' : entry.isCurrent ? '当前成果' : entry.isPrevious ? '上一版 · 待更新' : '历史产物';

function ResultNode({data, selected}) {
  const {entry, isRoot, isBridge, isOtherSource} = data;
  const Icon = mediaIcons[entry.asset.type] || FileText;
  const label = isRoot ? entry.provenance === 'inline' ? '独立生成' : isOtherSource ? '另一输入素材' : '原始素材' : isBridge ? '上一版输入' : '当前成果';
  return <article className={`result-asset-node ${selected ? 'is-selected' : ''} ${isRoot ? 'is-source' : ''} ${isBridge ? 'is-bridge' : ''}`} data-result-asset-id={entry.id}>
    <Handle type="target" position={Position.Left} id="input" isConnectable={false} />
    <button className="result-node-main nodrag" onClick={event => {event.stopPropagation(); data.onSelect(entry);}} title={`查看 ${entry.asset.name} 的历史内容`}>
      <span className="result-node-header"><span className="result-node-type"><Icon size={15} />{isRoot ? entry.provenance === 'inline' ? entry.nodeLabel : '素材输入' : entry.nodeLabel}</span><span className={`result-node-state ${isBridge ? 'is-bridge' : isRoot ? '' : 'is-current'}`}>{isBridge ? <Clock3 size={9} /> : !isRoot ? <Check size={9} /> : null}{label}</span></span>
      <span className="result-node-file"><span className="result-node-icon"><Icon size={25} />{entry.asset.collection && <Layers size={10} />}</span><span><strong title={entry.asset.name}>{entry.asset.name}</strong><small>{describeMedia(entry.asset)}{!entry.asset.collection && Number.isFinite(entry.asset.size) ? ` · ${formatSize(entry.asset.size)}` : ''}</small></span></span>
    </button>
    <footer><span>{isInferred(entry) ? <><Link2 size={10} />来源含推断</> : isBridge ? '当前链路复用的旧输入' : '点击查看历史版本'}</span><button className="nodrag" onClick={event => {event.stopPropagation(); data.onSelect(entry);}}><History size={11} />历史{data.versionCount > 0 && <b>{data.versionCount}</b>}<ArrowUpRight size={10} /></button></footer>
    <Handle type="source" position={Position.Right} id="output" isConnectable={false} />
  </article>;
}
const nodeTypes = {result: ResultNode};

function HistoryFile({entry, projectId, busy, selected, onInspect, onDelete, onDragAsset, onRootChange, independent = false}) {
  const Icon = mediaIcons[entry.asset.type] || FileText;
  const href = entry.asset.url || (!entry.asset.collection && projectId ? `${assetContentUrl(projectId, entry.id)}?download=1` : null);
  return <article className={`result-history-file ${selected ? 'is-selected' : ''}`} data-result-history-id={entry.id}>
    <div className="result-history-file-heading"><Icon size={16} /><strong title={entry.asset.name}>{entry.asset.name}</strong><span className={entry.isCurrent ? 'is-current' : ''}>{fileState(entry)}</span></div>
    <p>{entry.nodeLabel} · {dateLabel(entry.asset.createdAt)}</p>
    <small>{describeMedia(entry.asset)}{isInferred(entry) ? ' · 来源含推断' : ''}</small>
    {entry.missingParentIds?.length > 0 && <small className="result-history-warning">部分上游文件已删除，原始归属保留。</small>}
    <div className="result-history-file-actions"><button onClick={() => onInspect?.(entry.asset)}><ArrowUpRight size={11} />属性</button>{href && <a href={href} download={entry.asset.url ? undefined : entry.asset.name} target="_blank" rel="noreferrer" aria-label={`${entry.asset.url ? '打开网页' : '下载文件'} ${entry.asset.name}`}>{entry.asset.url ? <ExternalLink size={12} /> : <Download size={12} />}</a>}{independent && onRootChange && <button onClick={() => onRootChange(entry.id)}>查看该次成果</button>}
      {onDragAsset && <button className="result-history-reuse" draggable={!busy} disabled={busy} onDragStart={event => {event.stopPropagation(); if (busy) {event.preventDefault(); return;} onDragAsset(event, entry.id);}} title="按住此手柄，将文件拖入工作流画布" aria-label={`拖入工作流 ${entry.asset.name}`}><GripVertical size={12} /></button>}
      <button className="result-history-delete" disabled={busy} onClick={() => onDelete?.(entry.asset)} aria-label={`删除素材 ${entry.asset.name}`} title="删除素材"><Trash2 size={12} /></button>
    </div>
  </article>;
}

function ResultHistoryPanel({entry, history, projectId, busy, onClose, onInspect, onDelete, onDragAsset, onRootChange}) {
  const independent = history.historyKind === 'independent';
  const versions = independent ? history.independentVersions || [] : (history.versions || []).filter(item => !item.isCurrent);
  return <aside className="result-history-panel" aria-label="成果历史">
    <header><History size={16} /><strong>成果历史</strong><button aria-label="关闭成果历史" onClick={onClose}><X size={17} /></button></header>
    <div className="result-history-scroll">
      <div className="result-history-selected"><span>{entry.provenance === 'original' ? '原始素材' : entry.nodeLabel}</span><h2>{entry.asset.name}</h2><p>{describeMedia(entry.asset)}{entry.isCurrent ? ' · 当前使用' : ''}</p><button onClick={() => onInspect?.(entry.asset)}><ArrowUpRight size={12} />查看文件属性</button></div>
      <h3 className="result-history-list-heading">{independent ? '独立生成记录' : '历史版本'}<span>{versions.length}</span></h3>
      <p className="result-history-description">{independent ? '同一操作独立生成的其他记录，按生成时间排列。' : '按生成时间查看该成果的旧版本，派生关系可在画布中查看。'}</p>
      {versions.some(isInferred) && <div className="result-history-inference"><Link2 size={12} /><span>部分旧版本的来源为推断，已在对应文件上标注。</span></div>}
      {versions.length ? <div className="result-version-list">{versions.map(item => <div key={item.id} className="result-version-item"><HistoryFile entry={item} projectId={projectId} selected={item.id === entry.id} busy={busy} onInspect={onInspect} onDelete={onDelete} onDragAsset={onDragAsset} onRootChange={onRootChange} independent={independent} /></div>)}</div>
        : <div className="result-history-empty"><History size={25} /><strong>{independent ? '还没有其他独立生成记录' : '还没有历史版本'}</strong><p>{entry.provenance === 'original' ? '原始素材的加工成果在画布中展示，点击成果节点查看它的历史版本。' : '该成果重新生成后，旧文件会保留在这里。'}</p></div>}
    </div>
    <footer>按每次生成记录整理；手动编辑不会新增生成版本。<br />查看历史不会重新执行任务。</footer>
  </aside>;
}

export default function ResultGraph({project, catalog = {}, rootAssetId, theme = 'light', busy = false, onInspect, onDelete, onDragAsset, onBack, onRootChange, externalInspectorOpen = false, onSelectResult}) {
  const model = useMemo(() => buildResultGraph(project, catalog, rootAssetId), [project, catalog, rootAssetId]);
  const [selectedId, setSelectedId] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [visualSelectedIds, setVisualSelectedIds] = useState([]);
  const [flow, setFlow] = useState(null);
  const paneRef = useRef(null);
  const selected = model.index.entries.get(selectedId);
  const history = useMemo(() => selected ? model.historyFor(selectedId) : null, [model, selectedId, selected]);
  const historyVisible = Boolean(panelOpen && selected && history && !externalInspectorOpen);
  useEffect(() => {setSelectedId(null); setPanelOpen(false); setVisualSelectedIds([]);}, [project?.id, rootAssetId]);
  useEffect(() => {if (selectedId && !selected) {setSelectedId(null); setPanelOpen(false);}}, [selectedId, selected]);
  const selectResult = useCallback(entry => {
    if (onSelectResult?.(entry) === false) return;
    setSelectedId(entry.id);
    setVisualSelectedIds([entry.id]);
    setPanelOpen(true);
  }, [onSelectResult]);
  const inspect = asset => {if (onInspect?.(asset) !== false) setPanelOpen(false);};
  const signature = model.nodes.map(node => `${node.id}:${node.position.x}:${node.position.y}`).join('|');
  const fit = useCallback((duration = 0) => {
    const pane = paneRef.current;
    if (!flow || !pane?.clientWidth || !pane.clientHeight || !model.nodes.length) return;
    const left = Math.min(...model.nodes.map(node => node.position.x));
    const top = Math.min(...model.nodes.map(node => node.position.y));
    const right = Math.max(...model.nodes.map(node => node.position.x + NODE_WIDTH));
    const bottom = Math.max(...model.nodes.map(node => node.position.y + NODE_HEIGHT));
    // This read-only graph does not echo React Flow's queued node replacements.
    // Fit its fixed card bounds directly, including after the history dock opens.
    const viewport = getViewportForBounds({x: left, y: top, width: right - left, height: bottom - top}, pane.clientWidth, pane.clientHeight, .22, 1, .18);
    return flow.setViewport(viewport, {duration});
  }, [flow, signature]);
  useLayoutEffect(() => {
    fit(0);
  }, [fit, historyVisible, externalInspectorOpen]);
  useEffect(() => {
    if (!flow || !paneRef.current) return;
    let timer;
    const observer = new ResizeObserver(() => {clearTimeout(timer); timer = setTimeout(() => fit(0), 180);});
    observer.observe(paneRef.current);
    const frame = requestAnimationFrame(() => fit(0));
    return () => {observer.disconnect(); clearTimeout(timer); cancelAnimationFrame(frame);};
  }, [flow, fit, signature]);
  const nodes = useMemo(() => model.nodes.map(node => ({...node, width: NODE_WIDTH, height: NODE_HEIGHT, initialWidth: NODE_WIDTH, initialHeight: NODE_HEIGHT, measured: {width: NODE_WIDTH, height: NODE_HEIGHT}, handles,
    selected: visualSelectedIds.includes(node.id), ariaLabel: `${node.data.entry.asset.name}，点击查看历史`,
    data: {...node.data, onSelect: selectResult}})), [model.nodes, visualSelectedIds, selectResult]);
  const edges = useMemo(() => model.edges.map(edge => ({...edge, type: 'smoothstep', selectable: false,
    style: {stroke: edge.data?.inferred || edge.data?.membership || edge.data?.detached ? 'var(--muted)' : 'var(--flow-edge)', strokeWidth: 1.4, strokeDasharray: edge.data?.inferred || edge.data?.membership || edge.data?.detached ? '5 4' : undefined},
    labelStyle: {fill: 'var(--muted)', fontSize: 9}, labelBgStyle: {fill: 'var(--canvas)'}, labelBgPadding: [6, 3], labelBgBorderRadius: 4})), [model.edges]);
  const inferredEdges = edges.some(edge => edge.data?.inferred || edge.data?.membership || edge.data?.detached);
  const root = model.root;
  return <section className="result-graph" aria-label="成果节点画布">
    <header className="result-graph-heading"><div className="result-graph-title"><span><GitBranch size={15} />成果节点</span><h1 title={root?.asset.name}>{root?.asset.name || '选择一份原始素材'}</h1><p>画布展示成果与派生关系，点击节点查看历史版本。</p></div><div className="result-graph-heading-actions">
      {!!model.index.roots.length && onRootChange && <select aria-label="切换成果来源" value={rootAssetId || ''} onChange={event => onRootChange(event.target.value)}>{!root && <option value="">请选择素材</option>}{model.index.roots.map(entry => <option key={entry.id} value={entry.id}>{entry.asset.name}{entry.provenance === 'inline' ? ' · 独立生成' : ''}</option>)}</select>}
      {onBack && <button onClick={onBack}><ArrowLeft size={12} />全部文件</button>}
    </div></header>
    <div className="result-graph-toolbar"><div><span><b>{model.current.length}</b> 当前成果</span><span><b>{model.history.length}</b> 历史产物</span>{inferredEdges && <span className="result-graph-legend"><i />推断或来源归属</span>}</div><div>{selected && !historyVisible && <button onClick={() => selectResult(selected)}><History size={12} />查看历史</button>}<button disabled={!nodes.length} onClick={() => fit()}><Scan size={13} />适应视图</button></div></div>
    <div className={`result-graph-body ${historyVisible ? 'history-open' : ''}`}>
      <div ref={paneRef} className="result-graph-flow">
        {root ? <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={setFlow} onNodeClick={(_, node) => selectResult(node.data.entry)}
          onNodesChange={changes => {
            const flags = changes.filter(change => change.type === 'select');
            if (!flags.length) return;
            setVisualSelectedIds(current => { const next = new Set(current); flags.forEach(change => change.selected ? next.add(change.id) : next.delete(change.id)); return [...next]; });
          }}
          nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} deleteKeyCode={null} edgesFocusable={false} multiSelectionKeyCode={['Control', 'Meta']}
          selectionOnDrag selectionMode={SelectionMode.Partial} selectionKeyCode={null} colorMode={theme}
          panOnDrag={[1]} panActivationKeyCode="Space" zoomOnDoubleClick={false} minZoom={.22} maxZoom={1.6}
          onPaneClick={() => {setPanelOpen(false);setVisualSelectedIds([]);}} proOptions={{hideAttribution: false}}>
          <Background gap={22} size={1} color="var(--line)" /><Controls showFitView={false} showInteractive={false}><ControlButton onClick={() => fit()} title="适应成果视图" aria-label="适应成果视图"><Scan size={14} /></ControlButton></Controls>
        </ReactFlow> : <div className="result-graph-empty"><GitBranch size={34} /><h2>从左侧选择原始素材</h2><p>这里会用成果节点展示原始素材加工后的当前链路。</p></div>}
        {root && nodes.length === 1 && <div className="result-graph-alone"><span>尚无可确认的当前成果</span><small>可点击原始素材节点查看已有历史产物。</small></div>}
        <div className="result-graph-help">点击节点查看历史 · 左键框选 · 中键 / 空格拖动平移 · 滚轮缩放</div>
      </div>
      {historyVisible && <ResultHistoryPanel key={selected.id} entry={selected} history={history} projectId={project?.id} busy={busy} onClose={() => setPanelOpen(false)} onInspect={inspect} onDelete={onDelete} onDragAsset={onDragAsset} onRootChange={onRootChange} />}
    </div>
    {model.unresolved.length > 0 && <div className="result-graph-unresolved"><Link2 size={12} /><span>{model.unresolved.length} 份产物来源待确认，未强行连接到主图。</span>{onBack && <button onClick={onBack}>查看全部文件</button>}</div>}
  </section>;
}
