"""EPRO2 paired evidence, not an ERC or complete netlist. No writes to source archives."""
import json,subprocess,zipfile,io,hashlib,re,math
from collections import Counter,defaultdict
from pathlib import Path
root=Path('.cache')
out=root/'r21k'
deny=re.compile(r'智慧交通|51.*最小|最小.*51')
def documents(raw):
    docs={}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        name,=[n for n in z.namelist() if n.endswith('.epru')]
        assert not deny.search(name) and z.getinfo(name).file_size<150000000
        for line in z.read(name).decode('utf-8-sig').splitlines():
            if not line.strip():continue
            header,value=line.split('||',1)
            value=value.removesuffix('|')
            h=json.loads(header)
            data=json.loads(value) if value else None
            t=h['type']
            if t=='DOCHEAD':
                k=(data['docType'],data['uuid'])
                assert k not in docs
                docs[k]=doc=defaultdict(dict)
            elif t in ('META','COMPONENT','ATTR','PIN','PAD','PAD_NET','WIRE','LINE','POLY','FILL','ARC','RECT','CIRCLE','STRING'):
                if data is None:
                    doc[t].pop(h['id'],None)
                    continue
                assert h['id'] not in doc[t] and isinstance(data,dict)
                doc[t][h['id']]=data
    return docs
def attrs(doc):
    results=defaultdict(dict)
    for v in doc['ATTR'].values():
        k={'Pin Number':'NUMBER','Pin Name':'NAME'}.get(v['key'],v['key'])
        if k not in ('Designator','Unique ID','Device','Symbol','Footprint','NUMBER','NAME','Pin Type'):continue
        fields=results[v['parentId']]
        if k in fields and fields[k]!=v.get('value'):
            fields['_conflict']=True
        fields[k]=v.get('value')
    return results
def meta(doc):
    values=doc['META']
    if not values:return {}
    if len(values)!=1:raise ValueError('nonunique metadata')
    return next(iter(values.values()))
def extract_all(raw):
    docs=documents(raw)
    paired=defaultdict(lambda:defaultdict(list))
    for (kind,uid),doc in docs.items():
        if kind in ('SCH','PCB') and meta(doc).get('board'):
            paired[meta(doc)['board']][kind].append(uid)
    for board,sets in sorted(paired.items()):
        if len(sets['SCH'])!=1 or len(sets['PCB'])!=1:continue
        sid,pid=sets['SCH'][0],sets['PCB'][0]
        if not docs['PCB',pid]['COMPONENT']:continue
        yield one_board(docs,board,sid,pid)
