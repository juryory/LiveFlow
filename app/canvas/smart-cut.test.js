const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {schema,compile,approve,propose}=require('./smart-cut');
const {CanvasService}=require('./service');
const {executeScript}=require('./adapters');
const speech={sourceName:'直播20261214.mp4',duration:130,lines:Array.from({length:65},(_,i)=>[i*2,i*2+2,'句子'+i]),cuts:[[10,11],[10.5,11.5]]};
test('cut timing merges overlapping omissions, preserves edited timing and validates after cutting',async()=>{
 const doc=await propose(speech,{mode:'local',count:1},'');
 const r={...doc.rows[0],start:0,end:66,omit:[5,6,7],edits:{1:'校正'}};
 const c=compile(doc,r);
 assert.deepEqual(c.drop,[[10,16]]);
 assert.equal(c.duration,60);
 assert.equal(c.lines[1][2],'校正');
 assert.equal(doc.date,'2026-12-14');
 assert.throws(()=>approve(doc,[{...r,end:31}],doc.date),/30–180/);
 assert.throws(()=>approve(doc,[{...r,guest:'猜测的人名'}],doc.date),/嘉宾/);
 assert.throws(()=>approve(doc,[r],'2026-02-30'),/日期/);
 assert.equal((await propose(speech,{mode:'local',length:'long'},'')).rows[0].end>60,true);
});
test('smart cut selects complete ranges with a configured model, applying corrections without changing source text',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lf-cut-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const ai=require('./ai-nodes');
 t.mock.method(ai,'executeLlm',async ({outputPath})=>fs.writeFileSync(outputPath,JSON.stringify([
   {first:0,last:2},{first:0,last:23,corrections:[[1,'校正']],breaks:[[0,'句子'],[1,'校正'],[2,3]],guest:'无对应嘉宾'},
   {first:1,last:22},{first:34,last:64}
 ])));
 const doc=await propose(speech,{count:5,length:'short'},dir);
 assert.equal(doc.rows.length,1);
 assert.equal(doc.rows[0].edits[1],'校正');
 assert.equal(doc.rows[0].guest,'');
 assert.equal(doc.lines[1][2],'句子1');
 const approved=approve(doc,doc.rows,doc.date);
 assert.deepEqual(approved.clips[0].lines.slice(0,3).map(line=>line[2]),['句子','0校正','句子2']);
 assert.equal(approved.clips[0].lines.map(line=>line[2]).join(''),speech.lines.slice(0,24).map((line,i)=>i===1?'校正':line[2]).join(''));
});
test('live_cut pauses for approval, rejects stale edits and rerenders without new ASR',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'lf-cut-'));
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 let runs=0;
 const svc=new CanvasService({dataDir:path.join(d,'data'),uploadDir:path.join(d,'uploads'),execute:async args=>{
   if(!['cut_speech','cut_export'].includes(args.key))return executeScript(args);
   if(args.key==='cut_speech')runs++;else assert.equal(args.inputs.cutSource.type,'video');
   const p=path.join(args.workDir,'out.json');
   fs.writeFileSync(p,JSON.stringify(speech));
   return {path:p,type:'document',format:'json'};
 }});
 const src=svc.store.create('source'),file=path.join(svc.projectDir(src.id),'assets','v.mp4');
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'video');
 const a=svc.addFile(src.id,{path:file,originalname:'v.mp4',size:5});
 const q=svc.createProject({templateKey:'live_cut',sourceProjectId:src.id,sourceAssetId:a.id});
 q.graph.nodes.find(n=>n.id==='cut_pick').data.parameters={mode:'local'};
 svc.update(q.id,{name:q.name,revision:q.revision,graph:q.graph});
 svc.run(q.id);await svc.active.get(q.id).promise;
 const r=svc.get(q.id);
 assert.equal(r.run.status,'review');
 const assetId=r.runtime.cut_review.outputs[0].id;
 const doc=JSON.parse(svc.text(q.id,assetId));
 const data={assetId,rows:doc.rows,date:doc.date,revision:r.revision};
 assert.throws(()=>svc.finishCut(q.id,'cut_review',{...data,revision:0}),/刷新/);
 svc.finishCut(q.id,'cut_review',data);await svc.active.get(q.id).promise;
 const next=svc.get(q.id);
 assert.equal(next.run.status,'completed',next.run.error);
 svc.finishCut(q.id,'cut_review',{...data,assetId:next.runtime.cut_review.outputs[0].id,revision:next.revision});
 await svc.active.get(q.id).promise;
 assert.equal(svc.get(q.id).run.status,'completed');
 assert.equal(runs,1);
});

