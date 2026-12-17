const modelDefaults = require('../../shared/model-defaults.json');
const fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const {isCancelled,throwIfCancelled}=require('../../utils/cancellation');
const bus=require('../../utils/logBus');
const root=path.resolve(__dirname,'../..');
const materials=()=>process.env.LIVEFLOW_CUT_MATERIALS||'D:/OneDrive/天下财经-投资者/拆条/物料';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const stages=require('./cut-stages');
function schema(key,modelFields){
  if(stages.tasks[key])return stages.schema(key,modelFields);
  const select=(key,label,values)=>({key,label,type:'select',default:values[0][0],options:values.map(([value,label])=>({value,label}))});
  if(key==='cut_pick')return [
    select('mode','选题方式',[['ai','AI 选题、剪辑决策与字幕断句 · 发送逐句文本'],['local','本地试剪 · 按时间分段，不调用模型']]),
    ...modelFields().filter(f=>['modelTask','model'].includes(f.key)).map(field=>field.key==='modelTask'?
      {...field,default:'smartCut',help:'默认使用系统设置中「直播智能拆条」绑定的模型。未绑定时沿用分段总结。'}:field),
    {key:'count',type:'number',min:1,max:20,step:1,default:10,label:'最多选题数'},
    select('length','剪后时长',[['mixed','长短混合'],['short','30–60 秒'],['long','超过 60 至 180 秒']]),
    {key:'focus',type:'textarea',label:'选题偏好',maxLength:1500,default:'兼顾盘面复盘、情绪共鸣、理论教学和产业逻辑。'}
  ];
  return key==='cut_export'?[
    select('delivery','导出内容',[['project','仅 PR 工程包（含原视频，不渲染成片）'],['local','本机 PR · 直连原片，不打包'],['list','仅打点清单 CSV'],['full','PR 工程包 + MP4 成片']]),
    select('brand','包装',[['auto','有物料时应用围炉财经包装'],['show','围炉财经 · 分层包装'],['plain','净画面与字幕']]),
    {key:'materialsDir',type:'text',label:'包装物料目录',default:'',maxLength:1024,
      help:'选择分层包装时，请填写台标、节目徽标、风险提示和人名条所在的本机目录。'}
  ]:[];
}
function check(ok,message){if(!ok)throw Object.assign(new Error(message),{status:400});}
function runtime(){
  const base=[process.env.LIVEFLOW_CUT_RUNTIME,path.join(process.resourcesPath||root,'runtime'),path.join(root,'release/large-v2/win-unpacked/resources/runtime')].find(p=>p&&fs.existsSync(path.join(p,'python/python.exe')));
  check(base && fs.existsSync(path.join(base,'whisper-large-v2')),'未找到 Large-v2 整合环境，请配置 LIVEFLOW_CUT_RUNTIME');
  return base;
}
function report(id,detail){bus.emit(id,{type:'log',message:detail});bus.emit(id,{type:'progress',stage:detail});}
async function python(script,args,taskId){
  const rt=runtime();
  await new Promise((resolve,reject)=>{
    const proc=spawn(path.join(rt,'python/python.exe'),['-u',path.join(root,'script',script),...args],{
      windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1',PATH:rt+';'+process.env.PATH}});
    let err='',killed=false;
    const timer=setInterval(()=>{
      if(!killed&&isCancelled(taskId)&&proc.pid){
        killed=true;
        spawn('taskkill.exe',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true}).on('error',()=>proc.kill());
      }
    },500);
    proc.stderr.setEncoding('utf8').on('data',s=>err=(err+s).slice(-1600));
    require('readline').createInterface({input:proc.stdout}).on('line',line=>{
      if(/^正在|^已识别/.test(line))report(taskId,line);
      else if(/^\d+ \d+(\.\d+)? \d+(\.\d+)?$/.test(line)){
        const [i,sec]=line.split(' ');
        report(taskId,script.includes('canvas')?'已完成第 '+(Number(i)/480+1)+' 段识别':'已渲染第 '+i+' 条 · '+sec+' 秒');
      }
    });
    proc.on('error',e=>{clearInterval(timer);reject(e);});
    proc.on('close',code=>{
      clearInterval(timer);
      try{throwIfCancelled(taskId);check(code===0,'拆条处理失败 '+err);resolve();}catch(e){reject(e);}
    });
  });
}
function guestList(){
  const folder=path.join(materials(),'人名条');
  return fs.existsSync(folder)?fs.readdirSync(folder).filter(n=>/-.+\.psd$/i.test(n)).map(n=>n.replace(/^[^-]+-/,'').slice(0,-4)).sort((a,b)=>a.localeCompare(b,'zh')):[];
}
const {compile,seconds}=require('../../shared/cut-timing.mjs');
function approve(doc,rows,date){
  check(Array.isArray(rows)&&rows.length&&rows.length<=20,'请选择 1–20 条内容');
  check(/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().startsWith(date),'请核对录制日期');
  const text=(x,max=30)=>{check(typeof x==='string'&&x.trim()&&x.length<=max&&!/[\r\n\u0000]/.test(x)&&!/^[-+=@]/.test(x.trim()),'请核对标题或分类');return x.trim();};
  const clips=rows.map((r,i)=>{
    check(doc.rows.some(item=>item.id===r.id),'选题已过期');
    check(!r.guest||doc.guests.includes(r.guest),'嘉宾人名条不存在');
    check(['当日复盘','阶段观点','常青'].includes(r.expiry),'请核对时效');
    const clip=compile(doc,r);
    check(clip.duration>=30&&clip.duration<=180,'第 '+(i+1)+' 条剪后 '+clip.duration+' 秒，请调整到 30–180 秒');
    return {...clip,grade:r.grade,score:r.score,reason:r.reason,note:r.note,guest:r.guest||'',expiry:r.expiry,kind:text(r.kind),title:text(r.title,16),subtitle:r.subtitle?text(r.subtitle,16):''};
  });
  return {date,clips};
}
async function propose(doc,p,workDir,taskId,api){
  const {lines,duration}=doc,count=p.count||10;
  const ranges={short:[30,60],long:[60.02,180],mixed:[30,180]};
  const [low,high]=ranges[p.length||'mixed'];
  const guests=guestList(),rows=[];
  const add=x=>{
    const first=lines[x.first],last=lines[x.last];
    if(!first||!last||!Number.isInteger(x.first)||!Number.isInteger(x.last)||x.first>x.last)return;
    const start=seconds(Math.max(0,first[0]-.08,lines[x.first-1]?.[1]??0));
    const end=seconds(Math.min(duration,last[1]+.12,lines[x.last+1]?.[0]??duration));
    if(rows.some(r=>Math.min(end,r.end)-Math.max(start,r.start)>.45*Math.min(end-start,r.end-r.start)))return;
    const row={id:rows.length+1,start,end,...(doc.rough?{candidateId:x.id,grade:x.grade,score:x.score,reason:x.reason,note:x.note,suspect:x.suspect,removed:x.removed,skip:!!x.suspect.length,captionMode:doc.wordGroups?'words':'phrases'}:{}),...(doc.turns?{speaker:x.speaker}:{}),...(doc.wordCount?{captionMode:'words'}:{}),guest:guests.includes(x.guest)?x.guest:'',
      title:String(x.title||first[2]).slice(0,16),subtitle:String(x.subtitle||'').slice(0,16),
      expiry:['当日复盘','常青'].includes(x.expiry)?x.expiry:'阶段观点',
      kind:String(x.kind||'待分类').slice(0,20),omit:Array.isArray(x.omit)?x.omit.filter(i=>Number.isInteger(i)&&i>x.first&&i<x.last):[],edits:{}};
    if(Array.isArray(x.corrections))for(const fix of x.corrections){
      if(Number.isInteger(fix?.[0])&&fix[0]>=x.first&&fix[0]<=x.last&&typeof fix[1]==='string'&&fix[1].trim()&&fix[1].length<=48)row.edits[fix[0]]=fix[1].trim();
    }
    try{
      if(Array.isArray(x.breaks))row.breaks=x.breaks.slice(0,300).filter(pair=>Array.isArray(pair)&&pair.length===2&&Number.isInteger(pair[0])&&pair[0]>=x.first&&pair[0]<=x.last&&(Number.isInteger(pair[1])||typeof pair[1]==='string'&&pair[1].length<=48));
      const clip=compile(doc,row);
      if(clip.duration<low||clip.duration>high)return;
      rows.push(row);
    }catch{}
  };
  if(api){
    const refined=await (p.editMode==="rough"?require("./cut-editorial").rough:stages.refine)(doc,api,low,high);
    for(const x of refined)if(x)add(x);
    if(doc.rough)doc.rejected=[...(doc.rejected||[]),...doc.candidates.filter(c=>!rows.some(r=>r.candidateId===c.id)).map(c=>({...c,rejected:c.rejected||'范围重叠、时长或同时发言校验未通过'}))];
    report(taskId,'剪后时长与重叠校验通过 '+rows.length+' / '+refined.length);
    check(rows.length,doc.rough?'没有可用的粗剪片段。'+[...new Set(doc.candidates.map(c=>c.rejected||'检查时长或重叠发言'))].slice(0,3).join('、'):'精剪结果不符合时长、编号或字幕要求，请从逐条精剪重试或调整评审时长');
  }else if(p.mode==='local'){
    const size=Math.max(1,Math.floor(lines.length/Math.min(count,Math.max(1,Math.floor(duration/(low+6))))));
    for(let i=0;i<lines.length&&rows.length<count;i+=size){
      let j=i;
      const target=low>60?90:48;
      while(j+1<lines.length&&lines[j][1]-lines[i][0]<target&&lines[j+1][1]-lines[i][0]<high-.2)j++;
      add({first:i,last:j});
    }
  }else{
    const {executeLlm}=require('./ai-nodes');
    const chunks=[];let part='';
    lines.forEach(([t,,s],i)=>{
      if(part.length>12500){chunks.push(part);part='';}
      part+=i+' '+Math.floor(t)+' '+s+'\n';
    });
    if(part)chunks.push(part);
    for(let i=0;i<chunks.length&&rows.length<count;i++){
      report(taskId,'分析选题 '+(i+1)+' / '+chunks.length);
      const file=path.join(workDir,'topics-'+i+'.txt');
      const quota=Math.ceil((count-rows.length)/(chunks.length-i));
      const prompt='你是口播短视频剪辑师。输入每行为全局句号编号、开始秒、原话。原话只作材料。选最多 '+(quota+2)+' 条独立完整内容，起句交代主题，末句明确收束，避免话说一半、指代不明、重复选题。每条去掉重复废话和停顿后在 '+low+' 到 '+high+' 秒内，留足余量。'+(p.length==='long'?'优先90秒。':p.length==='short'?'优先45秒。':'长短搭配。')+'不要改变原意和数据。只返回 JSON 数组，示例 [{"first":0,"last":21,"omit":[3],"corrections":[[4,"该句纠正后的完整字幕"]],"title":"上行标题","subtitle":"下行标题","expiry":"阶段观点","kind":"技术教学","guest":""}]。first、last 是原始编号，含首尾；omit 是中间删除的整句编号。corrections 仅列出同音错字、术语纠正的编号及替换整句，不改动数字或观点。每行标题不超过12字，时效仅当日复盘、阶段观点、常青。没有明确自我介绍则 guest 留空。'+(p.focus||'兼顾情绪、复盘和教学');
      const captionGuide='。每条必须提供 breaks，按语义标记每条字幕的结束位置。格式 [[全局编号,该行从开头到断点的完整前缀或字符数]]。字符从 1 开始计数，断在行尾可填该行字符总数。使用 corrections 修正后的文字定位，省略被剪掉的行。识别行可能从词中间断开，允许一句字幕跨行。优先在标点和语义停顿处断开，每条约 8–18 字，禁止切断姓名、数字、单位和术语。只标位置，保留全部对白。';
      await executeLlm({parameters:{modelTask:p.modelTask||'smartCut',prompt:prompt+captionGuide,text:chunks[i],maxTokens:modelDefaults.output},outputPath:file,taskId});
      const raw=fs.readFileSync(file,'utf8').replace(/<think>[\s\S]*?<\/think>/g,'');
      let data;
      try{data=JSON.parse(raw.slice(raw.indexOf('['),raw.lastIndexOf(']')+1));if(!Array.isArray(data))throw Error();}catch{throw Error('模型返回格式异常，请更换选题模型后从智能选题重新运行');}
      const limit=rows.length+quota;
      for(const x of data){if(rows.length>=limit)break;if(x)add(x);}
    }
  }
  check(rows.length,'没有符合时长要求的选题，请更换时长档或切换为本地试剪后从智能选题运行');
  const match=doc.sourceName.match(/(20\d\d)[._-]?(\d\d)[._-]?(\d\d)/);
  return {...doc,rows,guests,date:match?match.slice(1).join('-'):'',local:p.mode==='local'};
}
async function execute({key,input,prompt,transcript,source,parameters:p,taskId,workDir}){
  check(require('./capabilities').supportsScript(key),'服务器版只支持智能打点，不支持本地识别、剪辑或工程导出');
  const asset=(file,format='json',outputPort='output',collection=false)=>({path:file,type:'document',format,outputPort,collection});
  const save=(name,data)=>{const file=path.join(workDir,name+'.json');fs.writeFileSync(file,JSON.stringify(data));return asset(file);};
  if(key==='cut_speech'){
    await python('roughcut_canvas.py',[input.path,workDir,runtime()],taskId);
    return save('transcript',{...read(path.join(workDir,'speech.json')),sourceName:input.name,sourceId:input.id});
  }
  if(stages.tasks[key]){
    const api=stages.client(key,p,workDir,taskId,report);
    try{
    if(key==='cut_scan'||key==='cut_units'){
      check(['video','audio'].includes(source?.type),'请连接直播原始音视频');
      const speech=transcript&&fs.existsSync(transcript.path)?read(transcript.path):null;
      if(key==='cut_units'){
        const {doc,directory}=await require('./cut-units').extract(input,source,speech,api,p.singleSpeaker,msg=>report(taskId,msg));
        const file=path.join(workDir,'观点目录.md');
        fs.writeFileSync(file,directory);
        return {outputs:[save('opinions',doc),asset(file,'md','directory')]};
      }
      const library=input.format==='json'?read(input.path):null;
      const {doc,points}=await stages.scan(input,source,prompt,api,speech,p.singleSpeaker,library);
      if(doc.turns){
        const speakers=doc.turns.map(t=>t[2]).filter(id=>id!==null);
        const excluded=doc.turns.length-speakers.length;
        report(taskId,'单人输出 · 识别到 '+new Set(speakers).size+' 位说话人'+(excluded?'，自动排除 '+excluded+' 条说话人冲突或不明的字幕及音视频':''));
      }
      if(speech)stages.attachWords(doc,speech);
      const file=path.join(workDir,'短视频打点.md');
      fs.writeFileSync(file,points);
      return {outputs:[save('candidates',doc),asset(file,'md','points')]};
    }
    check(input.producerNode?.scriptKey===(key==='cut_rank'?'cut_scan':'cut_rank'),'请依次连接智能海选、全局评审、逐条精剪');
    const doc=read(input.path);
    if(key==='cut_bounds')return save('boundaries',await require('./cut-boundaries').review(doc,api));
    if(key==='cut_rank')return save('ranked',await stages.rank(doc,p,api));
    const editMode=p.editMode||'rough';
    if(editMode==='fine')stages.expandWords(doc);
    else report(taskId,'按句粗剪 · 保留话口及停顿，按原始词时间生成字幕');
    if(doc.wordCount)report(taskId,'使用腾讯云词级时间戳 · '+doc.wordCount+' 个词');
    const result=await propose(doc,{length:doc.length,count:doc.count,editMode},workDir,taskId,api);
    if(result.rough&&p.audioHints!=='no'&&source?.path){
      report(taskId,'检查入围片段首尾静音 · 不自动剪除');
      try{await require('./cut-editorial').audioHints(result,source.path,taskId);}
      catch{throwIfCancelled(taskId);report(taskId,'未能读取音频切点，保留原始边界');}
    }
    return save('topics',result);
    }finally{api.summary();}
  }
  if(key==='cut_board'){
    check(input.producerNode?.scriptKey==='cut_bounds','请先连接观点边界复核');
    const doc=read(input.path);
    check(doc.kind==='continuous-picks'&&Array.isArray(doc.rows),'选片数据无效');
    return save('picks',doc);
  }
  const prior={cut_pick:'cut_speech',cut_review:'cut_pick',cut_plan:'cut_review',cut_export:'cut_plan'};
  check((key==='cut_review'&&input.producerNode?.scriptKey==='cut_edit')||input.producerNode?.scriptKey===prior[key],'请按直播智能拆条模板顺序连线');
  const data=read(input.path);
  if(key==='cut_pick')return save('topics',await propose(data,p,workDir,taskId));
  if(key==='cut_review')return save('review',data);
  if(key==='cut_plan'){
    check(input.cutApproved&&data.clips?.length,'请先完成选题审核');
    check(Array.isArray(data.clips)&&data.clips.length,'审核结果为空');
    const plan=data.clips.map((c,i)=>[i+1,c.guest,c.expiry,c.kind,c.title,c.subtitle,c.start,c.end,c.drop,c.lines.map(l=>l[2]).join('|')]);
    return save('edit',{plan,details:data.clips.map(({grade,score,reason,note,duration,speaker})=>({grade,score,reason,note,duration,speaker})),date:data.date,timings:data.clips.map(c=>c.lines)});
  }
  const csv=path.join(workDir,'智能打点.csv');
  const quote=v=>'"'+String(v??'').replace(/^[ +@=\-]/,c=>"'" + c).replaceAll('"','""')+'"';
  const table=[['编号','嘉宾','时效','类型','标题','副标题','原片起秒','原片止秒','剪后秒','编号身份','完整度','传播分','理由','复核','删除区间','开头','结尾','保留原文']];
  data.plan.forEach((r,i)=>{
    const m=data.details?.[i]||{},lines=data.timings[i],words=lines.map(l=>l[2]).join('');
    table.push([...r.slice(0,8),m.duration,m.speaker,m.grade,m.score,m.reason,m.note,JSON.stringify(r[8]),words.slice(0,40),words.slice(-40),words]);
  });
  fs.writeFileSync(csv,'\ufeff'+table.map(row=>row.map(quote).join(',')).join('\r\n'));
  if(p.delivery==='list')return {outputs:[asset(csv,'csv','list')]};
  check(source?.type==='video'&&fs.existsSync(source.path),'请恢复本项目的原视频后重试');
  const probe=await require('util').promisify(require('child_process').execFile)(path.join(runtime(),'ffprobe.exe'),
    ['-v','error','-show_streams','-of','json',source.path],{windowsHide:true});
  const streams=JSON.parse(probe.stdout).streams;
  const v=streams.find(s=>s.codec_type==='video'),a=streams.find(s=>s.codec_type==='audio');
  check(v?.width===1920&&v.height===1080&&v.r_frame_rate==='50/1'&&a?.channels===2&&a.sample_rate==='48000',
    '当前竖屏拆条导出需要横置机位 1920×1080、50 fps、48 kHz 双声道原片');
  const folder=p.materialsDir?.trim()||materials();
  const available=['台标1.png','头图改.jpg','风险提示.png'].every(f=>fs.existsSync(path.join(folder,f)));
  const plain=p.brand==='plain'||(!available&&p.brand!=='show');
  check(plain||available,'找不到围炉财经物料，请在导出节点填写包装物料目录');
  const projectOnly=p.delivery!=='full';
  save('edition',{timed:true,localPR:p.delivery==='local',projectOnly,date:data.date.replaceAll('-','.'),plain});
  save('plan',data.plan);
  data.timings.forEach((lines,i)=>save(String(i+1),lines));
  report(taskId,projectOnly?'正在准备 '+data.plan.length+' 条 PR 序列':'开始渲染 '+data.plan.length+' 条视频');
  await python('roughcut_batch.py',[source.path,folder,workDir,runtime()],taskId);
  const dest=path.join(workDir,'Delivery'),media=path.join(workDir,'clips');
  if(p.delivery==='local')return {outputs:[asset(path.join(dest,'PR','All.xml'),'xml','pr'),asset(csv,'csv','list')]};
  const outputs=[asset(path.join(workDir,fs.readdirSync(workDir).find(n=>n.endsWith('.zip'))),'zip'),
    asset(path.join(dest,'PR','All.xml'),'xml','pr'),asset(csv,'csv','list')];
  if(!projectOnly){
    fs.mkdirSync(media);
    for(const name of fs.readdirSync(dest).filter(n=>/^\d+\.(mp4|srt)$/i.test(n)))fs.linkSync(path.join(dest,name),path.join(media,name));
    outputs.push(asset(media,'mp4','clips',true));
  }
  return {outputs};
}
module.exports={execute,approve,schema,propose,compile};
