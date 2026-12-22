import React, {useEffect, useMemo, useState} from 'react';
import {ArrowLeft, ArrowUpRight, Check, ChevronDown, ChevronRight, Clock3, Download, ExternalLink, FileText, Folder, FolderArchive, FolderInput, History, Layers, Search, Trash2, Workflow} from 'lucide-react';
import {assetContentUrl, assetArchiveUrl, projectArchiveUrl} from './api';
import {mediaIcons, StatusBadge} from './CanvasNodes';
import {describeMedia, formatSize, mediaLabels} from './graph';
import {buildFileFolders} from '../../../shared/file-organization.mjs';
import './artifacts.css';
import ArchiveLink from './ArchiveLink';
export {buildArtifactIndex} from './folder-model.mjs';

function displayTime(value, short = false) {
  const date = new Date(value || '');
  if (!Number.isFinite(date.getTime())) return '时间未记录';
  return date.toLocaleString('zh-CN', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(short ? {} : {year: 'numeric'})});
}
const sections = [
  {key: 'assets', label: '全部文件', Icon: FolderArchive, description: '这份素材及其所有成果和历史产物。'},
  {key: 'inputs', label: '原始素材', Icon: FolderInput, description: '这个文件夹对应的原始导入文件或参考链接。'},
  {key: 'current', label: '当前成果', Icon: Check, description: '已完成节点当前引用的成果，包含复用的有效上游。'},
  {key: 'history', label: '历史产物', Icon: History, description: '被替换或待更新的产物均保留在此素材文件夹中。'},
];

function ArtifactCard({asset, projectId, source, kind, previous, inspected, busy, onInspect, onDragAsset, onDelete}) {
  const Icon = mediaIcons[asset.type] || FileText;
  const downloadable = Boolean(projectId);
  const href = asset.url || (downloadable ? asset.collection ? assetArchiveUrl(projectId, asset.id) : `${assetContentUrl(projectId, asset.id)}?download=1` : null);
  const downloadLabel = asset.url ? '打开网页' : asset.collection ? '打包下载集合' : '下载文件';
  return <article className={`artifact-card ${inspected ? 'is-inspected' : ''}`} data-asset-id={asset.id}>
    <button className="artifact-card-preview" draggable={!busy && Boolean(onDragAsset)} onDragStart={event => {
      if (busy) { event.preventDefault(); return; }
      onDragAsset?.(event, asset.id);
    }} onClick={() => onInspect?.(asset)} title={`查看属性：${asset.name}`}>
      <span className={`artifact-file-icon artifact-file-${asset.type}`}>
        {asset.type === 'image' && !asset.collection && projectId
          ? <img src={assetContentUrl(projectId, asset.id)} alt="" loading="lazy" /> : <Icon size={25} />}
        {asset.collection && <Layers className="artifact-collection-mark" size={12} />}
      </span>
      <span className="artifact-file-content">
        <span className="artifact-file-heading"><strong title={source.label}>{source.label}</strong><span className={`artifact-file-badge ${previous ? 'is-previous' : kind === 'current' ? 'is-current' : ''}`}>{previous ? '上一版 · 待更新' : kind === 'current' ? '当前使用' : kind === 'inputs' ? '原始素材' : '历史产物'}</span></span>
        <span className="artifact-file-name" title={asset.name}>{asset.name}</span>
        <span className="artifact-file-details"><span>{describeMedia(asset)}</span>{!asset.collection && Number.isFinite(asset.size) && <span>{formatSize(asset.size)}</span>}{asset.url && <span>参考链接</span>}</span>
        <span className="artifact-file-time">{displayTime(asset.createdAt)}{source.removed && ' · 来源节点已移出画布'}</span>
      </span>
      <ArrowUpRight className="artifact-preview-arrow" size={15} />
    </button>
    <div className="artifact-card-tools">
      {href && (asset.collection ? <ArchiveLink href={href} download={`${asset.name}.zip`} title={`${downloadLabel} ${asset.name}`} aria-label={`${downloadLabel} ${asset.name}`}><FolderArchive size={14}/></ArchiveLink> : <a href={href} download={asset.url ? undefined : asset.name} target="_blank" rel="noreferrer" title={`${downloadLabel} ${asset.name}`} aria-label={`${downloadLabel} ${asset.name}`}>{asset.url ? <ExternalLink size={14} /> : <Download size={14} />}</a>)}
      <button disabled={busy} onClick={() => onDelete?.(asset)} title={`删除素材 ${asset.name}`} aria-label={`删除素材 ${asset.name}`}><Trash2 size={14} /></button>
    </div>
  </article>;
}

