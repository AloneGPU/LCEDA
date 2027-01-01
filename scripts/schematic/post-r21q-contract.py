"""Post-seal contract rescue on retired data only. No label-based inputs."""
from pathlib import Path
from collections import defaultdict,Counter
import json
from r21q_eval import tr,read,D,metrics,save
from r21q_quality import norm
import ast,csv
KB=read(Path(__file__).with_name('knowledge-r21q-addendum.json'))

def apply(ts,syms,pred):
    owners=defaultdict(list);result=[]
    for j,t in enumerate(ts):
        scope=t['board'],t['pcb'],t['target']
        sy=syms.get(scope,[])
        answer=pred[j]
        if len(sy)==1 and str(sy[0].get('footprint','')).startswith('FPC-') and all(str(p['name']).isdigit() for p in sy[0]['pins']):
            # Numeric contacts and passive polarity cannot establish harness order.
            # Keep existing named bus hypotheses for manual review only.
            buses={'DIN','DOUT','MOSI','MISO','SCL','SDA','SCK','TX','RX','CLK','CS'}
            if not buses.intersection(norm(p['name']) for p in t['peers']):answer=[]
        if len(sy)==1 and sy[0].get('lcscPart') in KB:
            c=sy[0];code=c['lcscPart']
            model,pkg,pins,groups,url=KB[code]
            if (model!=c['name'] or c['footprint']!=pkg or len(c['pins'])!=len(pins)
                    or pins!={p['number']:norm(p['name']) for p in c['pins']}):
                answer=[]
            elif code=='C526360':
                roles={norm(p['name']) for p in t['peers']}
                choices=[ids for name,ids in [('GND',groups[0]),('CTRL',['8']),('VIN',['4'])] if name in roles]
                answer=choices[0] if len(choices)==1 else []
                allowed={pin for pin,p in zip(t['numbers'],t['candidates'],strict=True) if not p['veto']}
                if not set(answer)<=allowed:answer=[]
            elif code=='C353162':
                # Do not infer an EN strap or bus domain from passive peers.
                peers={norm(p['name']) for p in t['peers']}
                if 'SCL' in peers and not set(answer)<={'3','6'}:answer=[]
                if 'SDA' in peers and not set(answer)<={'4','5'}:answer=[]
                if set(answer)&{'7','8'}:answer=[]
            elif code=='C9900148259':
                # No signal polarity or supply domain established by numbered contacts.
                roles={norm(p['name']) for p in t['peers']}
                if not roles.intersection({'OUTA','OUTB','AVDD','DVDD','AVSS','DVSS','+INA','+INB','–INA','–INB'}) or set(answer)&{'5','16'}:answer=[]
            elif code=='C2866570':
                # Isolated domain rails require an external reference-domain contract.
                if set(answer)&{'1','4','5','8'}:answer=[]
        for pin in answer:owners[scope,pin].append(j)
        result.append(answer)
    for indices in owners.values():
        if len(indices)>1:
            for j in indices:result[j]=[]
    return result

def main():
    items=[]
    for f in sorted((D/'blind-pred').glob('*.json')):
        i=int(f.stem);ts,syms=tr.m.sample(i,set())
        # Match only by target scope and visible peers, without consulting physical labels.
        def key(pcb,target,peers):return pcb,target,tuple(sorted(peers))
        visible={}
        for t in ts:
            others=[e for e in t['origin'] if e.rsplit('.',1)[0]!=t['target']]
            k=key(t['pcb'],t['target'],others)
            assert k not in visible
            visible[k]=dict(t,truth=[],origin=others)
        old=read(f)
        tasks=[visible[key(t['pcb'],t['target'],t['peers'])] for t in old]
        updated=apply(tasks,syms,[t['q'] for t in old])
        items.extend(dict(t,index=i,after=pred) for t,pred in zip(old,updated,strict=True))
    with (D/'blind-cases.csv').open(encoding='utf-8-sig') as src:
        for row,t in zip(csv.DictReader(src),items,strict=True):
            assert int(row['index'])==t['index'] and t['pcb']==row['pcb'] and t['target']==row['target'] and t['peers']==ast.literal_eval(row['peers'])
            t['origin']=ast.literal_eval(row['origin']);t['gold']=ast.literal_eval(row['gold'])
    changed=[t for t in items if t['q']!=t['after']]
    save('post-changes.csv',changed)
    for k in ('q','after'):
        m=metrics(items,k)
        print(k,m['hit'],m['issued'],m['full'],len(m['split']),m['conflict'])
    print('new hits',sum(t['after']==t['gold'] for t in changed),'lost',sum(t['q']==t['gold'] for t in changed))
if __name__=='__main__':main()
