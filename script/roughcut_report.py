"""Local, portable cut review page. Stored beside the MP4, with no remote dependencies."""
import csv, json, sys
from pathlib import Path

def stamp(t):
    ms=round(t*1000)
    return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02}.{ms%1000:03}'

def report(folder,filename='roughcut.mp4'):
    load=lambda name:json.loads((folder/name).read_text('utf8'))
    cuts=load('cuts.json')
    review=load('review.json')
    words=[w for p in sorted(folder.glob('speech.*.json')) for w in load(p.name)]
    notes=load('audio-edits.json') if (folder/'audio-edits.json').exists() else {}
    data=[]
    for c in sorted(cuts+review,key=lambda item:item['start']):
        a,b=c['start'],c['end']
        applied='待审' not in c['kind']
        offset=sum(r['end']-r['start'] for r in cuts if r['end']<=a)
        context=c['label'] or ''.join(w[2] for w in words if a-100<=w[0]*50<a)+' ｜ '+''.join(w[2] for w in words if b<=w[0]*50<=b+100)
        data.append(dict(original=stamp(a/50),end=stamp(b/50),at=(a-offset)/50,time=stamp((a-offset)/50),
                         kind=c['kind'],seconds=round((b-a)/50,2) if applied else 0,active=applied,
                         context=context,note='已手动微调音频' if str(a) in notes else ''))
    with (folder/'edit-list.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f)
        writer.writerow(['原片开始','原片结束','粗剪时间','类别','缩短秒数','处理','识别上下文（仅定位）','备注'])
        for r in data:
            context=r['context']
            if context.lstrip().startswith(('=','+','-','@')): context="'"+context
            writer.writerow([r['original'],r['end'],r['time'],r['kind'],r['seconds'],'已剪' if r['active'] else '保留待审',context,r['note']])
    html='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LiveFlow · 口播剪辑复核</title>
<style>
*{box-sizing:border-box}body{background:#101415;color:#edf4f3;font:15px system-ui,"Microsoft YaHei";margin:0}main{max-width:1240px;margin:auto;display:grid;grid-template-columns:minmax(300px,42%) 1fr;gap:34px;padding:28px}
video{height:calc(100vh - 58px);width:100%;background:#050505;border-radius:14px}
h1{font-size:26px;margin:10px 0}small,p{color:#a3b2b3;line-height:1.7}b{color:#73dec1}button,input{padding:10px 13px;border-radius:9px;border:1px solid #374547;color:inherit;background:#1c2324;cursor:pointer}
button:hover,button.active{background:#234139;border-color:#5ecfb0}nav{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
section{min-width:0;height:calc(100vh - 58px);display:flex;flex-direction:column}#list{overflow:auto}#list button{width:100%;text-align:left;margin-bottom:5px;font-size:14px;line-height:1.7}#list small{display:block}input{width:150px;flex:1}
@media(max-width:760px){main{display:block;padding:12px}video{height:40vh}section{height:55vh}h1{font-size:18px}p{margin:3px 0;font-size:12px}}
</style><main><video controls playsinline preload="metadata" src="OUTPUT_VIDEO"></video>
<section><b>LIVEFLOW　 /　离线　　口播粗剪</b><h1 id="summary"></h1>
<p>点击条目，从剪点前 3 秒开始播放。时间对应粗剪版，原片时间在下方。待审项保留原声，识别文字只用于定位。</p>
<nav><button class="active">全部</button><button>停顿</button><button>重复</button><button>待审</button><button>微调</button><input placeholder="搜索文字或时间" aria-label="筛选"></nav>
<div id="list"></div></section></main><script>
const rows=DATA, video=document.querySelector('video'), list=document.getElementById('list'), input=document.querySelector('input');
const count=rows.filter(r=>r.active).length;
document.querySelector('#summary').textContent=count+' 个剪点　·　'+(rows.length-count)+' 条保留待审';
let type='全部',current;
function draw(){
 list.replaceChildren();
 for(const r of rows){
 if(type==='待审'?r.active:type==='微调'?!r.note:type!=='全部'&&(!r.active||type!==r.kind))continue;
 if(!(r.context+r.original+r.time).includes(input.value.trim()))continue;
 const button=document.createElement('button'), sub=document.createElement('small');
 button.textContent=r.time+'　'+r.kind+(r.active?'　−'+r.seconds.toFixed(2)+' 秒':'　保留')+'　'+r.note;
 sub.textContent='原片 '+r.original+'　'+r.context;
 button.append(sub);
 if(current===r)button.className='active';
 button.onclick=()=>{current=r;list.querySelector('.active')?.classList.remove('active');button.className='active';video.currentTime=Math.max(0,r.at-3);video.play()};
 list.append(button);
 }
 if(!list.children.length)list.textContent='没有匹配条目';
}
document.querySelectorAll('nav button').forEach(btn=>btn.onclick=()=>{document.querySelector('nav .active').classList.remove('active');btn.classList.add('active');type=btn.textContent;draw()});
input.oninput=draw;draw();
</script></html>'''
    (folder/'Review.html').write_text(html.replace('OUTPUT_VIDEO',filename).replace('DATA',json.dumps(data,ensure_ascii=False).replace('<','\\u003c')),'utf8')

if __name__=='__main__':
    report(Path(sys.argv[1]))
