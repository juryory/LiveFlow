# Local word timing for an offline rough cut. Resume at completed chunks.
from pathlib import Path
import json, time, sys, wave
import numpy as np
from faster_whisper import WhisperModel, BatchedInferencePipeline

def run(audio, model_path, batch):
    started=time.monotonic()
    pipe=BatchedInferencePipeline(model=WhisperModel(str(model_path),device="cuda",compute_type="int8_float16",local_files_only=True))
    with wave.open(str(audio)) as f:
        assert f.getparams()[:3]==(1,2,16000)
        for start in range(0,f.getnframes(),16000*480):
            dest=audio.with_suffix('.%06d.json'%(start//16000))
            if dest.exists(): continue
            f.setpos(start)
            samples=np.frombuffer(f.readframes(16000*480),dtype='<i2').astype('float32')/32768
            stream,_=pipe.transcribe(samples,language="zh",batch_size=batch,beam_size=1,word_timestamps=True,
                vad_filter=True,vad_parameters=dict(min_silence_duration_ms=450,speech_pad_ms=240,max_speech_duration_s=26))
            words=[]
            for segment in stream:
                for w in segment.words or []:
                    words.append([round(start/16000+w.start,3),round(start/16000+w.end,3),w.word,round(w.probability,3)])
            tmp=dest.with_suffix('.tmp')
            tmp.write_text(json.dumps(words,ensure_ascii=False),encoding="utf8")
            tmp.replace(dest)
            print(start//16000,len(words),round(time.monotonic()-started,1),flush=True)
if __name__=='__main__':
    run(Path(sys.argv[1]),Path(sys.argv[2]),int(sys.argv[3]))
