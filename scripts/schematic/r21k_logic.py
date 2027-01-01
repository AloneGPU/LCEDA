"""Offline logic direction constraints. No net labels, target pin truth or target fan-in."""
from collections import defaultdict,Counter
from r21j_assign import allocate_grouped

# TI CD4011B, SN74HC161. Require the complete independent symbol layout.
NAND=dict(zip(map(str,range(1,15)),'A B J K C D VSS E F L M G H VDD'.split()))
COUNT=dict(zip(map(str,range(1,17)),'CLR# CLK A B C D ENP GND LOAD# ENT QD QC QB QA RCO VCC'.split()))
GATES=(('1','2'),('5','6'),('8','9'),('12','13'))
OUTPUTS={'3','4','10','11'}
def parts(syms):
    table={}
    for scope,cs in syms.items():
        if len(cs)!=1:continue
        c=cs[0]
        names={p['number']:p['name'] for p in c['pins']}
        if len(names)!=len(c['pins']):continue
        if c['name'] in ('CD4011BE','CD4011B') and names==NAND:table[scope]='nand'
        if c['name'] in ('SN74HC161N','SN74HC161') and names==COUNT:table[scope]='counter'
    return table

def peer_contract(scope,origin,table):
    # Discard every target terminal before looking up any peer.
    peers=[]
    for endpoint in origin:
        ref,_,pin=endpoint.rpartition('.')
        if ref==scope[2]:continue
        part=table.get((*scope[:2],ref))
        if part=='counter' and COUNT.get(pin) in ('QA','QB','QC','QD'):
            peers.append(('driver',ref,COUNT[pin]))
        elif part=='nand' and pin in OUTPUTS:peers.append(('driver',ref,None))
        elif (part=='nand' and NAND.get(pin) in tuple('ABCDEFGH')) or (part=='counter' and COUNT.get(pin)=='LOAD#'):
            peers.append(('sink',ref,None))
        else:peers.append(('unknown',ref,None))
    return peers

def solve(rows,groups,table,temp,allow_hypothesis=False):
    grouped=dict(groups)
    work=[dict(r,blocked=list(r['blocked'])) for r in rows]
    by=defaultdict(list)
    for i,row in enumerate(work):
        if table.get(row['scope'])=='nand':by[row['scope']].append(i)
    for scope,ids in by.items():
        # A counter-to-gate ordering is only a hypothesis, never part of the safe result.
        drivers={}
        sinks=[]
        for i in ids:
            peers=work[i]['peers']
            src=[(ref,bit) for role,ref,bit in peers if role=='driver']
            if len(src)==1 and src[0][1] and all(p[0]!='unknown' for p in peers):
                drivers[i]=src[0]
            elif peers and all(p[0]=='sink' for p in peers):sinks.append(i)
        full=(allow_hypothesis and len(ids)==8 and len(drivers)==len(sinks)==4 and
              len({ref for ref,_ in drivers.values()})==1 and
              {n for _,n in drivers.values()}=={'QA','QB','QC','QD'} and
              all(set(work[i]['pins'])==set(NAND)-{'7','14'} for i in ids))
        if full:grouped[scope]={**groups.get(scope,{}),**{'gate'+str(j):list(pair) for j,pair in enumerate(GATES)}}
        for i in ids:
            row=work[i]
            # No proof of which gate inputs are tied. Don't allocate a fragment.
            allowed=OUTPUTS if i in sinks else set()
            if full and i in drivers:
                allowed=set(GATES[ord(drivers[i][1][-1])-ord('A')])
            row['blocked']=[bad or pin not in allowed for pin,bad in zip(row['pins'],row['blocked'],strict=True)]
    choices=allocate_grouped(work,grouped,topk=0,score_temp=temp)
    seen=Counter((row['scope'],n) for row,p in zip(rows,choices,strict=True) for n in p or [])
    assert max(seen.values(),default=0)<=1
    return choices

