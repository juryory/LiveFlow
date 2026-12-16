"""Write Final Cut Pro 7 interchange XML for the reviewed 50 fps edits."""
import sys,json,re,copy as clone,shutil,subprocess as sp,csv,wave,zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

LAYERS=('shade','station','show','risk','guest','title','date')

def tag(parent,key,value=None,**attrs):
    e=ET.SubElement(parent,key,attrs)
    if value is not None:e.text=str(value)
    return e

def rate(p):
    r=tag(p,'rate')
    tag(r,'timebase',50)
    tag(r,'ntsc','FALSE')

def fmt(p,audio=False,source=False):
    s=tag(p,'samplecharacteristics')
    if audio:
        tag(s,'depth',16)
        tag(s,'samplerate',48000)
    else:
        rate(s)
        for k,v in dict(width=1920 if source else 1080,height=1080 if source else 1920,anamorphic='FALSE',pixelaspectratio='square',fielddominance='none').items():tag(s,k,v)

def timecode(parent):
    tc=tag(parent,'timecode')
    rate(tc)
    tag(tc,'string','00:00:00:00')
    tag(tc,'frame',0)
    tag(tc,'displayformat','NDF')

def rotation(c):
    effect=tag(tag(c,'filter'),'effect')
    for k,v in dict(name='Basic Motion',effectid='basic',effectcategory='motion',effecttype='motion',mediatype='video').items():
        tag(effect,k,v)
    for key,val in [('scale',100),('rotation',-90)]:
        p=tag(effect,'parameter')
        tag(p,'parameterid',key)
        tag(p,'name',key.title())
        tag(p,'value',val)

def caption_images(folder,rt,key):
    # Render one transparent still per cue, not a second copy of the video.
    def stamp(sec):
        return f'{sec//3600:02}:{sec//60%60:02}:{sec%60:02},000'
    def frame(h,m,s,ms):
        return round((int(h)*3600+int(m)*60+int(s)+int(ms)/1000)*50)
    cues=[]
    blocks=[]
    for block in re.split(r'\n\s*\n',(folder/(key+'.srt')).read_text('utf-8-sig').strip()):
        _,times,text=block.split('\n',2)
        start,end=[frame(*x) for x in re.findall(r'(\d+):(\d+):(\d+),(\d+)',times)]
        if end<=start:continue
        i=len(cues)
        blocks.append(f'{i+1}\n{stamp(i)} --> {stamp(i+1)}\n{text}\n\n')
        cues.append((folder/f'{key}_caption_{i+1:04}.png',start,end))
    if not cues:raise ValueError('没有有效字幕 '+key)
    temp=folder/(key+'_render.srt')
    temp.write_text(''.join(blocks),'utf-8-sig')
    style='Fontname=Source Han Sans SC Heavy,Fontsize=10.1,Bold=0,Outline=0.55,Shadow=0.5,Alignment=2,MarginV=127,MarginL=1,MarginR=1'
    try:
        sp.run([rt/'ffmpeg.exe','-nostdin','-v','error','-y','-f','lavfi','-i',
            'color=black@0.0:s=1080x1920:r=1,format=rgba','-vf',
            f"subtitles={temp.name}:alpha=1:force_style='{style}',format=rgba",
            '-frames:v',str(len(cues)),key+'_caption_%04d.png'],cwd=folder,check=True)
    finally:
        temp.unlink(missing_ok=True)
    return cues

