import json,sys,math
import numpy as np
import shapely as sh
from shapely.geometry import Point, Polygon
from scipy.optimize import minimize
from importlib import import_module
geometry=import_module('route-paired-lanes')
pt,xy,copper,path=geometry.pt,geometry.xy,geometry.copper,geometry.path

def solve(data):
    seed=data['seed']
    board=data['board']
    outline=Polygon(list(map(pt,board['outline'])))
    ts,vs=seed['tracks'],seed['vias']
    clearance=board['minSpaceMm']+.0006
    bad=[v for v in vs if v['outerMm']-v['drillMm']<.2-1e-7]
    if not bad or len(bad)>4:return
    center=Point(pt(bad[0]))
    movable=[v for v in vs if center.distance(Point(pt(v)))<1.2]
    if len(movable)>5:return
    tracks=[t for t in ts if center.distance(path(t))<1.6]
    # Allow a local dogleg around neighbouring vias.
    for t in tracks:
        new=[]
        for a,b in zip(t['points'],t['points'][1:]):
            new.append(a)
            if math.dist(pt(a),pt(b))>1 and t['layer']=='BOTTOM':
                new.append(xy(np.mean([pt(a),pt(b)],axis=0)))
        t['points']=new+[t['points'][-1]]
    variables=list({pt(v):None for v in movable})
    pins={pt(v) for v in vs if v not in movable}
    for t in ts:
        pins.update([pt(t['points'][0]),pt(t['points'][-1])])
    for t in tracks:
        for p in t['points'][1:-1]:
            if pt(p) not in pins and center.distance(Point(pt(p)))<1.15 and pt(p) not in variables: variables.append(pt(p))
    if len(variables)>28:return
    # Each occurrence shares its variable, including endpoints on different layers.
    lookup={p:i for i,p in enumerate(variables)}
    z=np.array(variables).ravel()
    fixed=data['obstacles']
    obs=[]
    def add(g,net,r,layer,pad=False):
        if g.distance(center)<3+r:obs.append((g,net,r,layer,pad))
    for t in fixed['tracks']+[t for t in ts if t not in tracks]:add(path(t),t['net'],t['widthMm']/2,t['layer'])
    for v in fixed['vias']+[v for v in vs if v not in movable]:add(Point(pt(v)),v['net'],v['outerMm']/2,None)
    for a in data['pads']:
        if center.distance(Point(pt(a)))>3+a['width']+a['height']:continue
        add(copper(a),a.get('net'),0,None if a.get('throughHole') else a['layer'],True)
    radii=[max(v['outerMm'],v['drillMm']+.2032)/2 for v in movable]
    meta=[(v['net'],r,None) for v,r in zip(movable,radii)]
    legs=[];corners=[]
    def index(p):
        if pt(p) not in lookup:
            lookup[pt(p)]=len(variables);variables.append(pt(p))
        return lookup[pt(p)]
    for t in tracks:
        nodes=list(map(index,t['points']))
        for a,b in zip(nodes,nodes[1:]):
            if min(a,b)<len(z)//2:
                legs.append([a,b]);meta.append((t['net'],t['widthMm']/2,t['layer']))
            else:add(sh.LineString([variables[a],variables[b]]),t['net'],t['widthMm']/2,t['layer'])
        corners.extend((a,b,c) for a,b,c in zip(nodes,nodes[1:],nodes[2:]) if min(a,b,c)<len(z)//2)
    initial=np.array(variables)
    def points(q):
        p=initial.copy()
        p[:len(q)//2]=q.reshape(-1,2)
        return p
    def shapes(p):
        return np.concatenate([sh.points(p[:len(movable)]),sh.linestrings(p[legs])])
    old=shapes(initial)
    pairs=[];against=[]
    for i,(net,r,layer) in enumerate(meta):
        for j,(g,n,s,l,pad) in enumerate(obs):
            if layer and l and l!=layer:continue
            if net==n and not (pad and not layer):continue
            if old[i].distance(g)<r+s+clearance+.55:against.append((i,j,r+s+clearance))
        for j,(n,s,l) in enumerate(meta[:i]):
            if (layer and l and layer!=l) or net==n:continue
            if old[i].distance(old[j])<r+s+clearance+1:pairs.append((i,j,r+s+clearance))
    f=np.array([o[0] for o in obs])
    def args(rows):
        a,b,c=np.asarray(rows).reshape(-1,3).T
        return a.astype(int),b.astype(int),c
    i,j,r=args(pairs); a,b,h=args(against)
    def constraints(q):
        p=points(q)
        g=shapes(p)
        out=[sh.distance(g[i],g[j])-r,sh.distance(g[a],f[b])-h]
        if corners:
            delta=np.diff(p[corners],axis=1)
            lens=np.linalg.norm(delta,axis=2)
            out.extend([np.sum(delta[:,0]*delta[:,1],axis=1)-.02*lens.prod(axis=1),lens.ravel()-.009])
        return np.concatenate(out)
    res=minimize(lambda q:np.sum((q-z)**2),z,bounds=list(zip(z-.33,z+.33)),method='SLSQP',constraints=[dict(type='ineq',fun=constraints)],options=dict(maxiter=120,ftol=1e-8))
    if min(constraints(res.x))<-.0001:return
    p=points(res.x).round(4)
    if min(constraints(p.ravel()[:len(z)]))<-.0003:return
    if not all(outline.contains(g) and g.distance(outline.boundary)>meta[k][1]+clearance for k,g in enumerate(shapes(p))):return
    for v,radius in zip(movable,radii):
        v.update(xy(p[lookup[pt(v)]]),outerMm=round(2*radius,4))
    for t in tracks:t['points']=[xy(p[lookup[pt(v)]]) for v in t['points']]
    return dict(tracks=ts,vias=vs)

if __name__=='__main__':print(json.dumps(solve(json.load(sys.stdin))))
