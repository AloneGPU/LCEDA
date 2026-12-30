import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { listSessions } from '../../../../src/lib/lcedaExecutor.ts';

const PCB_ID = 'd5189daa2e8f9f1c';
const OUT_DIR = path.resolve('designs/TideBot/evidence/s3-v2');
const ENC_DIR = path.resolve('designs/TideBot/enclosure');
fs.mkdirSync(ENC_DIR, { recursive: true });

const sessRes = await listSessions();
const SESSION_ID = sessRes?.sessions?.[0]?.sessionId;
if (!SESSION_ID) throw new Error('No live EasyEDA Pro session found');
console.log('USING SESSION:', SESSION_ID);

// 1. Live capture PCB1 -> robot-pcb-capture.json
const capResp = await fetch('http://127.0.0.1:3102/api/live/capture', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: SESSION_ID,
    expectedDocument: PCB_ID,
    projectName: 'TideBot-S3-v2-Bat-CH340-RA',
    rules: { layers: 2, minTraceMm: 0.127, minSpaceMm: 0.16, minDrillMm: 0.3 },
  }),
});
const capJson = await capResp.json();
if (!capResp.ok || !capJson?.project) {
  console.error('CAPTURE FAILED:', capResp.status, capJson);
  process.exit(1);
}
const project = capJson.project;
fs.writeFileSync(path.join(OUT_DIR, 'robot-pcb-capture.json'), JSON.stringify(project, null, 2), 'utf8');
console.log('CAPTURED:', {
  widthMm: project.board?.widthMm,
  heightMm: project.board?.heightMm,
  footprints: project.pcb?.footprints?.length,
  tracks: project.pcb?.tracks?.length,
  vias: project.pcb?.vias?.length,
  zones: project.pcb?.zones?.length,
});

// 2. 62-rule co-design audit -> pcb-codesign-audit.json
const auditResp = await fetch('http://127.0.0.1:3102/api/v1/tools/audit', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ project }),
});
const auditJson = await auditResp.json();
fs.writeFileSync(path.join(OUT_DIR, 'pcb-codesign-audit.json'), JSON.stringify(auditJson, null, 2), 'utf8');
const issues = auditJson?.issues || auditJson?.result?.issues || [];
const byCode: Record<string, number> = {};
for (const it of issues) byCode[it.code || it.ruleId || 'OTHER'] = (byCode[it.code || it.ruleId || 'OTHER'] || 0) + 1;
console.log('AUDIT:', {
  status: auditResp.status,
  total: issues.length,
  errors: issues.filter((i: any) => i.severity === 'error').length,
  warnings: issues.filter((i: any) => i.severity === 'warning').length,
  byCode,
});

// 3. Rebuild enclosure with low-profile R/A connector cutouts + concentric 30x30x30mm prism retainer frame!
const pcbW = 54.00;
const pcbH = 59.99;
const pcbT = 1.60;
const wall = 2.00;
const bottomT = 2.00;
const topT = 1.80;
const clearance = 0.80;
const bottomHeadroom = 4.00;
const topHeadroom = 14.50;
const lipDepth = 2.40;
const pcbOx = wall + clearance; // 2.80
const pcbOy = wall + clearance; // 2.80
const outerX = Number((pcbW + 2 * pcbOx).toFixed(2)); // 59.60
const outerY = Number((pcbH + 2 * pcbOy).toFixed(2)); // 65.59
const baseZ = Number((bottomT + bottomHeadroom + pcbT + topHeadroom).toFixed(2)); // 22.10

// Centered 1.54" ST7789 IPS LCD AA (27.72 x 27.72 mm + 0.48 mm print clearance)
const winW = 28.20;
const winH = 28.20;
const winPcbX0 = 12.90;
const winPcbY0 = 17.04;
const winX0 = Number((pcbOx + winPcbX0).toFixed(2)); // 15.70
const winY0 = Number((pcbOy + winPcbY0).toFixed(2)); // 19.84
const winX1 = Number((winX0 + winW).toFixed(2));     // 43.90
const winY1 = Number((winY0 + winH).toFixed(2));     // 48.04
const winCx = Number(((winX0 + winX1) / 2).toFixed(2)); // 29.80
const winCy = Number(((winY0 + winY1) / 2).toFixed(2)); // 33.94

