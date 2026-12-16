const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const {CanvasService}=require('./service');
const {executeScript}=require('./adapters');
const {renderSrt}=require('./universal-documents');
const {chunks,rank}=require('./cut-stages');

test('context subdivision retains overlap and covers the last cue',()=>{
  const lines=Array.from({length:900},(_,i)=>[i*2,i*2+2,'中文内容'.repeat(4)]);
  const parts=chunks(lines,0,899,2000);
  assert.equal(parts[0].first,0);
  assert.equal(parts.at(-1).last,899);
  for(const [i,item] of parts.entries()){
    assert.ok(Buffer.byteLength(item.text)<=2000);
    if(i)assert.ok(item.first<=parts[i-1].last&&item.last>parts[i-1].last);
  }
});
test('review reduces large pools without sending transcripts',async()=>{
  const candidates=Array.from({length:40},(_,i)=>({id:i+1,start:i*60,end:i*60+40}));
  let calls=0;
  const result=await rank({lines:['PRIVATE'],candidates},{count:3},{
    budget:()=>220,map:(items,fn)=>Promise.all(items.map(fn)),
    ask:async (_,text)=>{
      calls++;assert.ok(Buffer.byteLength(text)<=220&&!text.includes('PRIVATE'));
      return text.trim().split('\n').map(JSON.parse).map(({id})=>({id,score:id}));
    }
  });
  assert.ok(calls>1);assert.equal(result.candidates[0].id,40);
});
test('one transcript feeds overlapped scan, review, fine cuts and approved export with the original video',async t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'lf-stages-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const calls=[];let overflow=true;
  t.mock.method(require('./ai-nodes'),'executeLlm',async ({parameters:p,outputPath})=>{
    calls.push(p.modelTask);
    let answer;
    if(p.modelTask==='cutScan'){
      assert.match(p.prompt,/传播价值/);
      if(overflow&&p.text.includes('句子0\n')){overflow=false;throw Error('maximum context length');}
      answer=[{first:580,last:602,title:'边界选题',kind:'教学',expiry:'常青'}];
      if(p.text.includes('句子699'))answer.push({first:651,last:675,title:'结尾选题',kind:'情绪',expiry:'常青'});
    }else if(p.modelTask==='cutRank'){
      assert.equal(p.text.trim().split('\n').length,2);
      assert.doesNotMatch(p.text,/句子/);
      answer=[{id:2,score:98},{id:1,score:80}];
    }else{
      assert.equal(p.modelTask,'cutEdit');
      assert.doesNotMatch(p.text,/句子580/);
      answer=[{first:651,last:675,title:'完整标题',omit:[653],breaks:[[651,2],[652,5]]}];
    }
    fs.writeFileSync(outputPath,JSON.stringify(answer));
  });
  let asr=0,exported=false;
  const svc=new CanvasService({dataDir:path.join(d,'data'),uploadDir:path.join(d,'uploads'),execute:async args=>{
    if(!['transcode','asr','cut_export'].includes(args.key))return executeScript(args);
    const file=path.join(args.workDir,'mock.srt');
    fs.writeFileSync(file,'fixture');
    if(args.key==='transcode')return {path:file,type:'audio',format:'mp3'};
    if(args.key==='asr'){
      asr++;
      fs.writeFileSync(file,renderSrt(Array.from({length:700},(_,i)=>({start:i*2000,end:i*2000+2000,text:'句子'+i}))));
      return {path:file,type:'document',format:'srt'};
    }
    assert.equal(args.inputs.cutSource.id,asset.id);exported=true;
    return {path:file,type:'document',format:'zip'};
  }});
  t.mock.method(require('./universal-asr'),'preflightAsr',()=>({}));
  const project=svc.store.create('融合'),file=path.join(svc.projectDir(project.id),'assets','v.mp4');
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'video');
  const asset=svc.addFile(project.id,{path:file,originalname:'直播20261214.mp4',size:5});
  const q=svc.get(project.id),g=q.graph;
  g.nodes.push({id:'src',kind:'media',data:{assetId:asset.id},position:{x:0,y:0}});
  let last='src';
  for(const key of ['transcode','asr','split_srt','cut_scan','cut_rank','cut_edit','cut_review','cut_plan','cut_export']){
    const parameters=key==='cut_rank'?{count:1}:key==='split_srt'?{segmentMinutes:20,overlapMinutes:1}:{};
    g.nodes.push({id:key,kind:'script',position:{x:0,y:0},data:{scriptKey:key,parameters}});
    g.edges.push({id:'to-'+key,source:last,target:key,sourceHandle:'output',targetHandle:'input'});last=key;
  }
  g.nodes.push({id:'prompt',kind:'script',position:{x:0,y:0},data:{scriptKey:'text_input',parameters:{text:'传播价值'}}});
  g.edges.unshift({id:'prompt-edge',source:'prompt',target:'cut_scan',sourceHandle:'output',targetHandle:'prompt'});
  svc.update(q.id,{name:q.name,revision:q.revision,graph:g});
  svc.run(q.id);await svc.active.get(q.id).promise;
  const r=svc.get(q.id);
  assert.equal(r.run.status,'review',JSON.stringify(r.run).slice(-1100));
  assert.equal(r.runtime.cut_scan.outputs[1].format,'md');
  const assetId=r.runtime.cut_review.outputs[0].id;
  const doc=JSON.parse(svc.text(q.id,assetId));
  assert.equal(doc.lines.length,700);assert.equal(doc.sourceId,asset.id);
  assert.equal(doc.rows[0].title,'完整标题');
  assert.equal(doc.date,'2026-12-14');
  assert.ok(calls.filter(x=>x==='cutScan').length>2);
  assert.deepEqual(calls.slice(-2),['cutRank','cutEdit']);
  svc.finishCut(q.id,'cut_review',{assetId,revision:r.revision,rows:doc.rows,date:doc.date});
  await svc.active.get(q.id).promise;
  assert.equal(svc.get(q.id).run.status,'completed');
  assert.ok(exported);assert.equal(asr,1);
});

test('cut edit raises output allowance only on truncation, bounded by remaining context',async t=>{
  const {client}=require('./cut-stages');
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'lf-edit-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const limits=[];
  t.mock.method(require('./ai-nodes'),'executeLlm',async ({parameters,outputPath,detectTruncation})=>{
    assert.equal(detectTruncation,true);
    limits.push(parameters.maxTokens);
    if(parameters.maxTokens===16384)throw Object.assign(Error('truncated'),{code:'LLM_OUTPUT_LIMIT'});
    fs.writeFileSync(outputPath,'[]');
  });
  const api=client('cut_edit',{window:32768,outputLimit:24576},d,null,()=>{});
  await api.ask('a','b');
  await api.ask('a','b'.repeat(10000));
  assert.deepEqual(limits,[16384,24576,16384,32768-512-1-10000]);
  const fixed=client('cut_edit',{outputLimit:8192},d,null,()=>{});
  await fixed.ask('a','b');
  assert.equal(limits.at(-1),8192);
  assert.deepEqual(await api.map([1,2],async i=>{
    if(i===1)throw Object.assign(Error('truncated'),{code:'LLM_OUTPUT_LIMIT'});
    return {id:2};
  }),[null,{id:2}]);
});
