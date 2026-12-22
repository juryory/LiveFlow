const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const {randomUUID} = require('node:crypto');
const auth = require('../../utils/settingsAuth');
const {pipeline} = require('node:stream/promises');
const {MAX_FILE_SIZE} = require('./uploads');
const chunk = 8 * 1024 ** 2;
function check(ok, message, status=400) {
  if (!ok) throw Object.assign(new Error(message), {driveStatus: status});
}

function mountDrive(app, service, profile) {
  const file = path.join(profile.dataDir,'drive.json');
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {uploads:{}};
  const save = () => {
    fs.writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600});
    fs.renameSync(file+'.tmp',file);
  };
  const wrap = fn => async (req,res) => {
    try { await fn(req,res); }
    catch(e) {
      if(res.headersSent) return res.destroy();
      if(!e.driveStatus) console.warn('Drive',e.code || e.statusCode || e.name);
      res.status(e.driveStatus || 502).json({error:e.driveStatus ? e.message : '操作失败，请检查 COS 权限、路径或网络'});
    }
  };
  const scope = s => JSON.stringify([s.bucket,s.region,s.root]);
  app.get('/drive', (req,res)=>res.set('Referrer-Policy','no-referrer').sendFile(path.join(__dirname,'drive.html')));
  const router=express.Router();
  app.use('/api/drive',router);
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.get('X-LiveFlow-Drive')!=='1' && !(req.method==='GET' && req.path.startsWith('/zip/'))) return res.sendStatus(403);
    next();
  });
  const {startRetention,installZip}=require('./drive-tools');
  startRetention(service,process.env.DRIVE_RETENTION_BUCKET);
  router.use((req,res,next)=>{
    if(require('./drive-access').directDriveAccess(req))return next();
    if(!auth.isSettingsPasswordEnabled()) return res.status(403).json({error:'请先设置访问密码'});
    auth.requireSettingsAuth(req,res,next);
  });
  installZip(router,service,wrap,check);
  const recordShare=require('./drive-bundle').installBundle(router,service,wrap,check,{state,save,scope});
  router.get('/options',(req,res)=>res.json({passwordless:require('./drive-access').directDriveAccess(req),retention:process.env.DRIVE_RETENTION_BUCKET}));
  router.post('/share',wrap(async(req,res)=>{
    const s=service.cosFactory(), key=s.driveKey(req.body.key);
    const hours=req.body.hours;
    check([1,24,168,720].includes(hours),'无效期限');
    const meta=await s.driveCall('headObject',{Key:key});
    const retention=s.bucket===process.env.DRIVE_RETENTION_BUCKET && s.root==='liveworkflow/canvas';
    const until=Math.min(Date.now()+hours*3600000,retention?Date.parse(meta.headers['last-modified'])+2592e6:Infinity);
    check(until>Date.now(),'文件已到期');
    const seconds=Math.floor((until-Date.now())/1000);
    check(seconds>0,'文件已到期');
    const {uploadName}=await import('../../shared/file-organization.mjs');
    const filename=uploadName(path.posix.basename(key),Date.parse(meta.headers['last-modified']));
    const url=await s.driveDownload(key,seconds,filename);
    check(new URL(url).protocol==='https:','签名链接必须使用 HTTPS');
    recordShare(s,s.root+'/'+filename,Number(meta.headers['content-length']),url,until);
    res.json({url,until});
  }));
  router.post('/import',wrap(async(req,res)=>{
    const s=service.cosFactory(),key=s.driveKey(req.body.key),id=req.body.project;
    const originalname=path.posix.basename(key);
    service.idle(id); service.classify(originalname);
    const dir=path.join(service.projectDir(id),'assets');
    fs.mkdirSync(dir,{recursive:true});
    const target=path.join(dir,randomUUID()+path.extname(originalname).toLowerCase());
    const response=await fetch(await s.link(key),{redirect:'error'});
    check(response.ok && Number(response.headers.get('content-length'))<=MAX_FILE_SIZE,'无法读取文件或超出大小限制');
    try {
      await pipeline(response.body,fs.createWriteStream(target,{flags:'wx'}));
      service.idle(id);
      service.addFile(id,{path:target,filename:path.basename(target),originalname,size:fs.statSync(target).size});
    } catch(e){fs.rmSync(target,{force:true});throw e;}
    res.json({});
  }));
  const exclusive=fn=>wrap(async(req,res)=>{
    check(!service.cloudDeletion && !service.active.size && !service.cloudActive.size,'工作流或云端操作进行中，请稍后再试',409);
    service.cloudDeletion=true;
    try {await fn(req,res,service.cosFactory());} finally {service.cloudDeletion=false;}
  });
  const fresh=async(s,key)=>check(!await s.exists(key),'同名文件已存在',409);
  const headers={'x-cos-forbid-overwrite':'true'};
  router.post('/folder',exclusive(async(req,res,s)=>{
    const key=s.driveKey(req.body.key+'/.lf-folder');
    await fresh(s,key);
    await s.driveCall('putObject',{Key:key,Body:Buffer.alloc(0),Headers:headers});
    res.json({});
  }));
  router.post('/move',exclusive(async(req,res,s)=>{
    const source=s.driveKey(req.body.key),target=s.driveKey(req.body.target);
    check(!service.store.list().some(p=>p.assets.some(a=>a.cos?.completedKeys?.includes(source))),'画布正在引用该文件，请保留原路径',409);
    await fresh(s,target);
    const meta=await s.driveCall('headObject',{Key:source});
    const CopySource=s.bucket+'.cos.'+s.region+'.myqcloud.com/'+source.split('/').map(encodeURIComponent).join('/');
    await s.driveCall('putObjectCopy',{Key:target,CopySource,CopySourceIfMatch:meta.headers.etag,Headers:headers});
    const after=await s.driveCall('headObject',{Key:source});
    check(after.headers.etag===meta.headers.etag,'源文件已改变，已保留两份',409);
    await s.remove(source); res.json({});
  }));
  router.post('/start',exclusive(async(req,res,s)=>{
    const {size,stamp}=req.body,sourceKey=s.driveKey(req.body.key);
    check(Number.isSafeInteger(size)&&size>0&&size<=MAX_FILE_SIZE&&Number.isSafeInteger(stamp),'文件大小应在 1 字节至 32 GB 之间');
    const old=Object.entries(state.uploads).find(([,v])=>(v.sourceKey||v.key)===sourceKey&&v.size===size&&v.stamp===stamp&&v.scope===scope(s));
    if(old) return res.json({id:old[0],key:old[1].key,offset:Math.min(size,old[1].parts.length*chunk)});
    const {uploadName}=await import('../../shared/file-organization.mjs');
    const key=s.driveKey(path.posix.dirname(sourceKey)+'/'+uploadName(path.posix.basename(sourceKey),Date.now()));
    await fresh(s,key);
    const {UploadId}=await s.driveCall('multipartInit',{Key:key});
    const id=randomUUID();
    state.uploads[id]={sourceKey,key,size,stamp,scope:scope(s),UploadId,parts:[]};
    save();res.json({id,key,offset:0});
  }));
  router.put('/chunk/:id',express.raw({type:'application/octet-stream',limit:chunk}),exclusive(async(req,res,s)=>{
    const v=state.uploads[req.params.id];
    check(v&&v.scope===scope(s),'上传已失效');
    const offset=v.parts.length*chunk,PartNumber=v.parts.length+1;
    check(offset<v.size&&offset===Number(req.query.offset)&&Buffer.isBuffer(req.body)&&req.body.length===Math.min(chunk,v.size-offset),'分片位置错误');
    const {ETag}=await s.driveCall('multipartUpload',{Key:v.key,UploadId:v.UploadId,PartNumber,Body:req.body});
    v.parts.push({PartNumber,ETag});save();res.json({});
  }));
  router.post('/finish/:id',exclusive(async(req,res,s)=>{
    const v=state.uploads[req.params.id];
    check(v&&v.scope===scope(s)&&v.parts.length===Math.ceil(v.size/chunk),'上传未完成');
    await fresh(s,v.key);
    await s.driveCall('multipartComplete',{Key:v.key,UploadId:v.UploadId,Parts:v.parts,Headers:headers});
    delete state.uploads[req.params.id];save();res.json({});
  }));
}
module.exports={mountDrive};
