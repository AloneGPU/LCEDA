"""Local STEP worker. One job per process. Input and output paths are fixed by the server."""
import json
import math
import sys
from pathlib import Path
import cadquery as cq

params = json.load(sys.stdin)
job = params['operation']
def read_step(name):
    roots = cq.importers.importStep(name).vals()
    if not roots:
        raise ValueError('NO_SOLID')
    return roots[0] if len(roots) == 1 else cq.Compound.makeCompound(roots)


source = read_step('source.step')
bb = source.BoundingBox()
if not source.Solids() or not all(math.isfinite(d) and 0 < d < 5000 for d in (bb.xlen, bb.ylen, bb.zlen)):
    raise ValueError('NO_SOLID')

def value(key, low, high):
    n = params.get(key)
    if type(n) not in (float, int) or not low <= n <= high:
        raise ValueError('INVALID_' + key)
    return n

def box(x, y, z, dx, dy, dz):
    return cq.Solid.makeBox(dx, dy, dz, cq.Vector(x,y,z))

def export_checked(shape, name):
    if not shape.isValid() or not shape.Solids():
        raise ValueError('INVALID_SHAPE')
    shape.exportStep(name+'.step')
    saved = read_step(name+'.step')
    if not saved.isValid() or len(saved.Solids()) != len(shape.Solids()) or not math.isclose(saved.Volume(),shape.Volume(),rel_tol=0.00001):
        raise ValueError('READBACK_FAILED')
    return saved

shape = source
if job == 'enclosure':
    wall = value('wall',0.5,15)
    gap = value('gap',0.1,50)
    bottom = value('bottom',0.5,15)
    top = value('top',0.5,15)
    x,y,z = bb.xmin-gap-wall, bb.ymin-gap-wall, bb.zmin-gap-bottom
    dx,dy,dz = bb.xlen+2*(wall+gap), bb.ylen+2*(wall+gap), bb.zlen+2*gap+bottom
    base = box(x,y,z,dx,dy,dz).cut(box(x+wall,y+wall,z+bottom,dx-2*wall,dy-2*wall,dz))
    lid = box(x,y,z+dz,dx,dy,top)
    base = export_checked(base, 'base')
    lid = export_checked(lid, 'lid')
    shape = export_checked(cq.Compound.makeCompound([base,lid]),'model')
elif job == 'bore':
    x = bb.xmin + value('x',0,bb.xlen)
    y = bb.ymin + value('y',0,bb.ylen)
    radius = value('diameter',0.2,200)/2
    if min(x-bb.xmin,bb.xmax-x,y-bb.ymin,bb.ymax-y) <= radius:
        raise ValueError('EDGE')
    if len(source.Solids()) != 1:
        raise ValueError('SINGLE_PART')
    cut = source.cut(cq.Solid.makeCylinder(radius,bb.zlen+2,cq.Vector(x,y,bb.zmin-1)))
    if source.Volume() - cut.Volume() < 0.0001 or len(cut.Solids()) != 1:
        raise ValueError('NO_CUT')
    shape = export_checked(cut,'model')
elif job != 'inspect':
    raise ValueError('UNKNOWN_OPERATION')
b = shape.BoundingBox()
shape.exportStl('preview.stl',tolerance=0.08,angularTolerance=0.35,relative=False)
if Path('preview.stl').stat().st_size < 134:
    raise ValueError('EMPTY_MESH')
print(json.dumps(dict(size=[round(v,4) for v in (b.xlen,b.ylen,b.zlen)],
                      solids=len(shape.Solids()), operation=job)))
