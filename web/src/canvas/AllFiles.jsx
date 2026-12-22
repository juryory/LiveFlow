import React, {useEffect, useMemo, useState} from 'react';
import {Trash2, ArrowLeft, ChevronRight, FileText, FolderOpen, RefreshCw, Search} from 'lucide-react';
import {request, projectPath, unwrapProject} from './api';
import {formatSize, mediaLabels} from './graph';
import {mediaIcons} from './CanvasNodes';
import ArtifactBrowser from './ArtifactBrowser';
import {fileFolderSummaries} from '../../../shared/file-organization.mjs';
import './all-files.css';

// Older local servers may still be serving the newly built UI until restarted.
async function readFiles(signal, catalog) {
  const {projects} = await request('/projects?include=files', {signal});
  for (const item of projects) {
    if (!item.folders) {
      const full = unwrapProject(await request(projectPath(item.id), {signal}));
      item.assets = full.assets;
      item.folders = fileFolderSummaries(full,catalog);
    }
  }
  return projects;
}

export default function AllFiles({project, activeProject, onChoose, inspectedAssetId, ...actions}) {
  const [index, setIndex] = useState(null);
  const [filter, setFilter] = useState('');
  const [type, setType] = useState('');
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState(null);
  const [flat, setFlat] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh(value => value + 1);
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    readFiles(controller.signal, actions.catalog).then(data => {
      setIndex(data);
      setError('');
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [refresh]);

  // Keep edits and uploads visible even after closing a different workflow's preview.
  useEffect(() => {
    if (!project) return;
    setIndex(previous => {
      const owner = previous?.find(item => item.id === project.id);
      if (!owner || owner.revision >= project.revision) return previous;
      return previous.map(item => item === owner ? {...item, revision: project.revision, assets: project.assets, folders:fileFolderSummaries(project,actions.catalog)} : item);
    });
  }, [project]);
  const projects = useMemo(() => index?.map(item =>
    item.id === activeProject?.id && item.revision < activeProject.revision ? {...activeProject,folders:fileFolderSummaries(activeProject,actions.catalog)} : item
  ), [index, activeProject, actions.catalog]);

  const rows = useMemo(() => {
    const search = query.trim().toLowerCase();
    return (projects || []).filter(owner => !filter || owner.id === filter)
      .flatMap(owner => owner.assets.filter(asset => (!type || type === asset.type)
        && [asset.name, asset.format, owner.name].some(value => value?.toLowerCase().includes(search)))
        .map(asset => ({owner, asset, date: asset.updatedAt || asset.createdAt || ''})))
      .sort((a,b) => b.date.localeCompare(a.date));
  }, [projects, filter, type, query]);

  const folders = useMemo(() => {
    const search = query.trim().toLowerCase();
    return (projects || []).filter(owner => !filter || owner.id === filter).flatMap(owner => {
      const assets = new Map(owner.assets.map(asset=>[asset.id,asset]));
      return owner.folders.filter(folder => {
        const match = [folder.name,owner.name].some(s=>s.toLowerCase().includes(search));
        return folder.assetIds.some(id=>{
          const file=assets.get(id);
          return file && (!type || file.type===type) && (match || [file.name,file.format].some(s=>s?.toLowerCase().includes(search)));
        });
      }).map(folder=>({owner,folder}));
    }).sort((a,b)=>b.folder.at-a.folder.at);
  },[projects,filter,type,query]);

  const deleteFromList = (owner,folder) => {
    if (actions.busy || !onChoose(owner.id)) return;
    const shared = new Set(owner.folders.filter(item => item.id !== folder.id).flatMap(item => item.assetIds));
    actions.onDeleteFolder({...folder,sharedCount:folder.assetIds.filter(id=>shared.has(id)).length},owner);
  };
  const back = () => {if(onChoose(null)) setOpened(null);};
  if (opened) return <div className="all-files">
    <div className="files-controls">
      <button className="button" onClick={back}><ArrowLeft size={15}/>返回全部素材</button>
      <strong>{projects?.find(item => item.id === opened.owner)?.name}</strong>
    </div>
    {project?.id === opened.owner ? <ArtifactBrowser {...actions} project={project} inspectedAssetId={inspectedAssetId}
      initialFolderId={opened.id} onExitFolder={back} onInspect={asset => onChoose(opened.owner, asset)}/> : <p>正在读取目录…</p>}
  </div>;

  return <div className="all-files">
    <div className="files-controls">
      <label><Search size={15}/><input type="search" placeholder="搜索文件名、格式或工作流" aria-label="搜索文件" value={query} onChange={event => setQuery(event.target.value)}/></label>
      <select aria-label="筛选工作流" value={filter} onChange={event => {if (onChoose(null)) setFilter(event.target.value);}}>
        <option value="">全部工作流</option>
        {projects?.map(item => <option key={item.id} value={item.id}>{item.name}（{item.assets.length}）</option>)}
      </select>
      <select aria-label="筛选文件类型" value={type} onChange={event => setType(event.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(mediaLabels).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
      </select>
      <button className="button" onClick={() => {if (onChoose(null)) setFlat(!flat);}}>
        {flat ? <FolderOpen size={15}/> : <FileText size={15}/>}{flat?'按素材查看':'平铺文件'}
      </button>
      <button className="button" title="刷新文件" onClick={reload}><RefreshCw size={14}/></button>
      <small>{flat ? rows.length+' 份文件' : folders.length+' 个文件夹'}</small>
    </div>
    {error && <p role="alert">{error}</p>}
    {!flat ? <div className="files-list">
      <div className="files-row files-head folder-list-head"><span>素材文件夹 · 首次上传时间及文件名</span><span>所属工作流</span><span>文件数</span><span>最近新增</span></div>
      {folders.map(({owner,folder})=><div className="folder-list-row" key={owner.id+':'+folder.id}>
        <button className="files-row"
          onClick={()=>{if(onChoose(owner.id)) setOpened({owner:owner.id,id:folder.id});}}>
        <span title={folder.name}><FolderOpen size={18} color="var(--accent)"/><strong>{folder.name}</strong></span>
        <span title={owner.name}>{owner.name}</span>
        <span>{folder.assetIds.length} 份{folder.historyCount>0 && ' · 历史 '+folder.historyCount}</span>
        <span>{folder.at ? new Date(folder.at).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'}) : '—'}</span>
        <ChevronRight size={15}/>
        </button>
        <button type="button" className="folder-list-remove" aria-label={`删除文件夹 ${folder.name}`} title="删除文件夹"
          disabled={actions.busy || !folder.assetIds.length} onClick={()=>deleteFromList(owner,folder)}>
          <Trash2 size={15}/><span>删除</span>
        </button>
      </div>)}
      {!folders.length && !error && <p>{!projects?'正在加载文件夹…':filter||query||type?'没有匹配的素材文件夹':'暂无素材文件夹，可在平铺文件中查看独立参考文件。'}</p>}
    </div> : <div className="files-list">
      <div className="files-row files-head"><span>文件名</span><span>所属工作流</span><span>大小</span><span>更新时间</span></div>
      {rows.map(({owner,asset,date}) => {
        const Icon = mediaIcons[asset.type] || FileText;
        return <button className="files-row" key={owner.id + ':' + asset.id}
          aria-pressed={owner.id === project?.id && inspectedAssetId === asset.id}
          onClick={() => onChoose(owner.id, asset)}>
          <span title={asset.name}><Icon size={17}/><strong>{asset.name}</strong></span>
          <span title={owner.name}>{owner.name}</span>
          <span>{formatSize(asset.size) || '—'}</span>
          <span>{date ? new Date(date).toLocaleString('zh-CN', {dateStyle:'short', timeStyle:'short'}) : '—'}</span>
          <ChevronRight size={15}/>
        </button>;
      })}
      {!rows.length && !error && <p>{!projects ? '正在加载文件…' : filter || query || type ? '没有匹配的文件' : '暂无文件，把文件拖到画布即可导入。'}</p>}
    </div>}
  </div>;
}
