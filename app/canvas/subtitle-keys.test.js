const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = () => [{start:0,end:1000,text:'A'},{start:1500,end:2500,text:'B'}];

test('3/4 trim the next or previous cue across a gap and T joins neighbors without changing text',async () => {
  const {timingEdit} = await import('../../web/src/canvas/subtitle-keys.mjs');
  const rows = fixture();
  assert.equal(timingEdit(rows,'3',1200,0,6000).rows[1].start,1200);
  assert.equal(timingEdit(rows,'4',1200,1,6000).rows[0].end,1200);
  assert.deepEqual(timingEdit(rows,'t',1300,0,6000).rows,[{start:0,end:1300,text:'A'},{start:1300,end:2500,text:'B'}]);
  assert.deepEqual(rows,fixture());
  assert.throws(()=>timingEdit(rows,'[',500,1,6000));
  assert.throws(()=>timingEdit(rows,']',1800,0,6000));
});

test('insertions and taps respect audio length and cannot overwrite existing cues',async () => {
  const {timingEdit} = await import('../../web/src/canvas/subtitle-keys.mjs');
  const rows = fixture();
  assert.throws(()=>timingEdit(rows,'insert',750,0,6000));
  assert.deepEqual(timingEdit(rows,'insert',1100,0,6000).rows[1],{start:1100,end:1500,text:''});
  assert.equal(timingEdit(rows,'insert',3000,0,6000).rows[2].end,5000);
  assert.equal(timingEdit(rows,'insert',3000,0,6000,3678).rows[2].end,3678);
  assert.equal(timingEdit(rows,'t',5100,1,6000).rows[2].end,6000);
});

test('bracket navigation skips equal boundaries, handles gaps and uses playback intervals',async () => {
  const {jumpPoint} = await import('../../web/src/canvas/subtitle-keys.mjs');
  const rows = fixture();
  assert.equal(jumpPoint(rows,1000,1,false,false,6000),1500);
  assert.equal(jumpPoint(rows,1500,-1,false,false,6000),1000);
  assert.equal(jumpPoint(rows,1500,1,true,false,6000),3500);
  assert.equal(jumpPoint(rows,6000,-1,true,true,6000),1000);
});

test('C positions text independently from playhead time and respects graphemes',async () => {
  const {toolEdit}=await import('../../web/src/canvas/subtitle-tools.mjs');
  const rows=[{start:100,end:1100,text:'甲👩‍💻乙丙'}];
  const first=toolEdit(rows,0,'c',.25,430), second=toolEdit(rows,0,'c',.5,430);
  assert.equal(first.left,'甲');
  assert.equal(second.left,'甲👩‍💻');
  assert.equal(second.right,'乙丙');
  assert.equal(first.rows[0].end,430);
  assert.equal(second.rows[1].start,430);
  assert.equal(toolEdit(rows,0,'c',.5,0).time,600);
  assert.equal(rows.length,1);
});

test('1/2 adjust the join, 5/6 require a linked neighbor and preserve timing',async () => {
  const {toolEdit,linked,toggleLink}=await import('../../web/src/canvas/subtitle-tools.mjs');
  const rows=fixture();
  rows[0].text='甲乙';rows[1].text='丙丁';
  const bound=toggleLink(rows,0,'pair');
  assert.equal(linked(bound,0),true);
  assert.equal(linked(toggleLink(bound,0,'new'),0),false);
  for (const [key,i,expected] of [['1',1,['甲乙丙','丁']],['2',0,['乙','甲丙丁']]]) {
    const adjusted=toolEdit(rows,i,key,.5,1200).rows;
    assert.deepEqual(adjusted.map(row=>row.text),key==='1'?expected:['甲','乙丙丁']);
    const split=toolEdit(rows,i,'c',.5,1200);
    assert.equal(adjusted[0].end,split.time);
    assert.equal(adjusted[1].start,split.time);
    const vertical=key==='1'?'5':'6';
    assert.throws(()=>toolEdit(rows,i,vertical,.5,1200),/绑定/);
    const result=toolEdit(bound,i,vertical,.5,1200).rows;
    assert.deepEqual(result.map(row=>row.text),expected);
    assert.equal(result[0].end,1000);
    assert.equal(result[1].start,1500);
  }
  assert.equal(toolEdit(rows,1,'1',.5,3000).time,2000);
  assert.throws(()=>toolEdit(rows,0,'1',.5,3000),/上一句/);
  assert.throws(()=>toolEdit(rows,1,'2',.5,3000),/下一句/);
  assert.deepEqual(rows.map(row=>row.text),['甲乙','丙丁']);
});

test('box selection works in either direction and preserves outer times',async()=>{
  const {selectRange,mergeRange,toolEdit}=await import('../../web/src/canvas/subtitle-tools.mjs');
  const rows=[{start:0,end:10,text:'前'},{start:10,end:40,text:'很多人也是这个观点'},{start:42,end:50,text:'后'}];
  assert.deepEqual(selectRange(rows,46,12),[1,2]);
  assert.deepEqual(selectRange(rows,12,46),[1,2]);
  assert.equal(selectRange(rows,40,41),null);
  assert.deepEqual(mergeRange(rows,1,2).map(r=>[r.start,r.end,r.text]),[[0,10,'前'],[10,50,'很多人也是这个观点后']]);
  for (const key of ['1','2']) {
    const result=toolEdit(rows,1,key,3/9,21);
    assert.equal(result.time,21);
    assert.deepEqual(result.rows.map(r=>r.text),key==='1'?['前很多人','也是这个观点','后']:['前','很多人','也是这个观点后']);
  }
});
