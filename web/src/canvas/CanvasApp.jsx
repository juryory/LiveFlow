import {uuid} from './uuid.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import liveFlowLogo from '../../../assets/liveflow-logo.png';
import { exportCanvas } from './export-canvas';
import { Cloud, LogOut, ImageDown } from 'lucide-react';
import { ReactFlow, Background, Controls, MiniMap, SelectionMode, useKeyPress } from '@xyflow/react';
import { LayoutGrid, FolderOpen, Workflow, Settings, Sun, Moon, Clock, Plus, Copy, Search, Play, Square, Upload, Link, Check, Download, ChevronDown, ChevronRight, X, RotateCcw, PanelRightClose, FileText, AlertCircle, LoaderCircle, ArrowUpRight, Trash2, GripVertical } from 'lucide-react';
import { TaskCenter } from './TaskCenter';
import { useProject } from './useProject';
import { connectionProblem, describeMedia, findFreePosition, formatSize, mediaLabels, newNode, resolveScriptPorts } from './graph';
import { downloadProject } from './api';
import {portableWorkflow} from '../../../shared/workflow-transfer.mjs';
import { mediaIcons, nodeTypes, StatusBadge } from './CanvasNodes';
import Inspector from './Inspector';
import CutResults from './CutResults';
import CutReview from './CutReview';
import UploadProgress from './UploadProgress';
import LibraryInspector from './LibraryInspector';
import LibraryResizeHandle, { useLibraryWidth } from './LibraryResizeHandle';
import AllFiles from './AllFiles';
import SettingsPanel from './SettingsPanel';
import CosBrowser from './CosBrowser';
import {nodeAttachments, nodePromptInput, batchItemCount} from './node-prompt.mjs';
import useTheme from './useTheme';

const noop = () => {};
const defaultCategories = [
  { key: 'input', label: '素材输入', color: '#607993' },
  { key: 'text', label: '文本与 LLM', color: '#9B0303' },
  { key: 'image', label: '图像', color: '#8a6ca3' },
  { key: 'audio_video', label: '音视频', color: '#617f94' },
  { key: 'conversion', label: '格式转换', color: '#a27c42' },
  { key: 'control', label: '集合与控制', color: '#687FA0' },
];
const legacyCategories = {
  transcode: 'audio_video', denoise: 'audio_video', asr: 'audio_video',
  section_images: 'image', cover: 'image', image_cover: 'image', generate_image: 'image', render_long_image: 'image',
  split_srt: 'conversion', merge_srt: 'conversion', full_transcript: 'conversion',
  summary_merge: 'conversion', render_html: 'conversion', short_subtitle: 'conversion',
};
const scriptCategory = (script) => script.category || legacyCategories[script.key] || 'text';
const matchesQuery = (value, query) => value.toLowerCase().includes(query.trim().toLowerCase());
const SubtitleStudio=React.lazy(()=>import('./SubtitleStudio'));
const SelectionStudio=React.lazy(()=>import('./Studio'));
const liveTemplateNames = {live_cut:'直播智能拆条', live_universal: '直播工作流 · 基础节点版', live: '直播工作流 · 节点版', live_llm: '直播工作流 · LLM编排版'};

function Modal({ title, children, onClose }) {
  return <div className="modal-overlay" onClick={onClose}>
    <section className="modal product-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <button className="close" aria-label="关闭对话框" onClick={onClose}><X size={20} /></button>
      <Workflow className="accent" size={26} /><h2>{title}</h2>{children}
    </section>
  </div>;
}

