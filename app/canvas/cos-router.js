const express = require('express');
const managed = require('./managed');
const auth = require('../../utils/settingsAuth');
const {fail} = require('./graph');
const {startUpload, cancelUpload} = require('./cos-storage');

function createCosRouter(service) {
  const router = express.Router();
  const wrap = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const policy=managed.policy();
    if (policy) {
      managed.requireActive();
      if (req.method!=='GET' && req.get('origin') && req.get('origin')!==req.protocol+'://'+req.get('host')) return res.sendStatus(403);
      if (policy.manageCos || (req.method==='POST' && req.path.startsWith('/upload/'))) return next();
    }
    if (!policy && require('./drive-access').directDriveAccess(req)) return next();
    if (auth.isSettingsPasswordEnabled()) return auth.requireSettingsAuth(req, res, next);
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.status(403).json({error: '请先配置访问密码'});
    next();
  });
  router.get('/', wrap(async (req, res) => {
    const storage = service.cosFactory();
    // Both browsers build folders in order of first appearance. Sorting the
    // complete listing puts each folder at its newest descendant's timestamp.
    const files = [...await storage.list()].sort((a,b) =>
      (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0) || a.name.localeCompare(b.name,'zh'));
    if (managed.policy()) return res.json({root:'工作区',bucket:'云端文件',files:files.map(file=>({...file,key:'files/'+file.name}))});
    res.json({root: storage.root, bucket: storage.bucket, files, canShare: true, shareExpires: storage.shareExpires?.() ?? 900});
  }));
  const realKey = (storage,key) => {
    if (!managed.policy()) return key;
    if (typeof key!=='string' || !key.startsWith('files/')) fail('云端文件标识无效');
    return storage.root+'/'+key.slice(6);
  };
  router.get('/content',wrap(async(req,res)=>{
    if (!managed.policy()) fail('不支持此操作');
    const storage=service.cosFactory();
    const key=realKey(storage,req.query.key);
    const url=await storage.link(key);
    const response=await fetch(url,{redirect:'error',headers:req.headers.range?{Range:req.headers.range}:{}});
    if (!response.ok) fail('无法读取云端文件');
    res.status(response.status);
    res.set('Content-Security-Policy',"sandbox; default-src 'none'");
    res.set('X-Content-Type-Options','nosniff');
    for (const name of ['content-range','content-type','accept-ranges']) if (response.headers.has(name)) res.set(name,response.headers.get(name));
    if (req.query.download==='1') res.attachment(key.split('/').pop());
    require('stream').Readable.fromWeb(response.body).on('error',()=>res.destroy()).pipe(res);
  }));
  router.get('/link', wrap(async (req, res) => {
    if (req.query.share === '1') {
      if (managed.policy()) fail('受管工作区不支持生成公网链接', 403);
      const storage = service.cosFactory();
      if (req.query.bucket && (req.query.bucket !== storage.bucket || req.query.region !== storage.region))
        fail('当前 COS 配置与上传时不同，请切换回原存储桶');
      const url = await storage.link(req.query.key);
      if (!url.startsWith('https://')) fail('无法生成 HTTPS 公网链接');
      return res.json({url, expires: storage.shareExpires?.() ?? 900});
    }
    if (managed.policy()) return res.json({url:'/api/canvas/cos/content?'+new URLSearchParams({key:req.query.key,download:req.query.download==='1'?'1':'0'})});
    res.json({url: await service.cosFactory().link(req.query.key, req.query.download === '1')});
  }));
  router.get('/text', wrap(async (req, res) => {
    const storage=service.cosFactory();
    res.json({content:await storage.text(realKey(storage,req.query.key))});
  }));
  router.delete('/files', wrap(async (req, res) => {
    if (service.active.size || service.cloudActive.size || service.cloudDeletion) fail('请等待工作流与 COS 文件操作完成后再删除云端文件', 409);
    let {keys} = req.body || {};
    if (!Array.isArray(keys) || !keys.length || keys.length > 1000 || keys.some(key => typeof key !== 'string')) fail('请选择最多 1000 个云端文件');
    const storage = service.cosFactory();
    keys=keys.map(key=>realKey(storage,key));
    // Validate all requested paths before issuing the first deletion.
    const root = `${storage.root}/`;
    if (keys.some(key => (!key.startsWith(root) || key===root) || Buffer.byteLength(key) > 1024 || /[\\\u0000-\u001f\u007f]/.test(key) || key.replace(/\/$/,'').split('/').some(part => !part || part === '.' || part === '..'))) fail('云端路径不在当前 COS 目录内');
    service.cloudDeletion = true;
    try {
      const failed = [], deleted = [];
      for (const key of new Set(keys)) {
        try {await storage.remove(key); deleted.push(key);} catch (_) {failed.push(key);}
      }
      // Local files are independent. Update only cloud status, using the exact
      // bucket and key snapshot, and avoid racing a workflow or another upload.
      for (const project of service.store.list()) {
        if (service.active.has(project.id) || service.cloudActive.has(project.id)) continue;
        let changed = false;
        for (const asset of project.assets) if (asset.cos?.bucket === storage.bucket && asset.cos?.region === storage.region
          && asset.cos.completedKeys?.some(key => deleted.includes(key))) {
          asset.cos.completedKeys = asset.cos.completedKeys.filter(key => !deleted.includes(key));
          asset.cos.status = 'deleted'; asset.cos.error = null; changed = true;
        }
        if (changed) {
          for (const runtime of Object.values(project.runtime)) runtime.outputs = (runtime.outputs || []).map(output => project.assets.find(asset => asset.id === output.id) || output);
          service.store.save(project);
        }
      }
      if (managed.policy()) {
        const masked=key=>'files/'+key.slice(root.length);
        return res.json({deleted:deleted.map(masked),failed:failed.map(item=>({...item,key:masked(item.key)}))});
      }
      res.json({deleted, failed});
    } finally {service.cloudDeletion = false;}
  }));
  router.post('/upload/:projectId/cancel', wrap(async (req, res) => {
    res.json(await cancelUpload(service, req.params.projectId, req.body?.transferId));
  }));
  router.post('/upload/:projectId', wrap(async (req, res) => {
    res.status(202).json(startUpload(service, req.params.projectId, req.body?.assetIds));
  }));
  return router;
}
module.exports = {createCosRouter};
