# Derive 32 ms speech probabilities and frame-aligned RMS from 16 kHz audio.
from pathlib import Path
import wave, sys
import numpy as np
from faster_whisper.vad import get_vad_model

def analyze(src, fps=50):
    with wave.open(str(src)) as f:
        assert f.getparams()[:3]==(1,2,16000)
        samples=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2').astype('float32')/32768
    model=get_vad_model()
    prob=[]
    step=512*4096
    for i in range(0,len(samples),step):
        x=samples[i:i+step]
        prob.extend(model(np.pad(x,(0,(-len(x))%512))))
    frames=np.arange(int(len(samples)*fps/16000))
    rms=np.sqrt(np.mean(samples[:len(frames)*(16000//fps)].reshape(len(frames),-1)**2,axis=1))
    np.savez(src.with_suffix('.vad.npz'),speech=np.interp((frames+.5)*16000/fps/512-.5,np.arange(len(prob)),prob),db=20*np.log10(rms+1e-6))

if __name__=='__main__':
    analyze(Path(sys.argv[1]))
