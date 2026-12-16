const test=require('node:test'),assert=require('node:assert/strict');
const {review}=require('./cut-boundaries');
const doc={sourceId:'source',lines:Array.from({length:10},(_,i)=>[i*10,i*10+10,'句'+i,i===4?'2':'1']),turns:true,
 candidates:[{first:2,last:7,unitFirst:1,unitLast:8,speaker:'1',start:20,end:80,title:'观点',score:90}],rejected:[{score:70}]};
function run(answer){
 return review(doc,{map:(items,fn)=>Promise.all(items.map(fn)),budget:()=>9000,ask:async()=>[answer]});
}
test('only the external boundaries change and the full source stays available',async()=>{
 const result=await run({first:1,last:8,note:'补齐前提'});
 assert.equal(result.rows[0].start,10);assert.equal(result.rows[0].end,90);
 assert.equal(result.lines[4][3],'2');assert.equal(result.rows[0].removed,undefined);
 assert.equal(result.rejected[0].score,70);
 assert.equal(doc.candidates[0].start,20);
});
test('boundary review cannot escape its opinion or replace the speaker',async()=>{
 for(const first of [0,4,7,100]){
  const r=await run({first,last:8});
  assert.equal(r.rows[0].start,20);assert.match(r.rows[0].note,/待人工确认/);
 }
});
