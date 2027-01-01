"""Offline label QA after sealing. Does not rewrite or remove any scored row."""
from pathlib import Path
from collections import defaultdict
import hashlib,json,csv,re
from r21m_ep import documents,attrs

def inspect(doc):
    refs=attrs(doc)
    bypart=defaultdict(dict)
    for k,v in doc['PAD_NET'].items():
        _,parent,num,_=json.loads(k)
        if v['padNet']:bypart[parent][str(num)]=v['padNet']
    for parent,pins in bypart.items():
        ref=refs[parent].get('Designator')
        yield ref,pins

def run():
    base=Path('.cache/r21p')
    lock=json.loads((base/'lock.json').read_bytes())
    flags=[]
    for idx,x in enumerate(lock['projects'],1201):
        if not (base/'blind-pred'/f'{idx}.json').exists():continue
        src=Path(f'.cache/r21-blind{idx}')
        symbols=defaultdict(list)
        for page in json.loads(next(src.glob('epro*.json')).read_bytes())['pages']:
            for part in page['components']:
                symbols[page['source']['pcb'],part['designator']].append(part)
        raw=next(Path(str(src)+'-input').glob('*.epro2')).read_bytes()
        assert hashlib.sha256(raw).hexdigest()==json.loads((base/'blind'/f'{idx}-source.json').read_bytes())['sha']
        for (kind,uid),doc in documents(raw).items():
            if kind!='PCB':continue
            for ref,nets in inspect(doc):
                for c in symbols.get((uid,ref),[]):
                    names={p['number']:p['name'].strip().upper() for p in c['pins']}
                    for a,na in names.items():
                        if not re.fullmatch(r'(?:A|D|P)?GND\d*|VSS\d*',na) or not nets.get(a):continue
                        for b,nb in names.items():
                            if nets.get(b)!=nets[a] or not re.fullmatch(r'SW\d*|LX\d*|VIN|VBUS|VOUT',nb):continue
                            flags.append(dict(index=idx,pcb=uid,ref=ref,device=c['name'],part=c['lcscPart'],a=a,roleA=na,b=b,roleB=nb,net=nets[a],action='hold for review; retain first score'))
    with (base/'source-risk.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=['index','pcb','ref','device','part','a','roleA','b','roleB','net','action'])
        w.writeheader();w.writerows(flags)
    print(len(flags))
if __name__=='__main__':run()
