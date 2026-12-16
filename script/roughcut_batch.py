"""Render reviewed dialogue picks with real lower thirds, timed captions and local branding."""
import sys, json, re, subprocess as sp, difflib, wave
from pathlib import Path
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parent))
from roughcut_premiere import LAYERS

def run(*args):
    sp.run([ff,'-v','error','-y','-nostdin',*args],cwd=work,check=True)

def stamp(t):
    ms=round(t*1000)
    return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'

def norm(s):
    return re.sub(r'[^\w]','',s.lower())

def captions(lines,words,at,duration):
    # Align reviewed copy to word times, interpolating unmatched punctuation and corrections.
    a=''.join(norm(line) for line in lines)
    b=''.join(norm(w[2]) for w in words)
    times=[x+(y-x)*k/len(norm(s)) for x,y,s in words for k in range(len(norm(s)))]
    pairs=[(i+k,times[j+k]) for i,j,n in difflib.SequenceMatcher(None,a,b,autojunk=False).get_matching_blocks() for k in range(n)]
    if len(pairs)<len(a)*.45:raise ValueError('Transcript alignment too weak')
    starts=np.interp(np.cumsum([0]+[len(norm(l)) for l in lines[:-1]]),*zip(*pairs))
    starts=[at(s) for s in starts]+[duration]
    starts[0]=0
    for i in range(len(lines)-1,0,-1):
        starts[i]=min(starts[i],starts[i+1]-.60)
    for i in range(1,len(lines)):
        starts[i]=max(starts[i],starts[i-1]+.6)
    if starts[-2]>=duration:raise ValueError('Too many captions')
    return ''.join(f'{i+1}\n{stamp(starts[i])} --> {stamp(starts[i+1])}\n{line}\n\n' for i,line in enumerate(lines))

def brand(n,name,first,second):
    bar=next((p for p in (materials/'人名条').glob('*.psd') if p.stem.endswith('-'+name)),None) if name else None
    if name and not bar and not config.get('plain'):raise ValueError('缺少嘉宾人名条 '+name)
    # Static layer in 1080x1920 coordinates. No Premiere safe-area guides.
    lines=[(name+'：' if name else '')+first,second]
    size=min(75,int(902/max(map(len,lines))))
    font="fontfile='C\\:/Windows/Fonts/SourceHanSansSC-Heavy.otf'"
    def draw(txt,y,sz,outline):
        filename=f'{n}_title{y}.txt'
        (work/filename).write_text(txt,'utf8')
        return f"drawtext={font}:textfile={filename}:expansion=none:fontsize={sz}:fontcolor=white:x=(w-text_w)/2:y={y}-text_h/2:borderw={outline}:bordercolor=black@0.95:shadowx=3:shadowy=4:shadowcolor=black@0.7"
    # The preview and Premiere tracks share exactly the same RGBA artwork.
    prefix=f'{n:02}_'
    canvas='color=black@0.0:s=1080x1920:d=0.04,format=rgba'
    def layer(key,graph,*inputs):
        if config.get('plain') or (key=='guest' and not bar) or (key=='date' and not config.get('date')):
            run('-f','lavfi','-i',canvas,'-frames:v','1',prefix+key+'.png')
            return
        args=['-f','lavfi','-i',canvas]
        for path in inputs:args.extend(['-i',path])
        run(*args,'-filter_complex',graph,'-frames:v','1','-pix_fmt','rgba',prefix+key+'.png')
    layer('shade',"[0:v]geq=r=0:g=0:b=0:a='min(150,max(0,(Y-855)*0.22))'")
    layer('station','[1:v]format=rgba,crop=245:48:1462:129[logo];[0:v][logo]overlay=136:253:format=auto',materials/'台标1.png')
    layer('show','[1:v]format=rgba,scale=116:116[logo];[0:v][logo]overlay=482:1508:format=auto',materials/'头图改.jpg')
    layer('risk','[0:v][1:v]overlay=0:0:format=auto',materials/'风险提示.png')
    layer('guest','[0:v][1:v]overlay=0:0:format=auto',bar)
    layer('title','[0:v]'+draw(lines[0],1257,size,3)+','+draw(lines[1],1360,size,3))
    layer('date',f"[0:v]drawtext=fontfile='C\\:/Windows/Fonts/msyh.ttc':text='{config['date']}':fontsize=29:fontcolor=white:x=(w-text_w)/2:y=1636:borderw=1:bordercolor=black@0.75,format=rgba")
    if config.get('projectOnly'):return
    args=[]
    for key in LAYERS:args.extend(['-i',prefix+key+'.png'])
    graph='[0:v]format=rgba[l0];'+';'.join(f'[l{i-1}][{i}:v]overlay=0:0:format=auto[l{i}]' for i in range(1,len(LAYERS)))
    run(*args,'-filter_complex',graph,'-map',f'[l{len(LAYERS)-1}]','-frames:v','1',f'plate{n}.png')

