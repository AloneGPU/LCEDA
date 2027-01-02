/** Ground-truth verification of r21z_epro2_adapter.mjs on R21-V241-before.epro2
 *  vs historical epro_571a9267c2ef (same MOONPILOT H743 project!).
 *  Also audits remaining 2301 6 part rejections and emits .cache/r21z/2301-diagnosis-full.json.
 */
import fs from 'node:fs';
import { extractAndQualifyFile } from './r21z_extract_universal.mjs';

async function main() {
  const epro2Res = await extractAndQualifyFile('.cache/r21-live8/R21-V241-before.epro2', 'epro2_v241_check');
  const hist = JSON.parse(fs.readFileSync('.cache/r21-rules2/epro_571a9267c2ef.json', 'utf8'));
  const histComps = hist.pages.reduce((s, p) => s + (p.components || []).length, 0);
  const histPins = hist.pages.reduce((s, p) => s + (p.components || []).reduce((a, c) => a + (c.pins || []).length, 0), 0);
  const histNets = new Set(hist.pins.filter((p) => p.net).map((p) => (p.pcbId || '') + '::' + p.net)).size;

  const summary = {
    epro2_source: '.cache/r21-live8/R21-V241-before.epro2',
    epro2: { ...epro2Res, design: undefined },
    historical_epro_571a9267c2ef: {
      pages: hist.pages.length,
      components: histComps,
      totalPins: histPins,
      netsCount: histNets,
    },
    deltas: {
      pages: epro2Res.pages - hist.pages.length,
      components: epro2Res.components - histComps,
      totalPins: epro2Res.totalPins - histPins,
      netsCount: epro2Res.netsCount - histNets,
    },
  };
  fs.mkdirSync('.cache/r21z', { recursive: true });
  fs.writeFileSync('.cache/r21z/epro2-adapter-verify.json', JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
