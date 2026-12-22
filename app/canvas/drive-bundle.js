const {randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const {once}=require('node:events');
const archiver=require('archiver');

const PART=8*1024*1024;
const PREFIX='.liveflow-share/';
function packageExpiry(name){
  const match=/^\.liveflow-share\/(\d{13})-([0-9a-f-]{36})\.zip$/.exec(name);
  return match?Number(match[1]):null;
}

// Consume ZIP output with backpressure. Only one COS part is in flight at a time.
async function uploadParts(stream,send) {
  let block=Buffer.allocUnsafe(PART),used=0;
  for await(const data of stream){
    for(let i=0;i<data.length;){
      const count=Math.min(PART-used,data.length-i);
      data.copy(block,used,i,i+count);
      used+=count;i+=count;
      if(used===PART){
        await send(block);
        block=Buffer.allocUnsafe(PART);used=0;
      }
    }
  }
  if(used)await send(block.subarray(0,used));
}

async function createBundle(s,items,until,signal,check,job,save){
  const Key=s.driveKey(s.root+'/'+PREFIX+until+'-'+randomUUID()+'.zip');
  signal.throwIfAborted();
  const {UploadId}=await s.driveCall('multipartInit',{Key,ContentType:'application/zip'});
  const archive=archiver('zip',{store:true,forceZip64:true});
  const controller=new AbortController();
  const stop=()=>{controller.abort();archive.destroy(new Error('ZIP interrupted'))};
  const Parts=[];
  const consumer=uploadParts(archive,async Body=>{
    const PartNumber=Parts.length+1;
    check(PartNumber<=10000,'压缩包过大，请分批分享');
    const {ETag}=await s.driveCall('multipartUpload',{Key,UploadId,PartNumber,Body});
    Parts.push({PartNumber,ETag});
    job.uploaded+=Body.length;
  });
  const produce=async()=>{
    for(const key of items){
      const response=await fetch(await s.link(key),{signal:controller.signal,redirect:'error'});
      check(response.ok,'读取源文件失败，请刷新后重新选择',502);
      const stream=Readable.from((async function*(){
        for await(const chunk of response.body){
          job.read+=chunk.length;
          yield chunk;
        }
      })(),{objectMode:false});
      stream.on('error',e=>archive.destroy(e));
      const done=once(archive,'entry',{signal:controller.signal});
      archive.append(stream,{name:key.slice(s.root.length+1)});
      await done;
      job.finished++;
    }
    await archive.finalize();
  };
  signal.addEventListener('abort',stop,{once:true});
  let completed=false;
  try{
    job.packageKey=Key;job.partial={Key,UploadId};save();
    signal.throwIfAborted();
    await Promise.all([consumer,produce()]);
    signal.throwIfAborted();
    job.status='finishing';
    await s.driveCall('multipartComplete',{Key,UploadId,Parts});
    completed=true;
    delete job.partial;
    signal.throwIfAborted();
    const seconds=Math.floor((until-Date.now())/1000);
    check(seconds>0,'文件即将到期，无法生成链接');
    const url=await s.driveDownload(Key,seconds,job.name);
    check(new URL(url).protocol==='https:','签名链接必须使用 HTTPS');
    signal.throwIfAborted();
    return {url,until,count:items.length};
  }catch(e){
    stop();
    await consumer.catch(()=>{});
    try{
      if(completed)await s.remove(Key);
      else await s.driveCall('multipartAbort',{Key,UploadId});
      delete job.partial;
      if(completed)delete job.packageKey;
    }catch{console.warn('Drive ZIP cleanup failed')}
    throw e;
  }finally{signal.removeEventListener('abort',stop)}
}

function installBundle(router,service,wrap,check,{state,save,scope}){
  const jobs=state.shareJobs??=[];
  const controllers=new Map(),deleting=new Set();
  // Only service-created package keys are eligible for removal. A direct
  // share may itself point at a user-uploaded ZIP and must never be removed.
  function packageKey(j,s){
    if(j.kind==='file')return null;
    let key=j.packageKey||j.partial?.Key;
    if(!key&&!j.kind&&j.url){
      const url=new URL(j.url);
      if(url.hostname===s.bucket+'.cos.'+s.region+'.myqcloud.com'){
        const path=decodeURIComponent(url.pathname.slice(1));
        if(path.startsWith(s.root+'/'+PREFIX))key=path;
      }
    }
    if(!key){
      check(j.kind!=='bundle'||j.status!=='ready','未找到分享包路径，请检查记录',409);
      return null;
    }
    check(key.startsWith(s.root+'/'+PREFIX)&&packageExpiry(key.slice(s.root.length+1))===j.until,
      '分享包路径校验失败，未删除任何文件',409);
    return s.driveKey(key);
  }
  async function cleanup(j,s){
    const key=packageKey(j,s);
    if(!key)return;
    if(j.partial){
      check(j.partial.Key===key,'分片路径不匹配',409);
      try{await s.driveCall('multipartAbort',j.partial)}
      catch(e){if(e.statusCode!==404)throw e}
      delete j.partial;
    }
    // A completion response could have been lost just before a restart.
    try{await s.remove(key)}catch(e){if(e.statusCode!==404)throw e}
    delete j.packageKey;
  }
  const active=j=>['queued','packing','finishing'].includes(j.status);
  const reset=j=>Object.assign(j,{status:'queued',read:0,uploaded:0,finished:0,error:null});
  for(const j of jobs){
    if(j.status==='cancelling')setImmediate(async()=>{
      try{
        const s=service.cosFactory();
        check(scope(s)===j.scope,'存储配置已改变');
        await cleanup(j,s);
      }catch{j.error='临时文件清理失败，请点击删除分享重试'}
      j.status='cancelled';
      try{save()}catch{console.warn('Drive cancellation persistence failed')}
    });
    if(active(j))reset(j);
  }
  function prune(){
    const now=Date.now();
    for(let i=jobs.length-1;i>=0;i--){
      const j=jobs[i];
      if(!active(j)&&j.status!=='cancelling'&&!deleting.has(j.id)&&!j.partial&&(j.until||j.created+86400000)<=now)jobs.splice(i,1);
    }
  }
  function describe(j){
    const {id,name,status,count,bytes,finished,created,until,error,url}=j;
    const progress=status==='ready'?100:status==='finishing'?99:
      Math.min(98,Math.floor(bytes?((j.read+j.uploaded)*49/bytes):finished*98/count));
    const kind=j.kind||((j.sources||j.partial||j.packageKey||j.url?.includes('/.liveflow-share/'))?'bundle':'file');
    return {id,name,status,count,bytes,progress,finished,created,until,error,url,kind};
  }
  async function processJob(job,signal){
    const s=service.cosFactory();
    check(scope(s)===job.scope,'存储配置已改变');
    if(job.partial||job.packageKey)await cleanup(job,s);
    signal.throwIfAborted();
    check(job.until>Date.now(),'任务已过期，请重新选择文件');
    const current=new Map((await s.list()).map(f=>[f.key,f]));
    for(const {key,size,modified} of job.sources){
      const f=current.get(key);
      check(f&&f.modified===modified&&f.size===size,'源文件已变更或删除，请重新选择');
    }
    signal.throwIfAborted();
    const result=await createBundle(s,job.sources.map(f=>f.key),job.until,signal,check,job,save);
    Object.assign(job,result,{status:'ready'});
    delete job.sources;
  }
  let working=false;
  async function pump(){
    if(working)return;
    working=true;
    try{
      for(;;){
        const job=jobs.find(j=>j.status==='queued');
        if(!job)break;
        const control=new AbortController();
        controllers.set(job.id,control);
        job.status='packing';
        try{
          await processJob(job,AbortSignal.any([control.signal,AbortSignal.timeout(24*3600000)]));
        }catch(e){
          if(!control.signal.aborted){
            job.status='failed';
            job.error=e.driveStatus?e.message:'打包失败，请检查 COS 连接后重试';
            console.warn('Drive bundle failed',job.id,e.code||e.name);
          }
        }finally{
          if(control.signal.aborted){
            job.status='cancelling';
            try{
              const s=service.cosFactory();
              check(scope(s)===job.scope,'存储配置已改变');
              await cleanup(job,s);
              job.error=null;
            }catch{job.error='临时文件清理失败，请点击删除分享重试'}
            delete job.url;
            job.status='cancelled';
          }
          controllers.delete(job.id);
        }
        save();
      }
    }finally{working=false}
  }
  const wake=()=>setImmediate(()=>pump().catch(e=>console.warn('Drive queue',e.code||e.name)));
  wake();
  router.get('/shares',wrap(async(req,res)=>{
    const current=scope(service.cosFactory());
    prune();
    res.json(jobs.filter(j=>j.scope===current).map(describe).reverse());
  }));
  function findJob(req,s){
    const job=jobs.find(j=>j.id===req.params.id&&j.scope===scope(s));
    check(job,'分享记录不存在',404);
    check(!deleting.has(job.id),'正在删除，请稍后再试',409);
    return job;
  }
  router.post('/shares/:id/cancel',wrap(async(req,res)=>{
    const s=service.cosFactory(),job=findJob(req,s);
    check(active(job),'任务已结束，请刷新后查看',409);
    const control=controllers.get(job.id);
    job.status='cancelling';save();
    if(control)control.abort();
    else{
      try{await cleanup(job,s)}catch{job.error='临时文件清理失败，请点击删除分享重试'}
      job.status='cancelled';save();
    }
    res.json(describe(job));
  }));
  router.delete('/shares/:id',wrap(async(req,res)=>{
    const s=service.cosFactory(),job=findJob(req,s);
    check(!active(job)&&job.status!=='cancelling','请先取消打包并等待清理完成',409);
    deleting.add(job.id);
    try{
      await cleanup(job,s);
      jobs.splice(jobs.indexOf(job),1);save();
      res.json({deleted:true});
    }finally{deleting.delete(job.id)}
  }));
  router.post('/shares/:id/retry',wrap(async(req,res)=>{
    const job=findJob(req,service.cosFactory());
    check(job&&job.scope===scope(service.cosFactory())&&['failed','cancelled'].includes(job.status)&&job.until>Date.now(),'无法重试，请重新选择文件');
    reset(job);save();wake();res.status(202).json(describe(job));
  }));
  router.post('/bundle',wrap(async(req,res)=>{
    const {keys,hours}=req.body||{};
    check(Array.isArray(keys)&&keys.length&&keys.length<=1000,'每次请选择 1 至 1000 个文件');
    check([1,24,168,720].includes(hours),'无效期限');
    const s=service.cosFactory();
    const items=[...new Set(keys.map(k=>s.driveKey(k)))];
    const files=new Map((await s.list()).map(f=>[f.key,f]));
    const created=Date.now();
    let until=created+hours*3600000,bytes=0;
    const sources=items.map(key=>{
      const f=files.get(key);
      check(f&&!f.name.startsWith(PREFIX)&&!f.name.endsWith('/.lf-folder'),'存在无效文件，请刷新后重试');
      bytes+=f.size;
      until=Math.min(until,Date.parse(f.modified)+30*86400000);
      return {key,size:f.size,modified:f.modified};
    });
    check(bytes<=64*1024**3,'单次分享最多 64 GB，请分批选择');
    check(until>created,'所选文件中有已到期的文件');
    prune();
    check(jobs.filter(active).length<20,'队列已满，请稍后再试',409);
    const {uploadName}=await import('../../shared/file-organization.mjs');
    const folder=String(req.body.name||'').split('/').pop().trim();
    const first=files.get(items[0]);
    const base=folder||first.name.split('/').pop()+(items.length>1?' 等':'');
    const name=uploadName(base,folder?created:Date.parse(first.modified)).replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g,'_');
    const job=reset({id:randomUUID(),kind:'bundle',scope:scope(s),name:name+'.zip',sources,count:items.length,bytes,created,until});
    jobs.push(job);
    try{save()}catch(e){jobs.pop();throw e}
    res.status(202).json(describe(job));wake();
  }));
  return (s,key,bytes,url,until)=>{
    prune();
    jobs.push({id:randomUUID(),kind:'file',scope:scope(s),name:key.slice(s.root.length+1),count:1,bytes,
      finished:1,created:Date.now(),until,status:'ready',url});
    save();
  };
}
module.exports={installBundle,packageExpiry,uploadParts};
