const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const {randomUUID} = require('crypto');
const config = require('../../config');
const {CanvasService, TEXT_LIMIT} = require('../canvas/service');
const {catalog, fail} = require('../canvas/graph');
const {UploadManager, MAX_FILE_SIZE} = require('../canvas/uploads');
const {parameterSchema, promptPreview} = require('../canvas/parameters');
const {supportsScript, supportsTemplate} = require('../canvas/capabilities');
const {templates} = require('../canvas/templates');
const {createArchivePlan, streamArchive, collectionFiles, collectionMember} = require('../canvas/archive-service');

function createCanvasRouter(options = {}) {
  const service = options.service || new CanvasService({
    dataDir: path.join(config.server.dataDir, 'canvas', 'projects'),
    uploadDir: path.join(config.server.uploadDir, 'canvas')
  });
  const router = express.Router();
  const uploads = options.uploads || new UploadManager(service, options.uploadOptions);
  const managed=require('../canvas/managed');
  router.use((req,res,next)=>{
    if (managed.policy()) {
      const json=res.json.bind(res);
      res.json=body=>json(JSON.parse(JSON.stringify(body,managed.publicData)));
      res.set('Cache-Control','no-store');
    }
    next();
  });
  router.use('/cos', require('../canvas/cos-router').createCosRouter(service));
  const wrap = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res, next)).catch(next);
  const serialize = async project => {
    const {serializeArtifactProject} = await import('../../shared/artifact-names.mjs');
    return serializeArtifactProject(project, catalog);
  };
  router.get('/catalog', (req, res) => res.json({...catalog,
    runtime: {lan:!!req.lanAccess,edition: require('../../config/runtime').runtime().edition,managed:managed.status()},
    templates: templates.filter(t => supportsTemplate(t.key)),
    scripts: catalog.scripts.filter(s => supportsScript(s.key)).map(script => ({...script,
      ...(!require('../../config/runtime').runtime().local && script.key === 'asr'
        ? {description:'通过腾讯云或阿里云生成字幕、文字稿和结构化转写。'} : {}),
      parameters: parameterSchema(script.key), promptPreview: promptPreview(script.key)})),
    upload: {maxFileSize: uploads.maxFileSize, chunkSize: uploads.chunkSize},
    settingsUrl: options.settingsUrl || null}));
  router.get('/projects', wrap(async (req, res) => {
    const items = service.store.list();
    if (req.query.include !== 'files') {
      return res.json({projects: items.filter(item => !item.snapshot).map(({id, name, revision, updatedAt, run}) => ({id, name, revision, updatedAt, run}))});
    }
    const {fileFolderSummaries} = await import('../../shared/file-organization.mjs');
    const projects = await Promise.all(items.map(async project => {
      const view = await serialize(project);
      const {id, name, revision, assets} = view;
      return {id, name, revision, folders: fileFolderSummaries(view, catalog), assets: assets.map(({id, name, type, format, size, createdAt, updatedAt}) =>
        ({id, name, type, format, size, createdAt, updatedAt}))};
    }));
    res.json({projects});
  }));
  router.get('/projects/:id/archive.zip', wrap(async (req, res, next) => {
    if (Object.keys(req.query).some(key => !['folderId', 'versionGroupId', 'directory'].includes(key))) fail('打包范围参数无效');
    const plan = await createArchivePlan(service, req.params.id, req.query);
    streamArchive(plan, req, res, next);
  }));
  router.post('/projects', wrap(async (req, res) => res.status(201).json(await serialize(service.createProject(req.body || {})))));
  router.post('/projects/import', wrap(async (req, res) => {
    const payload = req.body;
    if (!payload || (payload.format !== undefined && payload.format !== 'liveflow-workflow')
      || (payload.version !== undefined && payload.version !== 1)) fail('不支持的工作流文件格式或版本');
    const {portableWorkflow} = await import('../../shared/workflow-transfer.mjs');
    let portable;
    try { portable = portableWorkflow(payload); } catch (_) { fail('工作流文件缺少有效的节点和连线'); }
    const {normalizeGraph} = require('../canvas/graph');
    const graph = normalizeGraph(portable.graph, []);
    // Validate everything before creating a project; imports always get a new identity.
    const project = service.createProject({name: portable.name || '导入的工作流'});
    project.graph = graph;
    res.status(201).json(await serialize(service.store.save(project)));
  }));
  router.get('/projects/:id', wrap(async (req, res) => {
    const project = service.get(req.params.id);
    if (req.query.include !== 'run-status') return res.json(await serialize(project));
    const {id, name, revision, run} = project;
    res.json({id, name, revision, run: run ? {id: run.id, status: run.status} : null});
  }));
  router.post('/projects/:id/pick-assistant', wrap(async (req,res) => {
    service.get(req.params.id);
    res.json(await require('../canvas/pick-assistant').assist(req.body));
  }));
  router.put('/projects/:id', wrap(async (req, res) => {
    const before = await serialize(service.get(req.params.id));
    return res.json(await serialize(service.update(req.params.id, {...req.body, artifactNames: before.assets})));
  }));
  const requireNoUploads = id => {
    if ([...uploads.locks].some(key => key.startsWith(`${id}:`))) fail('素材正在上传，请完成或取消后再复制或删除工作流', 409);
  };
  router.post('/projects/:id/duplicate', wrap(async (req, res) => {
    requireNoUploads(req.params.id);
    return res.status(201).json(await serialize(service.duplicateProject(req.params.id, req.body || {})));
  }));
  router.delete('/projects/:id', wrap((req, res) => {
    requireNoUploads(req.params.id);
    return res.json(service.deleteProject(req.params.id, req.body || {}));
  }));

  router.post('/projects/:id/uploads', wrap((req, res) => res.status(201).json(uploads.begin(req.params.id, req.body || {}))));
  router.get('/projects/:id/uploads/:uploadId', wrap((req, res) => res.json(uploads.get(req.params.id, req.params.uploadId))));
  router.put('/projects/:id/uploads/:uploadId', wrap(async (req, res) => {
    if (!req.is('application/octet-stream')) fail('请使用二进制分片上传（application/octet-stream）', 415);
    if (!/^\d+$/.test(String(req.query.offset ?? ''))) fail('缺少有效的上传偏移量');
    const result = await uploads.writeChunk(req.params.id, req.params.uploadId, Number(req.query.offset), req, req.headers['content-length']);
    res.json(result);
  }));
  router.post('/projects/:id/uploads/:uploadId/complete', wrap((req, res) => res.status(201).json(uploads.complete(req.params.id, req.params.uploadId))));
  router.delete('/projects/:id/uploads/:uploadId', wrap((req, res) => res.json(uploads.cancel(req.params.id, req.params.uploadId))));

  // Validate project and lock before streaming a potentially large upload.
  const storage = multer.diskStorage({
    destination(req, file, callback) {
      try {
        service.idle(req.params.id);
        const directory = path.join(service.projectDir(req.params.id), 'assets');
        fs.mkdirSync(directory, {recursive: true}); callback(null, directory);
      } catch (error) { callback(error); }
    },
    filename(req, file, callback) { callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`); }
  });
  const upload = multer({storage, limits: {files: 1, fileSize: MAX_FILE_SIZE},
    fileFilter(req, file, callback) {
      try {
        // Browser multipart encodes UTF-8 names through multer's latin1 field.
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        service.classify(file.originalname); callback(null, true);
      } catch (error) { callback(error); }
    }
  });
  const uploadSingle = (req, res, next) => {
    const key = `${req.params.id}:multipart-${randomUUID()}`;
    uploads.locks.add(key);
    const release = () => uploads.locks.delete(key);
    res.once('finish', release); res.once('close', release);
    upload.single('file')(req, res, error => {
      if (error) release();
      next(error);
    });
  };
  router.post('/projects/:id/assets', uploadSingle, wrap((req, res) => {
    if (!req.file) fail('请选择一个文件');
    try { res.status(201).json(service.addFile(req.params.id, req.file)); }
    catch (error) { fs.unlinkSync(req.file.path); throw error; }
  }));
  router.post('/projects/:id/assets/link', wrap((req, res) => res.status(201).json(service.addLink(req.params.id, req.body || {}))));
  router.delete('/projects/:id/assets/:assetId', wrap(async (req, res) => {
    const before = await serialize(service.get(req.params.id));
    return res.json(await serialize(service.deleteAsset(req.params.id, req.params.assetId, {revision: req.body?.revision, artifactNames: before.assets})));
  }));
  router.delete('/projects/:id/file-folders', wrap(async (req, res) => {
    requireNoUploads(req.params.id);
    if (typeof req.body?.folderId !== 'string' || !req.body.folderId || req.body.folderId.length > 10000) fail('请选择有效的素材文件夹');
    return res.json(await serialize(await service.deleteFolder(req.params.id, req.body.folderId, {revision: req.body.revision})));
  }));
  router.get('/projects/:id/assets/:assetId/archive.zip', wrap(async (req, res, next) => {
    if (Object.keys(req.query).length) fail('打包范围参数无效');
    const plan = await createArchivePlan(service, req.params.id, {assetId: req.params.assetId});
    streamArchive(plan, req, res, next);
  }));
  router.get('/projects/:id/assets/:assetId/content', wrap(async (req, res) => {
    const {id, assetId} = req.params;
    const asset = service.asset(id, assetId);
    if (asset.url) return res.json({url: asset.url});
    const member = asset.collection && req.query.file !== undefined;
    if (asset.collection && !member) return res.json({collection: true, files: collectionFiles(service, id, asset)});
    const file = member ? collectionMember(service, id, asset, req.query.file).path : service.resolvePath(id, asset.relativePath);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Defense in depth for HTML preview, even if opened outside its iframe.
    if (asset.type === 'webpage' || /\.html?$/i.test(file)) res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'");
    if (req.query.download) {
      if (member) return res.download(file, path.basename(file));
      const project = await serialize(service.get(id));
      return res.download(file, project.assets.find(item => item.id === asset.id)?.name || asset.name);
    }
    return res.sendFile(file);
  }));
  router.get('/projects/:id/assets/:assetId/text', wrap((req, res) => {
    const {id, assetId} = req.params;
    const asset = service.asset(id, assetId);
    if (!asset.collection) return res.json({content: service.text(id, assetId)});
    const name = req.query.file;
    if (typeof name !== 'string' || !['.txt', '.md', '.markdown', '.srt', '.json', '.html', '.htm'].includes(path.extname(name).toLowerCase())) fail('请选择集合内的文档文件');
    const file = collectionMember(service, id, asset, name).path;
    if (fs.statSync(file).size > TEXT_LIMIT) fail('文件超过 2 MB，请下载后查看');
    res.json({content: fs.readFileSync(file, 'utf8')});
  }));
  router.put('/projects/:id/assets/:assetId/text', wrap(async (req, res) => res.json(await serialize(service.editText(req.params.id, req.params.assetId, req.body?.content, req.body?.revision)))));
  router.post('/projects/:id/assets/:assetId/pick-xml',wrap(async(req,res)=>{
    if(!require('../../config/runtime').runtime().local||managed.policy())fail('仅本地版支持引用原片导出',403);
    const {id,assetId}=req.params,asset=service.asset(id,assetId);
    if(asset.collection||asset.type!=='video')fail('需要原始视频',400);
    res.json({xml:await require('../canvas/pick-xml').exportPicks(service.resolvePath(id,asset.relativePath),req.body?.picks)});
  }));
  router.post('/projects/:id/assets/:assetId/sequence-asr',wrap(async(req,res)=>{
    const {id,assetId}=req.params,asset=service.asset(id,assetId);
    if(asset.collection||!['audio','video'].includes(asset.type))throw Error('需要项目内的音视频素材');
    const file=service.resolvePath(id,asset.relativePath);
    res.json({segments:await require('../canvas/sequence-asr').recognizeSequence(file,req.body?.spans,req.body?.provider)});
  }));
  router.post('/projects/:id/cut-review/:nodeId', wrap(async (req,res)=>res.json(await serialize(service.finishCut(req.params.id,req.params.nodeId,req.body||{})))));
  router.post('/projects/:id/model-check',wrap((req,res)=>res.json({
    warnings:require('../canvas/model-checks').preflight(service,service.get(req.params.id),req.body||{})
  })));
  router.get('/tasks', wrap((req, res) => res.json(service.snapshotList())));
  router.post('/projects/:id/tasks', wrap((req, res) => {
    const task = service.submitSnapshot(req.params.id, req.body?.revision);
    res.status(202).json(service.snapshots.get(task.id));
  }));
  router.post('/projects/:id/run', wrap(async (req, res) => res.status(202).json(await serialize(service.run(req.params.id, req.body?.targetNodeId, req.body?.startNodeId)))));
  router.post('/projects/:id/cancel', wrap(async (req, res) => res.json(await serialize(service.cancel(req.params.id)))));
  const handleError = (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const storageFull = ['ENOSPC', 'EDQUOT'].includes(error.code);
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : storageFull ? 507 : error.status || (error instanceof multer.MulterError ? 400 : error.code === 'ENOENT' ? 404 : 500);
    res.status(status).json({error: error.code === 'LIMIT_FILE_SIZE' ? '文件超过 32 GB 限制，请压缩或分段后上传' : storageFull ? '服务器磁盘空间不足，请清理空间后重试' : status === 500 ? '画布服务异常，请检查服务器日志' : error.message,
      ...(Number.isSafeInteger(error.offset) ? {offset: error.offset} : {})});
    if (status === 500) console.error('[canvas]', managed.policy() ? '工作流服务异常' : error);
  };
  router.use(handleError);
  router.canvasService = service;
  router.uploadManager = uploads;
  return router;
}
module.exports = {createCanvasRouter};
