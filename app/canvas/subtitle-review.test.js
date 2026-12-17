const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {CanvasService} = require('./service');
const {parseSrt} = require('./universal-documents');

const initial = '1\n00:00:00,000 --> 00:00:01,500\n原始字幕\n';
const content = initial.replace('原始字幕','精修字幕');
const script = (id, scriptKey, data={}) => ({id,kind:'script',position:{x:0,y:0},data:{scriptKey,...data}});
const edge = (source,target,sourceHandle='output',targetHandle='input') => ({id:source+'-'+target,source,target,sourceHandle,targetHandle});
async function setup(t,reviewSubtitles) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'lf-subtitle-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  t.mock.method(require('./universal-asr'),'preflightAsr',() => {});
  const calls = [];
  const options = {dataDir:path.join(root,'data'),uploadDir:path.join(root,'upload'),execute: async ({key,workDir,input}) => {
    const id = path.basename(workDir);
    calls.push(id);
    function output(format,text,outputPort='output') {
      const file = path.join(workDir,'output.'+format);
      fs.writeFileSync(file,text);
      return {format,type:'document',outputPort,path:file,collection:false};
    }
    if (key==='asr') return {outputs:[output('srt',initial),output('txt','raw','text')]};
    if (key==='text_input') return output('txt','prompt');
    return output('md',fs.readFileSync(input.path));
  }};
  const service = new CanvasService(options);
  const {id} = service.store.create('review');
  const file = path.join(service.projectDir(id),'assets','test.mp3');
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'audio');
  const audio = service.addFile(id,{path:file,originalname:'test.mp3',size:5});
  const graph = {
    nodes:[{id:'media',kind:'media',position:{x:0,y:0},data:{assetId:audio.id}},
      script('recognize','asr',{reviewSubtitles}),script('consumer','llm'),script('other','llm'),
      script('prompt','text_input',{parameters:{text:'prompt'}})],
    edges:[edge('media','recognize'),edge('recognize','consumer'),edge('recognize','other','text'),edge('prompt','consumer','output','prompt')]
  };
  service.update(id,{revision:service.get(id).revision,graph});
  service.run(id);
  await service.active.get(id).promise;
  return {id,calls,service,options,naming:await import('../../shared/artifact-names.mjs')};
}

test('legacy review flag cannot interrupt ASR and normal text edits remain available',async t=>{
  const {service,id}=await setup(t,true);
  const p=service.get(id);
  assert.equal(p.graph.nodes.find(n=>n.id==='recognize').data.reviewSubtitles,undefined);
  assert.equal(p.runtime.consumer.status,'completed');
  assert.equal(p.runtime.other.status,'completed');
  const asset=p.runtime.recognize.outputs[0].id;
  assert.throws(()=>service.editText(id,asset,content,p.revision-1),{status:409});
  assert.equal(service.text(id,asset),initial);
  service.editText(id,asset,content,p.revision);
  assert.equal(service.text(id,asset),content);
});
test('old subtitle wait is cleared without launching a task or losing the SRT',async t=>{
  const {service,id,options,calls}=await setup(t,false);
  const p=service.get(id),count=calls.length;
  p.graph.nodes.find(n=>n.id==='recognize').data.reviewSubtitles=true;
  p.run.status='review';p.runtime.recognize.reviewPending=true;
  service.store.save(p);
  const after=new CanvasService(options),saved=after.get(id);
  assert.equal(saved.run.status,'stale');
  assert.ok(!saved.runtime.recognize.reviewPending);
  assert.equal(after.text(id,saved.runtime.recognize.outputs[0].id),initial);
  assert.equal(calls.length,count);
});

test('studio handles milliseconds, multiline text, unicode and non-overlapping drag boundaries',async () => {
  const {readSrt,exportSrt,splitCue,dragCue,issue} = await import('../../web/src/canvas/subtitles.mjs');
  const rows = readSrt(initial.replace('原始字幕','字幕\n第二行'));
  assert.deepEqual(parseSrt(exportSrt(rows)),rows);
  const pair = splitCue({...rows[0],text:'🌊文字'},2,615);
  assert.deepEqual(pair.map(item=>item.text),['🌊','文字']);
  assert.equal(pair[0].end,615);
  assert.equal(dragCue(pair,0,'end',100,2000).end,615);
  assert.equal(dragCue(pair,1,'start',-200,2000).start,615);
  assert.equal(dragCue(pair,1,'move',900,2000).end,2000);
  assert.equal(issue(pair,1),'');
});

test('subtitle warning preserves input and highlights only beyond the configured limit',async()=>{
  const {measureCue}=await import('../../web/src/canvas/subtitles.mjs');
  const caption='一二三四五六七八九十一二三四五六七';
  assert.deepEqual(measureCue(caption,17),{count:17,end:17});
  const long=caption+'，继续';
  assert.equal(long.slice(measureCue(long,17).end),'，继续');
  const multi='中 👨‍👩‍👧‍👦\n文e\u0301。';
  const metric=measureCue(multi,4);
  assert.equal(metric.count,5);
  assert.equal(multi.slice(metric.end),'。');
  assert.deepEqual(measureCue('',17),{count:0,end:0});
});

test('Tencent word rail and C/1/2 use timestamp boundaries, preserving punctuation',async()=>{
 const {wordTrack,wordsBetween,toolEdit}=await import('../../web/src/canvas/subtitle-tools.mjs');
 const rows=[{start:0,end:580,text:'前'},{start:580,end:2280,text:'大家好，'},{start:2280,end:2900,text:'后'}];
 const words=wordTrack({segments:[{words:[{start:1.73,end:2.155,text:'大家'},{start:2.155,end:2.28,text:'好'}]}]});
 assert.equal(wordsBetween(words,2000,2155).length,1);
 for(const key of ['c','1','2']){
  const result=toolEdit(rows,1,key,.5,1111,words);
  assert.equal(result.time,2155);assert.equal(result.left,'大家');assert.equal(result.right,'好，');
 }
 assert.equal(toolEdit(rows,1,'c',.5,1111,[]).time,1111);
});
