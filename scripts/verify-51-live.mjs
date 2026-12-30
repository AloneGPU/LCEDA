// Run only against a previously captured real 51 board snapshot. No editor calls.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {runCoDesignAudit} from '../src/lib/edaAnalyzer.ts';
import {detectDifferentialPairs} from '../src/lib/advancedPcbFeatures.ts';

const file=process.argv[2];
if(!file)throw Error('需要提供 51 工程真实采集响应 JSON 的路径');
const result=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const p=result.project;
assert.ok(result.ok && p.capture.sessionId && p.capture.pcbDocumentId);
assert.equal(p.schematic.components.length,63);
assert.equal(p.pcb.footprints.length,63);
assert.equal(p.pcb.tracks.length,523);
assert.equal(p.capture.officialDrc.state,'passed');
assert.equal(p.capture.officialDrc.total,0);
assert.equal(p.capture.officialRatlines,0);
assert.equal(p.pcb.zones.length,2);
assert.ok(p.pcb.zones.every(z=>z.layer==='BOTTOM' && z.net==='GND' &&
  z.geometryEstimated===false && z.width>0 && z.height>0));
assert.equal(p.pcb.silkTexts.filter(t=>t.rotation===90).length,42);
assert.equal(p.pcb.silkTexts.filter(t=>t.rotation===0).length,11);
const pair=detectDifferentialPairs(p).find(d=>d.netP==='UD+'&&d.netN==='UD-');
assert.equal(pair?.protocol,'USB');
assert.deepEqual(pair.paths.map(d=>[d.pinP,d.pinN,d.skew]),[['6','7',6.552],['8','5',4.262]]);
const findings=runCoDesignAudit(p);
assert.deepEqual(findings.filter(f=>f.severity!=='info').map(f=>f.code).sort(),
  ['MFG-GATE-01','SI-DIFF-SKEW-01']);
assert.equal(findings.find(f=>f.code==='SCH-GND-ORIENT-01')?.severity,'info');
assert.equal(findings.find(f=>f.code==='SI-GUARD-01')?.severity,'info');
assert.equal(p.schematic.netFlags.filter(f=>f.kind==='Ground' && f.rotation%360).length,9);
assert.equal(findings.filter(f=>f.severity==='error').length,0);
console.log(JSON.stringify({at:p.capture.officialDrc.ranAt,paths:pair.paths,
  remaining:findings.filter(f=>f.severity==='warning').map(f=>f.code),
  info:findings.filter(f=>f.severity==='info').length},null,2));
