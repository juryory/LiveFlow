const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {createLan,sameNetwork} = require('./lan');

test('LAN matches the selected subnet, including non /24 networks',()=>{
  assert.ok(sameNetwork('10.0.1.42','10.0.0.11','255.255.254.0'));
  assert.ok(!sameNetwork('10.0.2.42','10.0.0.11','255.255.254.0'));
});

test('LAN login, restricted routes, logout and rotating code',async t=>{
  const api=express.Router();
  api.use((req,res)=>res.json({remote:req.lanAccess}));
  const address='127.0.0.1';
  const lan=createLan(api,()=>[{address,netmask:'255.0.0.0'}]);
  t.after(()=>lan.stop());
  assert.equal(lan.status().enabled,false);
  await assert.rejects(lan.start('0.0.0.0',3010));
  const server=require('node:net').createServer();
  await new Promise(r=>server.listen(0,address,r));
  const {port}=server.address();
  await new Promise(r=>server.close(r));
  await lan.start(address,port);
  const {url,code}=lan.status(), origin=new URL(url).origin;
  const call=(path,opts={})=>fetch(origin+path,{redirect:'manual',...opts});
  const login=value=>call('/login',{method:'POST',headers:{origin},body:new URLSearchParams({code:value})});
  assert.equal((await call('/api/canvas/projects')).status,401);
  assert.equal((await login('bad')).status,401);
  const session=await login(code);
  assert.equal(session.status,303);
  const cookie=session.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await (await call('/api/canvas/projects',{headers:{cookie}})).json(),{remote:true});
  for(const path of ['/settings/lan','/settings','/cos'])assert.equal((await call('/api/canvas'+path,{headers:{cookie}})).status,403);
  assert.equal((await call('/api/canvas/projects',{method:'POST',headers:{cookie,origin:'http://other'}})).status,403);
  assert.equal((await call('/logout',{method:'POST',headers:{cookie,origin}})).status,303);
  assert.equal((await call('/api/canvas/projects',{headers:{cookie}})).status,401);
  lan.stop();
  await lan.start(address,port);
  assert.notEqual(lan.status().code,code);
});