// Concentric 30x30x30mm beam-splitter / dichroic prism retainer frame on top of lid
const prismIn = 30.50;  // 30.00 + 0.50 mm clearance
const prismWall = 2.00;
const prismH = 3.50;
const prismOut = prismIn + 2 * prismWall; // 34.50
const pIx0 = Number((winCx - prismIn / 2).toFixed(2));  // 14.55
const pIy0 = Number((winCy - prismIn / 2).toFixed(2));  // 18.69
const pIx1 = Number((winCx + prismIn / 2).toFixed(2));  // 45.05
const pIy1 = Number((winCy + prismIn / 2).toFixed(2));  // 49.19
const pOx0 = Number((winCx - prismOut / 2).toFixed(2)); // 12.55
const pOy0 = Number((winCy - prismOut / 2).toFixed(2)); // 16.69
const pOx1 = Number((winCx + prismOut / 2).toFixed(2)); // 47.05
const pOy1 = Number((winCy + prismOut / 2).toFixed(2)); // 51.19
const prismZ0 = Number((lipDepth + topT).toFixed(2));   // 4.20
const prismZ1 = Number((prismZ0 + prismH).toFixed(2));  // 7.70

// 4 mainboard corner M3 holes (NO drilled holes in LCD corners!)
const mountingHoles = [
  [4.0, 4.0, 3.2, 6.4],
  [50.0, 4.0, 3.2, 6.4],
  [4.0, 56.0, 3.2, 6.4],
  [50.0, 56.0, 3.2, 6.4],
];

// Low-profile R/A connector cutouts matched to live 54x60mm PCB1!
const cutouts = [
  { id: 'cut-J1',  label: 'J1 (Type-C)',          side: 'front', offsetMm: 27.0, widthMm: 11.0, heightMm: 5.4, zBottomMm: 1.6 },
  { id: 'cut-J6',  label: 'J6 (PH2.0 BAT R/A)',   side: 'front', offsetMm: 12.6, widthMm: 8.2,  heightMm: 5.5, zBottomMm: 1.6 },
  { id: 'cut-J4',  label: 'J4 (UART 4P R/A)',     side: 'back',  offsetMm: 18.0, widthMm: 11.5, heightMm: 4.8, zBottomMm: 1.6 },
  { id: 'cut-J3',  label: 'J3 (I2C 4P R/A)',      side: 'back',  offsetMm: 36.0, widthMm: 11.5, heightMm: 4.8, zBottomMm: 1.6 },
  { id: 'cut-J5',  label: 'J5 (MIC 2P R/A)',      side: 'left',  offsetMm: 14.0, widthMm: 6.8,  heightMm: 4.8, zBottomMm: 1.6 },
  { id: 'cut-J7',  label: 'J7 (CH340N 4P R/A)',   side: 'right', offsetMm: 13.5, widthMm: 11.5, heightMm: 4.8, zBottomMm: 1.6 },
  { id: 'cut-SW2', label: 'SW2 (BOOT)',           side: 'right', offsetMm: 23.4, widthMm: 7.0,  heightMm: 5.5, zBottomMm: 1.6 },
  { id: 'cut-SW1', label: 'SW1 (RST)',            side: 'right', offsetMm: 31.8, widthMm: 7.0,  heightMm: 5.5, zBottomMm: 1.6 },
];

type Vec3 = [number, number, number];
type Tri = [Vec3, Vec3, Vec3];

