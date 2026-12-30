/**
 * CLI utility to ingest one or more native EasyEDA Pro (.epro / .eprj3) projects into the
 * self-evolving learned pattern store (`data/learned-patterns.json` + `references/lceda-learned-patterns.md`).
 *
 * Usage:
 *   npx tsx scripts/learn-epro.ts <path1.epro> [path2.epro ...]
 */
import { ingestProjectPathAndEvolve } from '../src/lib/eproLearner.ts';

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!args.length) {
    console.error('Usage: npx tsx scripts/learn-epro.ts <file1.epro|dir.eprj3> [...]');
    process.exit(1);
  }
  for (const inputPath of args) {
    const { record, store, replacedExisting } = await ingestProjectPathAndEvolve(inputPath, {
      source: 'builtin_seed',
      tags: ['golden-epro'],
    });
    console.log(
      `${replacedExisting ? '[UPDATED]' : '[LEARNED]'} ${record.projectName} -> SCH(${record.schematic.realComponentCount}件/${record.schematic.bentoBoxCount}框/立式${Math.round(record.schematic.verticalPassiveRatio * 100)}%) PCB(${record.pcb.boardWidthMm}x${record.pcb.boardHeightMm}mm/${record.pcb.viaModeDrillMil}mil/${Math.round(record.pcb.gndStitchingRatio * 100)}%GND孔/${record.pcb.keepoutRegionCount}禁区) LCSC(${record.lcscParts.length}颗) [Rev.${store.revision}]`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
