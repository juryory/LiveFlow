const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const archiver = require('archiver');
const { once } = require('node:events');
const DAY = 86400000;
const expired = (date, now) => Date.parse(date) <= now - 30 * DAY;

function startRetention(service, bucket) {
  async function sweep(now=Date.now()) {
    if (service.cloudDeletion || service.cloudActive.size || service.active.size) return;
    const s=service.cosFactory();
    const retention=s.bucket===bucket && s.root==='liveworkflow/canvas';
    const {packageExpiry}=require('./drive-bundle');
    const due=(await s.list(undefined,true)).filter(f=>{
      const until=packageExpiry(f.name);
      return until ? until<=now : retention && expired(f.modified,now);
    });
    const deleted=[];
    for (const f of due) {
      if (service.cloudDeletion || service.cloudActive.size || service.active.size) break;
      service.cloudDeletion=true;
      try {
        const meta=await s.driveCall('headObject',{Key:s.driveKey(f.key)});
        const until=packageExpiry(f.name);
        if(until ? until>now : !expired(meta.headers['last-modified'],now)) continue;
        await s.remove(f.key);
        deleted.push(f.key);
        for (const project of service.store.list()) {
          if (service.active.has(project.id)||service.cloudActive.has(project.id)) continue;
          let changed=false;
          for (const asset of project.assets) {
            const info=asset.cos;
            if(info?.bucket!==s.bucket || info.region!==s.region || !info.completedKeys?.includes(f.key)) continue;
            info.completedKeys=info.completedKeys.filter(k=>k!==f.key);
            info.status='deleted';info.error=null;changed=true;
          }
          if(changed){
            for(const runtime of Object.values(project.runtime||{}))
              runtime.outputs=(runtime.outputs||[]).map(o=>project.assets.find(a=>a.id===o.id)||o);
            service.store.save(project);
          }
        }
      } catch(e) { console.warn('Drive retention item failed',e.code||e.name); }
      finally { service.cloudDeletion=false; }
    }
    console.log('Drive retention: due=%d deleted=%d',due.length,deleted.length);
    return deleted;
  }
  async function tick(){
    try {await sweep();} catch(e){console.warn('Drive retention failed',e.code||e.name);}
    setTimeout(tick,3600000).unref();
  }
  setTimeout(tick,15000).unref();
  return sweep;
}

function installZip(router,service,wrap,check) {
  const tickets=new Map();
  router.post('/zip',wrap(async(req,res)=>{
    const s=service.cosFactory();
    const keys=req.body.keys;
    check(Array.isArray(keys)&&keys.length&&keys.length<=1000,'每次可打包 1 至 1000 个文件');
    const items=[...new Set(keys.map(k=>s.driveKey(k)))];
    const id=randomUUID();
    tickets.set(id,{s,items});
    setTimeout(()=>tickets.delete(id),60000).unref();
    res.json({url:'/api/drive/zip/'+id});
  }));
  router.get('/zip/:id',wrap(async(req,res)=>{
    const job=tickets.get(req.params.id);
    check(job,'下载已过期，请重新打包',410);
    tickets.delete(req.params.id);
    const {s,items}=job;
    const archive=archiver('zip',{store:true,forceZip64:true});
    const abort=new AbortController();
    res.on('close',()=>{abort.abort();archive.abort()});
    archive.on('error',()=>res.destroy());
    res.attachment('LiveFlow-'+new Date().toISOString().slice(0,10)+'.zip');
    archive.pipe(res);
    for(const key of items){
      const r=await fetch(await s.link(key),{signal:abort.signal,redirect:'error'});
      check(r.ok,'读取文件失败',502);
      const stream=Readable.fromWeb(r.body);
      stream.on('error',e=>archive.destroy(e));
      const done=once(archive,'entry',{signal:abort.signal});
      archive.append(stream,{name:key.slice(s.root.length+1)});
      await done;
    }
    await archive.finalize();
  }));
}
module.exports={startRetention,installZip,expired};
