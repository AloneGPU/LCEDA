"""Extract named pin evidence from actual TI PDFs. Unreadable/ambiguous rows stay pending."""
from pathlib import Path
import hashlib,json,re,urllib.request
import fitz
D=Path('.cache/r21r')
P=Path(__file__).parent
# Family, selected number column, rated number of symbol pins (ignoring exposed pad).
profiles={'tps54202':(1,6),'tps63900':(-1,10),'ina226':(1,10),'tlv733p':(2,5),
          'amc1311-q1':(-1,8),'pca9306':(1,8),'iso7741':(2,16),'drv8701':(1,24)}
def extract(model):
    col,size=profiles[model]
    url='https://www.ti.com/lit/ds/symlink/'+model+'.pdf'
    path=D/'pdf'/(model+'.pdf')
    path.parent.mkdir(exist_ok=True,parents=True)
    if not path.exists():
        buf=urllib.request.urlopen(url,timeout=40).read()
        if not buf.startswith(b'%PDF'):raise ValueError(model)
        path.write_bytes(buf)
    records={}; ambiguous=set()
    with fitz.open(path) as pdf:
        assert model.split('-')[0].upper() in pdf[0].get_text().upper()
        for j in range(2,min(8,len(pdf))):
            t=pdf[j].get_text()
            if model=='drv8701' and j in (2,3):
                t=t[t.index('PIN\n'):] if 'PIN\n' in t else ''
            elif 'Pin Functions' in t:t=t.split('Pin Functions',1)[1]
            else:continue
            if model=='drv8701' and 'DRV8701P (PWM)' in t and 'PPAD' in t:
                head,tail=t.split('DRV8701P (PWM)',1)
                t=head+'\n'+tail[tail.rfind('PIN\n',0,tail.index('PPAD')):]
                t=t.replace('5\nGND\n16','GND\n5\nGND\n16')
            if model=='iso7741':
                t=re.sub(r'Ground connection for VCC([12])\n(\d+)\n\2\n\2',r'GND\1\n\2\n\2\n\2',t)
            tokens=[v.strip() for v in t.splitlines() if v.strip()]
            if col==2 and not ('DBV' in tokens or 'ISO7741' in tokens):continue
            for i,word in enumerate(tokens):
                if not (0<=i+col<len(tokens)) or not re.fullmatch(r'[a-zA-Z][\w+/#-]{0,13}',word,re.ASCII):continue
                pin=tokens[i+col]
                if not pin.isdecimal() or not 1<=int(pin)<=size:continue
                if col==-1 and i>=2 and tokens[i-2]=='NAME' and word=='PIN':continue
                if word in ('DBV','ISO7742','NAME','PIN','Power','Ground','GND1GND2'):continue
                if pin in records and records[pin]['label']!=word.upper():ambiguous.add(pin)
                records[pin]=dict(label=word.upper(),page=j+1)
    for pin in ambiguous:records.pop(pin,None)
    return dict(url=url,sha=hashlib.sha256(path.read_bytes()).hexdigest(),pins=records,
                unresolved=sorted(set(map(str,range(1,size+1)))-set(records),key=int))
def main():
    evidence={model:extract(model) for model in profiles}
    for k,x in evidence.items():print(k,{p:v['label'] for p,v in x['pins'].items()},x['unresolved'])
    (D/'pin-evidence.json').write_text(json.dumps(evidence,indent=2))
if __name__=='__main__':main()
