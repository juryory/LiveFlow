const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {renderSrt}=require('./universal-documents');
const {extract}=require('./cut-units');
const {scan}=require('./cut-stages');
const source={id:'video',name:'test.mp4'};
const api={budget:()=>20000,map:(parts,fn)=>Promise.all(parts.map(fn))};
test('library keeps word timing and all grades, scan never sends D/E or crosses units',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'opinion-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'test.srt');
 const segments=Array.from({length:60},(_,i)=>({start:i*4,end:i*4+4,text:'观点'+i,speaker:'0',words:[{start:i*4,end:i*4+4,text:'观点'+i}]}));
 fs.writeFileSync(file,renderSrt(segments.map(s=>({...s,start:s.start*1000,end:s.end*1000}))));
 const {doc}=await extract({path:file},source,{segments,provider:'tencent'},{...api,ask:async()=>[...'SABCDE'].map((grade,i)=>({first:i*10,last:i*10+9,grade}))},'yes',()=>{});
 assert.equal(doc.units.length,6);
 assert.equal(doc.wordGroups[0][0][2],'观点0');
 let count=0;
 const result=await scan({},source,null,{...api,ask:async(_,text)=>{
   assert.doesNotMatch(text,/观点[45]\d/);
   const first=Number(text.split(' ')[0]);count++;
   return [{first,last:first+9,grade:'S'},{first,last:first+10}];
 }},null,'yes',doc);
 assert.equal(count,4);
 assert.deepEqual(result.doc.candidates.map(x=>x.grade),[...'SABC']);
 assert.equal(result.doc.candidates[3].unitLast,39);
 assert.equal(result.doc.wordGroups[0][0][2],'观点0');
});
test('truncated extraction retries with more output space',async t=>{
 const ai=require('./ai-nodes'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'opinion-limit-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const limits=[];
 t.mock.method(ai,'executeLlm',async({parameters,outputPath,detectTruncation})=>{
   assert.ok(detectTruncation);limits.push(parameters.maxTokens);
   if(limits.length===1)throw Object.assign(Error('已截断'),{code:'LLM_OUTPUT_LIMIT'});
   fs.writeFileSync(outputPath,'[]');
 });
 await require('./cut-stages').client('cut_units',{window:32768,outputLimit:24576},dir,'unit-test',()=>{}).ask('prompt','text');
 assert.deepEqual(limits,[16384,24576]);
});