def sequence(root,key,title,d,folder,src,source_frames,origin,batch,cues,processed=False):
    spans=d['spans']
    total=sum(b-a for a,b in spans)
    seq=tag(root,'sequence',id='seq-'+key,explodedTracks='true')
    tag(seq,'name',key+(' 分层对白 ' if processed else ' 分层原声 ')+title+' ['+batch+']')
    tag(seq,'duration',total)
    rate(seq)
    timecode(seq)
    media=tag(seq,'media')
    video=tag(media,'video')
    fmt(tag(video,'format'))
    v1=tag(video,'track')
    audio=tag(media,'audio')
    tag(audio,'numOutputChannels',2)
    fmt(tag(audio,'format'),True)
    outputs=tag(audio,'outputs')
    tracks=[]
    for i in (1,2):
        group=tag(outputs,'group')
        tag(group,'index',i)
        tag(group,'numchannels',1)
        tag(group,'downmix',0)
        tag(tag(group,'channel'),'index',i)
        tracks.append(tag(audio,'track',premiereTrackType='Stereo',currentExplodedTrackIndex=str(i-1),totalExplodedTrackCount='2'))
    seen=set()
    def clip(track,path,ident,offset,start,end,channel=0,still=False):
        c=tag(track,'clipitem',id=ident)
        if channel:c.set('premiereChannelType','stereo')
        fid='source' if path==src else key+path.stem
        if not still:tag(c,'masterclipid','masterclip-'+fid)
        tag(c,'name',path.name)
        tag(c,'enabled','TRUE')
        duration=source_frames if path==src else (total if still else d['size'])
        if not 0<=start<end<=duration:raise ValueError((ident,start,end,duration))
        tag(c,'duration',duration)
        rate(c)
        for k,v in [('start',offset),('end',offset+end-start),('in',start),('out',end)]:tag(c,k,v)
        if not still:
            tag(c,'pproTicksIn',start*5080320000)
            tag(c,'pproTicksOut',end*5080320000)
        if still:tag(c,'stillframe','TRUE')
        if not channel:
            tag(c,'alphatype','straight' if still else 'none')
            tag(c,'pixelaspectratio','square')
        f=tag(c,'file',id='file-'+fid)
        if path not in seen:
            seen.add(path)
            if not path.is_file():raise FileNotFoundError(path)
            tag(f,'name',path.name)
            tag(f,'pathurl',path.resolve().as_uri().replace('file:///','file://localhost/'))
            rate(f)
            tag(f,'duration',duration)
            timecode(f)
            md=tag(f,'media')
            if path==src or still:
                st=tag(md,'video')
                fmt(st,source=path==src)
                if still:tag(st,'stillframe','TRUE')
            if not still:
                st=tag(md,'audio')
                fmt(st,True)
                tag(st,'channelcount',2)
        if channel:
            st=tag(c,'sourcetrack')
            tag(st,'mediatype','audio')
            tag(st,'trackindex',channel)
        elif not still:rotation(c)
        return c
    t=0
    for j,(a,b) in enumerate(spans,1):
        prefix=f'c{key}-{j}-'
        shift=0 if processed else origin
        clips=[clip(v1,src,prefix+'v',t,origin+a,origin+b)]
        for i,tr in enumerate(tracks,1):
            clips.append(clip(tr,folder/(key+'_voice.wav') if processed else src,prefix+str(i),t,shift+a,shift+b,i))
        for c in clips:
            for idx,target in enumerate(clips):
                l=tag(c,'link')
                tag(l,'linkclipref',target.get('id'))
                tag(l,'mediatype','audio' if idx else 'video')
                tag(l,'trackindex',idx or 1)
                tag(l,'clipindex',j)
                if idx:tag(l,'groupindex',1)
        t+=b-a
    for layer in LAYERS:
        clip(tag(video,'track'),folder/(key+'_'+layer+'.png'),layer+key,0,0,total,still=True)
    if cues:captions=tag(video,'track')
    for i,(image,start,end) in enumerate(cues):
        clip(captions,image,f'caption-{key}-{i}',start,0,end-start,still=True)
    for i,tr in enumerate(tracks,1):
        tag(tr,'enabled','TRUE')
        tag(tr,'locked','FALSE')
        tag(tr,'outputchannelindex',i)
    return total

def write(root,path):
    files=set()
    for file in root.iter('file'):
        if file.get('id') in files:
            for child in list(file):file.remove(child)
        files.add(file.get('id'))
    ET.indent(root)
    path.write_bytes(b'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n'+ET.tostring(root,encoding='utf8',xml_declaration=False))
    tree=ET.parse(path)
    ids={e.get('id') for e in tree.findall('.//clipitem')}
    assert all(x.text in ids for x in tree.findall('.//linkclipref'))
    for seq in tree.findall('.//sequence'):
        for tr in seq.findall('media/video/track')+seq.findall('media/audio/track'):
            overlay=any(c.get('id','').startswith('caption-') for c in tr.findall('clipitem'))
            pos=0
            for c in tr.findall('clipitem'):
                if overlay:
                    assert int(c.findtext('start'))>=pos
                    pos=int(c.findtext('start'))
                assert int(c.findtext('start'))==pos
                pos+=int(c.findtext('out'))-int(c.findtext('in'))
                assert pos==int(c.findtext('end'))<=int(seq.findtext('duration'))
            if not overlay:assert pos==int(seq.findtext('duration'))

def write_edit(root,path):
    clean=clone.deepcopy(root)
    for video in clean.findall('.//sequence/media/video'):
        for track in video.findall('track'):
            if any(c.get('id','').startswith('caption-') for c in track.findall('clipitem')):
                video.remove(track)
    write(clean,path)