function addQuad(tris: Tri[], a: Vec3, b: Vec3, c: Vec3, d: Vec3) {
  tris.push([a, b, c], [a, c, d]);
}
function addRectFrameZ(
  tris: Tri[],
  ox0: number, oy0: number, ox1: number, oy1: number,
  ix0: number, iy0: number, ix1: number, iy1: number,
  z0: number, z1: number
) {
  const xs = [ox0, ix0, ix1, ox1];
  const ys = [oy0, iy0, iy1, oy1];
  const has = (i: number, j: number) => i >= 0 && i < 3 && j >= 0 && j < 3 && !(i === 1 && j === 1);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!has(i, j)) continue;
      const x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
      addQuad(tris, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
      addQuad(tris, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
      if (!has(i, j - 1)) addQuad(tris, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
      if (!has(i, j + 1)) addQuad(tris, [x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]);
      if (!has(i - 1, j)) addQuad(tris, [x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]);
      if (!has(i + 1, j)) addQuad(tris, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
    }
  }
}
function normalOf([a, b, c]: Tri): Vec3 {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}
function writeBinaryStl(filePath: string, header: string, tris: Tri[]) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(header.slice(0, 79), 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  let off = 84;
  for (const t of tris) {
    const n = normalOf(t);
    buf.writeFloatLE(n[0], off); buf.writeFloatLE(n[1], off + 4); buf.writeFloatLE(n[2], off + 8);
    off += 12;
    for (const v of t) {
      buf.writeFloatLE(v[0], off); buf.writeFloatLE(v[1], off + 4); buf.writeFloatLE(v[2], off + 8);
      off += 12;
    }
    buf.writeUInt16LE(0, off);
    off += 2;
  }
  fs.writeFileSync(filePath, buf);
}
function readBinaryStl(filePath: string): Tri[] {
  const buf = fs.readFileSync(filePath);
  const n = buf.readUInt32LE(80);
  const tris: Tri[] = [];
  let off = 84;
  for (let i = 0; i < n; i++) {
    off += 12;
    const a: Vec3 = [buf.readFloatLE(off), buf.readFloatLE(off + 4), buf.readFloatLE(off + 8)]; off += 12;
    const b: Vec3 = [buf.readFloatLE(off), buf.readFloatLE(off + 4), buf.readFloatLE(off + 8)]; off += 12;
    const c: Vec3 = [buf.readFloatLE(off), buf.readFloatLE(off + 4), buf.readFloatLE(off + 8)]; off += 12;
    off += 2;
    tris.push([a, b, c]);
  }
  return tris;
}
function checkManifold(tris: Tri[]) {
  const edgeCnt = new Map<string, number>();
  const key = (v: Vec3) => `${v[0].toFixed(3)},${v[1].toFixed(3)},${v[2].toFixed(3)}`;
  let vol = 0;
  for (const [a, b, c] of tris) {
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as Array<[Vec3, Vec3]>) {
      const k = key(u) + '|' + key(v);
      edgeCnt.set(k, (edgeCnt.get(k) || 0) + 1);
    }
  }
  let unmatched = 0;
  for (const [k, cnt] of edgeCnt.entries()) {
    const [u, v] = k.split('|');
    if (edgeCnt.get(v + '|' + u) !== cnt) unmatched++;
  }
  return { triangles: tris.length, volumeMm3: Number(vol.toFixed(1)), watertight: unmatched === 0, unmatchedEdges: unmatched };
}

// Build 3-shell watertight lid.stl (each shell is a closed T-junction-free 8-cell 3x3 ring!)
const lidTris: Tri[] = [];
// (a) Main top plate with centered 28.20 x 28.20 mm LCD cutout
addRectFrameZ(lidTris, 0, 0, outerX, outerY, winX0, winY0, winX1, winY1, lipDepth, prismZ0);
// (b) Perimeter seal lip
addRectFrameZ(lidTris, wall + 0.25, wall + 0.25, outerX - wall - 0.25, outerY - wall - 0.25, wall + 1.85, wall + 1.85, outerX - wall - 1.85, outerY - wall - 1.85, 0, lipDepth);
// (c) Concentric 30x30x30mm prism retainer frame (inner 30.50, outer 34.50, height 3.50)
addRectFrameZ(lidTris, pOx0, pOy0, pOx1, pOy1, pIx0, pIy0, pIx1, pIy1, prismZ0, prismZ1);

const lidPath = path.join(ENC_DIR, 'lid.stl');
writeBinaryStl(lidPath, 'TideBot 54x60mm lid: LCD 28.2mm window + 30x30x30 prism frame', lidTris);
const lidCheck = checkManifold(lidTris);
console.log('NEW lid.stl CHECK:', lidCheck);
if (!lidCheck.watertight) throw new Error('lid.stl is NOT watertight!');

// Rebuild preview.stl = base.stl + exploded lid.stl (+6mm above base)
const baseTris = readBinaryStl(path.join(ENC_DIR, 'base.stl'));
const lidExplodeZ = baseZ - lipDepth + 6.0;
const lidShifted: Tri[] = lidTris.map(([a, b, c]) => [
  [a[0], a[1], a[2] + lidExplodeZ],
  [b[0], b[1], b[2] + lidExplodeZ],
  [c[0], c[1], c[2] + lidExplodeZ],
]);
writeBinaryStl(path.join(ENC_DIR, 'preview.stl'), 'TideBot 54x60mm exploded preview (R/A + 30x30x30 prism frame)', [...baseTris, ...lidShifted]);

