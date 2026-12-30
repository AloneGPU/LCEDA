import json,sys,math,copy
import numpy as np
import shapely as sh
from shapely.geometry import Polygon, Point, LineString, box
from shapely.affinity import rotate
from shapely.ops import unary_union
from scipy.ndimage import distance_transform_edt, gaussian_filter1d
from scipy.optimize import minimize
from skimage.graph import MCP_Geometric

def pt(p): return p['x'],p['y']
def xy(p): return dict(x=round(float(p[0]),4),y=round(float(p[1]),4))
def path(t): return LineString(list(map(pt,t['points'])))
def copper(pad):
    w,h=pad['width']/2,pad['height']/2
    x,y=pt(pad)
    if pad['shape'] in ('oval','circle'):
        a,c=max(0,w-h),max(0,h-w)
        shape=LineString([(x-a,y-c),(x+a,y+c)]).buffer(min(w,h),quad_segs=96)
    else: shape=box(x-w,y-h,x+w,y+h)
    return rotate(shape,pad.get('rotation',0),origin=(x,y))

def solve(data):
    board=data['board']
    outline=Polygon(list(map(pt,board['outline'])))
    pads=data['pads']
    obstacles=data['obstacles']
    seed=data['seed']
    pair=data['pair']
    start,goal={},{}
    for n in pair:
        start[n]=next(p for p in pads if p.get('net')==n and p['layer']=='TOP' and not p.get('throughHole'))
        goal[n]=pt(next(p for p in pads if p.get('net')==n and p.get('throughHole') and p['shape']=='circle'))
    missing,sibling=pair
    trunk=max((t for t in seed['tracks'] if t['net']==sibling and t['layer']=='BOTTOM'),key=lambda t:path(t).length)
    w=trunk['widthMm']
    spacing=board['minSpaceMm']
    m=spacing+w/2
    sep=spacing+w
    via=next(v for v in seed['vias'] if v['net']==sibling)
    vias=[v for v in seed['vias'] if v['net']!=missing]
    tracks=[t for t in seed['tracks'] if t['net']!=missing and (t['net']!=sibling or t['layer']=='TOP')]
    padgeo=[(a,copper(a)) for a in pads]
    def clearances(n,layer,ts,vs):
        o=[]
        for t in ts:
            if t['net']!=n and (not layer or layer==t['layer']):
                o.append((path(t),t['widthMm']/2))
        o.extend((Point(pt(v)),v['outerMm']/2) for v in vs if v['net']!=n)
        o.extend((q,0) for a,q in padgeo if a.get('net')!=n and (not layer or a.get('throughHole') or a['layer']==layer))
        return o
    def valid(g,r,obs):
        return outline.contains(g) and g.distance(outline.boundary)>=r and all(g.distance(t)>=r+extra+spacing-1e-7 for t,extra in obs)
    # Fan out the missing SMD lead along its long axis toward the header.
    p=start[missing]
    angle=math.radians(p['rotation']+(90 if p['height']>p['width'] else 0))
    u=np.array([math.cos(angle),math.sin(angle)])
    if np.dot(u,np.subtract(goal[missing],pt(p)))<0:u=-u
    top=clearances(missing,'TOP',tracks+obstacles['tracks'],vias+obstacles['vias'])
    through=clearances(missing,None,tracks+obstacles['tracks'],vias+obstacles['vias'])
    for d in np.arange(max(p['height'],p['width'])/2+via['outerMm']/2+spacing,1.6,.025):
        loc=xy(np.array(pt(p))+u*d)
        if not valid(Point(pt(loc)),via['outerMm']/2,through):continue
        if not valid(LineString([pt(p),pt(loc)]),w/2,top):continue
        if Point(pt(loc)).distance(copper(p))<spacing+via['outerMm']/2:continue
        vias.append(dict(via,net=missing,**loc))
        tracks.append(dict(net=missing,layer='TOP',widthMm=w,points=[xy(pt(p)),loc]))
        break
    else:return
    # Rebuild the neighbour's lead if the grid cuts the next SMD pad.
    s=start[sibling]
    leads=[t for t in tracks if t['net']==sibling]
    if len(leads)!=1:return
    t=leads[0]
    obs=clearances(sibling,'TOP',tracks+obstacles['tracks'],vias+obstacles['vias'])
    if not valid(path(t),w/2,obs):
        theta=math.radians(s['rotation']+(90 if s['height']>s['width'] else 0))
        axis=np.array([math.cos(theta),math.sin(theta)])
        if np.dot(axis,np.subtract(pt(via),pt(s)))<0:axis=-axis
        for length in np.arange(.38,.8,.02):
            t['points']=[xy(pt(s)),xy(np.array(pt(s))+axis*length),xy(pt(via))]
            if valid(path(t),w/2,obs):break
        else:return
    launch={missing:pt(loc),sibling:pt(via)}
    # Centre the sampling lattice on a real two-trace bottleneck.
    slots=[]
    for t in obstacles['tracks']:
        if t['layer']!='BOTTOM' or path(t).distance(path(trunk))>1:continue
        for a,b in zip(t['points'],t['points'][1:]):
            if a['x']!=b['x']:continue
            for v in obstacles['vias']:
                if not min(a['y'],b['y'])<v['y']<max(a['y'],b['y']):continue
                l=a['x']+t['widthMm']/2+m
                h=v['x']-v['outerMm']/2-m
                slack=h-l-sep
                if .0008<slack<.06 and Point((l+h)/2,v['y']).distance(path(trunk))<sep:
                    slots.append((slack,l))
    if not slots:return
    slack,l=min(slots)
    pitch=(sep+slack/2)/12
    bounds=np.array(list(launch.values())+list(goal.values())+list(path(trunk).coords))
    lo,hi=bounds.min(axis=0)-2,bounds.max(axis=0)+2
    if np.prod((hi-lo)/pitch)>1600000:return
    origin=l+slack/4
    xs=origin+np.arange(math.floor((lo[0]-origin)/pitch),math.ceil((hi[0]-origin)/pitch))*pitch
    ys=np.arange(math.floor(lo[1]),hi[1],pitch)
    X,Y=np.meshgrid(xs,ys)
    def grid(p):return (round((p[1]-ys[0])/pitch),round((p[0]-xs[0])/pitch))
    def route(n,block,bias=0):
        cost=np.ones_like(X)+bias
        cost[block]=np.inf
        src,dst=grid(launch[n]),grid(goal[n])
        graph=MCP_Geometric(cost)
        dist,_=graph.find_costs([src],[dst])
        if not np.isfinite(dist[dst]):return
        cells=np.array(graph.traceback(dst))
        line=np.stack([xs[cells[:,1]],ys[cells[:,0]]],axis=1)
        line[0],line[-1]=launch[n],goal[n]
        return line
    # Slide only parallel segments generated for other target nets.
    def alternatives():
        yield tracks
        for i,t in enumerate(tracks):
            if t['layer']!='BOTTOM' or t['net'] in pair:continue
            for j in range(1,len(t['points'])-2):
                a,b=t['points'][j:j+2]
                if a['x']!=b['x'] or abs(a['y']-b['y'])<sep*4:continue
                if LineString([pt(a),pt(b)]).distance(path(trunk))>2*sep:continue
                for sign in [-1,1]:
                    alt=copy.deepcopy(tracks)
                    pts=alt[i]['points']
                    dx=round(sign*.35*sep,3)
                    for k,other in [(j,j-1),(j+1,j+2)]:
                        slope=(pts[k]['y']-pts[other]['y'])/(pts[k]['x']-pts[other]['x']) if pts[k]['x']!=pts[other]['x'] else 0
                        pts[k]=xy((pts[k]['x']+dx,pts[k]['y']+dx*slope))
                    if valid(path(alt[i]),t['widthMm']/2,clearances(t['net'],'BOTTOM',alt+obstacles['tracks'],vias+obstacles['vias'])):yield alt
    for turn,alt in enumerate(alternatives()):
        if turn>6:return
        objs={};mask={}
        for n in pair:
            objs[n]=clearances(n,'BOTTOM',alt+obstacles['tracks'],vias+obstacles['vias'])
            shape=unary_union([g.buffer(r+m+.00015,quad_segs=64) for g,r in objs[n]])
            sh.prepare(shape)
            mask[n]=sh.intersects_xy(shape,X,Y)|~sh.intersects_xy(outline.buffer(-m),X,Y)
        for first in pair[::-1]:
            second=next(n for n in pair if n!=first)
            ref=route(first,mask[first])
            if ref is None:continue
            ids=np.zeros_like(X,dtype=int)
            for i,p in enumerate(ref):ids[grid(p)]=i+1
            idx=distance_transform_edt(ids==0,return_distances=False,return_indices=True)
            k=ids[tuple(idx)]-1
            tx,ty=np.gradient(gaussian_filter1d(ref,8,axis=0),axis=0).T
            offset=(tx[k]*(Y-ref[k,1])-ty[k]*(X-ref[k,0]))/np.maximum(1e-8,np.hypot(tx[k],ty[k]))
            sign=1 if launch[first][1]<launch[second][1] else -1
            one=route(first,mask[first],np.maximum(0,2.2*sep+offset*sign)*40)
            block=LineString(one).buffer(sep+.0001,quad_segs=64)
            two=route(second,mask[second]|sh.intersects_xy(block,X,Y))
            if two is None:continue
            for tol in [.13,.09,.065]:
                result=optimize([one,two],[objs[first],objs[second]],m,sep,tol)
                if result is None:continue
                new=alt+[dict(net=n,widthMm=w,layer='BOTTOM',points=list(map(xy,line))) for n,line in zip([first,second],result)]
                if not all(valid(path(t),t['widthMm']/2,clearances(t['net'],t['layer'],new+obstacles['tracks'],vias+obstacles['vias'])) for t in new):continue
                if not all(valid(Point(pt(v)),v['outerMm']/2,clearances(v['net'],None,new+obstacles['tracks'],vias+obstacles['vias'])) for v in vias):continue
                for key,items in [('track',new),('via',vias)]:
                    for i,t in enumerate(items):t['id']=f'local-{key}-{i}'
                return dict(tracks=new,vias=vias)
