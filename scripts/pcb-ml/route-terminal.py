"""Resolve a remaining two-terminal signal using an obstacle-derived, two-face search."""
import sys
import json
import math
from importlib import import_module
import numpy as np
import shapely as sh
from shapely.geometry import Point, LineString, Polygon, box
from skimage.graph import MCP_Geometric

geo = import_module('route-paired-lanes')
pt, xy, copper, path = geo.pt, geo.xy, geo.copper, geo.path


def solve(data):
    board,seed,net=data['board'],data['seed'],data['net']
    pads=[p for p in data['pads'] if p.get('net')==net]
    if len(pads)!=2:return
    w=data['width']
    via=data['diameter']
    gap=board['minSpaceMm']+.00035
    outline=Polygon(list(map(pt,board['outline'])))
    if not outline.is_valid:return
    a,b=map(pt,pads)
    lo=np.minimum(a,b)-4
    hi=np.maximum(a,b)+4
    step=max(.023,math.sqrt(np.prod(hi-lo)/1000000))
    if step>.06:return
    xs=np.arange(lo[0],hi[0],step)
    ys=np.arange(lo[1],hi[1],step)
    region=box(*lo,*hi).buffer(2)
    obs=[]
    def add(g,r,layer):
        if region.intersects(g):obs.append((g,r,layer))
    for t in data['obstacles']['tracks']+seed['tracks']:
        if t['net']!=net:add(path(t),t['widthMm']/2,t['layer'])
    for v in data['obstacles']['vias']+seed['vias']:
        if v['net']!=net:add(Point(pt(v)),v['outerMm']/2,None)
    for p in data['pads']:
        if not region.intersects(Point(pt(p)).buffer(max(p['width'],p['height']))):continue
        add(copper(p),0,'PAD' if p.get('net')==net else None if p.get('throughHole') else p['layer'])
    layers=['TOP',None,'BOTTOM']
    masks=[]
    for l in layers:
        r=via/2 if l is None else w/2
        safe=outline.buffer(-max(.5 if not l else 0,r+gap))
        sh.prepare(safe)
        mask=~sh.intersects_xy(safe,xs[None,:],ys[:,None])
        for g,extra,layer in obs:
            if l and layer and layer!=l:continue
            z=g.buffer(extra+r+gap,quad_segs=32)
            x,y,u,v=z.bounds
            i,j=xs.searchsorted([x,u+1e-6])
            k,h=ys.searchsorted([y,v+1e-6])
            if i<j and k<h:
                sh.prepare(z)
                mask[k:h,i:j]|=sh.intersects_xy(z,xs[None,i:j],ys[k:h,None])
        masks.append(mask)
    masks[1]|=masks[0]|masks[2]
    cost=np.where(np.stack(masks),np.inf,1.)
    cost[1]*=2/step
    directions=[[0,y,x] for x in range(-1,2) for y in range(-1,2) if x or y]+[[1,0,0],[-1,0,0]]
    router=MCP_Geometric(cost,offsets=directions)
    def ends(p):
        x,y=np.rint((np.array(pt(p))-lo)/step).astype(int)
        return [(l,y,x) for l in (0,2) if (p.get('throughHole') or p['layer']==layers[l]) and not masks[l][y,x]]
    starts,goals=map(ends,pads)
    if not starts or not goals:return
    dist,_=router.find_costs(starts,goals,find_all_ends=False)
    target=min(goals,key=lambda p:dist[p])
    if not np.isfinite(dist[target]):return
    cells=router.traceback(target)
    paths=[];vias=[];cur=[]
    for l,y,x in cells:
        q=(xs[x],ys[y])
        if l==1:
            if not cur or cur[-1]!=q:return
            paths.append((side,cur))
            vias.append(dict(net=net,**xy(q),outerMm=via,drillMm=data['drill']))
            cur=[]
        else:
            if not cur and vias and math.dist(q,pt(vias[-1]))>.0001:return
            side=layers[l]
            cur.append(q)
    paths.append((side,cur))
    if len(vias)>2 or any(len(line)<2 for _,line in paths):return
    paths[0][1][0]=a
    paths[-1][1][-1]=b
    tracks=[]
    for layer,pts in paths:
        for tol in [.24,.13,.07,.035,.015,.005]:
            line=LineString(pts).simplify(tol)
            p=list(map(xy,line.coords))
            g=LineString(list(map(pt,p)))
            if not outline.buffer(-w/2-gap).contains(g):continue
            if any(g.distance(q)<r+w/2+gap-.0002 for q,r,l in obs if not l or l==layer):continue
            tracks.append(dict(net=net,widthMm=w,layer=layer,points=p))
            break
        else:return
    for i,v in enumerate(vias):
        if any(Point(pt(v)).distance(q)<r+via/2+gap-.0002 for q,r,l in obs):return
        if any(math.dist(pt(v),pt(u))<via+gap for u in vias[:i]):return
    for key,items in [('tracks',tracks),('vias',vias)]:
        for i,t in enumerate(items):t['id']=f'escape-{key}-{i}'
        seed[key]=[t for t in seed[key] if t['net']!=net]+items
    return seed

if __name__=='__main__':print(json.dumps(solve(json.load(sys.stdin))))
