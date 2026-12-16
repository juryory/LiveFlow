import json,sys,subprocess as sp,csv,zipfile,shutil,re
from pathlib import Path
w=Path(sys.argv[2]).resolve()
edition=json.loads((w/'edition.json').read_text('utf-8-sig'))
date=edition['date']
local=edition.get('localPR',False)
project_only=edition.get('projectOnly',False)
from datetime import datetime
datetime.strptime(date,'%Y.%m.%d')
out=w/'Delivery'
out.mkdir(exist_ok=True)
rt=Path(sys.argv[1])
items=[]
files=[]
with (out/'选题清单.csv').open('w',encoding='utf-8-sig',newline='') as f:
 writer=csv.writer(f)
 writer.writerow('编号 嘉宾 时效 类型 标题 原片起秒 原片止秒 截取秒 成片秒 时长档 录制日期 发布复核'.split())
 for n,name,expiry,kind,t1,t2,a,b,*_ in json.loads((w/'plan.json').read_text('utf-8-sig')):
  key=f'{n:02}'
  if project_only:
   edit=json.loads((w/(key+'_edit.json')).read_text('utf8'))
   sec=sum(end-start for start,end in edit['spans'])/50
   assert 30<=sec<=180
  else:
   v,s=json.loads(sp.check_output([rt/'ffprobe.exe','-v','error','-show_streams','-of','json',w/(key+'.mp4')]))['streams']
   sec=float(v['duration'])
   assert 30<=sec<=180 and abs(float(s['duration'])-sec)<.025 and (v['width'],v['height'])==(1080,1920)
  cues=re.findall(r'(\d\d):(\d\d):(\d\d),(\d{3})',(w/(key+'.srt')).read_text('utf-8-sig'))
  times=[int(h)*3600+int(m)*60+int(t)+int(ms)/1000 for h,m,t,ms in cues]
  assert times and times==sorted(times) and times[-1]<=sec+.01
  for ext in (['.srt'] if project_only else ['.mp4','.jpg','.srt']):
   p=out/(key+ext)
   shutil.copy2(w/p.name,p)
   files.append(p)
  length='短版' if sec<=60 else '长版'
  note={'当日复盘':'仅作 录制当日复盘，发布前核对日期、行情和事件。','阶段观点':'发布前复核观点适用背景及相关数据。','常青':'可入选题库，复核上下文及嘉宾信息。'}[expiry]
  raw=round(b-a,2)
  writer.writerow([key,name,expiry,kind,t1+' '+t2,a,b,raw,sec,length,date.replace('.','-'),note])
  items.append(dict(id=key,name=name,date=expiry,kind=kind,title=t1+' '+t2,raw=raw,sec=sec,length=length,note=note))
  if not project_only:print(key,sec,round(float(s['duration'])-sec,3))
if not project_only:
 files.append(out/'index.html')
 (out/'index.html').write_text((Path(__file__).with_name('roughcut_review.html')).read_text('utf-8-sig').replace('2026.12.14',date).replace('12.14',date[5:]).replace('DATA_ARRAY',json.dumps(items,ensure_ascii=False).replace('<',r'\u003c')),'utf8')
sys.path.insert(0,str(Path(__file__).resolve().parent))
from roughcut_premiere import export
files.extend(export(w,rt,out,json.loads((w/'plan.json').read_text('utf-8-sig')),Path(sys.argv[3]).resolve(),project_only,local))
if not local:
    files.append(out/'对白复测.csv')
    prefix='LiveFlow-PR' if project_only else 'LiveFlow'
    z=w/f"{prefix}-{date[5:].replace('.','')}-{len(items)}.zip"
    src=Path(sys.argv[3]).resolve()
    project=out/'LiveFlow.liveflow'
    project.write_text(json.dumps(dict(format='liveflow-premiere',version=1,date=date,source=src.name,
        sequences=[i['id'] for i in items]),ensure_ascii=False,indent=2),'utf8')
    files.append(project)
    if shutil.disk_usage(w).free<src.stat().st_size+sum(p.stat().st_size for p in files):
        raise OSError('磁盘空间不足，工程包需要容纳原视频和配套文件')
    print('正在打包原视频和 PR 工程',flush=True)
    with zipfile.ZipFile(z,'w',allowZip64=True) as archive:
     archive.write(src,'PR/Media/'+src.name)
     for p in files+[out/'选题清单.csv']:archive.write(p,p.relative_to(out))
    print('正在校验工程压缩包',flush=True)
    with zipfile.ZipFile(z) as archive:assert archive.testzip() is None
    print(z.stat().st_size,sum(i['sec'] for i in items))
# Publish only complete, verified batches. Keep all source media local.
import os,tempfile
if os.environ.get('APPDATA'):
    inbox=Path(os.environ['APPDATA'])/'LiveFlow'/'premiere'
    inbox.mkdir(exist_ok=True,parents=True)
    with tempfile.NamedTemporaryFile('w',encoding='utf8',dir=inbox,delete=False) as tmp:
        json.dump(dict(folder=str(out/'PR'),date=date,count=len(items)),tmp,ensure_ascii=False)
    Path(tmp.name).replace(inbox/'latest.json')