def export(w,rt,out,plan,src,project_only=False,local=False):
    streams=json.loads(sp.check_output([rt/'ffprobe.exe','-v','error','-show_streams','-of','json',src]))['streams']
    v,a=(next(s for s in streams if s['codec_type']==kind) for kind in ('video','audio'))
    if (v['width'],v['height'],v['r_frame_rate'],a['channels'],a['sample_rate'])!=(1920,1080,'50/1',2,'48000'):
        raise ValueError('Expected 1920x1080 50 fps source with stereo 48 kHz audio')
    import hashlib
    batch=hashlib.sha256(str((src,out.resolve(),plan)).encode('utf8')).hexdigest()[:6]
    source_frames=round(float(v['duration'])*50)
    folder=out/'PR'
    folder.mkdir(parents=True,exist_ok=True)
    root=ET.Element('xmeml',version='4')
    project=tag(root,'project')
    tag(project,'name','LiveFlow')
    children=tag(project,'children')
    voiced=ET.Element('xmeml',version='4')
    vp=tag(voiced,'project')
    tag(vp,'name','LiveFlow Voice')
    vc=tag(vp,'children')
    report=[['编号','首句','收句','响度 LUFS','真峰值 dBTP','响度范围 LU','剪辑段数']]
    for n,_,_,_,one,two,start,end,*_,copy in plan:
        key=f'{n:02}'
        edit=json.loads((w/f'{key}_edit.json').read_text())
        for suffix in ([] if local else ['_voice.wav'])+['.srt']+['_'+layer+'.png' for layer in LAYERS]:
            p=w/(key+suffix)
            dest=folder/(key+suffix)
            shutil.copyfile(p,dest)
        single=ET.Element('xmeml',version='4')
        origin=round(start*50)-edit['head']
        assert origin+edit['spans'][-1][1]==round(end*50)
        args=(key,one+' '+two,edit,folder,src,source_frames,origin,batch,[] if local else caption_images(folder,rt,key))
        total=sequence(single,*args)
        if not local:sequence(vc,*args,processed=True)
        children.append(single[0])
        write(single,folder/(key+'.xml'))
        if local:continue
        write_edit(single,folder/(key+'.edit.xml'))
        if not project_only:
            path,expected=w/(key+'.mp4'),total
            info=json.loads(sp.check_output([rt/'ffprobe.exe','-v','error','-show_streams','-of','json',path]))
            v=info['streams'][0]
            assert int(v['nb_frames'])==expected and v['r_frame_rate']=='50/1',(key,v['nb_frames'],expected)
        with wave.open(str(folder/(key+'_voice.wav'))) as wav:
            assert wav.getnframes()==edit['size']*960
        audio_source=w/(key+('_mix.wav' if project_only else '.mp4'))
        log=sp.run([rt/'ffmpeg.exe','-hide_banner','-nostats','-i',audio_source,'-vn','-af','loudnorm=print_format=json','-f','null','-'],stderr=sp.PIPE,check=True).stderr
        stats=json.loads(log[log.rfind(b'{'):])
        row=[key,' '.join(copy.split('|')[:2]),' '.join(copy.split('|')[-2:]),stats['input_i'],stats['input_tp'],stats['input_lra'],len(edit['spans'])]
        if project_only:print('正在生成 PR 工程素材 '+key,flush=True)
        else:print(key,row[3:],flush=True)
        report.append(row)
    write(root,folder/'All.xml')
    if local:return []
    write_edit(root,folder/'All.edit.xml')
    write(voiced,folder/'Voice.xml')
    with (out/'对白复测.csv').open('w',encoding='utf-8-sig',newline='') as f:csv.writer(f).writerows(report)
    (folder/'说明.txt').write_text("""All.xml 和单条编号 XML 使用原片画面及原片双声道，Voice.xml 使用原片画面及处理后双声道 WAV。两套选一导入。
解压全部文件，打开 Premiere 项目，将根目录的 LiveFlow.liveflow 拖进 LiveFlow 助手。助手使用 edit.xml 和同名 SRT 创建可编辑字幕轨，按解压目录重新定位媒体。
直接导入 All.xml、Voice.xml 或编号 XML 时，V1 为原视频，V2–V8 为包装，V9 为逐条透明字幕图片。移动目录后如提示离线，请重新链接 PR/Media 内原片及 PR 内素材。
请保留整个解压目录。导入后使用 Premiere 的另存为保存原生工程。""",'utf-8-sig')
    return [p for p in folder.iterdir() if p.suffix in ('.xml','.srt','.wav','.png','.txt')]