export default function CanvasApp() {
  const state = useProject();
  // React Flow's guarded key hook ignores Space typed into input/textarea fields.
  const spacePanning = useKeyPress('Space', { actInsideInputWithModifier: false });
  const { catalog, projects, project, graph, busy, running, loading, error, saveState } = state;
  const navigationBusy = loading || state.working || project?.cloudTransfer?.status === 'uploading';
  const [latestTask, setLatestTask] = useState(null);
  const runLabels = {queued: '排队中', running: '运行中', review: '待审核', completed: '已完成', failed: '失败', cancelled: '已停止'};
  const {theme, themeMode, setThemeMode} = useTheme();
  const [selection, setSelection] = useState({ nodes: [], edges: [] });
  const [nodeMeasurements, setNodeMeasurements] = useState({});
  const [marqueeActive, setMarqueeActive] = useState(false);
  const [view, setView] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('view');
    return ['lineage', 'files'].includes(requested) ? '成果' : '画布';
  });
  const [fileOwnerId, setFileOwnerId] = useState(null);
  const foreignId = view === '成果' && fileOwnerId !== project?.id ? fileOwnerId : null;
  const other = useProject(foreignId);
  const files = foreignId ? other : state;
  const fileProject = foreignId && other.project?.id !== foreignId ? null : files.project;
  const [query, setQuery] = useState('');
  const [libraryCategory, setLibraryCategory] = useState('all');
  const [showAdvanced,setShowAdvanced]=useState(false);
  const [showLegacy, setShowLegacy] = useState(false);
  const [createMenu, setCreateMenu] = useState(null);
  const [createQuery, setCreateQuery] = useState('');
  const [createCategory, setCreateCategory] = useState('all');
  const [modal, setModal] = useState(null);
  const [projectName, setProjectName] = useState('');
  const [projectTemplate, setProjectTemplate] = useState('live_universal');
  const [templateLongImage, setTemplateLongImage] = useState(false);
  const [templateSourceId, setTemplateSourceId] = useState('');
  const [projectCreateError, setProjectCreateError] = useState('');
  const [projectActionName, setProjectActionName] = useState('');
  const [projectActionError, setProjectActionError] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkName, setLinkName] = useState('');
  const [toast, setToast] = useState('');
  const [promptEditRequest, setPromptEditRequest] = useState(null);
  const [logOpen, setLogOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [flow, setFlow] = useState(null);
  const [assetDirty, setAssetDirty] = useState(false);
  const [mobileLibrary, setMobileLibrary] = useState(false);
  const [inspection, setInspection] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const fileRef = useRef(null);
  const contextFileRef = useRef(null);
  const contextImportRef = useRef(null);
  const contextLinkRef = useRef(null);
  const createMenuRef = useRef(null);
  const connectionError = useRef('');
  const workspaceRef = useRef(null);
  const workflowFileRef = useRef(null);
  const selectionRef = useRef(selection);
  const assetDirtyRef = useRef(assetDirty);
  const inspectionRef = useRef(inspection);
  const measurementRef = useRef(nodeMeasurements);
  const graphNodeIdsRef = useRef(new Set());
  graphNodeIdsRef.current = new Set(graph.nodes.map((node) => node.id));
  assetDirtyRef.current = assetDirty;

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4200);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!promptEditRequest) return;
    const timer = setTimeout(() => setPromptEditRequest(null), 500);
    return () => clearTimeout(timer);
  }, [promptEditRequest]);
  useEffect(() => {
    if (!createMenu) return;
    const onOutside = (event) => { if (!createMenuRef.current?.contains(event.target)) setCreateMenu(null); };
    const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setCreateMenu(null); } };
    const onResize = () => setCreateMenu(null);
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [createMenu]);
  useEffect(() => { setCreateMenu(null); }, [busy, loading, view, project?.id]);
  useEffect(() => {
    const empty = { nodes: [], edges: [] };
    selectionRef.current = empty;
    setSelection(empty);
    inspectionRef.current = null;
    setInspection(null);
    setDeleteTarget(null);
    contextImportRef.current = null;
    contextLinkRef.current = null;
    measurementRef.current = {};
    setNodeMeasurements({});
  }, [project?.id]);

  useEffect(() => {
    const nodes = selectionRef.current.nodes.filter((id) => graph.nodes.some((node) => node.id === id));
    const edges = selectionRef.current.edges.filter((id) => graph.edges.some((edge) => edge.id === id));
    if (nodes.length !== selectionRef.current.nodes.length || edges.length !== selectionRef.current.edges.length) {
      selectionRef.current = { nodes, edges };
      setSelection({ nodes, edges });
    }
    if (inspectionRef.current?.kind === 'asset' && fileProject && !fileProject.assets.some((asset) => asset.id === inspectionRef.current.assetId)) {
      inspectionRef.current = { kind: 'none' };
      setInspection({ kind: 'none' });
    }
  }, [graph.nodes, graph.edges, fileProject?.assets]);

  useEffect(() => {
    const entries = Object.entries(measurementRef.current);
    if (entries.every(([id]) => graphNodeIdsRef.current.has(id))) return;
    const next = Object.fromEntries(entries.filter(([id]) => graphNodeIdsRef.current.has(id)));
    measurementRef.current = next;
    setNodeMeasurements(next);
  }, [graph.nodes]);

  const selectedId = selection.nodes.length === 1 ? selection.nodes[0] : null;
  const selectedEdge = !selection.nodes.length && selection.edges.length === 1 ? selection.edges[0] : null;
  const selected = !inspection && !marqueeActive && graph.nodes.find((node) => node.id === selectedId);
  const libraryInspection = inspection?.kind === 'asset' || inspection?.kind === 'script' ? inspection : null;
  const { width: libraryWidth, setWidth: setLibraryWidth, maxWidth: libraryMaxWidth, resetWidth: resetLibraryWidth } = useLibraryWidth({ inspectorOpen: Boolean(selected || libraryInspection) });
  const reportAssetDirty = useCallback((dirty) => {
    assetDirtyRef.current = dirty;
    setAssetDirty(dirty);
    files.setEditorDirty(dirty);
  }, [files.setEditorDirty]);
  const allowInspectorChange = useCallback(() => {
    if (!assetDirtyRef.current) return true;
    if (!window.confirm('修改尚未保存，放弃修改并切换？')) return false;
    assetDirtyRef.current = false;
    setAssetDirty(false);
    return true;
  }, []);
  const inspectLibrary = useCallback((next) => {
    const current = inspectionRef.current;
    if (current?.kind === next.kind && current.assetId === next.assetId && current.scriptKey === next.scriptKey) return true;
    if (!allowInspectorChange()) return false;
    inspectionRef.current = next;
    setInspection(next);
    if (next.kind === 'asset' || window.matchMedia('(max-width: 760px)').matches) setMobileLibrary(false);
    return true;
  }, [allowInspectorChange]);
  const prepareResultSelection = useCallback(() => {
    if (!allowInspectorChange()) return false;
    inspectionRef.current = { kind: 'none' };
    setInspection({ kind: 'none' });
    return true;
  }, [allowInspectorChange]);
  const changeFile = (owner, asset) => {
    if (other.working || !prepareResultSelection()) return false;
    setFileOwnerId(owner);
    if (asset) inspectLibrary({kind: 'asset', assetId: asset.id});
    return true;
  };
  const showFiles = () => {
    if (view === '成果' || !changeFile(null)) return;
    setMobileLibrary(false);
    setView('成果');
  };
  const showCanvas = () => {
    if (view !== '画布' && !changeFile(null)) return false;
    setView('画布');
    return true;
  };
  const closeInspector = useCallback(() => {
    if (!allowInspectorChange()) return;
    inspectionRef.current = { kind: 'none' };
    setInspection({ kind: 'none' });
  }, [allowInspectorChange]);
  const commitSelection = useCallback((next) => {
    const previous = selectionRef.current;
    const sameItems = (left, right) => left.length === right.length && left.every((id) => right.includes(id));
    if (sameItems(previous.nodes, next.nodes) && sameItems(previous.edges, next.edges) && !inspectionRef.current) return;
    const leavesEditor = Boolean(inspectionRef.current) || (previous.nodes.length === 1
      && (next.nodes.length !== 1 || next.nodes[0] !== previous.nodes[0]));
    if (leavesEditor && assetDirtyRef.current) {
      if (!window.confirm('素材内容尚未保存，放弃修改并切换？')) {
        // Re-send the controlled flags to restore a selection rejected by the user.
        setSelection({ nodes: [...previous.nodes], edges: [...previous.edges] });
        return;
      }
      assetDirtyRef.current = false;
      setAssetDirty(false);
    }
    inspectionRef.current = null;
    setInspection(null);
    selectionRef.current = next;
    setSelection(next);
  }, []);
  const select = useCallback((id) => commitSelection({ nodes: id ? [id] : [], edges: [] }), [commitSelection]);
  const applySelectionChanges = useCallback((kind, changes) => {
    const relevant = changes.filter((change) => change.type === 'select' || change.type === 'remove');
    if (!relevant.length) return;
    const ids = new Set(selectionRef.current[kind]);
    relevant.forEach((change) => {
      if (change.type === 'select' && change.selected) ids.add(change.id);
      else ids.delete(change.id);
    });
    commitSelection({ ...selectionRef.current, [kind]: [...ids] });
  }, [commitSelection]);
  const hasBoard=graph.nodes.some(n=>n.data.scriptKey==='cut_board');
  const board=graph.nodes.find(n=>n.data.scriptKey==='cut_board'&&project?.runtime?.[n.id]?.status==='completed');
  const cutReview=graph.nodes.find(n=>n.data.scriptKey==='cut_review'&&project?.runtime?.[n.id]?.status==='completed');
  const cutExport=graph.nodes.find(n=>n.data.scriptKey==='cut_export'&&project?.runtime?.[n.id]?.status==='completed');
  const waitingNode = graph.nodes.find(node => project?.runtime?.[node.id]?.status === 'completed' && project.runtime[node.id].reviewPending);
  const flowNodes = useMemo(() => graph.nodes.map((node) => ({
    ...node, type: node.kind, selected: selection.nodes.includes(node.id),
    measured: nodeMeasurements[node.id],
    data: {
      ...node.data,
      asset: project?.assets.find((asset) => asset.id === node.data.assetId),
      script: resolveScriptPorts(catalog.scripts.find((script) => script.key === node.data.scriptKey), node.data.parameters),
      attachments: node.kind === 'script' ? nodeAttachments(node, graph, project, catalog) : [],
      connectedPrompt: node.kind === 'script' ? nodePromptInput(node, graph, project, catalog) : null,
      batchCount: ['batch_llm', 'iterate_llm'].includes(node.data.scriptKey) ? batchItemCount(node, graph, project, catalog) : null,
      busy,
      onEditPrompt: () => {
        if (busy || (selectedId !== node.id && !allowInspectorChange())) return;
        select(node.id);
        setPromptEditRequest({nodeId: node.id, token: Date.now()});
      },
      onRefine: catalog.runtime?.edition==='cloud' && !catalog.runtime.lan ? async ()=>{
        try {
          const snapshot=await state.save();
          const asset=snapshot.runtime[node.id]?.outputs?.find(o=>o.format==='srt');
          if (!asset) return;
          const audio=snapshot.assets.find(a=>a.type==='audio' && asset.inputAssetIds?.includes(a.id));
          setModal({subtitle:{snapshot,asset,audio,id:node.id}});
        } catch { /* save displays the project error */ }
      } : null,
      onOpenBoard:()=>setModal({board:node.id}),
      runtime: project?.runtime?.[node.id], projectId: project?.id,
    },
  })), [graph, project, catalog.scripts, catalog.runtime, state.save, selection.nodes, nodeMeasurements, busy, selectedId, allowInspectorChange, select]);
  const flowEdges = useMemo(() => graph.edges.map((edge) => ({
    ...edge, selected: selection.edges.includes(edge.id),
    sourceHandle: edge.sourceHandle || 'output', targetHandle: edge.targetHandle || 'input',
    animated: project?.runtime?.[edge.target]?.status === 'running',
    style: { stroke: selection.edges.includes(edge.id) ? 'var(--accent)' : 'var(--flow-edge)', strokeWidth: selection.edges.includes(edge.id) ? 2 : 1.5 },
  })), [graph.edges, project?.runtime, selection.edges]);

  const centerPosition = () => {
    const bounds = workspaceRef.current?.getBoundingClientRect();
    return flow && bounds ? flow.screenToFlowPosition({ x: bounds.left + bounds.width / 2 - 100, y: bounds.top + bounds.height / 2 - 60 }) : { x: 100, y: 120 };
  };

  const addScript = (key, position) => {
    if (busy || !project) return;
    const node = newNode('script', { scriptKey: key }, findFreePosition(graph, 'script', position || centerPosition()));
    state.editGraph((value) => ({ ...value, nodes: [...value.nodes, node] }));
    select(node.id);
    setView('画布');
    setMobileLibrary(false);
  };
  const addAsset = (asset, position) => {
    if (busy) return;
    const node = newNode('media', { assetId: asset.id }, findFreePosition(graph, 'media', position || centerPosition()));
    state.editGraph((value) => ({ ...value, nodes: [...value.nodes, node] }));
    select(node.id);
    setView('画布');
    setMobileLibrary(false);
  };
  const removeNodes = (ids) => {
    if (busy) return;
    if (assetDirty && ids.includes(selectedId)) {
      if (!window.confirm('素材内容尚未保存，放弃修改并移出节点？')) return;
      assetDirtyRef.current = false;
      setAssetDirty(false);
    }
    state.editGraph((value) => ({
      nodes: value.nodes.filter((node) => !ids.includes(node.id)),
      edges: value.edges.filter((edge) => !ids.includes(edge.source) && !ids.includes(edge.target)),
    }));
    commitSelection({ nodes: selectionRef.current.nodes.filter((id) => !ids.includes(id)), edges: selectionRef.current.edges.filter((id) => graph.edges.some((edge) => edge.id === id && !ids.includes(edge.source) && !ids.includes(edge.target))) });
  };
  const onNodesChange = useCallback((changes) => {
    // React Flow needs measurements echoed into controlled nodes. Keep these UI
    // dimensions outside the persisted graph, and accept them even while busy.
    let nextMeasurements = measurementRef.current;
    changes.forEach((change) => {
      if (change.type !== 'dimensions' || !graphNodeIdsRef.current.has(change.id)) return;
      const { width, height } = change.dimensions || {};
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
      const previous = nextMeasurements[change.id];
      if (previous?.width === width && previous?.height === height) return;
      if (nextMeasurements === measurementRef.current) nextMeasurements = { ...measurementRef.current };
      nextMeasurements[change.id] = { width, height };
    });
    if (nextMeasurements !== measurementRef.current) {
      measurementRef.current = nextMeasurements;
      setNodeMeasurements(nextMeasurements);
    }
    applySelectionChanges('nodes', changes);
    if (busy) return;
    const positions = changes.filter((change) => change.type === 'position' && change.position);
    const removals = changes.filter((change) => change.type === 'remove').map((change) => change.id);
    if (!positions.length && !removals.length) return;
    state.editGraph((value) => ({
      nodes: value.nodes.filter((node) => !removals.includes(node.id)).map((node) => {
        const position = positions.find((change) => change.id === node.id)?.position;
        return position ? { ...node, position } : node;
      }),
      edges: value.edges.filter((edge) => !removals.includes(edge.source) && !removals.includes(edge.target)),
    }));
  }, [busy, state.editGraph, applySelectionChanges]);

  const onConnect = (connection) => {
    if (busy) return;
    const problem = connectionProblem(connection, graph, project, catalog);
    if (problem) { setToast(problem); return; }
    state.editGraph((value) => ({ ...value, edges: [...value.edges, { ...connection, id: uuid() }] }));
  };
  const validConnection = (connection) => {
    if (busy || !project) return false;
    const problem = connectionProblem(connection, graph, project, catalog);
    connectionError.current = problem || '';
    return !problem;
  };

  const importFiles = async (files, position, addToCanvas = false) => {
    if (!files.length || busy || !project) return;
    try {
      const assets = await state.importFiles(Array.from(files), position || centerPosition(), { addToCanvas });
      if (assets.length) setToast(`已导入 ${assets.length} 项素材`);
    } catch { /* Request errors appear in the banner. */ }
  };
  const openCreateMenu = (event) => {
    event.preventDefault();
    if (busy || loading || !project || view !== '画布') return;
    const width = Math.min(420, window.innerWidth - 24);
    const height = Math.min(560, window.innerHeight - 24);
    setCreateQuery('');
    setCreateCategory('all');
    setCreateMenu({
      left: Math.max(12, Math.min(event.clientX, window.innerWidth - width - 12)),
      top: Math.max(12, Math.min(event.clientY, window.innerHeight - height - 12)),
      position: flow?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) || centerPosition(),
    });
  };
  const createScriptAtMenu = (script) => {
    if (busy || !createMenu) return;
    const position = createMenu.position;
    setCreateMenu(null);
    if (allowInspectorChange()) addScript(script.key, position);
  };
  const createMediaAtMenu = (type) => {
    if (busy || !createMenu) return;
    contextImportRef.current = { type, position: createMenu.position };
    const media = catalog.mediaTypes.find((item) => item.type === type || item.key === type);
    contextFileRef.current.accept = media?.extensions.map((extension) => `.${extension.replace(/^\./, '')}`).join(',') || '';
    contextFileRef.current.value = '';
    setCreateMenu(null);
    contextFileRef.current.click();
  };
  const createLinkAtMenu = () => {
    if (busy || !createMenu) return;
    if (!allowInspectorChange()) return;
    contextLinkRef.current = createMenu.position;
    setCreateMenu(null);
    setLinkUrl('');
    setLinkName('');
    setModal('link');
  };
  const onDrop = (event) => {
    event.preventDefault();
    if (view !== '画布' || busy || !project) return;
    const position = flow?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    if (event.dataTransfer.files.length) { importFiles(event.dataTransfer.files, position, true); return; }
    const key = event.dataTransfer.getData('application/liveflow-script');
    if (catalog.scripts.some((script) => script.key === key)) addScript(key, position);
  };
  const dragItem = (event, type, value) => {
    event.dataTransfer.setData(type, value);
    event.dataTransfer.effectAllowed = 'copy';
  };
  const run = async (target) => {
    if (assetDirty) { setToast('请先保存内容或参数，再运行工作流'); return; }
    try {
      const task = await state.run(target);
      if (task) {
        setLatestTask(task);
        setToast(`任务 ${task.id.slice(0, 6)} ${task.status === 'queued' ? '已排队' : '已启动'}，可继续编辑画布，在任务中心查看进度和成果`);
      } else if (target) setLogOpen(true);
    } catch { /* Error banner includes missing input detail. */ }
  };
  const runFrom = async (start) => {
    if (assetDirty) { setToast('请先保存内容或参数，再运行工作流'); return; }
    try { await state.runFrom(start); setLogOpen(true); } catch { /* Error banner explains unavailable upstream inputs. */ }
  };

  const requestAssetDelete = (asset) => {
    if (files.busy) return;
    setDeleteTarget(asset);
  };
  const requestFolderDelete = (folder, owner) => {
    if (files.busy) return;
    setDeleteTarget({id: folder.id, name: folder.name, folder: true,
      ownerId: owner?.id, ownerName: owner?.name, revision: owner?.revision,
      assetIds: folder.assetIds || folder.assets.map(asset => asset.id), sharedCount: folder.sharedCount});
  };
  const wrongOwner = deleteTarget?.ownerId && fileProject?.id !== deleteTarget.ownerId;
  const staleFolder = deleteTarget?.ownerId && !wrongOwner && deleteTarget.revision !== fileProject?.revision;
  const confirmAssetDelete = async () => {
    if (!deleteTarget || files.busy || wrongOwner || staleFolder) return;
    const id = deleteTarget.id;
    try {
      const next = deleteTarget.folder ? await files.deleteFolder(id) : await files.deleteAsset(id);
      if (inspectionRef.current?.kind === 'asset' && !next.assets.some(asset => asset.id === inspectionRef.current.assetId)) {
        inspectionRef.current = { kind: 'none' };
        setInspection({ kind: 'none' });
      }
      setDeleteTarget(null);
      setToast(next?.deletionWarning || `已删除${deleteTarget.folder ? '文件夹' : '素材'}“${deleteTarget.name}”`);
      if (next?.deletionWarning) files.setError(next.deletionWarning);
    } catch { setDeleteTarget(null); }
  };
  const reloadWorkspace = () => {
    if (busy || loading) return;
    if ((assetDirtyRef.current || saveState !== 'saved')
      && !window.confirm('重新加载会丢弃本页尚未保存的内容、参数或画布修改。请先保存或导出备份，是否继续？')) return;
    assetDirtyRef.current = false;
    setAssetDirty(false);
    inspectionRef.current = null;
    setInspection(null);
    const empty = { nodes: [], edges: [] };
    selectionRef.current = empty;
    setSelection(empty);
    state.load();
  };
  const deleteIds = new Set(deleteTarget ? deleteTarget.assetIds || [deleteTarget.id] : []);
  const deleteReferences = deleteTarget
    ? files.graph.nodes.filter((node) => node.kind === 'media' && deleteIds.has(node.data.assetId))
    : [];
  const deleteProducers = deleteTarget
    ? files.graph.nodes.filter((node) => fileProject?.runtime?.[node.id]?.outputs?.some((asset) => deleteIds.has(asset.id))
      || node.data?.attachmentAssetIds?.some(id => deleteIds.has(id)))
    : [];
  const affectedScripts = new Set(deleteProducers.map((node) => node.id));
  const affectedQueue = [...deleteReferences, ...deleteProducers].map((node) => node.id);
  const visitedAffected = new Set();
  while (affectedQueue.length) {
    const id = affectedQueue.pop();
    if (visitedAffected.has(id)) continue;
    visitedAffected.add(id);
    files.graph.edges.filter((edge) => edge.source === id).forEach((edge) => { affectedScripts.add(edge.target); affectedQueue.push(edge.target); });
  }

  const categories = defaultCategories.map((fallback) => {
    const configured = catalog.categories?.find((category) => (category.key || category.id) === fallback.key);
    return { ...fallback, ...configured, key: fallback.key };
  });
  const visibleScripts = catalog.scripts.filter(script => (!script.legacy||showLegacy)&&(!script.advanced||showAdvanced));
  const filteredScripts = visibleScripts.filter((script) => matchesQuery(`${script.key} ${script.label} ${script.description}`, query));
  const libraryGroups = categories.filter((category) => libraryCategory === 'all' || libraryCategory === category.key)
    .map((category) => ({ ...category, scripts: filteredScripts.filter((script) => scriptCategory(script) === category.key) }));
  const creationGroups = categories.filter((category) => createCategory === 'all' || createCategory === category.key)
    .map((category) => ({ ...category, scripts: visibleScripts.filter((script) => scriptCategory(script) === category.key && matchesQuery(`${script.key} ${script.label} ${script.description}`, createQuery)) }));
  const creationMedia = Object.entries(mediaLabels).filter(([type, label]) => matchesQuery(`${type} ${label}输入 导入${label} ${type === 'webpage' ? 'HTML' : ''}`, createQuery));
  const creationLinkVisible = matchesQuery('网页链接 URL 参考网站', createQuery);
  const hasCreationItems = creationGroups.some((group) => group.scripts.length || (group.key === 'input' && (creationMedia.length || creationLinkVisible)));
  const logs = project?.run?.logs || [];
  const lastLog = logs[logs.length - 1];
  const saveLabels = { saved: '已保存到服务器', pending: '待保存', saving: '保存中…', error: '保存失败 · 重试' };
  const liveTemplates = (catalog.templates || []).filter(template => ['live_universal', 'live_llm', 'live', 'live_cut'].includes(template.key))
    .sort((a, b) => ['live_universal', 'live_llm', 'live', 'live_cut'].indexOf(a.key) - ['live_universal', 'live_llm', 'live', 'live_cut'].indexOf(b.key));
  const preferredLiveTemplate = liveTemplates[0];
  const selectedLiveTemplate = liveTemplates.find(template => template.key === projectTemplate);
  const liveTemplateSelected = ['live_universal', 'live', 'live_llm','live_cut'].includes(projectTemplate);
  const liveSources = (project?.assets || []).filter(asset => (projectTemplate!=='live_cut'||asset.type==='video') && ['video', 'audio'].includes(asset.type) && !asset.collection && !asset.url && asset.relativePath);
  const openProjectModal = (template = preferredLiveTemplate?.key || 'blank') => {
    setProjectName(liveTemplateNames[template] || '');
    setProjectTemplate(template);
    setTemplateLongImage(Boolean(liveTemplates.find(item=>item.key===template)?.defaultLongImage));
    setProjectCreateError('');
    setTemplateSourceId(running || template==='live_cut'?'':liveSources.find(asset => !asset.producerNodeId)?.id || liveSources[0]?.id || '');
    setModal('project');
  };
  const focusLiveBranch = ({keys = [], ids = [], includeMedia = false}) => {
    const nodes = graph.nodes.filter(node => ids.includes(node.id) || keys.includes(node.data.scriptKey)
      || node.kind === 'media' && (keys.includes('source') || includeMedia && ['video', 'audio'].includes(project?.assets.find(asset => asset.id === node.data.assetId)?.type)));
    if (nodes.length) flow?.fitView({nodes, padding: .2, maxZoom: .9, duration: 300});
  };
  const isUniversalLiveWorkflow = project?.template?.key === 'live_universal';
  const isLlmLiveWorkflow = ['live_universal', 'live_llm'].includes(project?.template?.key);
  const isLiveWorkflow = ['live_universal', 'live', 'live_llm'].includes(project?.template?.key);
  const liveBranches = hasBoard ? [
    {label:'音频与字幕',includeMedia:true,ids:['live-source','live-transcode','live-asr']},
    {label:'总结与文章',ids:['live-split','live-prompt-summary','live-summary','live-summary-merge','live-summary-item','live-prompt-article','live-article','live-prompt-article2','live-article2','live-section-copyPrompt','live-section-prompt','live-section-images']},
    {label:'智能选片',ids:graph.nodes.filter(n=>n.data.scriptKey?.startsWith('cut_')||n.id==='live-prompt-scan').map(n=>n.id)},
    ...(graph.nodes.some(n=>n.id==='live-html-article')?[{label:'HTML 长图',ids:['live-article2','live-prompt-html','live-html-article','live-long-image']}]:[])
  ] : isLlmLiveWorkflow ? [
    {label: '音频与字幕', includeMedia: true, ids: ['live-source', 'live-transcode', 'live-asr', 'live-short-subtitle', 'live-split', 'live-denoise', 'live-full-transcript']},
    {label: isUniversalLiveWorkflow ? '集合遍历与合并' : '分段并行与合并', ids: ['live-merge-srt', 'live-summary', 'live-summary-merge', 'live-summary-item', 'live-prompt-summary', 'live-timeline-parts', 'live-timeline', 'live-timeline-item', 'live-prompt-timeline', 'live-clips-parts', 'live-clips', 'live-clips-item', 'live-prompt-clips']},
    {label: '文章与配图', ids: ['live-article', 'live-article2', 'live-section-copyPrompt','live-section-prompt','live-section-images', 'live-image-article', 'live-article-html', 'live-article2-html', 'live-cover', 'live-image-cover', 'live-prompt-article', 'live-prompt-article2', 'live-prompt-image']},
    ...(isUniversalLiveWorkflow ? [{label:'HTML 长图',ids:['live-article2','live-prompt-html','live-html-article','live-long-image']}] : [])
  ] : [
    {label: '音频与字幕', keys: ['source', 'transcode', 'asr', 'split_srt', 'short_subtitle', 'denoise']},
    {label: '总结与打点', keys: ['full_transcript', 'merge_srt', 'summary_parts', 'summary_merge', 'timeline', 'clips']},
    {label: '文章与配图', keys: ['article', 'article2', 'section_images', 'image_article', 'render_html', 'cover', 'image_cover', 'html_article', 'long_image']}
  ];
  const liveInputMissing = isLiveWorkflow && graph.nodes.some(node => node.data.scriptKey === 'transcode' && !graph.edges.some(edge => edge.target === node.id));
  const openProjectAction = action => {
    if (!project || busy || loading) return;
    setProjectActionName(`${project.name} · 副本`.slice(0, 150));
    setProjectActionError('');
    setModal(action);
  };
  const duplicateWorkflow = async event => {
    event.preventDefault();
    if (busy || !projectActionName.trim()) return;
    if (assetDirtyRef.current) {setProjectActionError('请先保存素材内容或节点参数，再复制工作流。'); return;}
    setProjectActionError('');
    try {
      await state.duplicateProject(projectActionName.trim());
      setView('画布'); setLogOpen(false); setModal(null);
      setToast('工作流已复制，可在副本中独立调整和运行');
    } catch (failure) {setProjectActionError(failure.message);}
  };
  const deleteWorkflow = async () => {
    if (busy || !project) return;
    setProjectActionError('');
    try {
      const result = await state.deleteProject();
      assetDirtyRef.current = false; setAssetDirty(false);
      setView('画布'); setLogOpen(false); setModal(null);
      setToast(result.warning || '工作流已删除');
    } catch (failure) {setProjectActionError(failure.message);}
  };

  return <div className={`app-shell product-shell ${selected || libraryInspection ? '' : 'inspector-hidden'} ${mobileLibrary ? 'mobile-library-open' : ''} ${spacePanning ? 'space-panning' : ''}`} style={{ '--library-width': mobileLibrary ? `${libraryWidth}px` : '0px' }}>
    <nav className="rail">
      <div className="logo">LF<span /></div>
      <button className={view === '画布' ? 'active' : ''} onClick={showCanvas}><LayoutGrid /><span>工作台</span></button>
      <button className={view !== '画布' ? 'active' : ''} onClick={showFiles}><FolderOpen /><span>文件</span></button>
      <button onClick={() => { if (showCanvas()) setMobileLibrary((value) => !value); }}><Workflow /><span>节点</span></button>
      <div className="rail-bottom">{catalog.runtime?.lan ? <form method="post" action="/logout"><button title="退出局域网访问" aria-label="退出局域网访问"><LogOut size={18}/></button></form> : <button title="系统设置" aria-label="系统设置" onClick={() => {setCreateMenu(null); setModal('settings');}}><Settings size={18} /></button>}</div>
    </nav>

    <header className="topbar">
      <div className="brand"><img className="liveflow-brand-mark" src={liveFlowLogo} alt="" />LiveFlow <span>让内容，自由流动。</span></div>
      <div className="top-actions">
        {!catalog.runtime?.lan && (!catalog.runtime?.managed || catalog.runtime.managed.manageCos) && (catalog.runtime?.edition==='cloud' && !catalog.runtime.managed ?
          <a className="drive-launch" href="/drive" target="_blank" rel="noopener noreferrer" aria-label="COS 云端文件" title="打开 COS 云端文件">
            <Cloud size={17} strokeWidth={1.9}/><span>云盘</span><ArrowUpRight size={13} strokeWidth={2} aria-hidden="true"/>
          </a> :
          <button className="drive-launch" aria-label="COS 云端文件" title="打开 COS 云端文件" disabled={busy || assetDirty || loading} onClick={() => state.save().then(() => setModal('cos')).catch(noop)}><Cloud size={17}/><span>云盘</span></button>)}
        <TaskCenter latest={latestTask} current={project} disabled={navigationBusy} onDelete={async task => {
            if (assetDirtyRef.current) throw new Error('请先保存素材或节点参数');
            const result = await state.deleteProject(task);
            if (task.id === project?.id || task.id === foreignId) {
              setView('画布');
              setLogOpen(false);
            }
            setToast(result.warning || '任务和本地成果已删除');
          }} onOpen={async (id, returning) => {
            if (assetDirtyRef.current) throw new Error('请先保存素材或节点参数');
            await state.switchProject(id);
            setView('画布');
            setLogOpen(!returning);
          }}/>
        <div className="theme-switch" role="group" aria-label="主题模式"><button aria-label="自动主题" title="自动主题：本地时间 07:00–19:00 亮色，其余时间深色" aria-pressed={themeMode === 'auto'} className={themeMode === 'auto' ? 'active' : ''} onClick={() => setThemeMode('auto')}><Clock size={16} /></button><button aria-label="浅色主题" title="始终使用浅色主题" aria-pressed={themeMode === 'light'} className={themeMode === 'light' ? 'active' : ''} onClick={() => setThemeMode('light')}><Sun size={16} /></button><button aria-label="深色主题" title="始终使用深色主题" aria-pressed={themeMode === 'dark'} className={themeMode === 'dark' ? 'active' : ''} onClick={() => setThemeMode('dark')}><Moon size={16} /></button></div>
        <button className={`save-status ${saveState === 'error' ? 'has-error' : ''}`} disabled={!project || busy} onClick={() => state.save().catch(noop)}>{saveState === 'saving' ? <LoaderCircle size={13} className="status-spinner" /> : <Check size={13} />}{saveLabels[saveState]}</button>
        <input ref={workflowFileRef} type="file" accept=".json,application/json" hidden aria-label="选择工作流文件" onChange={async event => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (!file) return;
          try {
            if (assetDirtyRef.current) throw new Error('请先保存素材内容或节点参数，再导入工作流');
            if (file.size > 2 * 1024 * 1024) throw new Error('工作流文件不能超过 2 MB');
            await state.importWorkflow(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
            setSelection({nodes: [], edges: []}); setView('画布');
            setToast('已创建新工作流。请重新上传并连接素材、补充节点附件。');
          } catch (failure) {state.setError(failure instanceof SyntaxError ? '工作流文件不是有效的 JSON' : failure.message);}
        }}/>
        {view === '画布' && <>
        <button className="button" disabled={navigationBusy} onClick={() => workflowFileRef.current.click()}><Upload size={14}/>导入工作流</button>
        <button className="button export-button" title="导出处理节点、连线和参数，素材和附件需单独上传" disabled={!project || assetDirty} onClick={() => {downloadProject(portableWorkflow(state.exportSnapshot())); setToast('工作流已导出；不包含素材文件和运行结果。');}}><Download size={14} />导出工作流</button>
        {running ? <button className="button primary" disabled={state.working} onClick={() => state.cancel().catch(noop)}><Square size={13} />{project.run.status === 'queued' ? '取消排队' : '停止运行'}</button>
          : waitingNode?.data.scriptKey==='cut_review' ? <button className="button primary" disabled={busy} onClick={()=>setModal('cuts')}>审核选题</button>
          : <button className="button primary" title="创建独立任务，提交后可继续编辑画布" disabled={busy || !project || !graph.nodes.some((node) => node.kind === 'script')} onClick={() => run()}><Play size={13} fill="currentColor" />运行工作流</button>}</>}
      </div>
    </header>

    <div className="projectbar">
      {view === '画布' ? <div className="project-switch"><Workflow size={17} /><select aria-label="切换项目" value={project?.id || ''} disabled={navigationBusy} title={running ? '切换项目后，当前工作流会继续运行' : '切换项目'} onChange={(event) => { if (assetDirty && !window.confirm('素材内容尚未保存，放弃修改并切换项目？')) return; state.switchProject(event.target.value).catch(noop); }}>{project?.snapshot && <option value={project.id}>任务 · {project.name}</option>}{!project && <option value="">{loading ? '加载工作台…' : '暂无项目'}</option>}{projects.map((item) => <option key={item.id} value={item.id}>{runLabels[item.run?.status] ? `【${runLabels[item.run.status]}】` : ''}{item.name}</option>)}</select><button title="新建项目" disabled={navigationBusy} onClick={() => openProjectModal()}><Plus size={15} /></button><button title="复制工作流" aria-label="复制工作流" disabled={busy || loading || !project} onClick={() => openProjectAction('duplicate-project')}><Copy size={14} /></button><button className="project-delete-button" title="删除工作流" aria-label="删除工作流" disabled={busy || loading || !project} onClick={() => openProjectAction('delete-project')}><Trash2 size={14} /></button></div> : <strong>文件管理</strong>}
      <div className="view-tabs">{[['画布', '画布'], ['成果', '文件']].map(([value, label]) => <button key={value} className={view === value ? 'active' : ''} onClick={() => value === '成果' ? showFiles() : showCanvas()}>{label}</button>)}</div>
      {view === '画布' && <div className="project-tools"><button title="导入素材" disabled={busy || !project} onClick={() => fileRef.current.click()}><Upload size={15}/><span>导入素材</span></button>{preferredLiveTemplate && <button title={liveTemplateNames[preferredLiveTemplate.key]} disabled={navigationBusy} onClick={() => openProjectModal(preferredLiveTemplate.key)}><Workflow size={15} /><span>{preferredLiveTemplate.key === 'live_universal' ? '基础直播模板' : '直播模板'}</span></button>}<button title="导出整张高清画布 PNG" disabled={!flow || exporting} onClick={async () => {
        setExporting(true);
        try { await exportCanvas(flow, project?.name, theme); }
        catch (error) { setToast(error.message || '画布导出失败'); }
        finally { setExporting(false); }
      }}><ImageDown size={15}/><span>{exporting ? '生成中…' : '导出图片'}</span></button><button title="适应画布" onClick={() => flow?.fitView({ padding: .18, duration: 350, maxZoom: 1 })}><RotateCcw size={15} /><span>适应画布</span></button><button title="收起编辑面板" disabled={!selected && !libraryInspection} onClick={closeInspector}><PanelRightClose size={17} /></button></div>}
    </div>

    {mobileLibrary && view === '画布' && <>
    <aside id="library-sidebar" className="sidebar product-sidebar">
      <div className="sidebar-title">节点库 <span>NODES</span><button title="收起节点库" onClick={() => setMobileLibrary(false)}><X size={14}/></button></div>
      <label className="search"><Search size={15}/><input aria-label="搜索节点" placeholder="搜索处理能力…" value={query} onChange={event => setQuery(event.target.value)}/></label>
        <p className="palette-note">点击查看属性，拖拽添加到画布。连线时会校验媒体类型与格式。</p>
        <label className="legacy-node-toggle"><input type="checkbox" checked={showAdvanced} onChange={e=>setShowAdvanced(e.target.checked)}/>显示高级节点</label>
      <label className="legacy-node-toggle"><input type="checkbox" checked={showLegacy} onChange={event => setShowLegacy(event.target.checked)}/>显示兼容节点</label>
        <div className="node-family-filters" aria-label="节点分类"><button className={libraryCategory === 'all' ? 'active' : ''} onClick={() => setLibraryCategory('all')}>全部</button>{categories.map((category) => <button key={category.key} className={libraryCategory === category.key ? 'active' : ''} style={{ '--family-color': category.color }} onClick={() => setLibraryCategory(category.key)}>{category.label}</button>)}</div>
        <div className="script-library">{libraryGroups.map((category) => (category.scripts.length || (category.key === 'input' && !query)) ? <section className="library-node-category" key={category.key} data-category={category.key} style={{ '--family-color': category.color }}>
          <header><span /><strong>{category.label}</strong>{category.scripts.length > 0 && <small>{category.scripts.length}</small>}</header>
          {category.key === 'input' && !query && <p className="input-family-note">直接把文件拖到画布，也可在画布空白处右键新建素材节点。</p>}
          {category.scripts.map((script) => <button className={`library-script ${libraryInspection?.scriptKey === script.key ? 'inspecting' : ''}`} key={script.key} draggable={!busy && !!project} onDragStart={(event) => dragItem(event, 'application/liveflow-script', script.key)} onClick={() => inspectLibrary({ kind: 'script', scriptKey: script.key })} title="点击查看属性，拖拽添加到画布"><div><Workflow size={15} /><strong>{script.label}</strong><GripVertical size={13} /></div><p>{script.description}</p><small>{script.inputs.length ? describeMedia(script.inputs[0]) : '手写输入'}{script.inputs[0]?.optional && '（可选）'} <ArrowUpRight size={11} /> {describeMedia(script.outputs[0])}</small>{script.billable && <span className="billable-label">模型 / 云服务</span>}</button>)}
        </section> : null)}</div>
        {!libraryGroups.some((group) => group.scripts.length || (group.key === 'input' && !query)) && <p className="library-empty">没有找到相符节点</p>}
      <div className="product-sidebar-foot"><span>五种媒体，无限连接。</span><small>文件存放在当前服务端项目中</small></div>
    </aside>
    <LibraryResizeHandle width={libraryWidth} onChange={setLibraryWidth} maxWidth={libraryMaxWidth} onReset={resetLibraryWidth} /></>}
    <input hidden ref={fileRef} type="file" multiple disabled={busy || !project} accept={catalog.mediaTypes.flatMap(media => media.extensions.map(extension => `.${extension.replace(/^\./, '')}`)).join(',')} onChange={(event) => { importFiles(event.target.files, null, true); event.target.value = ''; }} />
    <input hidden ref={contextFileRef} type="file" multiple disabled={busy || !project} aria-label="导入并创建素材节点" onCancel={() => { contextImportRef.current = null; }} onChange={(event) => {
      const pending = contextImportRef.current;
      contextImportRef.current = null;
      if (pending && event.target.files.length) importFiles(event.target.files, pending.position, true);
      event.target.value = '';
    }} />

    <main ref={workspaceRef} className="workspace product-workspace" onDrop={onDrop} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }} onMouseDownCapture={(event) => { if (event.button === 1) event.preventDefault(); }} onAuxClick={(event) => { if (event.button === 1) event.preventDefault(); }}>
      {error && <div className="connection-banner" role="alert"><AlertCircle size={16} /><span>{error}</span><button disabled={busy || loading} onClick={reloadWorkspace}>重新加载</button><button aria-label="收起错误" onClick={() => state.setError('')}><X size={14} /></button></div>}
      {foreignId && other.error && <div className="connection-banner" role="alert">{other.error}<button onClick={() => other.setError('')}>关闭</button></div>}
      {view === '画布' ? <>
        <div className="canvas-label"><Workflow size={16} /><strong>{project?.template?.key==='live_cut'?'直播智能拆条':isUniversalLiveWorkflow ? '直播工作流 · 基础节点' : isLlmLiveWorkflow ? '直播工作流 · LLM编排' : isLiveWorkflow ? '直播工作流' : '创作画布'}</strong><span>{graph.nodes.length} 个节点 · {graph.edges.length} 条连接</span></div>
        {(project?.template?.key==='live_cut'||cutReview||cutExport)&&<div className="live-workflow-guide"><p>{!graph.nodes.some(n=>n.kind==='media')?'拖入横置 50 fps 直播视频，自动连接识别。':cutExport?'已完成导出，点击查看交付内容和使用说明。':waitingNode?'点击顶部「审核选题」核对嘉宾、起止点与字幕。':'智能选题默认使用 AI，可改为本地试剪。审核确认后再导出。'}</p><nav>
          {cutReview&&<button onClick={()=>setModal({board:cutReview.id})}>选片工作台</button>}
          {cutReview&&<button disabled={busy} onClick={()=>setModal('cuts')}>{waitingNode?'打开审核':'重新精修选题'}</button>}
          {cutExport&&<button onClick={()=>setModal('cutResults')}>查看导出结果</button>}
          </nav></div>}
         {(isLiveWorkflow||hasBoard) && <div className="live-workflow-guide"><p>{hasBoard?(board?'选片已就绪，打点不会影响其他节点。':liveInputMissing?'拖入直播原片，一次识别后并行生成文章和选片清单。':'文章与选片并行处理，清单生成后即可打开。'):liveInputMissing ? '导入录播视频或音频，拖入画布后连接音频转码节点。' : isUniversalLiveWorkflow ? '基础节点编排：文字提示词、集合遍历、分组合并和单项提取。点击分支快速查看。' : isLlmLiveWorkflow ? '通用与批量 LLM 编排，提示词、附件和并发可逐节点调整。点击分支快速查看。' : '沿用原版直播流程与系统参数，点击分支快速查看。'}</p><nav aria-label="直播工作流分支">{board&&<button onClick={()=>setModal({board:board.id})}>打开选片台</button>}{liveBranches.map(branch => <button key={branch.label} onClick={() => focusLiveBranch(branch)}>{branch.label}</button>)}</nav></div>}
        {loading ? <div className="canvas-loading"><LoaderCircle size={24} className="status-spinner" /><span>正在打开工作台…</span></div> : <ReactFlow key={project?.id}
          nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => { if (inspectionRef.current && selectionRef.current.nodes.includes(node.id)) commitSelection({ ...selectionRef.current }); }}
          onEdgesChange={(changes) => {
            applySelectionChanges('edges', changes);
            const removed = changes.filter((item) => item.type === 'remove').map((item) => item.id);
            if (removed.length && !busy) state.editGraph((value) => ({ ...value, edges: value.edges.filter((edge) => !removed.includes(edge.id)) }));
          }}
          onPaneClick={() => select(null)}
          onPaneContextMenu={openCreateMenu}
          selectionOnDrag selectionMode={SelectionMode.Partial}
          selectionKeyCode={null} multiSelectionKeyCode={['Control', 'Meta']}
          panOnDrag={[1]} panActivationKeyCode="Space"
          onSelectionStart={() => { if (!assetDirtyRef.current) setMarqueeActive(true); }}
          onSelectionEnd={() => setMarqueeActive(false)}
          onInit={setFlow} onConnect={onConnect} isValidConnection={validConnection}
          onConnectStart={() => { connectionError.current = ''; }}
          onConnectEnd={(_, connection) => { if (!connection?.isValid && connectionError.current) setToast(connectionError.current); }}
          nodesDraggable={!busy && !spacePanning} nodesConnectable={!busy && !spacePanning} elementsSelectable={!spacePanning} edgesReconnectable={false}
          onBeforeDelete={({ nodes }) => {
            if (busy || libraryInspection || modal || deleteTarget || createMenu || view !== '画布') return false;
            if (assetDirtyRef.current && nodes.some((node) => selectionRef.current.nodes.includes(node.id))) {
              if (!window.confirm('素材内容尚未保存，放弃修改并移出节点？')) return false;
              assetDirtyRef.current = false;
              setAssetDirty(false);
            }
            return true;
          }}
          deleteKeyCode={busy || libraryInspection || modal || deleteTarget || createMenu || view !== '画布' ? null : ['Backspace', 'Delete']}
          minZoom={.12} maxZoom={1.8} fitView fitViewOptions={{ padding: .18, maxZoom: 1 }} colorMode={theme}
          defaultEdgeOptions={{ type: 'default' }}
        >
          <Background gap={22} size={1} color={theme === 'dark' ? '#353238' : '#ddd7da'} />
          <Controls showInteractive={false} />
          <MiniMap nodeColor={(node) => node.selected ? '#9B0303' : theme === 'dark' ? '#4c515b' : '#d8dde4'} maskColor={theme === 'dark' ? '#141416bb' : '#ffffffaa'} pannable zoomable />
        </ReactFlow>}
        {!loading && !graph.nodes.length && <div className="canvas-empty"><div className="empty-orbit"><FileText size={23} /><Workflow size={30} /><Play size={23} /></div><span className="eyebrow">YOUR NEXT IDEA STARTS HERE</span><h1>把素材连接起来，<br />让内容开始流动。</h1><p>导入文档、图片、视频、音频或网页，<br />点击左侧「节点」拖入处理节点，连接后运行。</p><div><button className="button primary" disabled={!project || busy} onClick={() => fileRef.current.click()}><Upload size={14} />导入第一份素材</button><button className="button" onClick={() => setMobileLibrary(true)}><Plus size={14} />浏览节点</button></div><small>例如：字幕 SRT → 短视频逐字稿</small></div>}
        {selectedEdge && <div className="edge-actions"><span>已选择连接</span><button disabled={busy} onClick={() => { state.editGraph((value) => ({ ...value, edges: value.edges.filter((edge) => edge.id !== selectedEdge) })); commitSelection({ ...selectionRef.current, edges: [] }); }}><Trash2 size={13} />删除连接</button></div>}
        {selection.nodes.length > 1 && !marqueeActive && <div className="edge-actions selection-actions"><span>已选 {selection.nodes.length} 个节点</span><button disabled={busy} onClick={() => removeNodes(selection.nodes)}><Trash2 size={13} />移出所选节点</button></div>}
        <div className="canvas-help">右键新建 <span>·</span> 左键框选 <span>·</span> 中键 / 空格＋拖动平移 <span>·</span> Ctrl / ⌘ 多选 <span>·</span> 滚轮缩放</div>
      </> : <AllFiles project={fileProject} catalog={catalog} busy={files.busy} onChoose={changeFile}
        activeProject={project} inspectedAssetId={libraryInspection?.assetId}
        onUploadCos={files.uploadCos} onCancelCos={files.cancelCos} onDelete={requestAssetDelete} onDeleteFolder={requestFolderDelete} />}
      {view === '画布' && <div className={`run-log ${logOpen ? 'expanded' : ''}`}><button onClick={() => setLogOpen((value) => !value)}><ChevronDown size={15} /><strong>运行记录</strong>{project?.run ? <StatusBadge status={project.run.status} /> : <span className="log-idle">当前画布</span>}<span className="latest-log">{lastLog?.message || '完整工作流的进度和成果请到任务中心查看。'}</span><span className="log-detail">{logOpen ? '收起' : '详情'}<ChevronRight size={13} /></span></button>{logOpen && <div className="log-lines">{logs.length ? logs.map((item, index) => <p key={index}><time>{item.at ? new Date(item.at).toLocaleTimeString('zh-CN') : ''}</time>{item.message}</p>) : <p>暂无节点运行日志</p>}{project?.run?.error && <p className="inline-error">{project.run.error}</p>}</div>}</div>}
    </main>

    {libraryInspection && fileProject && <LibraryInspector onUploadCos={files.uploadCos} key={`${fileProject.id}:${libraryInspection.kind}:${libraryInspection.assetId || libraryInspection.scriptKey}`} inspection={libraryInspection} project={fileProject} catalog={catalog} busy={files.busy} onClose={closeInspector} onDelete={requestAssetDelete} onSave={files.updateText} onMessage={setToast} onDirtyChange={reportAssetDirty} />}
    {selected && project && <Inspector key={`${project.id}:${selected.id}`} node={selected} onReplaceMedia={async (assetId, file) => {
      const target = selected.id;
      if (file) {
        const [uploaded] = await state.importFiles([file], null, {addToCanvas: false});
        if (!uploaded || state.exportSnapshot()?.id !== project.id) return;
        if (uploaded.type !== project.assets.find(asset => asset.id === selected.data.assetId)?.type) {
          setToast('新素材已导入，类型与原节点不同，未替换');
          return;
        }
        assetId = uploaded.id;
      }
      state.editGraph(value => ({...value, nodes: value.nodes.map(node =>
        node.id === target ? {...node, data: {...node.data, assetId}} : node)}));
      setToast('素材已替换，已提交的任务继续使用原素材');
    }} project={project} graph={graph} catalog={catalog} busy={busy} promptEditToken={promptEditRequest?.nodeId === selected.id ? promptEditRequest.token : null} onUploadAttachments={async files => {
      const targetId = selected.id, targetProjectId = project.id;
      const uploaded = await state.importFiles(files, null, {addToCanvas: false});
      if (state.exportSnapshot()?.id === targetProjectId && uploaded.length) state.editGraph(value => ({...value, nodes: value.nodes.map(node => node.id === targetId ? {...node, data: {...node.data, attachmentAssetIds: [...new Set([...(node.data.attachmentAssetIds || []), ...uploaded.map(asset => asset.id)])].slice(0, 10), attachmentMissing: false}} : node)}));
      return uploaded;
    }} onUploadCos={state.uploadCos} onOutputCosChange={outputCos => {
      state.editGraph(value => ({...value, nodes: value.nodes.map(node => node.id === selected.id ? {...node, data: {...node.data, outputCos}} : node)}));
      setToast('COS 上传选项已保存，下次产出时生效；已有成果可点击上传');
    }} onOutputDirectoriesChange={outputDirectories => {
      state.editGraph(value => ({...value, nodes: value.nodes.map(node => node.id === selected.id ? {...node, data: {...node.data, outputDirectories}} : node)}));
      setToast('文件存放位置已更新，无需重新运行');
    }} onAttachmentsChange={attachmentAssetIds => {
      state.editGraph(value => ({...value, nodes: value.nodes.map(node => node.id === selected.id ? {...node, data: {...node.data, attachmentAssetIds, attachmentMissing: false}} : node)}));
      setToast('附件已更新，节点及下游将重新计算');
    }} onClose={closeInspector} onRemove={() => removeNodes([selected.id])} onRun={run} onSave={state.updateText} onRunFrom={runFrom} onMessage={setToast} onDirtyChange={reportAssetDirty} onParametersChange={(parameters) => {
      state.editGraph((value) => ({ ...value, nodes: value.nodes.map((node) => node.id === selected.id ? { ...node, data: { ...node.data, parameters } } : node) }));
      setToast('参数已保存，节点及下游将重新计算');
    }} />}
    {modal?.subtitle && <React.Suspense fallback={<div className="toast">正在打开字幕精校…</div>}>
      <SubtitleStudio {...modal.subtitle} onFinish={(_,data)=>state.updateText(data.assetId,data.content,data.revision)}
        onClose={()=>setModal(null)}/>
    </React.Suspense>}
    {modal?.board&&<React.Suspense fallback={<div className="toast">正在打开选片台…</div>}><SelectionStudio projectId={project.id} nodeId={modal.board} onClose={()=>setModal(null)}/></React.Suspense>}
    {modal==='cutResults'&&cutExport&&<CutResults project={project} outputs={project.runtime[cutExport.id].outputs} onClose={()=>setModal(null)}/>}
    {modal==='cuts'&&cutReview&&<CutReview project={project} node={cutReview} busy={busy} onClose={()=>setModal(null)} onFinish={async data=>{
      await state.finishCut(cutReview.id,data);setModal(null);setLogOpen(true);
    }}/>}
    <UploadProgress uploads={state.uploads} onCancel={state.cancelUpload} onRetry={state.retryUpload}/>
    {toast && <div className="toast" role="status"><AlertCircle size={16} />{toast}</div>}

    {createMenu && <section ref={createMenuRef} className="canvas-create-menu" role="dialog" aria-label="新建节点" style={{ left: createMenu.left, top: createMenu.top }} onContextMenu={(event) => event.preventDefault()}>
      <header><Plus size={16} /><strong>新建节点</strong><span>在右击位置添加</span><button aria-label="关闭新建菜单" onClick={() => setCreateMenu(null)}><X size={15} /></button></header>
      <label className="create-menu-search"><Search size={15} /><input autoFocus aria-label="搜索新建节点" placeholder="搜索节点或素材类型…" value={createQuery} onChange={(event) => setCreateQuery(event.target.value)} /><kbd>Esc</kbd></label>
      <label className="legacy-node-toggle"><input type="checkbox" checked={showAdvanced} onChange={e=>setShowAdvanced(e.target.checked)}/>显示高级节点</label>
      <label className="legacy-node-toggle"><input type="checkbox" checked={showLegacy} onChange={event => setShowLegacy(event.target.checked)}/>显示兼容节点</label>
      <div className="node-family-filters create-menu-families" aria-label="新建节点分类"><button className={createCategory === 'all' ? 'active' : ''} onClick={() => setCreateCategory('all')}>全部</button>{categories.map((category) => <button key={category.key} className={createCategory === category.key ? 'active' : ''} style={{ '--family-color': category.color }} onClick={() => setCreateCategory(category.key)}>{category.label}</button>)}</div>
      <div className="create-menu-results">{creationGroups.map((category) => (category.scripts.length || (category.key === 'input' && (creationMedia.length || creationLinkVisible))) ? <section className="create-menu-category" data-category={category.key} key={category.key} style={{ '--family-color': category.color }}>
        <header><span /><strong>{category.label}</strong></header>
        {category.key === 'input' && <>
          {creationMedia.map(([type, label]) => { const Icon = mediaIcons[type]; return <button className="create-menu-item create-media-item" key={type} disabled={busy} onClick={() => createMediaAtMenu(type)}><Icon size={17} /><span><strong>{label}输入</strong><small>{type === 'webpage' ? '选择 HTML 文件，导入后添加到画布' : `选择${label}文件，导入后添加到画布`}</small></span><Plus size={13} /></button>; })}
          {creationLinkVisible && <button className="create-menu-item create-media-item" disabled={busy} onClick={createLinkAtMenu}><Link size={17} /><span><strong>网页链接</strong><small>添加参考链接素材节点</small></span><Plus size={13} /></button>}
        </>}
        {category.scripts.map((script) => <button className="create-menu-item create-script-item" key={script.key} disabled={busy} onClick={() => createScriptAtMenu(script)}><Workflow size={17} /><span><strong>{script.label}</strong><small>{script.description}</small></span><Plus size={13} /></button>)}
      </section> : null)}{!hasCreationItems && <p className="create-menu-empty">没有找到相符节点，试试其他关键词。</p>}</div>
      <footer>选择以创建节点 · 左侧节点库仍可拖拽添加</footer>
    </section>}

    {modal === 'cos' && <CosBrowser busy={busy} onChanged={state.refreshProject} onClose={() => setModal(null)} onSettings={() => setModal('settings')}/>}
    {modal === 'settings' && <SettingsPanel onClose={() => setModal(null)} onSaved={() => state.refreshCatalog().then(() => setToast('设置已保存，节点将使用最新配置')).catch(failure => state.setError(`设置已保存，刷新节点选项失败：${failure.message}`))} />}
    {modal === 'duplicate-project' && <Modal title="复制工作流" onClose={() => {if (!busy) setModal(null);}}><form onSubmit={duplicateWorkflow}><label>副本名称<input autoFocus required maxLength={150} disabled={busy} value={projectActionName} onChange={event => setProjectActionName(event.target.value)} /></label><p>保留节点、连线、参数和输入素材，创建一份可以独立编辑和运行的工作流。历史产物和执行状态留在原工作流中。</p>{projectActionError && <p className="inline-error" role="alert">{projectActionError}</p>}<button className="button primary" type="submit" disabled={busy || !projectActionName.trim()}>{busy ? <LoaderCircle size={14} className="status-spinner" /> : <Copy size={14} />}{busy ? '复制中…' : '创建副本'}</button></form></Modal>}
    {modal === 'delete-project' && <Modal title="删除工作流" onClose={() => {if (!busy) setModal(null);}}><div className="delete-asset-confirm"><p>永久删除工作流 <strong>“{project?.name}”</strong>？</p><div className="delete-impact"><span><strong>{graph.nodes.length} 个节点</strong> · {graph.edges.length} 条连接 · {project?.assets.length || 0} 项素材与产物</span><p>该工作流的素材、全部历史产物及运行记录会一并删除。</p></div><p>此操作无法撤销，其它工作流中的文件会保留。</p>{assetDirty && <p className="muted">当前尚未保存的内容或参数也会丢弃。</p>}{projectActionError && <p className="inline-error" role="alert">{projectActionError}</p>}<div><button className="button" disabled={busy} onClick={() => setModal(null)}>取消</button><button className="button primary" disabled={busy} onClick={deleteWorkflow}>{busy ? <LoaderCircle size={14} className="status-spinner" /> : <Trash2 size={14} />}{busy ? '删除中…' : '确认删除工作流'}</button></div></div></Modal>}
    {modal === 'project' && <Modal title="新建工作流" onClose={() => { if (!navigationBusy) setModal(null); }}><form onSubmit={async (event) => {
      event.preventDefault();
      if (navigationBusy || !projectName.trim()) return;
      if (assetDirtyRef.current && !window.confirm('素材内容或参数尚未保存，放弃修改并新建项目？')) return;
      setProjectCreateError('');
      try {
        const options = liveTemplateSelected ? {templateKey: projectTemplate, templateOptions: {includeLongImage: templateLongImage}, ...(templateSourceId ? {sourceProjectId: project.id, sourceAssetId: templateSourceId} : {})} : {};
        await state.createProject(projectName.trim(), options);
        assetDirtyRef.current = false; setAssetDirty(false);
        setView('画布'); setLogOpen(false); setModal(null);
        setToast(liveTemplateSelected ? '直播工作流已创建，节点和连线可继续调整' : '项目已创建');
      } catch (failure) { setProjectCreateError(failure.message); }
    }}>
      <label>项目名称<input autoFocus required disabled={navigationBusy} maxLength={100} value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="例如：11月财经直播" /></label>
      {liveTemplates.length > 0 && <label>起始模板<select value={projectTemplate} disabled={navigationBusy} onChange={event => {const template = event.target.value; setProjectTemplate(template);setTemplateSourceId(''); setTemplateLongImage(Boolean(liveTemplates.find(item=>item.key===template)?.defaultLongImage)); if (!projectName.trim() || Object.values(liveTemplateNames).includes(projectName)) setProjectName(liveTemplateNames[template] || '');}}><option value="blank">空白画布</option>{liveTemplates.map(template => <option key={template.key} value={template.key}>{liveTemplateNames[template.key] || template.name}</option>)}</select></label>}
      {liveTemplateSelected && <>
        {projectTemplate==='live_cut'?<div className="project-template-summary"><strong>口播识别 → 智能选题 → 审核 → 精剪 → MP4 与 PR</strong><p>围炉财经横置机位 · 1920×1080 / 50 fps / 48 kHz 双声道。默认将逐句文本发送给所选 AI 模型，也可在「智能选题」中选择本地试剪。</p></div>:<div className="project-template-summary"><strong>{projectTemplate === 'live_universal' ? '直播原片 → 语音识别 → 图文与智能选片并行' : projectTemplate === 'live_llm' ? '录播素材 → 字幕分段 → 批量 LLM → 按序合并 → 图文产出' : '录播素材 → 音频字幕 → 内容提炼 → 图文产出'}</strong><p>预接 {(selectedLiveTemplate?.scriptCount ?? (projectTemplate === 'live_universal' ? 20 : projectTemplate === 'live_llm' ? 23 : 21)) + (templateLongImage ? selectedLiveTemplate?.optionalLongImageNodeCount ?? 2 : 0)} 个处理节点。公众号文章 2 按二级标题生成信息图，默认每节调用文本模型。{projectTemplate === 'live_universal' ? '默认腾讯云识别并区分说话人。一支生成总结和两篇文章，另一支提取观点、海选、评审并复核首尾。选片台提供 50 fps 时间码，无需人工确认即可完成工作流。' : projectTemplate === 'live_llm' ? '通过通用 LLM、批量 LLM 和按序合并生成总结、文章、时间轴与短视频打点，提示词、附件和模型可逐节点调整。' : '包含两种公众号文章、生图文章、配图、时间轴和短视频打点。模型与提示词沿用系统设置。'}</p></div>}
        <label>直播素材<select value={templateSourceId} disabled={navigationBusy} onChange={event => setTemplateSourceId(event.target.value)}><option value="">稍后导入素材</option>{liveSources.map(asset => <option key={asset.id} value={asset.id}>{asset.name} · {formatSize(asset.size)}</option>)}</select><small>{templateSourceId ? '复用当前项目的已上传文件，无需再次上传；新项目独立保存成果。' : projectTemplate==='live_cut'?'导入直播视频后自动连接口播识别。':'创建后导入录播视频或音频，连接到转码节点即可。'}</small></label>
        {projectTemplate!=='live_cut'&&<label className="project-template-option"><input type="checkbox" checked={templateLongImage} disabled={navigationBusy} onChange={event => setTemplateLongImage(event.target.checked)} /><span>包含 HTML 长图<span>{projectTemplate==='live_universal'?'提示词＋文章 2 → HTML 长图排版 → PNG 长图':'文章 2 → 长图网页 → PNG 长图（默认关闭）'}</span></span></label>}
      </>}
      {projectCreateError && <p className="inline-error" role="alert">{projectCreateError}</p>}
      <button className="button primary" disabled={navigationBusy || !projectName.trim()} type="submit">{navigationBusy ? <LoaderCircle size={14} className="status-spinner" /> : <Plus size={14} />}{navigationBusy ? '创建中…' : '创建项目'}</button>
    </form></Modal>}
    {modal === 'link' && <Modal title={contextLinkRef.current ? '新建网页链接节点。' : '把网页加入素材库。'} onClose={() => { contextLinkRef.current = null; setModal(null); }}><form onSubmit={async (event) => { event.preventDefault(); const position = contextLinkRef.current; try { const asset = await state.importLink(linkUrl, linkName.trim() || undefined); if (position) addAsset(asset, position); setToast(position ? '网页链接节点已添加' : '网页链接已保存'); } catch { /* Parent displays the request error. */ } finally { contextLinkRef.current = null; setModal(null); } }}><label>网页地址<input autoFocus type="url" required value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} placeholder="https://…" /></label><label>名称（可选）<input maxLength={150} value={linkName} onChange={(event) => setLinkName(event.target.value)} placeholder="给参考网页起个名字" /></label><p>保存链接用于参考；需要处理网页内容时，请导入 HTML 文件。</p><button className="button primary" disabled={busy} type="submit"><Link size={14} />添加网页</button></form></Modal>}
    {deleteTarget && <Modal title={deleteTarget.folder ? '删除文件夹' : '删除素材'} onClose={() => { if (!files.busy) setDeleteTarget(null); }}>
      <div className="delete-asset-confirm">
        <p>永久删除「{deleteTarget.ownerName || fileProject?.name}」中的{deleteTarget.folder ? '文件夹' : '素材'} <strong>“{deleteTarget.name}”</strong>？</p>
        <p>{deleteTarget.folder ? `文件夹内全部 ${deleteTarget.assetIds.length} 份文件（含原始素材、当前成果、历史产物和过程文件）将被永久删除。` : '素材记录和对应文件将被删除，'}此操作无法撤销。</p>
        {deleteTarget.sharedCount > 0 && <p role="alert">其中 {deleteTarget.sharedCount} 份文件也显示在其他素材文件夹中，删除后会从这些文件夹一并移除。</p>}
         {wrongOwner || staleFolder ? <p role="status">{wrongOwner ? files.error || '正在读取所属工作流…' : '目录内容已变更，请取消并刷新后再删除。'}</p> :
        <div className="delete-impact"><span>画布引用：<strong>{deleteReferences.length} 个素材节点</strong></span><p>{deleteReferences.length ? '引用这些文件的素材节点及连线将从画布移除。' : '当前没有素材节点直接引用这些文件。'}</p>{affectedScripts.size > 0 && <p>相关的 {affectedScripts.size} 个处理节点将标记为待更新。</p>}</div>}
        <p className="muted">这些文件尚未保存的内容修改也会丢弃。</p>
        <div><button className="button" disabled={files.busy} onClick={() => setDeleteTarget(null)}>取消</button><button className="button primary" disabled={files.busy || wrongOwner || staleFolder} onClick={confirmAssetDelete}>{files.busy ? <LoaderCircle size={14} className="status-spinner"/> : <Trash2 size={14} />}{files.busy ? '删除中…' : deleteTarget.folder ? '确认删除文件夹' : '确认删除素材'}</button></div>
      </div>
    </Modal>}
  </div>;
}