// Update enclosure.scad
const scadText = `// ============================================================================
// LCEDA Copilot — AI Purpose-Driven PCB Enclosure (Parametric OpenSCAD)
// Project : TideBot-S3-v2-Bat-CH340-RA (54 x 60 mm, R=3.0 mm, R/A headers)
// Window  : Centered 28.20 x 28.20 mm ST7789 1.54" IPS viewing window
// Prism   : Concentric 30.50 x 30.50 mm inner retainer (2mm wall, 3.5mm tall)
//           with 1.15 mm resting ledge for 30x30x30 mm prism
// ============================================================================

$fn = 36;
render_part = "assembly"; // "assembly" | "base" | "lid"

pcb_w = ${pcbW};
pcb_h = ${pcbH};
pcb_t = ${pcbT};

wall = ${wall};
bottom_t = ${bottomT};
top_t = ${topT};
clearance = ${clearance};
bottom_headroom = ${bottomHeadroom};
top_headroom = ${topHeadroom};
lip_depth = ${lipDepth};

outer_x = ${outerX};
outer_y = ${outerY};
base_z = ${baseZ};
pcb_ox = ${pcbOx};
pcb_oy = ${pcbOy};

// Centered 1.54" ST7789 IPS LCD AA (27.72x27.72mm + 0.48mm print clearance)
lcd_win_x0 = ${winX0};
lcd_win_y0 = ${winY0};
lcd_win_w  = ${winW};
lcd_win_h  = ${winH};

// Concentric 30x30x30 mm prism retainer frame on top lid
prism_in_w = ${prismIn};
prism_wall = ${prismWall};
prism_h    = ${prismH};
prism_ox0  = ${pOx0};
prism_oy0  = ${pOy0};
prism_ix0  = ${pIx0};
prism_iy0  = ${pIy0};

// 4x mainboard corner M3 holes (NO drilled holes in LCD corners!)
mounting_holes = [
${mountingHoles.map((h) => `  [${h.join(', ')}]`).join(',\n')}
];

module base_shell() {
  difference() {
    cube([outer_x, outer_y, base_z]);
    translate([wall, wall, bottom_t])
      cube([outer_x - 2 * wall, outer_y - 2 * wall, base_z]);
    // Low-profile right-angle edge connector cutouts (matched to live PCB1)
${cutouts.map((c) => {
  const z0 = (bottomT + c.zBottomMm).toFixed(2);
  if (c.side === 'front') return `    // ${c.label}\n    translate([${(pcbOx + c.offsetMm - c.widthMm / 2).toFixed(2)}, -1, ${z0}]) cube([${c.widthMm}, 4, ${c.heightMm}]);`;
  if (c.side === 'back') return `    // ${c.label}\n    translate([${(pcbOx + c.offsetMm - c.widthMm / 2).toFixed(2)}, ${(outerY - wall - 1).toFixed(2)}, ${z0}]) cube([${c.widthMm}, 4, ${c.heightMm}]);`;
  if (c.side === 'left') return `    // ${c.label}\n    translate([-1, ${(pcbOy + c.offsetMm - c.widthMm / 2).toFixed(2)}, ${z0}]) cube([4, ${c.widthMm}, ${c.heightMm}]);`;
  return `    // ${c.label}\n    translate([${(outerX - wall - 1).toFixed(2)}, ${(pcbOy + c.offsetMm - c.widthMm / 2).toFixed(2)}, ${z0}]) cube([4, ${c.widthMm}, ${c.heightMm}]);`;
}).join('\n')}
  }
  for (h = mounting_holes) {
    translate([pcb_ox + h[0], pcb_oy + h[1], bottom_t])
      difference() {
        cylinder(h = bottom_headroom, d = h[3]);
        translate([0, 0, -0.5]) cylinder(h = bottom_headroom + 1, d = max(2.6, h[2] - 0.3));
      }
  }
}