function SourceFolder({folder, busy, onOpen, onDelete}) {
  const Icon = folder.kind === 'inline' ? Workflow : folder.kind === 'unresolved' ? FolderArchive : Folder;
  const description = folder.kind === 'inline' ? '提示词独立生成及其后续成果' : folder.kind === 'unresolved' ? '缺少完整来源记录，保留在此处查看' : '原始素材与全部派生成果';
  return <article className="artifact-source-folder-card" data-folder-id={folder.id}><button className={`artifact-source-folder ${folder.kind === 'unresolved' ? 'is-unresolved' : ''}`} aria-label={`打开素材文件夹 ${folder.name}`} onClick={() => onOpen(folder.id)}>
    <span className="artifact-folder-icon"><Icon size={29} /></span>
    <span className="artifact-folder-title"><strong title={folder.name}>{folder.name}</strong><small>{description}</small></span>
    <ChevronRight size={16} className="artifact-folder-arrow" />
    <span className="artifact-folder-counts"><span><Check size={11} />当前成果 <b>{folder.current.length}</b></span><span><History size={11} />历史产物 <b>{folder.history.length}</b></span><span><FileText size={11} />全部 <b>{folder.assets.length}</b></span></span>
    <span className="artifact-folder-time">{folder.inferredCount > 0 ? `${folder.inferredCount} 份旧产物的归属依据历史推断` : folder.at ? `最近更新 ${displayTime(folder.at, true)}` : '尚未生成成果'}</span>
  </button><button className="artifact-folder-delete" disabled={busy || !folder.assets.length} onClick={() => onDelete?.(folder)} aria-label={`删除文件夹 ${folder.name}`}><Trash2 size={13}/>删除文件夹</button></article>;
}

function VersionFolder({group, projectId, folderId, onOpen}) {
  return <article className="artifact-version-folder" data-version-group-id={group.id}>
    <button className="artifact-version-main" aria-label={`打开版本文件夹 ${group.name}`} onClick={() => onOpen(group.id)}>
      <span className="artifact-folder-icon"><History size={25}/></span>
      <span className="artifact-folder-title"><strong title={group.name}>{group.name}</strong><small>{group.assets.length} 个版本 · 当前 {group.current.length} · 历史 {group.history.length}</small></span>
      <ChevronRight size={16}/>
    </button>
    <ArchiveLink className="artifact-version-download" href={projectArchiveUrl(projectId, {folderId, versionGroupId: group.id})} download aria-label={`打包下载版本 ${group.name}`}><FolderArchive size={13}/>打包下载</ArchiveLink>
  </article>;
}

function CosTransfer({project, onCancel}) {
  const [stopping,setStopping] = useState(false);
  const [error,setError] = useState('');
  const transfer = project.cloudTransfer;
  const ids = new Set(transfer.assetIds);
  const batch = project.assets.filter(a => ids.has(a.id));
  const current = batch.find(a => a.id === transfer.currentId);
  const done = transfer.completed ?? batch.filter(a => a.cos?.status === 'completed').length;
  const total = ids.size;
  const active = transfer.status === 'uploading';
  const percent = current?.cos?.status === 'uploading' ? current.cos.progress || 0 : 0;
  const progress = Math.floor((done * 100 + percent) / total);
  async function cancel() {
    setStopping(true);
    try { await onCancel(transfer.id); }
    catch (e) { setError(e.message); setStopping(false); }
  }
  return <div className="cos-transfer">
    <div role="status">
      {active ? <>
        <strong>COS 上传中 · {progress}%</strong>　已上传 {done}/{total} 项
        <progress aria-label="COS 上传进度" max="100" value={progress}/>
        <small title={current?.name}>{current ? current.name+' · '+percent+'%' : '正在准备上传…'}</small>
      </> : <span>{({completed:'COS 上传完成',cancelled:'已取消，已上传文件保留',failed:'上传未全部成功，可重试'})[transfer.status]} · 已上传 {done}/{total} 项</span>}
      {active && error && <small role="alert">{error}</small>}
    </div>
    {active && <button className="button" disabled={stopping} onClick={cancel}>{stopping?'正在取消…':'取消上传'}</button>}
  </div>;
}

