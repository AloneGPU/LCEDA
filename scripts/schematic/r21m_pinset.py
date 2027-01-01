"""Historical audit ONLY. Independently published header drawing, not a model feature."""
from pathlib import Path
import io,json,hashlib,subprocess,zipfile,xml.etree.ElementTree as ET,re,csv
root=Path('.cache')
out=root/'r21m'
p=root/'r21-blind32-input'
meta=json.loads((p/'manifest.jsonl').read_bytes())
assert meta['sourceHash']=='45c05d12b2c13ca0d4e1ce7a79700caa242756f49bc02e48620d97712984f526'
assert hashlib.sha256((p/meta['fileName']).read_bytes()).hexdigest()==meta['sourceHash']
raw=subprocess.check_output(['git','--git-dir=.cache/r21i-MinghaoStark.git','show',meta['commit']+':Docs/PINSET.pptx'])
z=zipfile.ZipFile(io.BytesIO(raw))
slide=ET.fromstring(z.read('ppt/slides/slide1.xml'))
labels=[]
for s in slide.findall('.//{*}sp'):
    xy=s.find('./{*}spPr/{*}xfrm/{*}off')
    text=''.join(t.text or '' for t in s.findall('.//{*}t'))
    if xy is not None and re.fullmatch('GPIO[A-Z][0-9]+',text):labels.append((int(xy.get('x')),int(xy.get('y')),'P'+text[4:]))
# Author's top view: USB right, square pin 1 on USB side. Top bank begins after 3 supply pins.
# CLK is the third left pad in the vertical 2x4 debug bank. ST specifies PA14/SWCLK.
top=sorted((y,t) for x,y,t in labels if x<5000000)
assert len(top)==17
lookup={('H3',str(n)):pin for n,(_,pin) in enumerate(top,4)}
lookup['H1','5']='PA14'
doc=json.loads(next((root/'r21-blind32').glob('epro*.json')).read_bytes())
cpu,=[c for pg in doc['pages'] for c in pg['components'] if c['name']=='STM32G431CBU6']
mapping={}
for (port,n),pin in lookup.items():
    terminal,=[p['number'] for p in cpu['pins'] if p['name']==pin]
    mapping[port+'.'+n]=cpu['designator']+'.'+terminal
assert len(set(mapping.values()))==len(mapping)
# Compare only after decoding the interface independently.
pads={p['id']:p['padNets'] for p in doc['pins']}
for a,b in mapping.items():
    assert len(pads[a])==1 and pads[a]==pads[b]
lost=list(csv.DictReader((out/'lost13.csv').open(encoding='utf-8-sig')))
matches=[]
for t in lost:
    if t['batch']!='32':continue
    a,b=t['origin'].split(',')
    assert mapping.get(a)==b or mapping.get(b)==a
    matches.append(t['origin'])
print(len(mapping),'connections checked;',len(matches),'prior cases',matches)
(out/'pinset.json').write_text(json.dumps(dict(commit=meta['commit'],source=meta['sourceHash'],docSha=hashlib.sha256(raw).hexdigest(),mapping=mapping,matched=matches,training=False),indent=2))