module top_lid() {
  union() {
    difference() {
      union() {
        translate([0, 0, lip_depth]) cube([outer_x, outer_y, top_t]);
        if (lip_depth > 0) {
          difference() {
            translate([wall + 0.25, wall + 0.25, 0])
              cube([outer_x - 2 * wall - 0.5, outer_y - 2 * wall - 0.5, lip_depth]);
            translate([wall + 1.85, wall + 1.85, -0.5])
              cube([outer_x - 2 * wall - 3.7, outer_y - 2 * wall - 3.7, lip_depth + 1]);
          }
        }
      }
      translate([lcd_win_x0, lcd_win_y0, lip_depth - 0.5])
        cube([lcd_win_w, lcd_win_h, top_t + 1.0]);
    }
    // Concentric 30x30x30 mm prism retainer frame (1.15 mm resting ledge)
    difference() {
      translate([prism_ox0, prism_oy0, lip_depth + top_t])
        cube([prism_in_w + 2 * prism_wall, prism_in_w + 2 * prism_wall, prism_h]);
      translate([prism_ix0, prism_iy0, lip_depth + top_t - 0.5])
        cube([prism_in_w, prism_in_w, prism_h + 1.0]);
    }
  }
}

if (render_part == "base") {
  base_shell();
} else if (render_part == "lid") {
  top_lid();
} else {
  base_shell();
  translate([0, 0, base_z - lip_depth + 6]) color([0.35, 0.75, 0.75, 0.85]) top_lid();
}
`;
fs.writeFileSync(path.join(ENC_DIR, 'enclosure.scad'), scadText, 'utf8');

// Update enclosure_build123d.py
const pyText = `"""
LCEDA Copilot — Parametric Build123d Enclosure Script (STEP / STL Export)
Project : TideBot-S3-v2-Bat-CH340-RA (54 x 60 mm, R/A headers + 30x30x30 prism frame)
Usage   : python enclosure_build123d.py
Requires: pip install build123d
"""
from build123d import *

PCB_W = ${pcbW}
PCB_H = ${pcbH}
PCB_T = ${pcbT}
WALL = ${wall}
BOTTOM_T = ${bottomT}
TOP_T = ${topT}
CLEARANCE = ${clearance}
BOTTOM_HEADROOM = ${bottomHeadroom}
TOP_HEADROOM = ${topHeadroom}
LIP_DEPTH = ${lipDepth}

OUTER_X = ${outerX}
OUTER_Y = ${outerY}
BASE_Z = ${baseZ}
PCB_OX = ${pcbOx}
PCB_OY = ${pcbOy}

LCD_WIN_X0 = ${winX0}
LCD_WIN_Y0 = ${winY0}
LCD_WIN_W = ${winW}
LCD_WIN_H = ${winH}

PRISM_IN = ${prismIn}
PRISM_OUT = ${prismOut}
PRISM_H = ${prismH}
PRISM_OX0 = ${pOx0}
PRISM_OY0 = ${pOy0}
PRISM_IX0 = ${pIx0}
PRISM_IY0 = ${pIy0}

MOUNTING_HOLES = ${JSON.stringify(mountingHoles)}
CUTOUTS = ${JSON.stringify(cutouts)}

