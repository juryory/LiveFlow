const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const {propose,compile,execute}=require('./smart-cut');
const st=require('./cut-stages');
const editorial=require('./cut-editorial');
const map=(items,fn)=>Promise.all(items.map(fn));
function fixture(){
  const lines=[[0,10,'我觉得，我觉得','0'],[12,14,'你的意思是？','1'],[15,40,'必须保留条件。','0']];
  return {sourceName:'20261216.mp4',duration:40,lines,turns:lines.map(([a,b,,id])=>[a,b,id]),wordGroups:{0:[[0,5,'我觉得，'],[5,10,'我觉得']]},cuts:[[10.16,11.84]],candidates:[{id:7,first:0,last:2,speaker:'0',grade:'B',start:0,end:40,title:'测试',score:94}]};
}
test('rough mode preserves pauses and repetitions, reviews only retained lines and supports identity fixes',async()=>{
  const doc=fixture();
  let calls=0;
  const api={map,budget:()=>30000,ask:async(prompt,text)=>{
    if(++calls===1)return [{first:0,last:2,omit:[1],grade:'B'}];
    assert.ok(text.includes('保留\n0 我觉得，我觉得\n2 必须保留条件。'));
    return [{ok:true,reason:'独立可用'}];
  }};
  const result=await propose(doc,{editMode:'rough'},'',null,api);
  const row=result.rows[0];
  assert.equal(calls,2);assert.equal(row.skip,true);
  assert.deepEqual(row.omit,[]);
  const clip=compile(result,row);
  assert.deepEqual(clip.drop,[[12,14]]);
  assert.equal(clip.duration,38);
  assert.equal(clip.lines.length,3);
  assert.equal(compile(result,{...row,identities:{1:'0'}}).duration,40);
  assert.equal(doc.turns[1][2],'1');
});
test('semantic review rejects incomplete answers, D/E stay out of ranking and scores are recomputed',async()=>{
  const doc=fixture();
  doc.candidates.push({...doc.candidates[0],id:8,grade:'D',rejected:'未说完'});
  const scores={value:25,opening:15,emotion:15,utility:15,novelty:10,closing:10,independent:10};
  const ranked=await st.rank(doc,{}, {map,budget:()=>30000,ask:async(_,text)=>{
    assert.equal(JSON.parse(text).id,7);return [{id:7,score:0,scores}];
  }});
  assert.equal(ranked.candidates[0].score,100);
  assert.equal(ranked.rejected[0].id,8);
  const out=await editorial.rough(ranked,{map,budget:()=>30000,ask:async p=>p.includes('审核剪后')?[{ok:false,reason:'依赖提问'}]:[{first:0,last:2}]},30,180);
  assert.deepEqual(out,[null]);
});
test('resume uses project-local successful replies and invalidates on prompt/model changes',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'lf-cache-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  let modelId='test',calls=0;
  t.mock.method(require('../../config/ai'),'getTaskModel',()=>({modelId}));
  t.mock.method(require('./ai-nodes'),'executeLlm',async ({outputPath})=>{
    calls++;fs.writeFileSync(outputPath,'[{"first":0,"last":2}]');
  });
  async function run(id,prompt){
    const d=path.join(tmp,'runs',id,'edit');fs.mkdirSync(d,{recursive:true});
    await st.client('cut_edit',{},d,null,()=>{}).ask(prompt,'句子');
  }
  await run('a','提示');await run('b','提示');assert.equal(calls,1);
  await run('c','新提示');modelId='other';await run('d','新提示');assert.equal(calls,3);
});
test('list export needs no FFmpeg or media copy and escapes spreadsheet formulas',async t=>{
  const workDir=fs.mkdtempSync(path.join(os.tmpdir(),'lf-list-'));
  t.after(()=>fs.rmSync(workDir,{recursive:true,force:true}));
  const input={path:path.join(workDir,'plan.json'),producerNode:{scriptKey:'cut_plan'}};
  fs.writeFileSync(input.path,JSON.stringify({plan:[[1,'','常青','教学','测试','',0,40,[]]],timings:[[[0,40,'=1+1']]]}));
  const result=await execute({key:'cut_export',input,parameters:{delivery:'list'},source:{type:'video',path:input.path},workDir});
  assert.equal(result.outputs[0].outputPort,'list');
  assert.ok(fs.readFileSync(result.outputs[0].path,'utf8').includes("'=1+1"));
});

test('speaker-aware outline and all six grade labels survive the split and review path',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lf-grades-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {renderSrt}=require('./universal-documents');
  const segments=Array.from({length:60},(_,i)=>({start:i*5,end:i*5+5,text:'句'+i,speaker:'0'}));
  fs.writeFileSync(path.join(dir,'01.srt'),renderSrt(segments.map(s=>({...s,start:s.start*1000,end:s.end*1000}))));
  const rows=[...'SABCDE'].map((grade,i)=>({grade,topic:'主题'+i,first:i*10,last:i*10+9,title:'选题'+i}));
  let calls=0;
  const api={map,budget:()=>30000,ask:async(prompt,text)=>{
    calls++;
    if(calls===1)assert.match(prompt,/话题转折/);
    else assert.match(prompt,/全场话题索引/);
    return rows;
  }};
  const {doc}=await st.scan({path:dir,collection:true,format:'srt'},{name:'test.mp4',id:'a'},null,api,{segments},'yes');
  assert.equal(calls,2);
  assert.equal(doc.units.length,6);
  assert.deepEqual(doc.candidates.filter(c=>!c.rejected).map(c=>c.grade),[...'SABC']);
  assert.deepEqual(doc.candidates.filter(c=>c.rejected).map(c=>c.grade),['D','E']);
});