export default function ArtifactBrowser({project, catalog = {}, busy = false, initialFolderId, onExitFolder, rootAssetId = null, navigationKey = 0, inspectedAssetId, onInspect, onDragAsset, onDelete, onDeleteFolder, onUploadCos, onCancelCos}) {
  const index = useMemo(() => buildFileFolders(project || {}, catalog), [project, catalog]);
  const [folderId, setFolderId] = useState(null);
  const [versionGroupId, setVersionGroupId] = useState(null);
  const [active, setActive] = useState('assets');
  const [mediaType, setMediaType] = useState('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState({});
  const [directory, setDirectory] = useState('root');
  useEffect(() => {setFolderId(null); setVersionGroupId(null); setActive('assets'); setQuery(''); setMediaType('all'); setExpanded({});}, [project?.id]);
  useEffect(() => {
    const next = initialFolderId ? index.folders.find(item => item.id === initialFolderId) : rootAssetId ? index.folders.find(folder => folder.rootIds.includes(rootAssetId)) : null;
    setFolderId(next?.id || null); setVersionGroupId(null); setActive('assets'); setDirectory('root'); setQuery(''); setMediaType('all');
  }, [project?.id, rootAssetId, navigationKey, initialFolderId]);
  useEffect(() => {if (folderId && !index.folders.some(folder => folder.id === folderId)) setFolderId(null);}, [folderId, index]);
  const folder = index.folders.find(item => item.id === folderId) || null;
  const directoryScope = directory === 'process' ? folder?.processDirectory : folder?.rootDirectory;
  const versionGroup = directoryScope?.versionGroups.find(item => item.id === versionGroupId) || null;
  useEffect(() => {if (versionGroupId && !versionGroup) setVersionGroupId(null);}, [versionGroupId, versionGroup]);
  const resetFilters = () => {setActive('assets'); setQuery(''); setMediaType('all'); setExpanded({});};
  const openFolder = id => {setFolderId(id); setDirectory('root'); setVersionGroupId(null); resetFilters();};
  const openVersions = id => {setVersionGroupId(id); resetFilters();};
  const goBack = onExitFolder || (() => {setFolderId(null); setDirectory('root'); setVersionGroupId(null); resetFilters();});
  const goToSource = () => {setVersionGroupId(null); resetFilters();};
  const openProcess = () => {setDirectory('process'); setVersionGroupId(null); resetFilters();};
  const goToRoot = () => {setDirectory('root'); setVersionGroupId(null); resetFilters();};
  const scope = versionGroup ? {...versionGroup, inputs: [], previous: versionGroup.history.filter(asset => index.previousIds.has(asset.id)),
    batchCount: new Set(versionGroup.assets.map(asset => asset.runId).filter(Boolean)).size} : directoryScope;
  const overview = folder && directory === 'root' && !versionGroup ? folder : scope || index;
  const available = scope?.[active] || [];
  const needle = query.trim().toLowerCase();
  const matches = asset => (mediaType === 'all' || asset.type === mediaType)
    && `${asset.name} ${index.source(asset).label} ${describeMedia(asset)}`.toLowerCase().includes(needle);
  const filtered = available.filter(matches);
  const versionFolders = !versionGroup && folder && ['assets', 'history'].includes(active)
    ? directoryScope.versionGroups.filter(group => group[active].some(matches)) : [];
  const groupedIds = new Set(versionFolders.flatMap(group => group.assets.map(asset => asset.id)));
  const flatFiles = filtered.filter(asset => !groupedIds.has(asset.id));
  const filteredFolders = index.folders.filter(item => !needle || item.name.toLowerCase().includes(needle)
    || item.assets.some(asset => `${asset.name} ${index.source(asset).label}`.toLowerCase().includes(needle)));
  const selectedSection = sections.find(section => section.key === active);
  const visibleHistoryIds = new Set(flatFiles.map(asset => asset.id));
  const filteredGroups = index.groups.map(group => ({...group, assets: group.assets.filter(asset => visibleHistoryIds.has(asset.id) && matches(asset))})).filter(group => group.assets.length);
  const inputIds = new Set(index.inputs.map(asset => asset.id));
  const card = asset => <ArtifactCard key={asset.id} asset={asset} projectId={project?.id} source={index.source(asset)} kind={inputIds.has(asset.id) ? 'inputs' : index.currentIds.has(asset.id) ? 'current' : 'history'} previous={index.previousIds.has(asset.id)} inspected={inspectedAssetId === asset.id} busy={busy} onInspect={onInspect} onDragAsset={onDragAsset} onDelete={onDelete} />;
  const hasFilters = mediaType !== 'all' || Boolean(needle);
  const showProcessFolder = folder && directory === 'root' && !versionGroup && active !== 'inputs';
  const requestFolderDelete = item => {
    const sharedIds = new Set(index.folders.filter(other => other.id !== item.id).flatMap(other => other.assets.map(asset => asset.id)));
    onDeleteFolder?.({...item, sharedCount: item.assets.filter(asset => sharedIds.has(asset.id)).length});
  };
  const uploadScope = folder ? (versionGroup?.assets || (directory === 'process' ? folder.processDirectory.assets : folder.assets)) : project?.assets || [];
  const pending = uploadScope.filter(asset => !asset.url && asset.cos?.status !== 'completed');
  const transfer = project?.cloudTransfer;
  const uploading = transfer?.status === 'uploading';
  return <section className="artifact-browser" aria-label="任务文件">
    <div className="cos-toolbar">
      {!uploading && <button className="button" disabled={busy || !pending.length} onClick={() => onUploadCos?.(pending.map(a => a.id)).catch(() => {})}>{folder ? '上传此目录到 COS' : '上传项目文件到 COS'}</button>}
      {uploading || (transfer?.id && uploadScope.some(a => transfer.assetIds.includes(a.id)))
        ? <CosTransfer key={transfer.id} project={project} onCancel={onCancelCos}/>
        : <small>已同步的文件会跳过，上传不删除本地文件。</small>}
    </div>
    <header className="artifact-task-heading">
      <nav className="artifact-breadcrumbs" aria-label="文件位置"><button onClick={goBack} aria-current={!folder ? 'page' : undefined}><FolderArchive size={13} />全部文件</button>{folder && <><ChevronRight size={12} />{versionGroup || directory === 'process' ? <button className="artifact-source-crumb" onClick={goToRoot} title={folder.name}>{folder.name}</button> : <span aria-current="page" title={folder.name}>{folder.name}</span>}</>}{folder && directory === 'process' && <><ChevronRight size={12}/>{versionGroup ? <button onClick={goToSource}>过程文件</button> : <span aria-current="page">过程文件</span>}</>}{versionGroup && <><ChevronRight size={12}/><span aria-current="page" title={versionGroup.name}>{versionGroup.name}</span></>}</nav>
      <div className="artifact-task-heading-row"><div className="artifact-task-title"><span>{folder ? <Folder size={24} /> : <FolderArchive size={24} />}</span><div><h1>{versionGroup?.name || (folder && directory === 'process' ? '过程文件' : folder?.name) || project?.name || '尚未选择任务'}</h1><p>{versionGroup ? '同一流程的各次生成记录，保留每个版本的内容。' : folder ? folder.kind === 'unresolved' ? '保留来源待确认的文件，避免归入不相关素材。' : '共 ' + folder.assets.length + ' 份文件，含过程文件。下方列表按当前目录统计。' : '按原始素材整理文件夹，每份素材的成果和历史版本集中存放。'}</p></div></div>{project?.id && <ArchiveLink className="button artifact-archive-download" href={projectArchiveUrl(project.id, {folderId: folder?.id, versionGroupId: versionGroup?.id, directory: folder && directory === 'process' ? 'process' : undefined})} download><FolderArchive size={14}/>{versionGroup ? '打包下载这些版本' : folder && directory === 'process' ? '打包下载过程文件' : folder ? '打包下载此素材' : '打包下载项目'}</ArchiveLink>}</div>
      <div className="artifact-overview" aria-label={folder ? '素材文件夹统计' : '任务文件统计'}>
        <div><FolderInput size={16} /><span>{versionGroup ? '版本数量' : folder ? '原始素材' : '素材文件夹'}</span><strong>{versionGroup ? versionGroup.assets.length : folder ? folder.inputs.length : index.folders.filter(item => item.kind === 'source').length}<small> {folder ? '份' : '个'}</small></strong></div>
        <div><Check size={16} /><span>当前成果</span><strong>{overview.current.length}<small> 份</small></strong></div>
        <div><History size={16} /><span>历史产物</span><strong>{overview.history.length}<small> 份</small></strong></div>
        <div><Layers size={16} /><span>{folder ? '产物批次' : '全部文件'}</span><strong>{folder ? overview.batchCount : index.assets.length}<small> {folder ? '批' : '份'}</small></strong></div>
      </div>
    </header>

    {!folder ? <>
      <div className="artifact-folder-toolbar"><div><h2>素材文件夹</h2><p>打开文件夹，查看对应素材的所有文件。</p></div><label className="artifact-search"><Search size={15} /><input aria-label="搜索素材文件夹" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索素材或成果文件名…" /></label></div>
      {filteredFolders.length ? <div className="artifact-folder-grid">{filteredFolders.map(item => <SourceFolder key={item.id} folder={item} busy={busy} onOpen={openFolder} onDelete={requestFolderDelete} />)}</div>
        : <div className="artifact-empty"><Folder size={31} /><h3>{needle ? '没有找到相符的素材文件夹' : '导入素材后，文件夹会出现在这里'}</h3><p>{needle ? '可搜索原始素材名、成果文件名或生成流程。' : '每个原始素材分别归组，生成的成果和历史版本会自动汇入对应文件夹。'}</p>{needle && <button onClick={() => setQuery('')}>清除搜索</button>}</div>}
    </> : <>
      <div className="artifact-browser-toolbar">
        <div className="artifact-section-tabs" role="tablist" aria-label="素材文件夹分区">{sections.filter(section => !versionGroup || section.key !== 'inputs').map(({key, label, Icon}) => <button key={key} role="tab" aria-selected={active === key} aria-controls={`artifact-panel-${key}`} id={`artifact-tab-${key}`} className={active === key ? 'active' : ''} onClick={() => setActive(key)}><Icon size={14} />{label}<span>{scope[key].length}</span></button>)}</div>
        <label className="artifact-search"><Search size={15} /><input aria-label="搜索任务文件" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="在此素材文件夹内搜索…" /></label>
      </div>
      <div className="artifact-type-filters" aria-label="任务文件媒体类型"><button className={mediaType === 'all' ? 'active' : ''} aria-pressed={mediaType === 'all'} onClick={() => setMediaType('all')}>全部类型</button>{Object.entries(mediaLabels).map(([type, label]) => {const Icon = mediaIcons[type]; return <button key={type} className={mediaType === type ? 'active' : ''} aria-pressed={mediaType === type} onClick={() => setMediaType(type)}><Icon size={13} />{label}<span>{available.filter(asset => asset.type === type).length}</span></button>;})}</div>
      {folder.inferredCount > 0 && <p className="artifact-history-note"><History size={14} />{folder.inferredCount} 份旧产物的来源依据唯一原始素材和现有连线推断；已记录的实际来源保持优先。</p>}
      <section className="artifact-section-content" role="tabpanel" id={`artifact-panel-${active}`} aria-labelledby={`artifact-tab-${active}`}>
        <div className="artifact-section-intro"><div><h2>{selectedSection.label}</h2><p>{selectedSection.description}</p></div><span>{filtered.length} 份{hasFilters ? ` / 共 ${available.length} 份` : ''}</span></div>
        {active === 'current' && scope.previous.length > 0 && <div className="artifact-stale-note"><Clock3 size={16} /><p>有 {scope.previous.length} 份上一版成果尚待更新，已保留在历史产物中。</p><button onClick={() => {setActive('history');setQuery('');setMediaType('all');}}>查看历史 <ArrowUpRight size={13} /></button></div>}
        {showProcessFolder && <div className="artifact-version-grid"><article className="artifact-version-folder" data-process-folder>
          <button className="artifact-version-main" aria-label="打开过程文件" onClick={openProcess}><span className="artifact-folder-icon"><Folder size={25}/></span><span className="artifact-folder-title"><strong>过程文件</strong><small>{folder.processDirectory.assets.length} 份文件 · 转写、提示词和其他中间产物</small></span><ChevronRight size={16}/></button>
          <ArchiveLink className="artifact-version-download" href={projectArchiveUrl(project.id, {folderId: folder.id, directory: 'process'})} download><FolderArchive size={13}/>打包下载</ArchiveLink>
        </article></div>}
        {versionFolders.length > 0 && <div className="artifact-version-grid" aria-label="流程版本文件夹">{versionFolders.map(group => <VersionFolder key={group.id} group={group} projectId={project.id} folderId={folder.id} onOpen={openVersions}/>)}</div>}
        {!filtered.length && !showProcessFolder ? <div className="artifact-empty"><selectedSection.Icon size={31} /><h3>{hasFilters ? '没有找到相符文件' : active === 'inputs' ? '这个文件夹没有原始导入素材' : active === 'current' ? '当前还没有可用成果' : active === 'history' ? '还没有历史产物' : '文件夹内暂无文件'}</h3><p>{hasFilters ? '试试其他关键词或媒体类型。' : active === 'history' ? '重新运行节点后，之前的成果会保留在这里。' : folder.kind === 'inline' ? '此处包含提示词独立生成的成果及其后续产物。' : '运行与这份素材相连的节点后，对应成果会自动归入此文件夹。'}</p>{hasFilters && <button onClick={() => {setQuery('');setMediaType('all');}}>清除筛选</button>}</div>
          : active === 'history' ? <div className="artifact-run-groups">{filteredGroups.map(group => {
            const latest = project?.run?.id === group.id;
            const open = expanded[group.id] !== false;
            const title = group.id === '__unassigned__' ? '未标注批次的历史产物' : latest ? '最近一次执行的历史产物' : `历史产物 · ${displayTime(group.at, true)}`;
            return <section className="artifact-run-group" key={group.id}>
              <button className="artifact-run-heading" aria-expanded={open} onClick={() => setExpanded(current => ({...current, [group.id]: !open}))}><span className="artifact-run-icon"><Workflow size={17} /></span><span><strong>{title}</strong><small>{group.id === '__unassigned__' ? '保留已有文件，批次信息未记录' : `产物生成于 ${displayTime(group.at)}`}</small></span>{latest && project.run.status && <StatusBadge status={project.run.status} />}<span className="artifact-run-count">{group.assets.length} 份</span><ChevronDown className={open ? '' : 'is-collapsed'} size={16} /></button>
              {open && <div className="artifact-card-grid">{group.assets.map(card)}</div>}
            </section>;
          })}</div> : <div className="artifact-card-grid">{flatFiles.map(card)}</div>}
      </section>
      <button className="artifact-folder-back" onClick={versionGroup ? goToSource : directory === 'process' ? goToRoot : goBack}><ArrowLeft size={12} />{versionGroup ? '返回上级目录' : directory === 'process' ? '返回原素材文件夹' : '返回素材文件夹'}</button>
    </>}
    <p className="artifact-browser-footnote">点击文件查看属性 · 按来源归组，保留全部历史文件</p>
  </section>;
}
