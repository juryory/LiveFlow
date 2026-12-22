const test=require('node:test');
const assert=require('node:assert/strict');
const {directDriveAccess}=require('./drive-access');

test('only a direct same-origin request to the configured internal drive can skip login',t=>{
  const origin='http://10.0.0.100:3100';
  const previous={...process.env};
  t.after(()=>{for(const key of ['LIVEFLOW_EDITION','LIVEFLOW_DRIVE_LAN_ORIGIN']){
    if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
  }});
  process.env.LIVEFLOW_EDITION='cloud';
  const make=(headers={},ip='10.0.0.11')=>({
    method:'POST',path:'/start',protocol:'http',socket:{remoteAddress:ip},
    headers:{host:'10.0.0.100:3100',origin,'X-LiveFlow-Drive':'1',...headers},
    get(name){return this.headers[name]}
  });
  delete process.env.LIVEFLOW_DRIVE_LAN_ORIGIN;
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
});
