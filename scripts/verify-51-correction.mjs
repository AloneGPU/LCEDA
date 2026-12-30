// Verify the actual, version-specific 51 board only. Never invokes live edits.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {reviewCorrection} from '../src/lib/correctionReview.ts';
import {traceSchematic} from '../src/lib/schematicEvidence.ts';
const snapshot=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
assert.ok(snapshot.ok&&snapshot.project?.capture?.pcbDocumentId);
const source=snapshot.project;
const original=structuredClone(source);
const {wires,components,netFlags}=source.schematic;
const rotated=netFlags.filter(f=>f.kind==='Ground'&&f.rotation%360);
assert.equal(rotated.length,9);
assert.ok(rotated.every(traceSchematic(wires,components).groundConfirmed));
const result=reviewCorrection(source,'auto');
assert.ok(result.eligible&&result.guardOK&&result.rejectUsb);
assert.equal(result.added.length,13);
assert.deepEqual(result.changes,[]);
assert.deepEqual(result.cleared,['SI-GUARD-01']);
assert.ok(result.issues.some(issue=>issue.includes('碎线段')));
assert.ok(result.usb.after.every(row=>row.skew<=1.2));
assert.deepEqual(source,original);
const tracks=source.pcb.tracks.filter(t=>t.net==='GND'&&t.layer==='TOP');
const gaps=[];
for(const v of result.added){
  const d=Math.min(...result.added.filter(other=>other!==v).map(other=>Math.hypot(other.x-v.x,other.y-v.y)));
  assert.ok(d>=1.27&&d<=2.54);gaps.push(d);
  assert.ok(tracks.some(t=>t.points.slice(1).some((end,i)=>{
    const start=t.points[i],dx=end.x-start.x,dy=end.y-start.y;
    const len=Math.hypot(dx,dy);
    if(!len)return false;
    const u=((v.x-start.x)*dx+(v.y-start.y)*dy)/len;
    const distance=Math.abs((v.x-start.x)*dy-(v.y-start.y)*dx)/len;
    return u>=-1e-6 && u<=len+1e-6 && distance<=t.widthMm/2;
  })));
}
console.log({snapshot:result.ranAt,holes:gaps.length,minNearest:Math.min(...gaps),maxNearest:Math.max(...gaps),rejected:result.issues});
fs.writeFileSync('.cache/51-correction-verified.json',JSON.stringify(result,null,2));