def render(item):
    n,name,expiry,kind,first,second,start,end,manual,copy=item
    num=f'{n:02d}'
    drop=list(manual)
    for c in cuts:
        a,b=c['start']/50,c['end']/50
        if start+.5<a<b<end-.5 and c['kind']=='停顿' and not any(a<y+.35 and b>x-.35 for x,y in drop):
            drop.append([a,b])
    drop.sort()
    parts=[(round((x-start)*50),round((y-start)*50)) for x,y in zip([start]+[y for x,y in drop],[x for x,y in drop]+[end])]
    if not all(0<=a<b for a,b in parts):raise ValueError(item)
    def at(t):
        return sum(max(0,min(b,(t-start)*50)-a) for a,b in parts)/50
    duration=at(end)
    assert 30<=duration<=180,(n,duration)
    words=json.loads((work/f'{n}.json').read_text('utf8'))
    lines=copy.split('|')
    if config.get('timed'):
        times=[(at(a),at(b),s) for a,b,s in words if at(b)-at(a)>.005]
        srt=''.join(f'{i+1}\n{stamp(a)} --> {stamp(b)}\n{line}\n\n' for i,(a,b,line) in enumerate(times))
        if not times:raise ValueError('片段没有字幕')
    else:srt=captions(lines,words,at,duration)
    (work/f'{num}.srt').write_text(srt,'utf-8-sig')
    brand(n,name,first,second)
    head=min(100,round(start*50))
    size=parts[-1][1]+head+100
    if config.get('localPR'):
        spans=[(a+head,b+head) for a,b in parts]
        (work/f'{num}_edit.json').write_text(json.dumps(dict(size=size,spans=spans,head=head,tail=0)),'utf8')
        return
    master=f'{num}_clean.mp4'
    if not config.get('projectOnly'):
        run('-ss',str(round(start-head/50,2)),'-t',str(size/50),'-i',src,'-vf','fps=50:start_time=0,transpose=2',
            '-c:v','h264_nvenc','-preset','p4','-b:v','22M','-g','25','-pix_fmt','yuv420p','-c:a','aac','-b:a','256k','-ar','48000',master)
    chain=('highpass=f=75,afftdn=nr=7:nf=-43:tn=0,'
           'dynaudnorm=f=150:g=9:p=0.86:m=5:r=0.17:b=1,'
           'acompressor=threshold=0.12:ratio=3:attack=6:release=115:makeup=2,'
           'loudnorm=I=-15:TP=-3.3:LRA=5,aresample=48000,apad,atrim=end_sample='+str(size*960))
    pcm=sp.check_output([ff,'-v','error','-ss',str(round(start-head/50,2)),'-t',str(size/50),'-i',src,
        '-vn','-ac','2','-af',chain,'-ar','48000','-f','s16le','-'])
    samples=np.frombuffer(pcm,'<i2').reshape(-1,2).copy()
    assert len(samples)==size*960
    ramp=np.linspace(0,1,384)[:,None]
    spans=[(a+head,b+head) for a,b in parts]
    buffers=[]
    for a,b in spans:
        buf=samples[a*960:b*960]
        buf[:384]=(buf[:384]*ramp).round()
        buf[-384:]=(buf[-384:]*ramp[::-1]).round()
        buffers.append(buf)
    for suffix,data in [('voice',samples),('mix',np.concatenate(buffers))]:
        with wave.open(str(work/f'{num}_{suffix}.wav'),'wb') as wav:
            wav.setparams((2,2,48000,0,'NONE',''))
            wav.writeframes(data.tobytes())
    (work/f'{num}_edit.json').write_text(json.dumps(dict(size=size,spans=spans,head=head,tail=0)),'utf8')
    if config.get('projectOnly'):
        print('正在准备 PR 序列 '+num+' · '+str(round(duration,2))+' 秒',flush=True)
        return
    select='+'.join(f'between(n,{a},{b-1})' for a,b in spans)
    style="Fontname=Source Han Sans SC Heavy,Fontsize=10.1,Bold=0,Outline=0.55,Shadow=0.5,Alignment=2,MarginV=127,MarginL=1,MarginR=1"
    graph=f"[0:v]fps=50:start_time=0,select='{select}',setpts=N/(50*TB)[base];[base][1:v]overlay=0:0,subtitles={num}.srt:force_style='{style}'"
    target=work/f'{num}.mp4'
    run('-i',master,'-i',f'plate{n}.png','-i',f'{num}_mix.wav','-filter_complex',graph,
        '-map','2:a','-c:v','h264_nvenc','-preset','p4','-b:v','9000k','-pix_fmt','yuv420p','-af',f'apad,atrim=end_sample={round(duration*48000)},asetpts=N/SR/TB','-ar','48000','-c:a','aac','-b:a','192k','-movflags','+faststart',target)
    meta=json.loads(sp.check_output([rt/'ffprobe.exe','-v','error','-show_streams','-of','json',target]))
    if any(abs(float(stream['duration'])-duration)>.021 for stream in meta['streams']):print('CHECK',num,[u['duration'] for u in meta['streams']])
    run('-ss','4','-i',target,'-frames:v','1','-vf','scale=405:720',f'{num}.jpg')
    print(num,round(duration,2),len(parts)-1,flush=True)