def optimize(paths,obstacles,m,sep,tol):
    seeds=[]; nearby=[]
    for line,obs in zip(paths,obstacles):
        curve=LineString(line).simplify(tol)
        points=np.array(curve.coords)
        new=[points[0]]
        for a,b in zip(points,points[1:]):
            count=math.ceil(np.linalg.norm(b-a)/2.7) if np.min(abs(b-a))>.04 else 1
            new.extend(np.linspace(a,b,count+1)[1:])
        seeds.append(np.array(new))
        nearby.append([(g,r) for g,r in obs if g.distance(curve)<r+m+.6])
    if sum(map(len,seeds))>55:return
    z=np.vstack([q[1:-1] for q in seeds]).ravel()
    def decode(q):
        return [np.vstack([p[0],s,p[-1]]) for p,s in zip(seeds,np.split(q.reshape(-1,2),[len(seeds[0])-2]))]
    def constraints(q):
        res=[];segs=[]
        for line,obs in zip(decode(q),nearby):
            dt=np.diff(line,axis=0);ln=np.linalg.norm(dt,axis=1)
            res.extend([ln-.505,np.maximum(2.99-ln,.035-np.min(abs(dt),axis=1)),(dt[:-1]*dt[1:]).sum(axis=1)-.12*ln[:-1]*ln[1:]])
            sg=sh.linestrings(np.stack([line[:-1],line[1:]],axis=1))
            segs.append(sg)
            gs,rs=map(np.array,zip(*obs))
            res.append((sh.distance(sg[:,None],gs)-rs-m-.0004).ravel())
        res.append((sh.distance(segs[0][:,None],segs[1])-sep-.0004).ravel())
        return np.concatenate(res)
    result=minimize(lambda q:np.sum((q-z)**2),z,method='SLSQP',constraints=[dict(type='ineq',fun=constraints)],options=dict(maxiter=35,ftol=1e-7))
    if min(constraints(result.x))>=-1e-6:return decode(result.x)

if __name__=='__main__':
    print(json.dumps(solve(json.load(sys.stdin))))
