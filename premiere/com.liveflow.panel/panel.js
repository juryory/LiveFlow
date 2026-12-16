'use strict';
const $=id=>document.getElementById(id);
const node=(type,txt='')=>{const el=document.createElement(type);el.textContent=txt;return el;};
const host=window.__adobe_cep__;
let allXml='',dir='',items=[],active='',current=null,busy=false;
function note(msg,warn=false){$('status').textContent=msg;$('status').className=warn?'warn':'';}
function call(action,...args){
  if(!host)throw Error('请从 Premiere 的「窗口 → 扩展」打开 LiveFlow 助手。');
  const quote=value=>"'"+encodeURIComponent(value).replace(/'/g,'%27')+"'";
  return new Promise((resolve,reject)=>host.evalScript('LiveFlowPanel.run('+[action,...args].map(quote).join(',')+')',raw=>{
    try{
      const [status,...data]=raw.split('|').map(decodeURIComponent);
      if(status!=='ok')throw Error(data[0]||'脚本连接失败，请重新打开插件并刷新。');
      resolve(data);
    }catch(e){reject(e);}
  }));
}
async function task(fn){
  if(busy)return;
  busy=true;document.body.classList.add('busy');
  try{await fn();}catch(e){note(e.message,true);}
  finally{busy=false;document.body.classList.remove('busy');}
}
function file(path){
  const r=window.cep.fs.readFile(path);
  if(r.err)throw Error('无法读取 '+path);
  return r.data.replace(/^\uFEFF/,'');
}
function scan(folder,linked=false){
  const fs=window.cep.fs,listing=fs.readdir(folder);
  if(listing.err)throw Error('无法访问该目录，请重新选择。');
  const suffix=linked?'.linked.xml':listing.data.includes('All.edit.xml')?'.edit.xml':'.xml';
  const rows=listing.data.filter(n=>/^\d+\.xml$/i.test(n)).sort().map(n=>{
    const xmlPath=folder+'/'+n.split('.')[0]+suffix;
    const xml=new DOMParser().parseFromString(file(xmlPath),'application/xml');
    const name=xml.querySelector('sequence > name');
    if(!name||xml.querySelector('parsererror'))throw Error('无效序列文件 '+n);
    const key=n.split('.')[0];
    return {name:name.textContent,key,xml:xmlPath,srt:listing.data.includes(key+'.srt')?folder+'/'+key+'.srt':''};
  });
  if(!rows.length)throw Error('没有发现 01.xml 等编号文件，请选中 PR 文件夹。');
  allXml=folder+'/All'+suffix;
  dir=folder;items=rows;localStorage.setItem('lf.directory',dir);
  $('where').textContent=dir;$('where').title=dir;
}
function indices(){return Array.from(document.querySelectorAll('#tracks input:checked')).map(el=>el.value);}
function updateButton(){
  const sum=Array.from(document.querySelectorAll('#tracks input:checked')).reduce((s,x)=>s+Number(x.dataset.count),0);
  $('select').disabled=!sum;
  $('select').textContent=sum?'选中对白片段 · '+sum+' 段':'选中对白片段';
}
async function latest(){
  const [path]=await call('latest');
  if(!path||window.cep.fs.stat(path).err)throw Error('未找到已完成的剪辑批次，请选择 PR 目录。');
  scan(JSON.parse(file(path)).folder);
}
async function importRows(rows,path){
  const auto=$('auto').checked;
  const before=await refresh();
  if(rows.some(item=>before.has(item.name)))throw Error('已存在同名序列，请打开它或单独导入其他条目。');
  note('正在导入 '+rows.length+' 条原声序列…');
  await call('import',path);
  let after;
  for(let t=0;t<10;t++){
    after=await refresh();
    if(rows.every(item=>after.has(item.name)))break;
    await new Promise(r=>setTimeout(r,400));
  }
  const ready=rows.filter(item=>after.has(item.name)&&![...before.values()].includes(after.get(item.name)));
  if(!ready.length)return note('未识别到新序列，请等待 PR 导入结束并刷新。可手动打开对应序列添加字幕。',true);
  const missing=[];
  if(auto){
    for(const item of ready){
      try{
        if(!item.srt)throw Error('缺少 SRT');
        note('正在创建 '+item.key+' 字幕轨…');
        const id=after.get(item.name);
        await call('open',id);
        await call('caption',id,item.srt);
      }catch(e){missing.push(item.key+' '+e.message);}
    }
  }
  await call('open',after.get(ready[0].name));
  await refresh();
  const msg='已导入 '+ready.length+' / '+rows.length+' 条原声序列。'+(auto?'已建字幕轨 '+(ready.length-missing.length)+' 条。':'');
  const noAudio=!$('tracks').children.length;
  note(msg+(missing.length?'请单独补字幕，'+missing.join('、'):'')+(noAudio?' 当前序列未检测到音频。':''),noAudio||missing.length||ready.length!==rows.length);
}
async function refresh(){
  const [project,id,title,n,...rest]=await call('state');
  const seqs=new Map();
  for(let i=0;i<Number(n);i++){
    const [sid,name]=rest.splice(0,2);
    if(!seqs.has(name)||sid===id)seqs.set(name,sid);
  }
  active=id;current=items.find(x=>x.name===title);
  $('name').textContent=title||'请在时间线打开一个序列';
  $('name').title=project;
  $('tracks').textContent='';
  let usable=0;
  for(let i=0;rest.length>=6;i++){
    const [name,count,example,offline,mute,lock]=rest.splice(0,6);
    if(!Number(count))continue;
    const disabled=+offline?'媒体离线':+mute?'已静音':+lock?'已锁定':'';
    const line=node('label'),box=node('input'),info=node('span','A'+(i+1)+' · '+name+'　'+count+' 段');
    box.type='checkbox';box.value=String(i);box.disabled=!!disabled;
    box.checked=!!current&&i===0&&!disabled&&!/bgm|配乐|音乐/i.test(name);
    box.dataset.count=count;box.onchange=updateButton;
    info.append(node('small',disabled||example));line.append(box,info);$('tracks').append(line);
    if(!disabled)usable++;
  }
  updateButton();
  $('caption').disabled=!current||!current.srt;
  $('count').textContent=items.length?items.length+' 条':'';
  $('rows').textContent='';
  let imported=0;
  for(const item of items){
    const sid=seqs.get(item.name),row=node('div'),btn=node('button',sid?'打开':'导入');
    if(sid)imported++;
    row.className='row'+(sid&&sid===id?' active':'');
    row.append(node('span',item.name),btn);$('rows').append(row);
    btn.onclick=()=>task(async()=>{
      if(!sid)return importRows([item],item.xml);
      await call('open',sid);
      await refresh();
    });
  }
  $('all').disabled=!items.length||imported===items.length||window.cep.fs.stat(allXml).err!==0;
  $('all').textContent=imported?'导入剩余 '+(items.length-imported)+' 条':'导入全部原声序列';
  if(!id)note('已连接 '+project+'，请导入或打开序列。');
  else if(!usable)note($('tracks').children.length?'请检查轨道静音、锁定或离线状态。':'没有检测到音频片段，请检查序列原声。',true);
  else note('已连接 '+project+'。请确认下方的对白轨道。');
  return seqs;
}
async function openProject(path){
  if(!path)return;
  const folder=loadLiveFlowProject(path);
  scan(folder,true);
  $('auto').checked=true;
  const existing=await refresh();
  const fresh=items.filter(item=>!existing.has(item.name));
  if(fresh.length===items.length)return importRows(items,allXml);
  if(fresh.length)return note('部分序列已存在，可点击导入剩余条目。',true);
  await call('open',existing.get(items[0].name));
  await refresh();
  note('已打开现有工程序列，未重复导入。');
}
$('project').onclick=()=>task(async()=>openProject((await call('project'))[0]));
document.addEventListener('dragover',e=>{e.preventDefault();$('project').classList.add('over');});
document.addEventListener('dragleave',()=>$('project').classList.remove('over'));
document.addEventListener('drop',e=>{
  e.preventDefault();$('project').classList.remove('over');
  const f=e.dataTransfer.files[0];
  task(async()=>{
    if(!f||!f.path)throw Error('无法读取拖入路径，请点击上方按钮选择解压后的 .liveflow 文件。');
    await openProject(f.path);
  });
});
$('refresh').onclick=()=>task(refresh);
$('folder').onclick=()=>task(async()=>{
  const [folder]=await call('folder');
  if(folder){scan(folder);await refresh();}
});
$('latest').onclick=()=>task(async()=>{await latest();await refresh();});
$('all').onclick=()=>task(async()=>{
  const existing=await refresh();
  const fresh=items.filter(item=>!existing.has(item.name));
  if(!fresh.length)return note('本批次已全部导入。');
  if(fresh.length===items.length)return importRows(items,allXml);
  for(const item of fresh)await importRows([item],item.xml);
});
$('select').onclick=()=>task(async()=>{
  const [count]=await call('select',active,indices().join(','));
  note('已选中 '+count+' 段音频。请到「基本声音」中点击「增强语音」。');
});
$('caption').onclick=()=>task(async()=>{
  if(!current||!current.srt)return;
  if(!confirm('将从序列零点新建字幕轨。若已有字幕，请取消以免重复。'))return;
  await call('caption',active,current.srt);
  note('已添加 '+current.key+'.srt 字幕轨。');
});
task(async()=>{
  if(host){
    try{await latest();}catch(_){try{
      const root=decodeURI(host.getSystemPath('extension')).replace(/^file:\/\/\/?/,'');
      const folder=localStorage.getItem('lf.directory')||file(root+'/directory.txt').trim();
      if(folder)scan(folder);
    }catch(e){$('where').textContent='请重新选择含编号 XML 的目录';}}
  }
  await refresh();
});
