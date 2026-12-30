const test=require('node:test');
const assert=require('node:assert/strict');
const {directDriveAccess}=require('./drive-access');

function cloudEnvironment(t) {
  const previous={...process.env};
  t.after(()=>{for(const key of ['LIVEFLOW_EDITION','LIVEFLOW_DRIVE_LAN_ORIGIN','LIVEFLOW_TRUST_PROXY']){
    if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
  }});
  process.env.LIVEFLOW_EDITION='cloud';
  delete process.env.LIVEFLOW_TRUST_PROXY;
  delete process.env.LIVEFLOW_DRIVE_LAN_ORIGIN;
}

test('direct cloud drive access accepts private addresses and respects explicit origin restrictions',t=>{
  cloudEnvironment(t);
  const origin='http://10.0.0.100:3100';
  const make=(headers={},ip='10.0.0.11')=>({
    method:'POST',path:'/start',protocol:'http',socket:{remoteAddress:ip},
    headers:{host:'10.0.0.100:3100',origin,'X-LiveFlow-Drive':'1',...headers},
    get(name){return this.headers[name]}
  });
  assert.equal(directDriveAccess(make()),true);
  for(const host of ['192.168.1.10:3100','172.16.0.1','172.31.255.254','10.22.33.44','localhost:3000','[::1]:3000']){
    assert.equal(directDriveAccess(make({host,origin:'http://'+host},'::ffff:192.168.1.4')),true,host);
  }
  for(const host of ['172.32.1.1','172.15.1.1','10.0.0.999','192.168.1.1.example.org','example.org','203.0.113.8']){
    assert.equal(directDriveAccess(make({host,origin:'http://'+host})),false,host);
  }
  assert.equal(directDriveAccess(make({},'203.0.113.8')),false);
  assert.equal(directDriveAccess(make({'sec-fetch-site':'cross-site'})),false);
  assert.equal(directDriveAccess(make({'x-forwarded-proto':'https'})),false);
  assert.equal(directDriveAccess(make({'X-LiveFlow-Drive':undefined})),false);
  process.env.LIVEFLOW_TRUST_PROXY='1';
  assert.equal(directDriveAccess(make()),false);
  delete process.env.LIVEFLOW_TRUST_PROXY;
  process.env.LIVEFLOW_DRIVE_LAN_ORIGIN='off';
  assert.equal(directDriveAccess(make()),false);
  process.env.LIVEFLOW_DRIVE_LAN_ORIGIN=origin;
  assert.equal(directDriveAccess(make()),true);
  assert.equal(directDriveAccess(make({},'::ffff:10.0.0.11')),true);
  assert.equal(directDriveAccess(make({},'203.0.113.8')),false);
  assert.equal(directDriveAccess(make({origin:'https://example.org'})),false);
  assert.equal(directDriveAccess(make({host:'example.org'})),false);
  assert.equal(directDriveAccess(make({'x-forwarded-for':'10.0.0.11'})),false);
  assert.equal(directDriveAccess({...make(),lanAccess:true}),false);
  assert.equal(directDriveAccess({...make({'X-LiveFlow-Drive':undefined}),method:'GET',path:'/zip/01234567-0123-4567-8901-123456789abc'}),true);
  process.env.LIVEFLOW_EDITION='local';
  assert.equal(directDriveAccess(make()),false);
});

test('drive opens without a session while settings and forwarded requests still require login',async t=>{
  cloudEnvironment(t);
  const express=require('express'),app=express();
  const auth=require('../../utils/settingsAuth');
  t.mock.method(auth,'isSettingsPasswordEnabled',()=>true);
  t.mock.method(require('./drive-tools'),'startRetention',()=>{});
  const service={cosFactory:()=>({root:'test',bucket:'mock',list:async()=>[]})};
  const dir=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'lf-drive-access-'));
  t.after(()=>require('node:fs').rmdirSync(dir));
  require('./drive').mountDrive(app,service,{dataDir:dir});
  app.use('/api/canvas/cos',require('./cos-router').createCosRouter(service));
  app.use('/api/canvas/settings',require('./settings-router').createSettingsRouter({service}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const get=(path,headers={})=>fetch('http://127.0.0.1:'+server.address().port+path,
    {headers:{'X-LiveFlow-Drive':'1',...headers}});
  assert.equal((await get('/api/canvas/cos')).status,200);
  assert.equal((await (await get('/api/drive/options')).json()).passwordless,true);
  assert.equal((await get('/api/canvas/settings')).status,401);
  for(const path of ['/api/canvas/cos','/api/drive/options']){
    assert.equal((await get(path,{'x-forwarded-for':'192.168.1.10'})).status,401);
    assert.equal((await get(path,{origin:'https://elsewhere.invalid'})).status,401);
  }
});
