"""Apply sample fades and optional J cuts while keeping the video timing fixed."""
import wave, sys, json
from pathlib import Path
import numpy as np

def patch(folder):
    cuts=json.loads((folder/'cuts.json').read_text('utf8'))
    adjustments=json.loads((folder/'audio-edits.json').read_text('utf8'))
    with wave.open(str(folder/'decoded.wav')) as src, wave.open(str(folder/'cut.wav')) as edit:
        assert edit.getparams()[:3]==src.getparams()[:3]==(2,2,48000)
        output=np.frombuffer(edit.readframes(edit.getnframes()),'<i2').reshape(-1,2).copy()
        def read(a,b):
            src.setpos(a*960)
            return np.frombuffer(src.readframes((b-a)*960),'<i2').reshape(-1,2).copy()
        def fade(x):
            ramp=np.linspace(0,1,384)[:,None]
            x[:384]=(x[:384]*ramp).round()
            x[-384:]=(x[-384:]*ramp[::-1]).round()
        removed=0
        for cut in cuts:
            a,b=cut['start'],cut['end']
            mod=adjustments.get(str(a))
            if mod:
                left=read(a-20,mod['start'])
                right=read(mod['end'],b+20)
                middle=read(*mod['room']) if 'room' in mod else None
                ramp=np.linspace(0,1,384)[:,None]
                left[-384:]=(left[-384:]*ramp[::-1]).round()
                right[:384]=(right[:384]*ramp).round()
                if middle is not None: fade(middle)
                new=np.concatenate([left,right] if middle is None else [left,middle,right])
                assert len(new)==40*960
                at=(a-removed)*960
                output[at-20*960:at+20*960]=new
            removed+=b-a
    with wave.open(str(folder/'patched.wav'),'wb') as out:
        out.setparams(edit.getparams())
        out.writeframes(output.tobytes())
    (folder/'patched.wav').replace(folder/'cut.wav')

if __name__=='__main__':
    patch(Path(sys.argv[1]))