test('PR export defaults to the portable project, with video rendering opt-in',()=>{
 const field=schema('cut_export').find(x=>x.key==='delivery');
 assert.equal(field.default,'project');
 assert.deepEqual(field.options.map(x=>x.value),['project','local','list','full']);
});

test('recovered review switches between original words and edited phrases without moving approved cuts',()=>{
 const doc={lines:[[0,2,'大家好，'],[2,3,'嗯'],[3,5,'继续。']],duration:5,cuts:[],
   wordGroups:{0:[[0,1.6,'大家'],[1.6,2,'好，']],1:[[2.2,2.8,'嗯']],2:[[3,5,'继续。']]}};
 const row={start:0,end:5,omit:[1],edits:{0:'朋友们好，'}};
 const phrase=compile(doc,row),words=compile(doc,{...row,captionMode:'words'});
 assert.deepEqual(words.drop,phrase.drop);
 assert.equal(phrase.lines[0][2],'朋友们好，');
 assert.deepEqual(words.lines,[[0,1.6,'大家'],[1.6,2,'好，'],[3,5,'继续。']]);
 const trimmed=compile(doc,{...row,captionMode:'words',omit:[1,'0.1']});
 assert.deepEqual(trimmed.drop,[[1.6,3]]);
 assert.deepEqual(compile(doc,{...row,omit:[1,'0.1']}),phrase);
});

test('single speaker removes the entire interruption after word expansion and validates at approval',async()=>{
 const {attachSpeakers,attachWords,expandWords,refine}=require('./cut-stages');
 const transcript={provider:'tencent',segments:[[0,20,0,'开头'],[20,23,1,'插话'],[23,45,0,'结尾']].map(([start,end,speaker,text])=>({start,end,speaker,text,words:[{start:start+.1,end:end-.1,text}]}))};
 const lines=transcript.segments.map(s=>[s.start,s.end,s.text]);
 assert.throws(()=>attachSpeakers(lines,{}),/说话人/);
 const doc={lines,turns:attachSpeakers(lines,transcript),duration:45,sourceName:'a.mp4',candidates:[{first:0,last:2,start:0,end:45,speaker:'0',title:'主题'}]};
 attachWords(doc,transcript);expandWords(doc);
 const api={budget:()=>30000,map:(items,fn)=>Promise.all(items.map(fn)),ask:async(prompt,text)=>{
   assert.match(prompt,/只保留说话人0/);assert.match(text,/\[1\] 1 插话/);
   return [{first:0,last:2,breaks:[],omit:[]}];
 }};
 const result=await propose(doc,{length:'mixed'},'',null,api);
 const row=result.rows[0];
 assert.equal(row.speaker,'0');
 const [clip]=approve(result,[row],'2026-12-15').clips;
 assert.deepEqual(clip.drop,[[20,23]]);
 assert.deepEqual(clip.lines.map(x=>x[2]),['开头','结尾']);
 assert.throws(()=>approve(result,[{...row,speaker:null}],'2026-12-15'),/主讲人/);
 assert.deepEqual(compile(doc,{...row,speaker:'1'}).lines.map(x=>x[2]),['插话']);
 doc.turns[1][0]=19;
 assert.throws(()=>compile(doc,row),/同时发言/);
});

test('conflicting speakers on one deduplicated cue are excluded, identical speakers retained',()=>{
 const {attachSpeakers,attachWords,expandWords}=require('./cut-stages');
 const lines=[[0,10,'观点'],[10,10.075,'对。'],[10.2,45,'结论']];
 const segments=lines.map(([start,end,text])=>({start,end,text,speaker:0,words:[{start,end,text}]}));
 const transcript={provider:'tencent',segments:[...segments,{...segments[0]},{...segments[1],speaker:3}]};
 const turns=attachSpeakers(lines,transcript);
 assert.deepEqual(turns.map(t=>t[2]),['0',null,'0']);
 const doc={lines,turns,duration:45,candidates:[{first:0,last:2,start:0,end:45}]};
 attachWords(doc,transcript);
 assert.equal(doc.wordGroups[1],undefined);
 expandWords(doc);
 const row={speaker:'0',start:0,end:45,captionMode:'words',omit:[],edits:{1:'不要保留'}};
 const clip=compile(doc,row);
 assert.deepEqual(clip.drop,[[10,10.08]]);
 assert.deepEqual(clip.lines.map(x=>x[2]),['观点','结论']);
 assert.throws(()=>compile(doc,{...row,speaker:null}),/主讲人/);
 assert.throws(()=>attachSpeakers([[0,10,'不匹配']],transcript),/不匹配/);
 assert.throws(()=>attachSpeakers([[0,10,'观点']],{segments:[{...segments[0],speaker:undefined}]}),/说话人编号/);
});
