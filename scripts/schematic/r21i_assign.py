"""Offline single-terminal recommendations. Never sees truth, net names or origin IDs."""
from collections import defaultdict
import numpy as np
from scipy.optimize import linear_sum_assignment

def allocate(rows):
    groups=defaultdict(list)
    for i,r in enumerate(rows):
        groups[r['scope']].append(i)
    ans=[None]*len(rows)
    for indices in groups.values():
        slots=sorted({n for i in indices for n in rows[i]['pins']})
        pos={n:j for j,n in enumerate(slots)}
        k=len(slots)
        cost=np.full((len(indices),k+len(indices)),np.inf)
        for j,i in enumerate(indices):
            r=rows[i]
            assert len(set(r['pins']))==len(r['pins'])
            # Private abstention, no obligation to fill a package.
            cost[j,k+j]=0
            valid=[]
            for n,s,role,blocked in zip(r['pins'],r['scores'],r['roles'],r['blocked'],strict=True):
                if blocked or not np.isfinite(s):continue
                peer=r['peer']
                if (peer,role) in {('ground','supply'),('supply','ground'),('dp','dm'),('dm','dp'),('SCL','SDA'),('SDA','SCL')}:continue
                link=(peer,role) in {('TX','RX'),('RX','TX')} or (peer==role and role in ('SCL','SDA','SWCLK','SWDIO','MISO','MOSI','SCK','dp','dm','ground'))
                valid.append((pos[n],s+int(link)))
            if not valid:continue
            # Only compete within the leading three, discarding unresolved boundary ties.
            vals=sorted((v for _,v in valid),reverse=True)
            for col,value in valid:
                if len(vals)>3 and value<=vals[3]+1e-8:continue
                cost[j,col]=-(1+np.exp(max(-30.,value-vals[0])))
        a,b=linear_sum_assignment(cost)
        best=cost[a,b].sum()
        for j,col in zip(a,b):
            if col>=k:continue
            saved=cost[j,col]
            cost[j,col]=np.inf
            alt=linear_sum_assignment(cost)
            if cost[alt].sum()>best+1e-7:ans[indices[j]]=slots[col]
            cost[j,col]=saved
    return ans




