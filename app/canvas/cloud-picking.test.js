const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.LIVEFLOW_EDITION = 'cloud';
const {normalizeGraph} = require('./graph');
const {execute} = require('./smart-cut');

test('cloud catalog and graph agree on supported picking stages', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'liveflow-cloud-'));
  process.env.LIVEFLOW_HOME = home;
  const {server,url} = await require('../product-server').startProductServer({port:0});
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});
    fs.rmSync(home,{recursive:true,force:true});
  });
  const catalog = await (await fetch(new URL('/api/canvas/catalog',url))).json();
  const stages = catalog.scripts.filter(s=>s.key.startsWith('cut_')).map(s=>s.key);
  assert.deepEqual(stages,['cut_units','cut_scan','cut_rank','cut_bounds','cut_board']);
  assert.equal(catalog.templates.some(t=>t.key==='live_cut'),false);
  assert.equal(catalog.templates.find(t=>t.key==='live_universal').defaultLongImage,false);
  const provider=catalog.scripts.find(s=>s.key==='asr').parameters.find(p=>p.key==='provider');
  assert.deepEqual(provider.options.map(o=>o.value),['tencent','aliyun']);
  const {buildTemplateGraph}=require('./templates');
  const graph=normalizeGraph(buildTemplateGraph('live_universal'),[]);
  assert.ok(!graph.nodes.some(n=>n.data.scriptKey==='long_image'));
  assert.ok(stages.every(key=>graph.nodes.some(n=>n.data.scriptKey===key)));
  for(const key of ['cut_speech','cut_edit','cut_export']){
    assert.throws(()=>normalizeGraph({nodes:[{kind:'script',id:'x',position:{x:0,y:0},data:{scriptKey:key}}],edges:[]},[]),/服务器版/);
    await assert.rejects(execute({key}),/服务器版/);
  }
  const input=path.join(home,'bounds.json');
  const doc={kind:'continuous-picks',rows:[{start:1,end:6,title:'打点'}]};
  fs.writeFileSync(input,JSON.stringify(doc));
  const output=await execute({key:'cut_board',workDir:home,input:{path:input,producerNode:{scriptKey:'cut_bounds'}}});
  assert.deepEqual(JSON.parse(fs.readFileSync(output.path)),doc);
});
