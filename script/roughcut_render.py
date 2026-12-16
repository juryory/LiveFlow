"""Frame-accurate 50 fps vertical live recording rough cut, using ffmpeg and NVIDIA."""
import json,subprocess as sp, sys, wave
from pathlib import Path
import numpy as np

FPS=50
RATE=48000
SAMPLES=RATE//FPS

def ranges(cuts,frames):
    cursor=0
    for cut in cuts:
        a,b=cut['start'],cut['end']
        if not cursor<=a<b<=frames:
            raise ValueError('Invalid or overlapping cuts')
        if a>cursor: yield cursor,a
        cursor=b
    if cursor<frames: yield cursor,frames

def select_expr(parts):
    if len(parts)==1:
        a,b=parts[0]
        return f'between(n,{a},{b-1})'
    k=len(parts)//2
    return f'if(lt(n,{parts[k][0]}),{select_expr(parts[:k])},{select_expr(parts[k:])})'

def audio_mix(src,d,ffmpeg,parts):
    source=d/'decoded.wav'
    if not source.exists():
        temp=d/'decoding.wav'
        sp.run([ffmpeg,'-v','error','-nostdin','-y','-i',src,'-vn','-ac','2','-ar',str(RATE),'-c:a','pcm_s16le',temp],check=True)
        temp.replace(source)
    with wave.open(str(source)) as reader,wave.open(str(d/'cut.wav'),'wb') as writer:
        writer.setparams(reader.getparams())
        fade=np.linspace(0,1,round(.008*RATE))[:,None]
        for a,b in parts:
            reader.setpos(a*SAMPLES)
            chunk=np.frombuffer(reader.readframes((b-a)*SAMPLES),dtype='<i2').reshape(-1,2).copy()
            if len(chunk)!=(b-a)*SAMPLES: raise ValueError('Audio ends before video')
            chunk[:len(fade)]=(chunk[:len(fade)]*fade).round()
            chunk[-len(fade):]=(chunk[-len(fade):]*fade[::-1]).round()
            writer.writeframes(chunk.tobytes())

def render(src,d,rt,filename='roughcut.mp4'):
    ffmpeg=rt/'ffmpeg.exe'
    info=json.loads(sp.check_output([rt/'ffprobe.exe','-v','error','-show_streams','-of','json',src]))
    video=next(s for s in info['streams'] if s['codec_type']=='video')
    if video['r_frame_rate']!='50/1' or float(video['start_time'])!=0:
        raise ValueError('Expected 50 fps CFR source starting at zero')
    frames=round(float(video['duration'])*FPS)
    cuts=json.loads((d/'cuts.json').read_text('utf8'))
    parts=list(ranges(cuts,frames))
    total=sum(b-a for a,b in parts)
    expr=f"fps=50:start_time=0,tpad=stop_mode=clone:stop=2,trim=end_frame={frames},select='"+select_expr(parts)+"',setpts=N/(50*TB),hwdownload,format=nv12,transpose=2"
    (d/'video.filter').write_text(expr)
    print('Output frames',total,flush=True)
    args=[ffmpeg,'-v','warning','-nostdin','-y','-stats_period','10','-progress',d/'render.progress',
          '-hwaccel','cuda','-hwaccel_output_format','cuda','-i',src,'-an','-filter_script:v',d/'video.filter',
          '-fps_mode','passthrough','-c:v','h264_nvenc','-preset','p2','-b:v','9500k','-maxrate','15M',
          '-bufsize','20M','-g','100','-pix_fmt','nv12',d/'portrait.mp4']
    proc=sp.Popen(args)
    try:
        audio_mix(src,d,ffmpeg,parts)
        if (d/'audio-edits.json').exists():
            from roughcut_audio import patch
            patch(d)
        if proc.wait(): raise RuntimeError('Video encoding failed')
    finally:
        if proc.poll() is None: proc.terminate()
    count=int(sp.check_output([rt/'ffprobe.exe','-v','error','-select_streams','v:0','-show_entries','stream=nb_frames','-of','csv=p=0',d/'portrait.mp4']))
    if count!=total: raise ValueError(f'Unexpected frame count {count}, expected {total}')
    sp.run([ffmpeg,'-v','error','-nostdin','-y','-i',d/'portrait.mp4','-i',d/'cut.wav','-map','0:v','-map','1:a',
            '-c:v','copy','-c:a','aac','-b:a','192k','-movflags','+faststart',d/filename],check=True)
if __name__=='__main__':
    render(*map(Path,sys.argv[1:]))
