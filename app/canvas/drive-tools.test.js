const {test}=require('node:test');
const assert=require('node:assert/strict');
const {expired,startRetention}=require('./drive-tools');

test('30 days from COS last modification, never earlier',()=>{
  const now=Date.now(),cut=now-30*86400000;
  assert.equal(expired(new Date(cut+1).toISOString(),now),false);
  assert.equal(expired(new Date(cut).toISOString(),now),true);
  assert.equal(expired('missing',now),false);
});

test('retention skips replaced objects, other buckets, other roots and active workflows',async()=>{
  const now=Date.now(),old=new Date(now-31*86400000).toISOString(),deleted=[];
  const storage={
    root:'liveworkflow/canvas', bucket:'test',
    list:async()=>['old','changed','recent'].map(key=>({key,modified:key==='recent'?new Date(now).toISOString():old})),
    driveKey:key=>key,
    driveCall:async(method,{Key})=>({headers:{'last-modified':Key==='old'?old:new Date(now).toISOString()}}),
    remove:async key=>deleted.push(key)
  };
  const service={cosFactory:()=>storage,active:new Set(),cloudActive:new Set(),store:{list:()=>[]}};
  const sweep=startRetention(service,'test');
  storage.root='elsewhere';
  await sweep(now);
  storage.root='liveworkflow/canvas';storage.bucket='other';
  await sweep(now);
  storage.bucket='test';service.active.add('busy');
  await sweep(now);
  assert.deepEqual(deleted,[]);
  service.active.clear();
  await sweep(now);
  assert.deepEqual(deleted,['old']);
});

test('temporary ZIP copies expire independently of normal files',async()=>{
  const now=Date.now(),deleted=[];
  const files=[now-1000,now+1000].map(n=>({name:'.liveflow-share/'+n+'-01234567-0123-4567-8901-123456789abc.zip',key:String(n),modified:new Date(now).toISOString()}));
  const storage={root:'test',bucket:'test',list:async()=>files,driveKey:k=>k,driveCall:async()=>({headers:{}}),remove:async k=>deleted.push(k)};
  const sweep=startRetention({cosFactory:()=>storage,active:new Set(),cloudActive:new Set(),store:{list:()=>[]}},'test');
  await sweep(now);
  assert.deepEqual(deleted,[String(now-1000)]);
});

test('bundle restart recovers a running task and rejects a replaced source',async()=>{
  const {installBundle}=require('./drive-bundle');
  const until=Date.now()+600000;
  const state={shareJobs:[{id:'abc',status:'packing',scope:'test',until,
    sources:[{key:'file',size:10,modified:'old'}],partial:{Key:'root/.liveflow-share/'+until+'-01234567-0123-4567-8901-123456789abc.zip',UploadId:'session'}}]};
  const calls=[];
  const s={root:'root',driveKey:k=>k,remove:async()=>calls.push('remove'),driveCall:async op=>calls.push(op),list:async()=>[{key:'file',size:10,modified:'new'}]};
  const router={get(){},post(){},delete(){}};
  let saved=false;
  installBundle(router,{cosFactory:()=>s},fn=>fn,(ok,msg)=>{
    if(!ok)throw Object.assign(Error(msg),{driveStatus:400});
  },{state,save:()=>{saved=true},scope:()=> 'test'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(saved,true);
  assert.deepEqual(calls,['multipartAbort','remove']);
  assert.equal(state.shareJobs[0].status,'failed');
  assert.match(state.shareJobs[0].error,/变更/);
});

test('share removal limits COS deletion to the stored temporary ZIP',async()=>{
  const {installBundle}=require('./drive-bundle');
  const until=Date.now()+3600000;
  const key='root/.liveflow-share/'+until+'-01234567-0123-4567-8901-123456789abc.zip';
  const make=(id,kind,packageKey)=>({id,kind,scope:'test',status:'ready',until,packageKey});
  const state={shareJobs:[make('1','file','root/source.zip'),make('2','bundle','root/source.zip'),make('3','bundle',key)]};
  const removed=[];
  let handler;
  const router={get(){},post(){},delete(path,fn){handler=fn}};
  const s={root:'root',driveKey:k=>k,remove:async k=>removed.push(k)};
  installBundle(router,{cosFactory:()=>s},fn=>fn,(ok,msg)=>{if(!ok)throw Error(msg)},
    {state,save(){},scope:()=> 'test'});
  const remove=id=>handler({params:{id}},{json(){}});
  await remove('1');
  await assert.rejects(remove('2'),/校验失败/);
  assert.deepEqual(removed,[]);
  await remove('3');
  assert.deepEqual(removed,[key]);
  assert.deepEqual(state.shareJobs.map(j=>j.id),['2']);
});