def align(rows,windows):
    from faster_whisper import WhisperModel
    model=None
    if all((work/f'{row[0]}.json').exists() for row in rows):return
    v=np.load(work.parent/'levels.npy')
    with wave.open(str(work.parent/'speech.wav')) as f:
        for n,_,_,_,_,_,start,end,*_ in rows:
            p=work/f'{n}.json'
            if p.exists():continue
            a,b=windows.get(str(n),[max(0,int(start)-5),int(end)+5])
            if not 0<=a<=start<end<=b:raise ValueError('Alignment window must cover the whole selection')
            if model is None:
                model=WhisperModel(str(rt/'whisper-large-v2'),device='cuda',compute_type='float16',local_files_only=True)
            words=[]
            a*=50;b*=50
            while a<b:
                end=b if b-a<=950 else min(range(a+560,a+830),key=lambda i:np.mean(v[i-3:i+4]))
                f.setpos(a*320)
                samples=np.frombuffer(f.readframes((end-a)*320),'<i2').astype(np.float32)/32768
                samples=np.pad(samples,(4800,4800))
                stream,_=model.transcribe(samples,language='zh',beam_size=5,word_timestamps=True,temperature=0,condition_on_previous_text=False,initial_prompt='以下是简体中文财经直播，市场、震荡筑底、套牢盘、长上影线、做T、埋伏、科创、A股、储能。')
                for seg in stream:
                    for w in seg.words or []:
                        words.append([round(a/50-.30+w.start,2),round(a/50-.30+w.end,2),w.word])
                a=end
            p.write_text(json.dumps(words,ensure_ascii=False),'utf8')
            print(n,len(words),flush=True)

if __name__=='__main__':
    src,materials,work,rt=map(lambda v:Path(v).resolve(),sys.argv[1:5])
    ff=rt/'ffmpeg.exe'
    cuts=[] if (work/'edition.json').exists() and json.loads((work/'edition.json').read_text('utf-8-sig')).get('timed') else json.loads((work.parent/'cuts.json').read_text('utf8'))
    plan=json.loads((work/'plan.json').read_text('utf-8-sig'))
    config=json.loads((work/'edition.json').read_text('utf-8-sig'))
    if len(set(row[0] for row in plan))!=len(plan):raise ValueError('Duplicate clip numbers')
    if sys.argv[5:]!=['--export-only']:
        rows=[row for row in plan if not sys.argv[5:] or str(row[0]) in sys.argv[5:]]
        if not config.get('timed'):align(rows,config.get('windows',{}))
        for row in rows:render(row)
    if not sys.argv[5:] or sys.argv[5:]==['--export-only']:
        sp.run([sys.executable,Path(__file__).with_name('roughcut_delivery.py'),rt,work,src],check=True)