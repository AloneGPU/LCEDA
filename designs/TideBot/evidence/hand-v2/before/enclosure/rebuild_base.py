"""Rebuild the base from the measured board layout. The existing prism lid is preserved."""
from pathlib import Path
import json,struct,collections
import cadquery as cq
p=Path(__file__).parent
spec=json.loads((p/'spec.json').read_text('utf8'))
outer=spec['outer']; params=spec['params']
X,Y,H=[outer[k] for k in ('lengthXMm','widthYMm','baseHeightZMm')]
t=params['bottomMm']; w=params['wallMm']; st=spec['inner']['bottomHeadroomMm']
ox=(X-spec['board']['widthMm'])/2; oy=(Y-spec['board']['heightMm'])/2
def box(x,y,z,l,b,h):
 return cq.Solid.makeBox(l,b,h,(x,y,z))
base=box(0,0,0,X,Y,H).cut(box(w,w,t,X-2*w,Y-2*w,H))
for m in spec['mountingHoles']:
 x=ox+m['xMm'];y=oy+m['yMm']
 base=base.fuse(cq.Solid.makeCylinder(m['bossOuterDiaMm']/2,st+.1,(x,y,t-.1)))
 base=base.cut(cq.Solid.makeCylinder(m['holeDiaMm']/2-.15,st+.1,(x,y,t)))
for c in spec['cutouts']:
 side=c['side'];a=c['widthMm'];b=c['heightMm'];z=t+st+c['zBottomMm'];v=c['offsetMm']-a/2
 if side in ('front','back'):
  tool=box(ox+v,-1 if side=='front' else Y-w-1,z,a,w+2,b)
 else:
  tool=box(-1 if side=='left' else X-w-1,oy+v,z,w+2,a,b)
 base=base.cut(tool)
base=base.clean()
assert base.isValid() and len(base.Solids())==1
base.exportStep(str(p/'base.step'))
base.exportStl(str(p/'base.stl'),tolerance=.03,angularTolerance=.14)
def mesh(name):
 buf=(p/name).read_bytes()
 assert 84+50*struct.unpack_from('<I',buf,80)[0]==len(buf)
 return list(struct.iter_unpack('<12fH',buf[84:]))
def validate(rows):
 edges=collections.Counter();triangles=set()
 for r in rows:
  points=(r[3:6],r[6:9],r[9:12]);key=tuple(sorted(points))
  assert len(set(points))==3 and key not in triangles
  triangles.add(key)
  for a,b in zip(points,points[1:]+points[:1]):edges[(a,b)]+=1
 assert all(n==1 and edges[b,a]==1 for (a,b),n in edges.items())
 print(len(rows),'triangles, opposite paired edges, no duplicates')
b=mesh('base.stl');l=mesh('lid.stl')
validate(b);validate(l)
with (p/'preview.stl').open('wb') as out:
 out.write(bytes(80)+struct.pack('<I',len(b)+len(l)))
 for rows,dz in ((b,0),(l,H-2.4+6)):
  for r in rows:
   a=list(r)
   for i in (5,8,11):a[i]+=dz
   out.write(struct.pack('<12fH',*a))
validate(mesh('preview.stl'))
print('PCB top',t+st+spec['board']['thicknessMm'],'mm, port bottom',z,'mm')
