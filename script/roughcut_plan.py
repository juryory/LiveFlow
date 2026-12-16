"""Conservative dialogue edits, measured in half-open video frame intervals."""
import json,re,sys
from pathlib import Path
import numpy as np

def runs(mask):
    return np.flatnonzero(np.diff(np.r_[0,mask,0])).reshape(-1,2)

def plan(words, speech, db, fps=50):
    cuts,review=[],[]
    def low(t):
        a=max(0,t-3)
        b=min(len(db),t+4)
        return int(a+np.argmin(db[a:b]+np.abs(np.arange(a,b)-t)*1.5))
    def add(a,b,kind,label=''):
        if a<0 or b>=len(db) or b-a<8 or any(a<r['end']+28 and b>r['start']-28 for r in cuts):
            return
        cuts.append(dict(start=int(a),end=int(b),kind=kind,label=label))
    tokens=[re.sub(r'[^\w]','',w[2]) for w in words]
    for i,w in enumerate(words):
        if w[0]<.4 or w[1]*fps>=len(db)-6: continue
        for n in range(min(10,(len(words)-i)//2),0,-1):
            phrase=''.join(tokens[i:i+n])
            if not phrase or phrase!=''.join(tokens[i+n:i+2*n]): continue
            first,second=words[i:i+n],words[i+n:i+2*n]
            context=''.join(x[2] for x in words[max(0,i-5):i+2*n+5])
            length=second[0][0]-w[0]
            if len(phrase)<2 and phrase not in '我你他這这那的就是它也在把嗯呃': continue
            if phrase in ('非常','真的','特別','特别','琢磨','看看','好吧','谢谢','謝謝','对对','對對'): continue
            a=low(round(w[0]*fps)-1)
            b=low(round(second[0][0]*fps)-1)
            if (not re.search(r'\d|[一二三四五六七八九十百千萬万亿億点點涨跌不没沒]',phrase)
                and min(x[3] for x in first+second)>.52 and .20<=length<1.65
                and (phrase in ('我','你','的','這','这','就','是','這個','这个','那個','那个','所以','就是','然后','然後','我們','我们','這種','这种','所以说','所以說','这些','這些','说白了','說白了','就是說','就是说','也就','那麼','那么'))
                and -.01<=second[0][0]-first[-1][1]<.34 and max(db[a],db[b])<-28
                and abs(length-(second[-1][1]-second[0][0]))<.45):
                add(a,b,'重复',context)
            else:
                review.append(dict(start=a,end=b,kind='重复待审',label=context))
            break
        if tokens[i] in ('呃','嗯','额','額') and .22<w[1]-w[0]<1.2:
            a=low(round(w[0]*fps)-1)
            b=low(round(w[1]*fps)+1)
            if w[3]>.72 and max(db[a],db[b])<-33 and 0<i<len(words)-1 and words[i+1][0]-words[i-1][1]<1.25:
                add(a,b,'语气词',w[2])
            else: review.append(dict(start=a,end=b,kind='语气待审',label=w[2]))
    # Speech probabilities and local energy both have to indicate a pause.
    for i,j in runs(speech<.46):
        if j-i<round(.58*fps): continue
        if np.percentile(db[i:j],90)>-30 or db[i:j].mean()>-33: continue
        a=low(i+9) if i else 0
        b=low(j-8) if i else low(max(0,j-22))
        if max(db[a],db[b])<-30:
            add(a,b,'停顿' if i else '片头空白')
    return sorted(cuts,key=lambda r:r['start']),review

def build(folder):
    d=Path(folder)
    v=np.load(d/'speech.vad.npz')
    words=[w for file in sorted(d.glob('speech.*.json')) for w in json.loads(file.read_text('utf8'))]
    cuts,review=plan(words,v['speech'],v['db'])
    for name,data in [('cuts',cuts),('review',review)]:
        (d/(name+'.json')).write_text(json.dumps(data,ensure_ascii=False,indent=1),'utf8')
    print(len(cuts),sum(x['end']-x['start'] for x in cuts)/50,len(review))
    for x in cuts:
        if x['kind'] not in ('停顿','片头空白'): print(x['start']/50,x['label'])
if __name__=='__main__':
    build(sys.argv[1])