def one_board(docs,board,sch,pcbid):
    pcb=docs['PCB',pcbid]
    export={}
    pages=[doc for (t,_),doc in docs.items() if t=='SCH_PAGE' and meta(doc)['schematic']==sch]
    assert pages
    pfields=attrs(pcb)
    pads=defaultdict(dict)
    conflicts=set(); raw_counts=Counter()
    for k,v in pcb['PAD_NET'].items():
        tag,cid,n,pid=json.loads(k)
        assert tag=='PAD_NET'
        if v['padNet']:raw_counts[v['padNet']]+=1
        if pid in pads[cid]:
            conflicts.add(cid)
            continue
        pads[cid][pid]=(str(n),v.get('padNet'))
    refs=defaultdict(list)
    for k,c in pcb['COMPONENT'].items():
        a=pfields[k]
        if a.get('Designator'):refs[a['Designator']].append((k,c,a))
    bound=[]
    physical=raw_counts
    inventory={}
    fallback=0
    wires=Counter()
    seen=Counter()
    for pg in pages:
        for fields in attrs(pg).values():
            if fields.get('Designator'):seen[fields['Designator']]+=1
    for page,pg in enumerate(pages):
        fields=attrs(pg)
        point=lambda x,y:(page,round(x,5),round(y,5))
        edges=defaultdict(set)
        for l in pg['LINE'].values():
            if l.get('lineGroup') not in pg['WIRE']:continue
            a,b=point(l['startX'],l['startY']),point(l['endX'],l['endY'])
            if a!=b:edges[a].add(b);edges[b].add(a)
        labels=defaultdict(set)
        for v in pg['ATTR'].values():
            name=v.get('value')
            if not isinstance(name,str) or not name.strip():continue
            parent=v.get('parentId')
            if v['key']=='NET' and parent in pg['WIRE']:
                for l in pg['LINE'].values():
                    if l.get('lineGroup')==parent:labels[point(l['startX'],l['startY'])].add(name)
            if v['key']!='Global Net Name' or parent not in pg['COMPONENT']:continue
            sym=docs.get(('SYMBOL',fields[parent].get('Symbol')))
            if not sym or meta(sym).get('docType')!=18 or len(sym['PIN'])!=1:continue
            pin=next(iter(sym['PIN'].values()))
            if (pin.get('x'),pin.get('y'))!=(0,0):continue
            inst=pg['COMPONENT'][parent]
            labels[point(inst['x'],inst['y'])].add(name)
        for cid,c in pg['COMPONENT'].items():
            a=fields[cid]
            ref=a.get('Designator')
            if not ref or seen[ref]!=1 or len(refs[ref])!=1:continue
            k,obj,pa=refs[ref][0]
            if k in conflicts:continue
            if a.get('_conflict') or pa.get('_conflict'):continue
            if (a.get('Unique ID') or '')!=(obj['attrs'].get('Unique ID') or ''):continue
            dev=a.get('Device')
            if not dev or dev!=pa.get('Device') or ('DEVICE',dev) not in docs:continue
            info=meta(docs['DEVICE',dev])['attributes']
            fp=a.get('Footprint') or info.get('Footprint')
            sid=a.get('Symbol') or info.get('Symbol')
            if not fp or fp!=pa.get('Footprint') or ('FOOTPRINT',fp) not in docs or ('SYMBOL',sid) not in docs:continue
            geom=docs['FOOTPRINT',fp]['PAD']
            # Skip only demonstrable non-pad graphics with no terminal number or net.
            for pid,(n,net) in list(pads[k].items()):
                if not n and not net and pid not in geom and any(pid in docs['FOOTPRINT',fp][kind] for kind in ('POLY','FILL','LINE','ARC','RECT','CIRCLE','STRING')):
                    del pads[k][pid]
            if not geom or geom.keys()!=pads[k].keys() or any(str(v['num'])!=pads[k][pid][0] for pid,v in geom.items()):continue
            sym=docs['SYMBOL',sid]
            sa=attrs(sym)
            pins=[(sa[key],p) for key,p in sym['PIN'].items() if p['partId']==c['partId']]
            if not pins or len(pins)!=len(geom) or any(a.get('_conflict') or not a.get('NUMBER') for a,p in pins):continue
            slots={num:net for num,net in pads[k].values()}
            if len(slots)!=len(pins) or {str(a['NUMBER']) for a,p in pins}!=slots.keys():continue
            if c['rotation'] not in [0,90,180,270]:continue
            if not a.get('Unique ID'):fallback+=1
            inventory[ref]=dict(uid=a.get('Unique ID'),instanceId=cid,designator=ref,symbol=sid,part=c['partId'],footprintId=fp,
                lcscPart=info.get('Supplier Part'),name=info.get('Manufacturer Part') or meta(docs['DEVICE',dev]).get('title'),
                footprint=meta(docs['FOOTPRINT',fp]).get('title'),pins=[])
            pageid,=[k for (t,k),v in docs.items() if t=='SCH_PAGE' and v is pg]
            ang=-math.radians(c['rotation'])
            for f,p in pins:
                x,y=p['x'],p['y']
                q=point(c['x']+(-1 if c['isMirror'] else 1)*(x*math.cos(ang)-y*math.sin(ang)),c['y']+x*math.sin(ang)+y*math.cos(ang))
                stack=[q];visited=set()
                while stack:
                    nxt=stack.pop()
                    if nxt in visited:continue
                    visited.add(nxt)
                    stack.extend(edges.get(nxt,()))
                num=str(f['NUMBER'])
                inventory[ref]['pins'].append(dict(number=num,name=f.get('NAME'),type=f.get('Pin Type')))
                names=set().union(*(labels[pt] for pt in visited))
                cluster=('global',next(iter(names))) if len(names)==1 else min(visited) if q in edges and not names else None
                bound.append(dict(page=pageid,ref=ref,num=num,name=f.get('NAME'),net=slots[num],cluster=cluster,ambiguous=len(names)>1))
        wires.update(pages=1,wires=len(pg['WIRE']))
    clusters=defaultdict(list)
    for p in bound:
        if p['cluster']:clusters[p['cluster']].append(p)
    direct=[g for g in clusters.values() if len({p['ref'] for p in g})>1]
    valid=[g for g in direct if g[0]['net'] and len({p['net'] for p in g})==1]
    if export is not None:
        export.update(pcb=pcbid,bound=bound,inventory=inventory,valid=[g for g in valid if len(g)==physical[g[0]['net']]])
    export.update(conflictingComponents=len(conflicts),board=board,fallback=fallback,cross=sum(len({p['page'] for p in g})>1 for g in valid),**wires,components=len(pcb['COMPONENT']),paired=len({p['ref'] for p in bound}),pins=len(bound),direct=len(direct),consistent=len(valid),groups=direct)
    return export


