const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const {CanvasStore} = require('./store');
const {catalog, validId, fail, normalizeGraph, executionPlan, descendants, definitions, canRunWithoutInput,
  nodePorts, inputHandle, outputHandle, outputDefinition, accepts, acceptsAttachment} = require('./graph');
const {executeScript} = require('./adapters');
const {requestCancel, clearCancel, throwIfCancelled, isCancellation} = require('../../utils/cancellation');
const logBus = require('../../utils/logBus');
const {recordAssetLineage} = require('./lineage');
const {templates, buildTemplateGraph, normalizeTemplateOptions} = require('./templates');
const {normalizeProgressItems} = require('./progress-items');
const projectLifecycle = require('./project-lifecycle');

const TEXT_LIMIT = 2 * 1024 * 1024;
// Called only with server-derived presentation metadata. Freeze legacy labels
// within an existing mutation, never as a separate read-time migration/save.
function freezeArtifactNames(project, artifactNames) {
  if (!Array.isArray(artifactNames)) return;
  const fields = ['name', 'originalName', 'namingVersion', 'namingGroup', 'artifactVersion', 'artifactBranch', 'sourceName', 'processLabel', 'namingSource'];
  const names = new Map(artifactNames.filter(asset => asset.namingVersion === 1).map(asset => [asset.id, asset]));
  for (const asset of project.assets) {
    const metadata = names.get(asset.id);
    if (!metadata) continue;
    for (const key of fields) if (metadata[key] !== undefined) asset[key] = metadata[key];
    if (Number.isSafeInteger(metadata.artifactVersion) && metadata.artifactVersion > 0) {
      project.artifactVersions ||= {};
      project.artifactVersions[metadata.namingGroup] = Math.max(project.artifactVersions[metadata.namingGroup] || 0, metadata.artifactVersion);
    }
  }
  for (const runtime of Object.values(project.runtime || {})) runtime.outputs = (runtime.outputs || []).map(output => {
    const asset = project.assets.find(item => item.id === output.id);
    return asset ? {...output, ...Object.fromEntries(fields.filter(key => asset[key] !== undefined).map(key => [key, asset[key]]))} : output;
  });
}
class CanvasService {
  constructor({dataDir, uploadDir, execute = executeScript, cosFactory = require('./cos-storage').createCosStorage}) {
    this.store = new CanvasStore(dataDir, project => this.recordSnapshot(project));
    this.uploadDir = path.resolve(uploadDir);
    this.execute = execute;
    this.cosFactory = cosFactory;
    this.cloudActive = new Set();
    this.activeCloudProjects = new Map();
    this.cloudPromises = new Map();
    this.cloudControllers = new Map();
    this.active = new Map();
    this.snapshotLimit = 3;
    this.snapshots = new Map();
    for (const project of this.store.list()) {
      let changed = false;
      for(const node of project.graph.nodes){
        if(node.data?.scriptKey!=='asr')continue;
        if('reviewSubtitles' in node.data){delete node.data.reviewSubtitles;changed=true;}
        const runtime=project.runtime[node.id];
        if(runtime?.reviewPending){
          delete runtime.reviewPending;
          changed=true;
          if(project.run?.status==='review'&&!Object.values(project.runtime).some(r=>r.reviewPending)){
            project.run.status='stale';
            this.log(project,'原字幕已保留，可从下游节点继续运行。',node.id);
          }
        }
      }
      if (['running','queued'].includes(project.run?.status)) {
        project.run.status = 'failed';
        project.run.error = '服务重启后运行已中断，请重新运行';
        for (const result of Object.values(project.runtime)) if (result.status === 'running') {
          result.status = 'failed'; result.error = project.run.error;
        }
        changed = true;
      }
      if (project.cloudTransfer?.status === 'uploading') {project.cloudTransfer.status = 'failed'; changed = true;}
      for (const asset of project.assets) if (asset.cos?.status === 'uploading') {
        asset.cos.status = 'failed'; asset.cos.error = '服务重启中断上传，请重试'; changed = true;
      }
      if (changed) {
        for (const result of Object.values(project.runtime)) result.outputs = (result.outputs || []).map(output => project.assets.find(asset => asset.id === output.id) || output);
        this.store.save(project);
      } else this.recordSnapshot(project);
    }
  }
  get(id) { return this.active.get(id)?.project || this.activeCloudProjects.get(id) || this.store.get(id); }
  duplicateProject(id, options) { return projectLifecycle.duplicateProject(this, id, options); }
  deleteProject(id, options) {
    const result = projectLifecycle.deleteProject(this, id, options);
    this.snapshots.delete(id);
    return result;
  }
  recordSnapshot(project) {
    if (!project.snapshot) return;
    const {id, name, snapshot, run, runtime} = project;
    const results = Object.values(runtime);
    this.snapshots.set(id, {id, name, ...snapshot, taskRevision: project.revision, status: run.status, error: run.error,
      completed: results.filter(r => r.status === 'completed').length,
      total: project.graph.nodes.filter(n => n.kind === 'script').length,
      stage: results.find(r => r.status === 'running')?.progress?.stage || run.logs.at(-1)?.message});
  }
  snapshotList() {
    for (const {project} of this.active.values()) this.recordSnapshot(project);
    return {limit: this.snapshotLimit, tasks: [...this.snapshots.values()].sort((a,b) => b.createdAt.localeCompare(a.createdAt))};
  }
  createProject(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) fail('项目参数格式不正确');
    const {name, templateKey, sourceProjectId, sourceAssetId} = options;
    if (templateKey === undefined) {
      if (options.templateOptions !== undefined || sourceProjectId !== undefined || sourceAssetId !== undefined) fail('请先选择工作流模板');
      return this.store.create(name);
    }
    const template = templates.find(item => item.key === templateKey);
    if (!template || !require('./capabilities').supportsTemplate(templateKey)) fail('工作流模板不存在');
    const templateOptions = normalizeTemplateOptions(options.templateOptions);
    if(templateKey==='live_universal'&&options.templateOptions?.includeLongImage===undefined)templateOptions.includeLongImage=template.defaultLongImage;
    const hasSource = sourceProjectId !== undefined || sourceAssetId !== undefined;
    let source, sourcePath;
    if (hasSource) {
      if (!validId(sourceProjectId) || !validId(sourceAssetId)) fail('请选择有效的来源项目与素材');
      source = this.asset(sourceProjectId, sourceAssetId);
      if (!['video', 'audio'].includes(source.type) || source.collection || source.url) fail('直播模板只能复用本地单个视频或音频文件');
      sourcePath = this.resolvePath(sourceProjectId, source.relativePath);
      const sourceRoot = this.projectDir(sourceProjectId);
      try {
        // Reject symlinked files and intermediate directories, even when their
        // target happens to be inside the project today.
        let current = sourceRoot;
        for (const part of ['', ...path.relative(sourceRoot, sourcePath).split(path.sep)]) {
          if (part) current = path.join(current, part);
          if (fs.lstatSync(current).isSymbolicLink()) fail('来源素材路径不能包含符号链接');
        }
        const realRoot = fs.realpathSync(sourceRoot), realFile = fs.realpathSync(sourcePath);
        const relative = path.relative(realRoot, realFile);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(realFile).isFile()) fail('来源素材不在项目内，或不是可读取的文件');
        const media = this.classify(source.name);
        if (media.type !== source.type || media.format !== source.format) fail('来源素材格式与记录不一致');
        sourcePath = realFile;
      } catch (error) {
        if (error.code === 'ENOENT') fail('来源素材文件不存在，请重新导入', 404);
        throw error;
      }
    }
    const project = {id: randomUUID(), name: String(name || template.label).slice(0, 150), revision: 0,
      createdAt: new Date().toISOString(), graph: {nodes: [], edges: []}, assets: [], runtime: {}, run: null,
      template: {key: templateKey, ...templateOptions}};
    let linkedPath = null;
    if (source) {
      const id = randomUUID();
      project.assets.push({id, name: source.name, type: source.type, format: source.format, collection: false,
        size: source.size, relativePath: path.join('assets', `${id}.${source.format}`), createdAt: project.createdAt});
    }
    project.graph = normalizeGraph(buildTemplateGraph(templateKey, templateOptions, project.assets[0]), project.assets);
    try {
      if (source) {
        linkedPath = this.resolvePath(project.id, project.assets[0].relativePath);
        fs.mkdirSync(path.dirname(linkedPath), {recursive: true});
        try { fs.linkSync(sourcePath, linkedPath); }
        catch (error) { fail('无法复用素材文件（硬链接失败）。请确保来源与新项目在同一磁盘，或重新导入素材', error.code === 'ENOSPC' || error.code === 'EDQUOT' ? 507 : 409); }
      }
      return this.store.save(project);
    } catch (error) {
      // Only remove this new project's own names. Unlinking the hard link keeps
      // the source inode and any other project links intact.
      for (const file of [linkedPath, this.store.file(project.id), `${this.store.file(project.id)}.tmp`].filter(Boolean)) {
        try { fs.unlinkSync(file); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') error.message += '；新项目临时文件未能清理'; }
      }
      if (linkedPath) for (const directory of [path.dirname(linkedPath), this.projectDir(project.id)]) {
        try { fs.rmdirSync(directory); } catch (_) { /* Preserve anything unexpected rather than recurse. */ }
      }
      throw error;
    }
  }
  idle(id) {
    const project = this.get(id);
    if (this.cloudDeletion) fail('COS 文件正在删除，请完成后再修改或运行', 409);
    if (this.active.has(id)) fail('工作流正在运行，请结束后再修改画布或素材', 409);
    if (this.cloudActive.has(id)) fail('COS 上传正在进行，请完成后再修改', 409);
    return project;
  }
  projectDir(id) {
    if (!validId(id)) fail('项目标识无效');
    return path.join(this.uploadDir, id);
  }
  resolvePath(id, relativePath) {
    if (typeof relativePath !== 'string' || !relativePath) fail('素材没有本地文件');
    const root = this.projectDir(id), resolved = path.resolve(root, relativePath);
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) fail('素材路径无效');
    return resolved;
  }
  asset(id, assetId) {
    const asset = this.get(id).assets.find(item => item.id === assetId);
    if (!asset) fail('素材不存在', 404);
    return asset;
  }
  invalidate(project, seeds) {
    const affected = descendants(project.graph, seeds);
    for (const id of affected) if (project.runtime[id]?.status) {
      project.runtime[id] = {...project.runtime[id], status: 'stale', error: null};
    }
  }
  update(id, {name, graph, revision, artifactNames}) {
    const project = this.idle(id);
    if (revision !== project.revision) fail('画布已更新，请刷新项目后重试', 409);
    const normalized = normalizeGraph(graph, project.assets);
    freezeArtifactNames(project, artifactNames);
    const seeds = [];
    for (const node of normalized.nodes) {
      const old = project.graph.nodes.find(item => item.id === node.id);
      const signature = edge => JSON.stringify([edge.source, outputHandle(edge), inputHandle(edge)]);
      const before = project.graph.edges.filter(edge => edge.target === node.id).map(signature).sort();
      const after = normalized.edges.filter(edge => edge.target === node.id).map(signature).sort();
      const executionData = data => {const {outputDirectories, outputCos, reviewSubtitles, ...rest} = data; return rest;};
      if (!old || JSON.stringify(executionData(old.data)) !== JSON.stringify(executionData(node.data)) || JSON.stringify(before) !== JSON.stringify(after)) seeds.push(node.id);
    }
    project.graph = normalized;
    for (const asset of project.assets) {
      const node = normalized.nodes.find(node => node.id === asset.producerNodeId);
      const directory = node?.data?.outputDirectories?.[asset.outputPort || 'output'];
      if (directory) asset.fileDirectory = directory;
    }
    project.name = String(name || project.name).slice(0, 150);
    project.runtime = Object.fromEntries(Object.entries(project.runtime).filter(([nodeId]) => normalized.nodes.some(node => node.id === nodeId)));
    this.invalidate(project, seeds);
    if (project.run?.status === 'review' && !Object.values(project.runtime).some(item => item.status === 'completed' && item.reviewPending)) {
      project.run.status = 'stale';
      this.log(project, '识别节点或上游已改变，请重新运行');
    }
    return this.store.save(project);
  }
  classify(name) {
    const extension = path.extname(name).toLowerCase();
    const media = catalog.mediaTypes.find(type => type.extensions.some(ext => ext.replace(/^\./, '').toLowerCase() === extension.slice(1)));
    if (!media) fail('不支持的文件格式，请导入文档、图片、视频、音频或 HTML 网页');
    return {type: media.type, format: extension.slice(1) === 'markdown' ? 'md' : extension.slice(1)};
  }
  addFile(id, file) {
    const project = this.idle(id);
    const media = this.classify(file.originalname);
    const relativePath = path.relative(this.projectDir(id), path.resolve(file.path));
    this.resolvePath(id, relativePath);
    const asset = {id: randomUUID(), name: file.originalname, ...media, collection: false, size: file.size,
      relativePath, createdAt: new Date().toISOString()};
    project.assets.push(asset);
    this.store.save(project);
    return asset;
  }
  addLink(id, {url, name}) {
    const project = this.idle(id);
    let parsed;
    try { parsed = new URL(url); } catch { fail('请输入完整的网页地址'); }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) fail('仅支持不包含账号密码的 HTTP/HTTPS 网页地址');
    const asset = {id: randomUUID(), type: 'webpage', format: 'url', name: String(name || parsed.hostname).slice(0, 150), url: parsed.href, collection: false, size: 0, createdAt: new Date().toISOString()};
    project.assets.push(asset); this.store.save(project); return asset;
  }
  deleteAsset(id, assetId, {revision, artifactNames} = {}) {
    return this.deleteAssets(id, [assetId], {revision, artifactNames});
  }
  async deleteFolder(id, folderId, {revision} = {}) {
    // Resolve the virtual folder on the server; never accept client file paths.
    this.idle(id);
    const [{buildFileFolders}, {serializeArtifactProject}] = await Promise.all([
      import('../../shared/file-organization.mjs'), import('../../shared/artifact-names.mjs')
    ]);
    const project = this.idle(id);
    if (revision !== project.revision) fail('画布已更新，请刷新项目后再删除文件夹', 409);
    const snapshot = serializeArtifactProject(project, catalog);
    const folder = buildFileFolders(snapshot, catalog).folders.find(item => item.id === folderId);
    if (!folder) fail('素材文件夹不存在', 404);
    return this.deleteAssets(id, folder.assets.map(asset => asset.id), {revision, artifactNames: snapshot.assets});
  }
  deleteAssets(id, assetIds, {revision, artifactNames} = {}) {
    const project = this.idle(id);
    if (revision !== project.revision) fail('画布已更新，请刷新项目后再删除素材', 409);
    const ids = new Set(assetIds);
    const assets = project.assets.filter(item => ids.has(item.id));
    if (!ids.size || assets.length !== ids.size) fail('素材不存在', 404);
    const auxiliary = new Set(['prompt', 'attachments', 'context']);
    const protectedReference = assets.some(asset => {
      if (asset.type !== 'webpage' || asset.producerNodeId || asset.producerNode || asset.runId) return false;
      const sources = new Set(project.graph.nodes.filter(node => node.kind === 'media' && node.data.assetId === asset.id).map(node => node.id));
      const outgoing = project.graph.edges.filter(edge => sources.has(edge.source));
      const primaryInput = outgoing.some(edge => !auxiliary.has(edge.targetHandle || 'input'));
      const attachment = project.graph.nodes.some(node => node.data?.attachmentAssetIds?.includes(asset.id));
      const namedReference = ['html', 'htm'].includes(asset.format) && /参考|reference/i.test(asset.originalName || asset.name || '');
      return !primaryInput && (outgoing.length > 0 || attachment || namedReference);
    });
    if (protectedReference) fail('参考网页已受保护，不能删除；可在节点配置中查看或替换参考网页', 409);

    const next = JSON.parse(JSON.stringify(project));
    freezeArtifactNames(next, artifactNames);
    delete next.deletionWarning;
    delete next.deletionStagingPath;
    const removedNodes = new Set(project.graph.nodes
      .filter(node => node.kind === 'media' && ids.has(node.data.assetId)).map(node => node.id));
    // Historical outputs can still exist in the library after their producer
    // has a newer result. Only invalidate a producer using this current asset.
    const producers = new Set();
    for (const [nodeId, result] of Object.entries(project.runtime)) {
      if (result.outputs?.some(output => ids.has(output.id))) producers.add(nodeId);
    }
    // Walk the original graph before cutting edges, so all descendants become
    // stale even though the removed media nodes no longer exist in the result.
    const attachmentConsumers = project.graph.nodes.filter(node => node.data?.attachmentAssetIds?.some(assetId => ids.has(assetId))).map(node => node.id);
    const affected = descendants(project.graph, [...removedNodes, ...producers, ...attachmentConsumers]);
    next.assets = next.assets.filter(item => !ids.has(item.id));
    next.graph.nodes = next.graph.nodes.filter(node => !removedNodes.has(node.id));
    for (const node of next.graph.nodes) if (node.data?.attachmentAssetIds?.some(assetId => ids.has(assetId))) {
      node.data.attachmentAssetIds = node.data.attachmentAssetIds.filter(assetId => !ids.has(assetId));
      node.data.attachmentMissing = true;
    }
    next.graph.edges = next.graph.edges.filter(edge => !removedNodes.has(edge.source) && !removedNodes.has(edge.target));
    for (const [nodeId, result] of Object.entries(next.runtime)) {
      if (removedNodes.has(nodeId)) { delete next.runtime[nodeId]; continue; }
      result.outputs = (result.outputs || []).filter(output => !ids.has(output.id));
    }
    for (const nodeId of affected) {
      if (removedNodes.has(nodeId) || !next.graph.nodes.some(node => node.id === nodeId && node.kind === 'script')) continue;
      next.runtime[nodeId] = {...next.runtime[nodeId], status: 'stale', error: null};
    }

    const staged = [];
    const rollback = error => {
      for (const {originalPath, stagedPath} of [...staged].reverse()) {
        try { fs.renameSync(stagedPath, originalPath); }
        catch (rollbackError) { error.message += `；素材回滚失败，请保留 ${stagedPath} 并检查磁盘权限：${rollbackError.message}`; }
      }
    };
    try {
      for (const asset of assets) if (!asset.url && asset.relativePath) {
        const originalPath = this.resolvePath(id, asset.relativePath);
        const projectRoot = path.resolve(this.projectDir(id));
        const inside = (root, file) => {
          const relative = path.relative(root, file);
          return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
        };
        let stats = null;
        try { stats = fs.lstatSync(originalPath); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (stats) {
          if (stats.isSymbolicLink()) fail('素材路径不能是符号链接');
          const realRoot = fs.realpathSync(projectRoot), realSource = fs.realpathSync(originalPath);
          if (!inside(realRoot, realSource)) fail('素材文件不在当前项目目录内');
          if (stats.isDirectory() !== Boolean(asset.collection)) fail('素材文件类型与记录不一致，请检查素材后重试');
          const shared = project.assets.some(other => {
            if (ids.has(other.id) || other.url || !other.relativePath) return false;
            let otherPath;
            try {
              otherPath = this.resolvePath(id, other.relativePath);
              if (fs.existsSync(otherPath)) otherPath = fs.realpathSync(otherPath);
            } catch (_) { return true; } // Preserve bytes if another reference cannot be safely resolved.
            return path.relative(otherPath, realSource) === '' || (asset.collection && inside(realSource, otherPath))
              || (other.collection && inside(otherPath, realSource));
          });
          if (!shared) {
            const stagedRelative = path.join('.deleted', `${randomUUID()}${asset.collection ? '.folder' : path.extname(originalPath)}`);
            const stagedPath = this.resolvePath(id, stagedRelative);
            fs.mkdirSync(path.dirname(stagedPath), {recursive: true});
            if (!inside(realRoot, fs.realpathSync(path.dirname(stagedPath)))) fail('素材删除暂存路径不在当前项目内');
            fs.renameSync(originalPath, stagedPath);
            staged.push({originalPath, stagedPath, stagedIsDirectory: stats.isDirectory()});
          }
        }
      }
    } catch (error) { rollback(error); throw error; }

    let committed;
    try { committed = this.store.save(next); }
    catch (error) {
      // Metadata was cloned, so even an in-memory revision increment during a
      // failed save cannot mutate the original project. Put the bytes back.
      rollback(error);
      throw error;
    }
    for (const {stagedPath, stagedIsDirectory} of staged) {
      try {
        // Only remove the exact generated staging path, never a computed parent.
        const expectedRoot = path.join(path.resolve(this.projectDir(id)), '.deleted');
        const relative = path.relative(expectedRoot, stagedPath);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('删除暂存路径校验失败');
        fs.rmSync(stagedPath, {recursive: stagedIsDirectory, force: true});
      } catch (error) {
        const warning = JSON.parse(JSON.stringify(committed));
        warning.deletionWarning = '素材记录已删除，部分磁盘文件暂未清理，请检查服务器权限或磁盘状态';
        warning.deletionStagingPath = path.relative(this.projectDir(id), stagedPath);
        try { return this.store.save(warning); }
        catch (_) {
          // Deletion is already committed; do not return an error that leaves
          // the browser showing a stale asset or an incorrect saved revision.
          committed.deletionWarning = warning.deletionWarning;
          committed.deletionStagingPath = warning.deletionStagingPath;
        }
      }
    }
    return committed;
  }
  text(id, assetId) {
    const asset = this.asset(id, assetId);
    if (!['document', 'webpage'].includes(asset.type) || asset.collection || asset.url) fail('此素材不支持文本编辑');
    const file = this.resolvePath(id, asset.relativePath);
    if (fs.statSync(file).size > TEXT_LIMIT) fail('文件超过 2 MB，请下载后编辑');
    return fs.readFileSync(file, 'utf8');
  }
  finishCut(id,nodeId,{assetId,revision,rows,date}) {
    const project=this.idle(id), rt=project.runtime[nodeId];
    const original=project.assets.find(x=>x.id===assetId);
    if(project.revision!==revision || (!rt?.reviewPending && !original?.cutApproved) || rt?.status!=='completed' ||
      rt.outputs[0]?.id!==assetId || original?.producerNode?.scriptKey!=='cut_review') fail('审核数据已更新，请刷新后重试',409);
    const reviewId=original.cutApproved?original.refinedFrom:assetId;
    const doc=JSON.parse(this.text(id,reviewId));
    const approved=require('./smart-cut').approve(doc,rows,date);
    const plan=executionPlan(project.graph,null,nodeId,'output');
    this.validateStartInputs(project,plan);
    const nextId=randomUUID(),content=JSON.stringify({...approved,rows});
    if(Buffer.byteLength(content)>TEXT_LIMIT) fail('审核内容过长，请减少选题数');
    const next={...original,id:nextId,cutApproved:true,createdAt:new Date().toISOString(),size:Buffer.byteLength(content),
      relativePath:path.join('assets',nextId+'.json'),refinedFrom:reviewId};
    delete next.cos;
    const file=this.resolvePath(id,next.relativePath);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,content,{flag:'wx'});
    project.assets.push(next);
    rt.outputs=[next];delete rt.reviewPending;
    this.invalidate(project,plan);
    return this.launch(project,plan,null,nodeId);
  }
  editText(id, assetId, content, revision) {
    const project = this.idle(id);
    if (revision !== undefined && revision !== project.revision) fail('项目已更新，请导出字幕备份并重新加载',409);
    this.text(id, assetId);
    if (typeof content !== 'string' || Buffer.byteLength(content) > TEXT_LIMIT) fail('文本内容无效或超过 2 MB');
    const asset = project.assets.find(item => item.id === assetId);
    if(asset.producerNode?.scriptKey?.startsWith('cut_')) fail('拆条结果请通过选题审核修改');
    // Create a new file version so earlier run outputs remain on disk.
    const version = path.join('assets', `${randomUUID()}.${asset.format}`);
    const file = this.resolvePath(id, version);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, content, 'utf8');
    asset.relativePath = version; asset.size = Buffer.byteLength(content); asset.updatedAt = new Date().toISOString();
    if (asset.cos) asset.cos = {...asset.cos, status: 'stale', error: '本地内容已修改，需重新上传'};
    const origins = project.graph.nodes.filter(node => node.kind === 'media' && node.data.assetId === assetId).map(node => node.id);
    for (const [nodeId, result] of Object.entries(project.runtime)) if (result.outputs?.some(output => output.id === assetId)) origins.push(nodeId);
    // Keep manually edited producer outputs usable; only its descendants are stale.
    const children = project.graph.edges.filter(edge => origins.includes(edge.source)).map(edge => edge.target);
    this.invalidate(project, children);
    this.invalidate(project, project.graph.nodes.filter(node => node.data?.attachmentAssetIds?.includes(assetId)).map(node => node.id));
    for (const result of Object.values(project.runtime)) result.outputs = (result.outputs || []).map(output => output.id === assetId ? {...asset} : output);
    return this.store.save(project);
  }
  nodeAttachments(project, node) {
    if (node.data.attachmentMissing) fail('节点附件已删除，请重新选择或确认附件后再运行');
    return (node.data.attachmentAssetIds || []).map(id => {
      const asset = project.assets.find(item => item.id === id);
      if (!acceptsAttachment(node.data.scriptKey, asset)) fail('节点附件不存在或类型已失效');
      const file = this.resolvePath(project.id, asset.relativePath), root = this.projectDir(project.id);
      let current = root;
      try {
        if (fs.lstatSync(current).isSymbolicLink()) fail('附件目录不能包含符号链接');
        for (const part of path.relative(root, file).split(path.sep)) {
          current = path.join(current, part);
          if (fs.lstatSync(current).isSymbolicLink()) fail('附件文件不能包含符号链接');
        }
        const stats = fs.statSync(file), relative = path.relative(fs.realpathSync(root), fs.realpathSync(file));
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !stats.isFile()
          || ['document', 'webpage'].includes(asset.type) && stats.size > TEXT_LIMIT) fail('附件文件无效或文档超过 2 MB，请重新选择');
      } catch (error) {if (error.status) throw error;fail('附件文件不存在或无法读取，请重新选择');}
      return {...asset, path: file};
    });
  }
  usableInputResult(project, edge, result) {
    if (result?.status === 'completed') return true;
    if (result?.status !== 'stale' || !result.completedAt || outputHandle(edge) !== 'output') return false;
    const target = project.graph.nodes.find(n => n.id === edge.target);
    return target?.data.scriptKey === 'section_images' && target.data.parameters?.reuseArticle === 'yes'
      && result.outputs?.some(a => a.producerNodeId === edge.source && (a.outputPort || 'output') === 'output'
        && a.type === 'document' && !a.collection && ['md','markdown','txt'].includes(a.format));
  }
  edgeAsset(project, edge) {
    const source = project.graph.nodes.find(node => node.id === edge.source);
    if (source?.kind === 'media') return project.assets.find(asset => asset.id === source.data.assetId);
    const runtime = source && project.runtime[source.id];
    if (!this.usableInputResult(project, edge, runtime)) return undefined;
    const output = runtime.outputs?.find(asset => (asset.outputPort || 'output') === outputHandle(edge));
    if (!output) return undefined;
    const registered = project.assets.find(asset => asset.id === output.id);
    return registered && ['relativePath', 'type', 'format'].every(key => registered[key] === output[key])
      && Boolean(registered.collection) === Boolean(output.collection)
      && (registered.outputPort || 'output') === (output.outputPort || 'output') ? registered : undefined;
  }
  nodeInputs(project, node) {
    const inputs = Object.fromEntries(nodePorts(node, 'inputs').map(port => [port.id, port.multiple ? [] : undefined]));
    for (const edge of project.graph.edges.filter(edge => edge.target === node.id)) {
      const asset = this.edgeAsset(project, edge);
      if (!asset || asset.url || !asset.relativePath) fail('上游节点未产出可用的端口素材，请先运行上游节点');
      const value = {...asset, path: this.resolvePath(project.id, asset.relativePath)};
      const handle = inputHandle(edge);
      if (Array.isArray(inputs[handle])) inputs[handle].push(value);
      else inputs[handle] = value;
    }
    return inputs;
  }
  canReuseNode(project, node) {
    const runtime = project.runtime[node.id];
    if (runtime?.status !== 'completed' || !runtime.outputs?.length) return false;
    // Old single-output results remain usable on their primary port. New ports
    // must actually exist; the first output is never an alias for every port.
    const consumed = new Set(project.graph.edges.filter(edge => edge.source === node.id).map(outputHandle));
    if (!consumed.size) consumed.add('output');
    for (const handle of consumed) {
      const output = this.edgeAsset(project, {source: node.id, sourceHandle: handle});
      const definition = outputDefinition(node, handle, project.assets);
      if (!output || !definition || !accepts(definition, output) || definition.format && definition.format !== output.format) return false;
    }
    return runtime.outputs.every(output => {
      try {
        const registered = this.edgeAsset(project, {source: node.id, sourceHandle: output.outputPort || 'output'});
        if (!registered) return false;
        const stats = fs.statSync(this.resolvePath(project.id, registered.relativePath));
        return registered.collection ? stats.isDirectory() && fs.readdirSync(this.resolvePath(project.id, registered.relativePath)).length > 0 : stats.isFile();
      } catch (_) { return false; }
    });
  }
  validateStartInputs(project, plan) {
    const included = new Set(plan);
    const byId = new Map(project.graph.nodes.map(node => [node.id, node]));
    for (const nodeId of plan) {
      const node = byId.get(nodeId);
      if (node.kind !== 'script') continue;
      const edges = project.graph.edges.filter(edge => edge.target === nodeId);
      if (!edges.length && canRunWithoutInput(node)) continue;
      for (const edge of edges) {
        const source = byId.get(edge.source);
        // Scripts within this plan will produce fresh outputs. Every other input
        // must already be usable. Inline text sources are explicitly in the
        // plan; processing ancestors outside it must never be rerun implicitly.
        if (source.kind === 'script' && included.has(source.id)) continue;
        const label = definitions.get(node.data.scriptKey).label;
        let asset;
        if (source.kind === 'media') asset = project.assets.find(item => item.id === source.data.assetId);
        else {
          const sourceLabel = source.data.label || definitions.get(source.data.scriptKey).label;
          const result = project.runtime[source.id];
          if (!this.usableInputResult(project, edge, result) || !result.outputs?.length) {
            if (node.data.scriptKey === 'section_images' && result?.status === 'stale' && result.completedAt && result.outputs?.length && node.data.parameters?.reuseArticle !== 'yes') {
              fail('「'+sourceLabel+'」待更新。可在分段信息图参数中选择「使用已有文章出图」，或先更新文章。');
            }
            fail(`「${label}」的上游「${sourceLabel}」尚无有效成果，请先运行上游节点`);
          }
          const output = result.outputs.find(output => (output.outputPort || 'output') === outputHandle(edge));
          if (!output) fail(`「${sourceLabel}」的输出端口 ${outputHandle(edge)} 尚无有效成果，请先运行上游节点`);
          asset = project.assets.find(item => item.id === output.id);
          if (!asset || asset.relativePath !== output.relativePath || asset.type !== output.type
            || asset.format !== output.format || Boolean(asset.collection) !== Boolean(output.collection)
            || (asset.outputPort || 'output') !== (output.outputPort || 'output')) {
            fail(`「${sourceLabel}」的上游成果记录已失效，请先重新运行上游节点`);
          }
        }
        if (!asset || asset.url || !asset.relativePath) fail(`「${label}」缺少可用的本地输入素材`);
        const file = this.resolvePath(project.id, asset.relativePath);
        let stats, emptyCollection = false;
        try {
          stats = fs.statSync(file);
          if (asset.collection && stats.isDirectory()) emptyCollection = !fs.readdirSync(file).length;
        }
        catch (_) { fail(`「${label}」所需素材「${asset.name}」文件不存在或无法读取，请重新导入素材或运行上游节点`); }
        if (asset.collection ? !stats.isDirectory() || emptyCollection : !stats.isFile()) {
          fail(`「${label}」所需素材「${asset.name}」文件或集合无效，请重新导入素材或运行上游节点`);
        }
        if (asset.collection) {
          try {
            const files = fs.readdirSync(file, {withFileTypes: true});
            if (!files.some(entry => entry.isFile() && entry.name.toLowerCase().endsWith(`.${asset.format}`))) throw new Error('集合没有对应格式的文件');
            if (asset.format === 'srt' && ['merge_srt', 'full_transcript'].includes(node.data.scriptKey)) {
              const metadata = JSON.parse(fs.readFileSync(path.join(file, 'metadata.json'), 'utf8'));
              const segments = metadata.segments || metadata.pairs;
              if (!Array.isArray(segments) || !segments.length) throw new Error('字幕集合缺少元数据');
              const root = fs.realpathSync(file);
              for (const segment of segments) for (const field of ['srt', 'txt']) {
                const name = segment[field];
                if (typeof name !== 'string' || path.basename(name) !== name) throw new Error('字幕集合文件引用无效');
                const source = fs.realpathSync(path.join(root, name));
                const relative = path.relative(root, source);
                if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(source).isFile()) throw new Error('字幕集合文件无效');
              }
            }
          } catch (_) {
            fail(`「${label}」所需素材「${asset.name}」集合文件缺失或无效，请重新导入素材或运行上游节点`);
          }
        }
      }
    }
  }
  run(id, targetNodeId, startNodeId) {
    const project = this.idle(id);
    const plan = this.prepareRun(project, targetNodeId, startNodeId);
    return this.launch(project, plan, targetNodeId, startNodeId);
  }
  submitSnapshot(id, revision) {
    const project = this.idle(id);
    if (revision !== project.revision) fail('画布已更新，请刷新后再提交任务', 409);
    const plan = this.prepareRun(project);
    return projectLifecycle.duplicateProject(this, id, {revision}, next => this.launch(next, plan));
  }
  prepareRun(project, targetNodeId, startNodeId) {
    const graph = normalizeGraph(project.graph, project.assets);
    const plan = executionPlan(graph, targetNodeId, startNodeId);
    for (const node of graph.nodes) if (node.kind === 'script' && plan.includes(node.id)) this.nodeAttachments(project, node);
    if (startNodeId !== undefined && startNodeId !== null) this.validateStartInputs({...project, graph}, plan);
    // Check cloud prerequisites before spending minutes transcoding a video.
    // A target run may reuse an already completed ASR ancestor without COS.
    const fresh = new Set();
    for (const id of plan) {
      const node = graph.nodes.find(node => node.id === id);
      if (node.kind !== 'script') continue;
      if (!targetNodeId || id === targetNodeId || !this.canReuseNode({...project, graph}, node)
        || graph.edges.some(edge => edge.target === id && fresh.has(edge.source))) {
        fresh.add(id);
        if (node.data.scriptKey === 'asr') require('./universal-asr').preflightAsr(node.data.parameters || {});
      }
    }
    project.graph = graph;
    return plan;
  }
  launch(project, plan, targetNodeId, startNodeId, uploadId) {
    const id = project.id;
    const runId = randomUUID();
    project.run = {id: runId, status: 'running', startedAt: new Date().toISOString(), logs: [], targetNodeId: targetNodeId || null, startNodeId: startNodeId || null};
    const entry = {project, tasks: new Set(), cancelRequested: false, promise: null, plan, uploadId};
    if (project.snapshot && this.snapshotSlots() <= 0) {
      project.run.status = 'queued';
      delete project.run.startedAt;
      this.log(project, '任务已排队，有空位时自动启动');
      entry.promise = new Promise(resolve => {entry.resume = resolve;});
    }
    this.store.save(project);
    this.active.set(id, entry);
    if (!entry.resume) entry.promise = Promise.resolve().then(() => this.executePlan(entry, plan, uploadId));
    return project;
  }
  snapshotSlots() {
    return this.snapshotLimit - [...this.active.values()].filter(entry => entry.project.snapshot && !entry.resume).length;
  }
  drainSnapshots() {
    for (const entry of this.active.values()) {
      if (this.snapshotSlots() <= 0) break;
      if (!entry.resume) continue;
      const {project, resume, plan, uploadId} = entry;
      project.run.status = 'running';
      project.run.startedAt = new Date().toISOString();
      this.log(project, '排队结束，开始运行');
      try { this.store.save(project); }
      catch (error) {
        project.run.status = 'failed';
        project.run.error = '任务启动失败，请检查磁盘空间';
        this.recordSnapshot(project);
        this.active.delete(project.id);
        resume();
        continue;
      }
      delete entry.resume;
      resume(this.executePlan(entry, plan, uploadId));
    }
  }
  log(project, message, nodeId) {
    project.run.logs.push({at: new Date().toISOString(), message: require('./managed').redact(String(message)).slice(0, 2000), ...(nodeId ? {nodeId} : {})});
    if (project.run.logs.length > 120) project.run.logs.splice(0, project.run.logs.length - 120);
  }
  captureProgress(project, nodeId, event) {
    const runtime = project.runtime[nodeId];
    if (!runtime || runtime.status !== 'running') return;
    const stage = String(event.stage || event.stepName || '执行中').slice(0, 160);
    const engine = typeof event.engine === 'string' ? event.engine.slice(0, 40) : undefined;
    const finite = value => typeof value === 'number' && Number.isFinite(value);
    const countValid = Number.isInteger(event.completed) && event.completed >= 0
      && Number.isInteger(event.total) && event.total > 0 && event.completed <= event.total;
    const audioPieces = event.progressBasis === 'completed-audio' && countValid;
    const items = normalizeProgressItems(event.items);
    const batchItems = event.progressBasis === 'batch-items';
    const mode = event.mode === 'stages' && countValid ? 'stages'
      : !['stages', 'indeterminate'].includes(event.mode) && finite(event.progress) ? 'percent' : 'indeterminate';
    let percent = mode === 'percent' ? Math.max(0, Math.min(99.9, event.progress)) : null;
    const previous = runtime.progress;
    if (mode === 'percent' && previous?.mode === mode && previous.stage === stage && previous.engine === engine) {
      percent = Math.max(percent, previous.percent);
    }
    const progress = {
      mode, percent, stage, detail: String(event.detail || '').slice(0, 500), updatedAt: new Date().toISOString(),
      ...(engine ? {engine} : {}),
      ...(finite(event.processedSeconds) && event.processedSeconds >= 0 ? {processedSeconds: event.processedSeconds} : {}),
      ...(finite(event.totalSeconds) && event.totalSeconds > 0 ? {totalSeconds: event.totalSeconds} : {}),
      ...(mode === 'stages' || audioPieces ? {completed: event.completed, total: event.total} : {}),
      ...(items.length ? {items} : {}),
      ...(batchItems ? {progressBasis: 'batch-items'} : {}),
      ...(audioPieces ? {progressBasis: 'completed-audio',
        ...(Number.isInteger(event.segmentSeconds) && event.segmentSeconds >= 5 && event.segmentSeconds <= 300 ? {segmentSeconds: event.segmentSeconds} : {})} : {})
    };
    runtime.progress = progress;
    return progress;
  }
  async executePlan(entry, plan, uploadId) {
    const project = entry.project, runId = project.run.id;
    const startScope = project.run.startNodeId ? descendants(project.graph, [project.run.startNodeId]) : null;
    const pending = new Set();
    const failures = new Map();
    const executeNode = async id => {
      // Use independent telemetry and cancellation channels, including for callbacks
      // emitted outside the async scope of this node.
      const taskId = randomUUID();
      entry.tasks.add(taskId);
      let lastProgressSaved = 0;
      const unsubscribe = logBus.subscribe(taskId, event => {
        if (event.type === 'log') this.log(project, event.message, id);
        if (event.type === 'progress' && id && this.captureProgress(project, id, event)) {
          // GET reads the live object immediately. Persist at most once per 1.5s,
          // rather than writing the project for every FFmpeg output line.
          if (Date.now() - lastProgressSaved > 1500) {
            lastProgressSaved = Date.now();
            try { this.store.save(project); } catch (error) { console.error('[canvas progress]', error.message); }
          }
        }
      });
      try {
        throwIfCancelled(runId);
        if (pending.has(id)) return;
        const waiting = project.graph.edges.find(edge => edge.target === id && outputHandle(edge) === 'output'
          && project.runtime[edge.source]?.status === 'completed' && project.runtime[edge.source]?.reviewPending);
        if (waiting) {
          for (const child of descendants(project.graph, [id])) pending.add(child);
          return;
        }
        const node = project.graph.nodes.find(item => item.id === id);
        if (node.kind === 'media') return;
        const inputs = this.nodeInputs(project, node);
        // Reuse valid ancestors for target runs; the target itself is always rerun.
        const previous = project.runtime[id];
        if (project.run.targetNodeId && id !== project.run.targetNodeId && this.canReuseNode(project, node)) return;
        // Reuse auxiliary text snapshots without invalidating other consumers.
        // Missing or stale snapshots are materialized from the saved text.
        if (startScope && !startScope.has(id) && node.data.scriptKey === 'text_input' && this.canReuseNode(project, node)) return;
        this.invalidate(project, project.graph.edges.filter(item => item.source === id).map(item => item.target));
        project.runtime[id] = {status: 'running', outputs: previous?.outputs || [], startedAt: new Date().toISOString(),
          progress: {mode: 'indeterminate', percent: null, stage: '执行中', detail: '', updatedAt: new Date().toISOString()}};
        const nodeLabel = node.data.label?.trim() || definitions.get(node.data.scriptKey).label;
        this.log(project, `开始：${nodeLabel}`, id); this.store.save(project);
        const workDir = path.join(this.projectDir(project.id), 'runs', runId, id);
        fs.mkdirSync(workDir, {recursive: true});
        const attachments = this.nodeAttachments(project, node);
        if(node.data.scriptKey==='cut_edit'){
          const source=project.assets.find(a=>inputs.input.sourceAssetIds?.includes(a.id)&&a.type==='video');
          if(source)inputs.cutSource={...source,path:this.resolvePath(project.id,source.relativePath)};
        }
        if(['cut_units','cut_scan','cut_export'].includes(node.data.scriptKey)){
          const sources=project.assets.filter(a=>inputs.input.sourceAssetIds?.includes(a.id));
          const source=sources.find(a=>a.type==='video')||(node.data.scriptKey!=='cut_export'&&sources.find(a=>a.type==='audio'));
          if(!source) fail('找不到原始音视频，请重新识别');
          if(node.data.scriptKey==='cut_units'||node.data.scriptKey==='cut_scan'&&inputs.input.collection){
            // Only follow the exact SRT used by this split, never a newer ASR run.
            const srt=node.data.scriptKey==='cut_units'?inputs.input:project.assets.find(a=>a.id===inputs.input.inputAssetIds?.[0]);
            if(srt?.producerNode?.scriptKey==='asr'){
              const transcript=project.assets.find(a=>a.runId===srt.runId&&a.producerNodeId===srt.producerNodeId&&a.outputPort==='transcript');
              if(transcript)inputs.cutTranscript={...transcript,path:this.resolvePath(project.id,transcript.relativePath)};
            }
          }
          inputs.cutSource={...source,path:this.resolvePath(project.id,source.relativePath)};
        }
        const result = await this.execute({key: node.data.scriptKey, parameters: node.data.parameters || {}, input: inputs.input, inputs, attachments, workDir, taskId});
        throwIfCancelled(runId);
        const outputs = Array.isArray(result?.outputs) ? result.outputs : [result];
        if (!outputs.length || outputs.some(output => !output || typeof output.path !== 'string')) fail('节点未产出有效文件');
        const outputPorts = outputs.map(output => output.outputPort || 'output');
        if (new Set(outputPorts).size !== outputPorts.length
          || outputPorts.some(handle => !nodePorts(node, 'outputs').some(port => port.id === handle))) fail('节点输出端口无效或重复');
        const assets = [];
        for (const output of outputs) {
          const outputPath = path.resolve(output.path);
          const relativePath = path.relative(this.projectDir(project.id), outputPath);
          this.resolvePath(project.id, relativePath);
          const asset = {id: randomUUID(), name: output.name || path.basename(outputPath), type: output.type,
            format: output.format, collection: Boolean(output.collection), relativePath,
            ...(Number.isSafeInteger(output.itemCount) && output.itemCount > 0 && output.itemCount <= 100 ? {itemCount: output.itemCount} : {}),
            outputPort: output.outputPort || 'output',
            size: fs.statSync(outputPath).size, createdAt: new Date().toISOString(), producerNodeId: id, runId};
          Object.assign(asset, await recordAssetLineage(project, inputs, asset, node, definitions.get(node.data.scriptKey), attachments));
          const {outputDirectory} = await import('../../shared/file-organization.mjs');
          asset.fileDirectory = outputDirectory(node, asset.outputPort, asset);
          const {buildArtifactNames, formatArtifactName} = await import('../../shared/artifact-names.mjs');
          const metadata = buildArtifactNames({...project, assets: [...project.assets, asset]}, catalog).get(asset.id);
          if (metadata) {
            const counters = project.artifactVersions && typeof project.artifactVersions === 'object' && !Array.isArray(project.artifactVersions)
              ? project.artifactVersions : {};
            const previousVersion = counters[metadata.namingGroup];
            metadata.artifactVersion = Math.max(metadata.artifactVersion,
              Number.isSafeInteger(previousVersion) && previousVersion > 0 ? previousVersion + 1 : 1);
            metadata.name = formatArtifactName(metadata, asset);
            Object.assign(asset, metadata);
            project.artifactVersions = {...counters, [metadata.namingGroup]: metadata.artifactVersion};
          }
          project.assets.push(asset);
          assets.push(asset);
        }
        const finalProgress = project.runtime[id]?.progress;
        project.runtime[id] = {status: 'completed', outputs: assets, completedAt: new Date().toISOString(),
          progress: {mode: 'percent', percent: 100, stage: '已完成', detail: '', updatedAt: new Date().toISOString(),
            ...(finalProgress?.items?.length ? {items: finalProgress.items, progressBasis: finalProgress.progressBasis,
              completed: finalProgress.completed, total: finalProgress.total} : {})}};
        if (node.data.scriptKey==='cut_review') {
          project.runtime[id].reviewPending = true;
        }
        this.log(project, `完成：${nodeLabel}`, id); this.store.save(project);
        const selected = assets.filter(asset => node.data.outputCos?.[asset.outputPort || 'output']);
        if (selected.length) await require('./cos-storage').uploadAssets(this, project, selected.map(asset => asset.id), taskId);
      } catch (error) {
        const stopped = entry.cancelRequested || isCancellation(error);
        const message = stopped ? '已停止运行' : require('./managed').redact(String(error.message || error)).slice(0, 2000);
        project.runtime[id] = {...project.runtime[id],status: stopped ? 'stale' : 'failed',error:message};
        failures.set(id,error);
        this.log(project,message,id);
      } finally {
        unsubscribe();
        clearCancel(taskId);
        entry.tasks.delete(taskId);
      }
    };
    try {
      if (uploadId) await require('./cos-storage').uploadAssets(this, project, [uploadId], runId);
      // Edges from outside a partial plan use already validated upstream outputs.
      const queue = new Set(plan);
      const running = new Map();
      const dependencies = new Map(plan.map(id=>[id,[]]));
      for (const {source,target} of project.graph.edges) dependencies.get(target)?.push(source);
      while (queue.size || running.size) {
        if (!failures.size && !entry.cancelRequested) {
          for (const id of queue) {
            if (running.size >= 4 || failures.size || entry.cancelRequested) break;
            if (dependencies.get(id).some(parent=>queue.has(parent)||running.has(parent))) continue;
            queue.delete(id);
            running.set(id,executeNode(id).finally(()=>running.delete(id)));
          }
        }
        // Drain work already started before releasing the project lock.
        if (running.size) await Promise.race(running.values());
        else if (failures.size || entry.cancelRequested) break;
        else if (queue.size) fail('存在未满足的节点依赖');
      }
      for (const id of failures.keys()) {
        for (const child of descendants(project.graph,[id])) {
          if (child !== id && queue.has(child)) project.runtime[child] = {...project.runtime[child], status:'blocked',error:'上游未完成'};
        }
      }
      throwIfCancelled(runId);
      if (failures.size) throw failures.values().next().value;
      const waiting = project.graph.nodes.some(node => project.runtime[node.id]?.status === 'completed' && project.runtime[node.id]?.reviewPending);
      project.run.status = waiting ? 'review' : 'completed';
      this.log(project, waiting ? '等待选题审核' : '工作流已完成');
    } catch (error) {
      const cancelled = entry.cancelRequested || isCancellation(error);
      project.run.status = cancelled ? 'cancelled' : 'failed';
      project.run.error = cancelled ? '已停止运行' : require('./managed').redact(String(error.message || error)).slice(0, 2000);
      if (!failures.size) this.log(project, project.run.error);
    } finally {
      clearCancel(runId);
      if (project.run.status !== 'review') project.run.completedAt = new Date().toISOString();
      try { this.store.save(project); } finally {
        this.active.delete(project.id);
        this.recordSnapshot(project);
        if (project.snapshot) this.drainSnapshots();
      }
    }
  }
  cancel(id) {
    const entry = this.active.get(id);
    if (!entry) fail('项目没有正在运行的工作流');
    if (entry.resume) {
      const {project} = entry;
      project.run.status = 'cancelled';
      project.run.completedAt = new Date().toISOString();
      this.log(project, '已取消排队');
      this.store.save(project);
      this.active.delete(id);
      entry.resume();
      return project;
    }
    entry.cancelRequested = true;
    requestCancel(entry.project.run.id);
    for (const taskId of entry.tasks) requestCancel(taskId);
    this.log(entry.project, '已请求停止，当前处理结束或到达检查点后停止');
    return entry.project;
  }
}
module.exports = {CanvasService, TEXT_LIMIT};
