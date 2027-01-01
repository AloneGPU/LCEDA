"""Pre-wiring device policies promoted from the retired T2q review."""
from collections import defaultdict,Counter
import json
from r21m_data import b,read
from r21r_quality import norm
from pathlib import Path
KB=read(Path(__file__).with_name('knowledge-r21q-addendum.json'))

def apply(ts,syms,pred):
    owners=defaultdict(list);result=[]
    for j,t in enumerate(ts):
        scope=t['board'],t['pcb'],t['target']
        sy=syms.get(scope,[])
        answer=pred[j] or []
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