with BuildPart() as base:
    Box(OUTER_X, OUTER_Y, BASE_Z, align=(Align.MIN, Align.MIN, Align.MIN))
    with Locations((WALL, WALL, BOTTOM_T)):
        Box(OUTER_X - 2 * WALL, OUTER_Y - 2 * WALL, BASE_Z, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
    for hx, hy, hdia, bdia in MOUNTING_HOLES:
        with Locations((PCB_OX + hx, PCB_OY + hy, BOTTOM_T)):
            Cylinder(radius=bdia / 2, height=BOTTOM_HEADROOM, align=(Align.CENTER, Align.CENTER, Align.MIN))
            Cylinder(radius=max(1.3, hdia / 2 - 0.15), height=BOTTOM_HEADROOM + 1, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)
    for c in CUTOUTS:
        z0 = BOTTOM_T + c["zBottomMm"]
        if c["side"] in ("front", "back"):
            x0 = PCB_OX + c["offsetMm"] - c["widthMm"] / 2
            y0 = -1.0 if c["side"] == "front" else OUTER_Y - WALL - 1.0
            with Locations((x0, y0, z0)):
                Box(c["widthMm"], WALL + 2.0, c["heightMm"], align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
        else:
            y0 = PCB_OY + c["offsetMm"] - c["widthMm"] / 2
            x0 = -1.0 if c["side"] == "left" else OUTER_X - WALL - 1.0
            with Locations((x0, y0, z0)):
                Box(WALL + 2.0, c["widthMm"], c["heightMm"], align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)

with BuildPart() as lid:
    with Locations((0, 0, LIP_DEPTH)):
        Box(OUTER_X, OUTER_Y, TOP_T, align=(Align.MIN, Align.MIN, Align.MIN))
    if LIP_DEPTH > 0:
        with Locations((WALL + 0.25, WALL + 0.25, 0)):
            Box(OUTER_X - 2 * WALL - 0.5, OUTER_Y - 2 * WALL - 0.5, LIP_DEPTH, align=(Align.MIN, Align.MIN, Align.MIN))
        with Locations((WALL + 1.85, WALL + 1.85, -0.5)):
            Box(OUTER_X - 2 * WALL - 3.7, OUTER_Y - 2 * WALL - 3.7, LIP_DEPTH + 1, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
    with Locations((LCD_WIN_X0, LCD_WIN_Y0, LIP_DEPTH - 0.5)):
        Box(LCD_WIN_W, LCD_WIN_H, TOP_T + 1.0, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
    # Concentric 30x30x30 mm prism retainer frame (1.15 mm resting ledge)
    with Locations((PRISM_OX0, PRISM_OY0, LIP_DEPTH + TOP_T)):
        Box(PRISM_OUT, PRISM_OUT, PRISM_H, align=(Align.MIN, Align.MIN, Align.MIN))
    with Locations((PRISM_IX0, PRISM_IY0, LIP_DEPTH + TOP_T - 0.5)):
        Box(PRISM_IN, PRISM_IN, PRISM_H + 1.0, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)

export_step(base.part, "base.step")
export_step(lid.part, "lid.step")
export_stl(base.part, "base.stl")
export_stl(lid.part, "lid.stl")
print("Exported base.step, lid.step, base.stl, lid.stl")
`;
fs.writeFileSync(path.join(ENC_DIR, 'enclosure_build123d.py'), pyText, 'utf8');

// Update spec.json
const specPath = path.join(ENC_DIR, 'spec.json');
const spec = fs.existsSync(specPath) ? JSON.parse(fs.readFileSync(specPath, 'utf8')) : {};
spec.projectName = 'TideBot-S3-v2-Bat-CH340-RA';
spec.outer = { ...(spec.outer || {}), lengthXMm: outerX, widthYMm: outerY, baseHeightZMm: baseZ, lidHeightZMm: Number((lipDepth + topT + prismH).toFixed(2)), totalHeightZMm: Number((baseZ + topT + prismH).toFixed(2)) };
spec.cutouts = cutouts;
spec.lcdWindow = {
  pcbX0Mm: winPcbX0, pcbY0Mm: winPcbY0,
  pcbX1Mm: Number((winPcbX0 + winW).toFixed(2)), pcbY1Mm: Number((winPcbY0 + winH).toFixed(2)),
  shellX0Mm: winX0, shellY0Mm: winY0, shellX1Mm: winX1, shellY1Mm: winY1,
  widthMm: winW, heightMm: winH, aaMm: [27.72, 27.72], clearancePerSideMm: 0.24,
  watertightLidStl: lidCheck.watertight, lidTriangles: lidCheck.triangles,
};
spec.prismHolder = {
  prismMm: [30, 30, 30],
  innerMm: [prismIn, prismIn],
  outerMm: [prismOut, prismOut],
  wallMm: prismWall,
  heightMm: prismH,
  restingLedgePerSideMm: Number(((prismIn - winW) / 2).toFixed(2)),
  shellInnerBounds: [pIx0, pIy0, pIx1, pIy1],
  shellOuterBounds: [pOx0, pOy0, pOx1, pOy1],
  zRangeMm: [prismZ0, prismZ1],
  watertight: lidCheck.watertight,
  unmatchedEdges: lidCheck.unmatchedEdges,
};
fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8');

const sha = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
console.log('ENCLOSURE UPDATED:', {
  lidCheck,
  files: ['base.stl', 'lid.stl', 'preview.stl', 'enclosure.scad', 'enclosure_build123d.py', 'spec.json'].map(f => {
    const fp = path.join(ENC_DIR, f);
    return { name: f, bytes: fs.statSync(fp).size, sha256: sha(fp) };
  }),
});
