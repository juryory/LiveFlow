const test = require('node:test');
const assert = require('node:assert/strict');
const {analyze,assist} = require('./pick-assistant');
const titles = Array.from({length:10},(_,i)=>'标题'+i);
const body = {action:'titles',transcript:'本期观点'};
const api = rows=>({budget:()=>8000,ask:async()=>rows});

test('title generation uses the rank client and parses a fenced reply',async t=>{
  t.mock.method(require('./ai-nodes'),'executeLlm',async ({parameters,outputPath})=>{
    assert.equal(parameters.modelTask,'cutRank');
    assert.ok(parameters.text.includes(body.transcript));
    require('node:fs').writeFileSync(outputPath,'```json\n'+JSON.stringify(titles)+'\n```');
  });
  const result = await assist(body);
  assert.deepEqual(result.titles.map(t=>t.title),titles);
  assert.equal(new Set(result.titles.map(t=>t.style)).size,10);
});
test('reject short, duplicate and recycled batches',async()=>{
  await assert.rejects(analyze(body,api(titles.slice(1))));
  await assert.rejects(analyze(body,api(Array(10).fill('重复'))));
  await assert.rejects(analyze({...body,previous:titles},api(titles)));
});
test('match supplemental scores by id including zero and reject missing scores',async()=>{
  const request={action:'scores',items:[{title:'甲'},{title:'乙'}]};
  assert.deepEqual(await analyze(request,api([{id:1,score:78},{id:0,score:0}])),{scores:[0,78]});
  await assert.rejects(analyze(request,api([{id:0,score:70}])));
});
test('export uses the adopted title',async()=>{
  const {markerList}=await import('../../web/src/canvas/pick-utils.mjs');
  assert.match(markerList([{k:'a',title:'旧',start:0,end:2}],{a:{title:'新'}}),/1\. 新/);
});
