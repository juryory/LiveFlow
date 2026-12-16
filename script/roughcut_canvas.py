"""Produce a self-contained, editable transcript for the local canvas."""
import sys, json, re, subprocess, ctypes, wave
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from roughcut_transcribe import run
from roughcut_vad import analyze
from roughcut_plan import build

def simplified(text):
    buf=ctypes.create_unicode_buffer(len(text)*2+2)
    ok=ctypes.windll.kernel32.LCMapStringW(0x0804,0x02000000,text,-1,buf,len(buf))
    return buf.value if ok else text

def main(src,d,rt):
    streams=json.loads(subprocess.check_output([rt/'ffprobe.exe','-v','error','-show_streams','-of','json',src]))['streams']
    v=next((s for s in streams if s['codec_type']=='video'),{})
    a=next((s for s in streams if s['codec_type']=='audio'),{})
    if (v.get('width'),v.get('height'),v.get('r_frame_rate'),a.get('channels'),a.get('sample_rate')) != (1920,1080,'50/1',2,'48000'):
        raise ValueError('当前围炉财经模板需要横置机位 1920×1080、50 fps、48 kHz 双声道原片')
    audio=d/'speech.wav'
    print('正在提取音轨并分析停顿',flush=True)
    subprocess.run([rt/'ffmpeg.exe','-nostdin','-y','-v','error','-i',src,'-map','0:a:0','-ac','1','-ar','16000','-c:a','pcm_s16le',audio],check=True)
    analyze(audio)
    print('正在使用 Large-v2 识别对白，每 8 分钟报告一次进度',flush=True)
    run(audio,rt/'whisper-large-v2',4)
    build(d)
    raw=[w for p in sorted(d.glob('speech.*.json')) for w in json.loads(p.read_text('utf8'))]
    duration=float(v['duration'])
    lines=[]
    text=''
    end=0
    for i,(a,b,t,_) in enumerate(raw):
        if a>=duration:break
        if not text:start=max(a,end)
        text+=t.strip()
        if not text:continue
        if i==len(raw)-1 or raw[i+1][0]-b>.34 or len(text)>=15 or re.search('[。！？!?，；]$',text):
            end=min(duration,max(start+.04,b))
            if end>start:lines.append([round(start,3),round(end,3),simplified(text)])
            text=''
    if not lines:raise ValueError('未识别到有效对白，请检查音轨')
    cuts=[[x['start']/50,x['end']/50] for x in json.loads((d/'cuts.json').read_text('utf8')) if x['kind'] in ('停顿','重复','语气词')]
    (d/'speech.json').write_text(json.dumps(dict(lines=lines,cuts=cuts,duration=duration),ensure_ascii=False),'utf8')
    print('已识别 %d 句'%len(lines),flush=True)
if __name__=='__main__':main(*map(Path,sys.argv[1:]))
