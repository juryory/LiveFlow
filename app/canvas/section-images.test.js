const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {splitSections,render} = require('./section-images');
const {executeScript} = require('./adapters');
const ai = require('../../config/ai');
const source = '# 导语\n## 一、 盘面本质：外围脱钩、量化主导与存量博弈的真相\n### （一）样本\n180次中169次，93.9%\n~~~\n## 示例\n~~~\n---\n## 二、指数推演：时间窗口\n2400 2350 2330 2300\n## 三、板块拆解\n正文\n## 四、震荡市生存法则\n5-6成与2-4成';
test('preserves Markdown, ignores fenced headings, strips only H2 numbering',()=>{
  const parts = splitSections(source);
  assert.equal(parts.length,4);
  assert.ok(parts[0].text.startsWith('盘面本质：外围脱钩、量化主导与存量博弈的真相\n\n### （一）样本'));
  assert.ok(parts[0].text.endsWith('---'));
  assert.throws(()=>splitSections('# only'),/二级标题/);
  assert.ok(!render(parts[2],JSON.stringify({rows:Array(3).fill(['<img>','正文']),summary:'总结'})).includes('<img>'));
});
test('four templates and direct image generation produce ordered PNG collections', {skip:!process.env.CHROME_PATH},async t=>{
  const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'section-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const input={type:'document',format:'md',path:path.join(dir,'source.md')};
  fs.writeFileSync(input.path,source);
  const layouts=[{stat:['93.9%','创业板高开超 1% 后','盘中曾跌破开盘价','169/180']},
    {levels:[[2400,'压力'],[2350,'中枢'],[2330,'支撑'],[2300,'下探']]},{},{ranges:[['底仓',5,6],['现金',2,4]]}];
  t.mock.method(ai,'invokeTaskText',async(task,prompt,content)=>{
    assert.match(prompt,/优先展示数字[\s\S]*JSON/);
    assert.doesNotMatch(prompt,/仅用于图片/);
    const layout=layouts[splitSections(source).findIndex(p=>content.includes(p.title))];
    return JSON.stringify({...layout,rows:Array(layout.levels?2:3).fill(['市场观察','关注外围市场变化']),summary:'市场仍在震荡'});
  });
  const inputs={};
  for (const [port, text] of [['prompt','自定义'],['copyPrompt','优先展示数字']]) {
    inputs[port]={...input,path:path.join(dir,port+'.md')};
    fs.writeFileSync(inputs[port].path,text);
  }
  const run=(parameters,folder)=>executeScript({key:'section_images',input,inputs,parameters,workDir:path.join(dir,folder)});
  const out=await run({copyPrompt:'不应使用',prompt:'仅用于图片'},'html');
  assert.equal(out.itemCount,4);
  const png=fs.readFileSync(path.join(out.path,'01_盘面本质.png'));
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1242,1656]);
  t.mock.method(ai,'invokeTaskImage',async(task,prompt,options)=>{
    assert.equal(task,'cover');
    assert.equal(options.size,'1152x1536');
    assert.match(prompt,/自定义[\s\S]*指数推演/);
    assert.doesNotMatch(prompt,/盘面本质|二、|优先展示数字/);
    return 'data:image/png;base64,'+png.toString('base64');
  });
  const direct=await run({engine:'ai',section:2,prompt:'不应使用',copyPrompt:'优先展示数字'},'direct');
  assert.deepEqual(fs.readdirSync(direct.path),['02_指数推演.png']);
});

test('stale articles require explicit reuse and a registered readable primary output', t=>{
  const dir=fs.mkdtempSync(path.join(require('os').tmpdir(),'article-reuse-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const service=Object.create(require('./service').CanvasService.prototype);
  service.uploadDir=dir;
  const source={kind:'script',id:'a',data:{scriptKey:'llm',label:'公众号文章 2'}};
  const target={kind:'script',id:'b',data:{scriptKey:'section_images',parameters:{}}};
  const edge={source:'a',target:'b',sourceHandle:'output',targetHandle:'input'};
  const asset={id:'md',producerNodeId:'a',type:'document',format:'md',relativePath:'article.md'};
  const p={id:'project',assets:[asset],graph:{nodes:[source,target],edges:[edge]},runtime:{a:{status:'stale',completedAt:'2026-12-21',outputs:[asset]}}};
  const validate=()=>service.validateStartInputs(p,['b']);
  assert.throws(validate,/使用已有文章出图/);
  target.data.parameters.reuseArticle='yes';
  assert.throws(validate,/文件不存在/);
  fs.mkdirSync(service.projectDir(p.id));
  fs.writeFileSync(service.resolvePath(p.id,asset.relativePath),source.data.label);
  validate();
  assert.equal(service.nodeInputs(p,target).input.id,'md');
  assert.equal(service.canReuseNode(p,source),false);
  p.assets=[];
  assert.throws(validate,/记录已失效/);
});

test('default ten parallel workers, bounded scheduling, independent prompt inputs',async()=>{
  const {runSections}=require('./section-images');
  const {parameterSchema}=require('./parameters');
  const limit=parameterSchema('section_images').find(f=>f.key==='concurrency').default;
  assert.equal(limit,10);
  let active=0,peak=0;
  const seen=new Set();
  await runSections(Array.from({length:23},(_,i)=>i),limit,async i=>{
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,3));
    seen.add(i);
    active--;
  });
  assert.equal(peak,10);
  assert.equal(seen.size,23);
  for(const key of ['live','live_llm','live_universal']){
    const graph=require('./templates').buildTemplateGraph(key);
    const plan=require('./graph').executionPlan(graph,null,'live-section-images');
    assert.deepEqual(plan.sort(),['live-section-copyPrompt','live-section-images','live-section-prompt']);
  }
});
