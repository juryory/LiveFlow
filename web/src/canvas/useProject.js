import {uuid} from './uuid.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { projectPath, request, unwrapProject } from './api';
import { findFreePosition, newNode } from './graph';
import { uploadFile } from './upload';

const inFlight = project => ['queued', 'running'].includes(project?.run?.status);
const emptyGraph = () => ({ nodes: [], edges: [] });

export function useProject(fileOwnerId) {
  const [catalog, setCatalog] = useState({ mediaTypes: [], scripts: [] });
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [graph, setGraph] = useState(emptyGraph);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [saveState, setSaveState] = useState('saved');
  const [change, setChange] = useState(0);
  const [uploads, setUploads] = useState([]);
  const uploadTasks = useRef(new Map());
  const uploadingRef = useRef(false);
  const projectRef = useRef(null);
  const graphRef = useRef(emptyGraph());
  const versionRef = useRef(0);
  const dirtyRef = useRef(false);
  const saveRef = useRef(null);
  const activeRef = useRef(true);
  const editorDirtyRef = useRef(false);
  const setEditorDirty = useCallback(value => {editorDirtyRef.current = Boolean(value);}, []);

  const adopt = useCallback((next, replaceGraph = true) => {
    projectRef.current = next;
    setProject(next);
    if (replaceGraph) {
      graphRef.current = next.graph || emptyGraph();
      setGraph(graphRef.current);
      dirtyRef.current = false;
      setSaveState('saved');
    }
    // File previews must never change the active canvas or its URL.
    if (fileOwnerId !== undefined) return;
    if (!next.snapshot) setProjects((items) => {
      const summary = { id: next.id, name: next.name, revision: next.revision, run: next.run };
      return [summary, ...items.filter((item) => item.id !== next.id)];
    });
    localStorage.setItem('liveflow-active-project', next.snapshot?.sourceId || next.id);
    const url = new URL(window.location.href);
    if (url.searchParams.has('project') && url.searchParams.get('project') !== next.id) {
      url.searchParams.set('project', next.id);
      window.history.replaceState(null, '', url);
    }
  }, [fileOwnerId]);

  const editGraph = useCallback((update) => {
    if (!projectRef.current || inFlight(projectRef.current)) return;
    const next = typeof update === 'function' ? update(graphRef.current) : update;
    graphRef.current = next;
    setGraph(next);
    dirtyRef.current = true;
    versionRef.current += 1;
    setChange((value) => value + 1);
    setSaveState('pending');
  }, []);

  const save = useCallback(async () => {
    if (saveRef.current) return saveRef.current;
    const operation = (async () => {
      while (dirtyRef.current && projectRef.current) {
        const current = projectRef.current;
        const generation = versionRef.current;
        const snapshot = graphRef.current;
        setSaveState('saving');
        const response = unwrapProject(await request(projectPath(current.id), {
          method: 'PUT',
          body: JSON.stringify({ name: current.name, revision: current.revision, graph: snapshot }),
        }));
        adopt(response, generation === versionRef.current);
        if (generation !== versionRef.current) dirtyRef.current = true;
      }
      return projectRef.current;
    })();
    saveRef.current = operation;
    try { return await operation; }
    catch (failure) {
      setSaveState('error');
      setError(failure.status === 409 ? '项目已在其他位置更新，当前修改仍在本页。请导出备份后重新加载。' : failure.message);
      throw failure;
    } finally { saveRef.current = null; }
  }, [adopt]);

  useEffect(() => {
    if (!dirtyRef.current) return;
    const timer = setTimeout(() => { save().catch(() => {}); }, 700);
    return () => clearTimeout(timer);
  }, [change, save]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [catalogValue, projectValue] = await Promise.all([request('/catalog'), request('/projects')]);
      if (!activeRef.current) return;
      setCatalog(catalogValue.catalog || catalogValue);
      const items = Array.isArray(projectValue) ? projectValue : projectValue.projects || [];
      setProjects(items);
      const preferred = new URLSearchParams(window.location.search).get('project') || localStorage.getItem('liveflow-active-project');
      const selected = items.find((item) => item.id === preferred) || items[0];
      const next = selected
        ? unwrapProject(await request(projectPath(selected.id)))
        : unwrapProject(await request('/projects', { method: 'POST', body: JSON.stringify({ name: '我的内容工作台' }) }));
      if (activeRef.current) adopt(next);
    } catch (failure) { if (activeRef.current) setError(failure.message); }
    finally { if (activeRef.current) setLoading(false); }
  }, [adopt]);

  useEffect(() => {
    activeRef.current = true;
    let stopped = false;
    if (fileOwnerId === undefined) load();
    else {
      projectRef.current = null;
      setProject(null);
      setError('');
      setLoading(Boolean(fileOwnerId));
      if (fileOwnerId) request(projectPath(fileOwnerId))
        .then(value => { if (!stopped) adopt(unwrapProject(value)); })
        .catch(error => { if (!stopped) setError(error.message); })
        .finally(() => { if (!stopped) setLoading(false); });
    }
    return () => { stopped = true; activeRef.current = false; };
  }, [load, fileOwnerId, adopt]);

  useEffect(() => {
    if (!inFlight(project) && project?.cloudTransfer?.status !== 'uploading') return;
    let stopped = false;
    let timer;
    const poll = async () => {
      try {
        const next = unwrapProject(await request(projectPath(project.id)));
        if (!stopped && projectRef.current?.id === project.id) {
          adopt(next, !dirtyRef.current);
          if (inFlight(next) || next.cloudTransfer?.status === 'uploading') timer = setTimeout(poll, 1000);
        }
      } catch (failure) {
        if (!stopped && projectRef.current?.id === project.id) { setError(failure.message); timer = setTimeout(poll, 2500); }
      }
    };
    timer = setTimeout(poll, 700);
    return () => { stopped = true; clearTimeout(timer); };
  }, [project?.id, project?.run?.status, project?.cloudTransfer?.status, adopt]);

  // Background runs only update the picker. Never adopt their graph or change the active URL.
  const backgroundIds = projects.filter(item => item.id !== project?.id && item.run?.status === 'running')
    .map(item => item.id).join(',');
  useEffect(() => {
    if (!backgroundIds) return;
    let stopped = false;
    let timer;
    const poll = async () => {
      await Promise.all(backgroundIds.split(',').map(async id => {
        try {
          const summary = await request(`${projectPath(id)}?include=run-status`);
          if (stopped || projectRef.current?.id === id || summary.run?.status === 'running') return;
          setProjects(items => items.map(item => item.id === id && item.revision <= summary.revision
            ? {...item, ...summary} : item));
        } catch (error) {
          if (!stopped && error.status === 404 && projectRef.current?.id !== id)
            setProjects(items => items.filter(item => item.id !== id));
        }
      }));
      if (!stopped) timer = setTimeout(poll, 4000);
    };
    timer = setTimeout(poll, 4000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [backgroundIds]);

  // A workflow may finish in another browser tab while this page is idle.
  // Refresh on returning to it, but never replace a local edit or upload.
  useEffect(() => {
    let stopped = false;
    const refreshOnReturn = async () => {
      const current = projectRef.current;
      if (document.hidden || working || !current || dirtyRef.current || editorDirtyRef.current || uploadingRef.current || saveRef.current) return;
      const generation = versionRef.current;
      try {
        const next = unwrapProject(await request(projectPath(current.id)));
        if (!stopped && activeRef.current && projectRef.current?.id === current.id
          && generation === versionRef.current && !dirtyRef.current && !editorDirtyRef.current && !uploadingRef.current && !saveRef.current
          && (next.revision || 0) >= (projectRef.current.revision || 0)) adopt(next);
      } catch (_) { /* Keep the current workspace on a transient focus refresh failure. */ }
    };
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      stopped = true;
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [working, adopt]);

  useEffect(() => {
    const beforeUnload = (event) => {
      if (dirtyRef.current || uploadingRef.current) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  useEffect(() => {
    if (!uploadingRef.current) { setUploads([]); uploadTasks.current.clear(); }
  }, [project?.id]);

  const perform = async (operation) => {
    setWorking(true);
    setError('');
    try { return await operation(); }
    catch (failure) { setError(failure.message); throw failure; }
    finally { setWorking(false); }
  };

  const switchProject = (id) => perform(async () => {
    await save();
    adopt(unwrapProject(await request(projectPath(id))));
  });

  const createProject = (name, options = {}) => perform(async () => {
    await save();
    const next = unwrapProject(await request('/projects', { method: 'POST', body: JSON.stringify({ name, ...options }) }));
    adopt(next);
    return next;
  });

  const refreshCatalog = async () => {
    const next = await request('/catalog');
    setCatalog(next.catalog || next);
  };

  const duplicateProject = (name) => perform(async () => {
    const current = await save();
    const next = unwrapProject(await request(`${projectPath(current.id)}/duplicate`, {
      method: 'POST', body: JSON.stringify({name, revision: current.revision}),
    }));
    adopt(next);
    return next;
  });

  const deleteProject = (task) => perform(async () => {
    if (task && task.id !== projectRef.current?.id) {
      return request(projectPath(task.id), {
        method: 'DELETE', body: JSON.stringify({revision: task.taskRevision}),
      });
    }
    const current = await save();
    if (task && (current.id !== task.id || current.revision !== task.taskRevision)) {
      throw new Error('任务已更新，请重新确认后删除');
    }
    const result = await request(projectPath(current.id), {
      method: 'DELETE', body: JSON.stringify({revision: current.revision}),
    });
    projectRef.current = null;
    graphRef.current = emptyGraph();
    dirtyRef.current = false;
    setProject(null);
    setGraph(graphRef.current);
    setSaveState('saved');
    setProjects(items => items.filter(item => item.id !== current.id));
    localStorage.removeItem('liveflow-active-project');
    try {
      const response = await request('/projects');
      const items = Array.isArray(response) ? response : response.projects || [];
      setProjects(items);
      const preferred = items.find(item => item.id === current.snapshot?.sourceId) || items[0];
      const next = preferred
        ? unwrapProject(await request(projectPath(preferred.id)))
        : unwrapProject(await request('/projects', {method: 'POST', body: JSON.stringify({name: '我的内容工作台'})}));
      adopt(next);
    } catch (failure) {
      const url = new URL(window.location.href);
      url.searchParams.delete('project');
      window.history.replaceState(null, '', url);
      setError(`工作流已删除，加载其它项目失败：${failure.message}`);
    }
    return result;
  });

  const updateUpload = (id, patch) => setUploads(items => items.map(item => item.id === id ? {...item, ...patch} : item));
  const importFiles = async (files, position, {addToCanvas = false, retryId} = {}) => {
    if (uploadingRef.current) return [];
    uploadingRef.current = true;
    setWorking(true);
    setError('');
    const tasks = retryId ? [uploadTasks.current.get(retryId)] : Array.from(files, file => ({id: uuid(), file, position, addToCanvas}));
    for (const task of tasks) {
      task.controller = new AbortController();
      uploadTasks.current.set(task.id, task);
    }
    if (retryId) updateUpload(retryId, {status:'queued', error:null, speed:0});
    else setUploads(items => [...items.filter(item => !['completed', 'cancelled'].includes(item.status)), ...tasks.map(task => ({id:task.id, fileName:task.file.name, size:task.file.size, loaded:0, status:'queued', speed:0}))]);
    const uploaded = [];
    try {
      await save();
      const current = projectRef.current;
      for (const task of tasks) {
        if (task.controller.signal.aborted) { updateUpload(task.id,{status:'cancelled'}); continue; }
        try {
          let sampleAt = performance.now(), sampleBytes = 0, speed = 0;
          const asset = task.asset || await uploadFile(current.id, task.file, {
            signal: task.controller.signal,
            onProgress: (loaded, status) => {
              const now = performance.now();
              if (now - sampleAt >= 500) {
                speed = Math.max(0, (loaded - sampleBytes) * 1000 / (now - sampleAt));
                sampleAt = now; sampleBytes = loaded;
              }
              updateUpload(task.id, {loaded, status, speed});
            },
          });
          task.asset = asset;
          await save();
          adopt(unwrapProject(await request(projectPath(current.id))));
          if (task.addToCanvas) {
            editGraph(value => {
              if (value.nodes.some(node => node.kind === 'media' && node.data.assetId === asset.id)) return value;
              const entry=value.nodes.some(n=>n.data.scriptKey==='cut_scan')?'transcode':'cut_speech';
              const speech=value.nodes.find(n=>n.data.scriptKey===entry&&!value.edges.some(e=>e.target===n.id));
              if(speech&&(asset.type==='video'||(asset.type==='audio'&&entry==='transcode'&&value.nodes.some(n=>n.data.scriptKey==='cut_board')))){
                const node=newNode('media',{assetId:asset.id},findFreePosition(value,'media',{x:speech.position.x-320,y:speech.position.y}));
                return {...value,nodes:[...value.nodes,node],edges:[...value.edges,{id:uuid(),source:node.id,target:speech.id,sourceHandle:'output',targetHandle:'input'}]};
              }
              return {...value, nodes:[...value.nodes,newNode('media',{assetId:asset.id},findFreePosition(value,'media',task.position || {x:80,y:100}))]};
            });
            await save();
          }
          uploaded.push(asset);
          updateUpload(task.id,{loaded:task.file.size,status:'completed',error:null,speed:0});
        } catch (failure) {
          const cancelled = failure.name === 'AbortError';
          updateUpload(task.id,{status:cancelled?'cancelled':'failed',error:cancelled?null:failure.message,speed:0});
          if (!cancelled) setError(failure.message);
        }
      }
      return uploaded;
    } catch (failure) {
      tasks.forEach(task => updateUpload(task.id,{status:'failed',error:failure.message}));
      setError(failure.message); throw failure;
    } finally { uploadingRef.current = false; setWorking(false); }
  };
  const cancelUpload = id => {
    uploadTasks.current.get(id)?.controller?.abort();
    updateUpload(id,{status:'cancelled',error:null,speed:0});
  };
  const retryUpload = id => {
    const task = uploadTasks.current.get(id);
    if (!task || uploadingRef.current || inFlight(projectRef.current)) return;
    return importFiles([task.file],task.position,{retryId:id,addToCanvas:task.addToCanvas}).catch(()=>{});
  };

  const importLink = (url, name) => perform(async () => {
    await save();
    const current = projectRef.current;
    const response = await request(`${projectPath(current.id)}/assets/link`, {
      method: 'POST', body: JSON.stringify({ url, name }),
    });
    const asset = response.asset || response;
    adopt(unwrapProject(await request(projectPath(current.id))));
    return asset;
  });

  const deleteAsset = (assetId) => perform(async () => {
    await save();
    const current = projectRef.current;
    const next = unwrapProject(await request(`${projectPath(current.id)}/assets/${encodeURIComponent(assetId)}`, {
      method:'DELETE', body:JSON.stringify({revision:current.revision}),
    }));
    adopt(next);
    return next;
  });

  const deleteFolder = (folderId) => perform(async () => {
    await save();
    const current = projectRef.current;
    const next = unwrapProject(await request(`${projectPath(current.id)}/file-folders`, {
      method: 'DELETE', body: JSON.stringify({folderId, revision: current.revision}),
    }));
    adopt(next);
    return next;
  });

  const updateText = (assetId, content, revision) => perform(async () => {
    await save();
    const next = unwrapProject(await request(`${projectPath(projectRef.current.id)}/assets/${encodeURIComponent(assetId)}/text`, {
      method: 'PUT', body: JSON.stringify({ content, revision }),
    }));
    adopt(next);
    return next;
  });

  const runWithOptions = (options) => perform(async () => {
    let current = await save();
    const generation = versionRef.current;
    const latest = unwrapProject(await request(projectPath(current.id)));
    if (dirtyRef.current || generation !== versionRef.current) throw new Error('画布已发生修改，请先保存后再运行。');
    if (projectRef.current?.id !== current.id) throw new Error('当前项目已切换，请重新选择运行节点。');
    if ((latest.revision || 0) >= (current.revision || 0)) {adopt(latest); current = latest;}
    const {warnings}=await request(`${projectPath(current.id)}/model-check`,{method:'POST',body:JSON.stringify(options)});
    if(warnings?.length&&!window.confirm(['运行前发现模型配置问题',...warnings,'仍要继续运行吗？'].join('\n')))return;
    if(dirtyRef.current||generation!==versionRef.current||projectRef.current?.id!==current.id)throw new Error('画布已变化，请重新运行。');
    if (!options.targetNodeId && !options.startNodeId) {
      return request(`${projectPath(current.id)}/tasks`, {
        method: 'POST', body: JSON.stringify({revision: current.revision}),
      });
    }
    const next = unwrapProject(await request(`${projectPath(current.id)}/run`, {
      method: 'POST', body: JSON.stringify(options),
    }));
    adopt(next);
  });
  const run = (targetNodeId) => runWithOptions(targetNodeId ? { targetNodeId } : {});
  const runFrom = (startNodeId) => runWithOptions({ startNodeId });

  const cancel = () => perform(async () => {
    adopt(unwrapProject(await request(`${projectPath(projectRef.current.id)}/cancel`, { method: 'POST', body: '{}' })));
  });

  return {
    catalog, projects, project, graph, loading, working, error, setError, saveState,
    busy: working || inFlight(project) || project?.cloudTransfer?.status === 'uploading', running: inFlight(project),
    finishCut: (nodeId,data)=>perform(async()=>{
      const current=await save();
      const next=unwrapProject(await request(projectPath(current.id)+'/cut-review/'+encodeURIComponent(nodeId),{
        method:'POST',body:JSON.stringify({...data,revision:current.revision})
      }));
      adopt(next);
      return next;
    }),
    cancelCos: transferId => perform(async () => {
      const id = projectRef.current.id;
      const next = unwrapProject(await request(`/cos/upload/${encodeURIComponent(id)}/cancel`, {
        method:'POST', body:JSON.stringify({transferId})
      }));
      if (projectRef.current?.cloudTransfer?.id === transferId) adopt(next, false);
    }),
    uploadCos: assetIds => perform(async () => {
      await save();
      const next = unwrapProject(await request(`/cos/upload/${encodeURIComponent(projectRef.current.id)}`, {method: 'POST', body: JSON.stringify({assetIds})}));
      adopt(next);
      return next;
    }),
    refreshProject: () => perform(async () => {
      if (projectRef.current) adopt(unwrapProject(await request(projectPath(projectRef.current.id))));
    }),
    editGraph, save, load, switchProject, createProject, duplicateProject, deleteProject, refreshCatalog, importFiles, importLink, deleteAsset, deleteFolder, updateText, run, runFrom, cancel, setEditorDirty,
    uploads, cancelUpload, retryUpload,
    importWorkflow: payload => perform(async () => {
      await save();
      const next = unwrapProject(await request('/projects/import', {method: 'POST', body: JSON.stringify(payload)}));
      adopt(next);
      return next;
    }),
    exportSnapshot: () => ({ ...projectRef.current, graph: graphRef.current }),
  };
}
