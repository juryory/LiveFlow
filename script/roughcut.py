"""Prototype for a sideways 50 fps live camera recording. Use a fresh directory per source."""
from pathlib import Path
import argparse, json, subprocess as sp
from roughcut_transcribe import run
from roughcut_vad import analyze
from roughcut_plan import build
from roughcut_render import render
from roughcut_report import report

def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source",type=Path)
    cli.add_argument("output",type=Path)
    cli.add_argument("--runtime",type=Path,required=True)
    cli.add_argument("--batch",type=int,default=6)
    cli.add_argument("--plan-only",action="store_true")
    args=cli.parse_args()
    src,d,rt=args.source.resolve(strict=True),args.output.resolve(),args.runtime.resolve(strict=True)
    d.mkdir(parents=True,exist_ok=True)
    manifest=d/'source.json'
    info=dict(path=str(src),size=src.stat().st_size,mtime=src.stat().st_mtime_ns)
    if manifest.exists():
        if json.loads(manifest.read_text('utf8'))!=info:
            cli.error('Source changed. Choose a fresh output directory.')
    elif any(d.iterdir()):
        cli.error('Use an empty output directory.')
    if (d/'roughcut.mp4').exists():
        cli.error('Already exported. Choose a fresh output directory.')
    manifest.write_text(json.dumps(info,ensure_ascii=False),'utf8')
    speech=d/'speech.wav'
    if not speech.exists():
        tmp=d/'extract.wav'
        sp.run([rt/'ffmpeg.exe','-nostdin','-y','-v','error','-i',src,'-map','0:a:0','-ac','1','-ar','16000','-c:a','pcm_s16le',tmp],check=True)
        tmp.replace(speech)
    analyze(speech)
    run(speech,rt/'whisper-large-v2',args.batch)
    build(d)
    if not args.plan_only:
        render(src,d,rt)
        report(d)

if __name__=='__main__':
    main()
