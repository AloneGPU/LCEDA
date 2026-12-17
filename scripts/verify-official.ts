/**
 * Verifies the official-API layer WITHOUT needing the editor online.
 *
 * What it proves:
 *  1. The generated catalog really covers the whole surface (types + methods).
 *  2. Search works in Chinese and English.
 *  3. Argument validation catches missing required params before we hit the editor.
 *  4. Every generated script is syntactically valid plain JS — the editor runs
 *     these in a bare JS context, so one TS-ism (`(p: any)`) breaks the whole call.
 *  5. Every repair plan declares official steps, a risk level and undoability.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCallScript,
  formatSignature,
  getClassDoc,
  getMethodDoc,
  searchCatalog,
  validateArgs,
  type ApiCatalog,
} from '../src/lib/officialApiCatalog.ts';
import { buildLocateScript, describeLocateRequest, locateRequestForFinding } from '../src/lib/officialLocator.ts';
import { planRepair, proposeRepairForFinding, type RepairIntent } from '../src/lib/officialRepair.ts';
import type { AuditFinding, EdaProject } from '../src/types/eda.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CATALOG_FILE = resolve(ROOT, 'src/lib/officialApiCatalog.generated.json');

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail?: string) => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

/** The editor executes these as bare JS; wrap so top-level await/return are legal. */
function assertParsesAsPlainJs(name: string, script: string) {
  if (!script.trim()) {
    ok(name, false, '脚本为空');
    return;
  }
  // Cheap TS-ism tripwires that already broke a capture run once.
  const tsSmells = [/\(\s*\w+\s*:\s*(any|string|number|boolean)\s*\)/, /:\s*(any|string|number|boolean)\s*[=;,)]/];
  const smell = tsSmells.find((re) => re.test(script));
  if (smell) {
    ok(name, false, `脚本内出现疑似 TypeScript 语法：${smell}`);
    return;
  }
  try {
    // eslint-disable-next-line no-new-func
    new Function(`return (async () => {\n${script}\n})`);
    ok(name, true, `${script.length} 字节`);
  } catch (e) {
    ok(name, false, e instanceof Error ? e.message : String(e));
  }
}

const catalog: ApiCatalog = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'));

console.log('\n[1] catalog coverage');
ok('类型清单完整（>700）', catalog.stats.typeCount > 700, `${catalog.stats.typeCount} 类型`);
ok('运行时命名空间（>100）', catalog.stats.namespaceCount > 100, `${catalog.stats.namespaceCount} 命名空间`);
ok('方法清单完整（>850）', catalog.stats.methodCount > 850, `${catalog.stats.methodCount} 方法`);
ok(
  '每个命名空间都能映射到 doc 类',
  catalog.classes.every((c) => !c.ns || c.docClass.replace(/_/g, '').length > 0),
  `${catalog.stats.classCount} 类`
);
const sample = getClassDoc(catalog, 'PCB_PrimitivePour');
ok('关键类可查（PCB_PrimitivePour）', Boolean(sample), sample ? `${sample.methods.length} 方法` : '未找到');

console.log('\n[2] search');
const byName = searchCatalog(catalog, 'modify', { limit: 5 });
ok('英文方法名可检索', byName.length > 0, `${byName.length} 命中`);
const byClass = searchCatalog(catalog, 'pour', { limit: 5 });
ok('类名前缀可检索', byClass.some((h) => h.docClass.includes('Pour')), byClass.map((h) => h.docClass).slice(0, 3).join(','));
const writeOnly = searchCatalog(catalog, 'create', { onlyMutating: true, limit: 10 });
ok('写操作过滤生效', writeOnly.every((h) => h.mutates), `${writeOnly.length} 条`);
const zh = searchCatalog(catalog, '铺铜', { limit: 5 });
ok(
  '中文注释检索（依赖 class docs 采集）',
  zh.length > 0 || catalog.stats.signatureCount === 0,
  zh.length > 0 ? `${zh.length} 命中` : 'class docs 尚未采集，搜索将只匹配方法名'
);

console.log('\n[3] argument validation');
const pourDoc = getMethodDoc(catalog, 'PCB_PrimitivePour', 'create');
if (pourDoc) {
  const missing = validateArgs(pourDoc, { net: 'GND' });
  ok('缺少必填参数被拦截', missing.some((i) => i.severity === 'error'), formatSignature(pourDoc, 'create'));
  const wrongType = validateArgs(pourDoc, { net: 1, layer: 1, complexPolygon: {} });
  ok('类型不匹配被拦截', wrongType.some((i) => i.param === 'net' && i.severity === 'error'));
} else {
  const missing = validateArgs(null, {});
  ok('无签名时校验降级为空', missing.length === 0, '签名未缓存（首次调用时才拉取）');
}

console.log('\n[4] generated call scripts parse as plain JS');
const dryCalls: Array<{ cls: string; method: string; args: Record<string, unknown> }> = [
  { cls: 'PCB_Net', method: 'highlightNet', args: { net: 'GND' } },
  { cls: 'PCB_SelectControl', method: 'doSelectPrimitives', args: { primitiveIds: ['a', 'b'] } },
  { cls: 'PCB_Document', method: 'navigateToCoordinates', args: { x: 1000, y: 800 } },
  { cls: 'PCB_PrimitivePour', method: 'rebuildAllCopperRegions', args: {} },
];
for (const c of dryCalls) {
  const gen = buildCallScript(c.cls, c.method, getMethodDoc(catalog, c.cls, c.method), c.args);
  assertParsesAsPlainJs(`call ${c.cls}.${c.method}`, gen.script);
}

console.log('\n[5] locate scripts parse as plain JS');
const locateCases = [
  { kind: 'pcb-net' as const, nets: ['GND'], highlight: true },
  { kind: 'pcb-designator' as const, designators: ['U1', 'C2'], attachDrc: true },
  { kind: 'pcb-point' as const, point: { x: 1200.5, y: 880.25 } },
  { kind: 'sch-designator' as const, designators: ['U1'] },
  { kind: 'sch-net' as const, nets: ['VBUS'] },
];
for (const c of locateCases) {
  assertParsesAsPlainJs(`locate ${c.kind}`, buildLocateScript(c));
  ok(`locate ${c.kind} 说明链`, describeLocateRequest(c).length > 0, describeLocateRequest(c).join(' → '));
}

console.log('\n[6] repair plans');
const intents: RepairIntent[] = [
  { kind: 'setTrackWidth', nets: ['GND'], toWidthMm: 0.5 },
  { kind: 'setTrackWidth', nets: ['VBUS'], toWidthMm: 0.3, fromWidthMm: 0.2 },
  { kind: 'setViaSize', nets: ['GND'], drillMm: 0.3, outerMm: 0.6 },
  { kind: 'deletePour', net: 'GND' },
  { kind: 'createPour', net: 'GND', layer: 2, insetMm: 0.3 },
  { kind: 'rebuildPour' },
  { kind: 'moveComponent', designator: 'U1', x: 1000, y: 900 },
  { kind: 'setComponentValue', designator: 'R1', value: '10k' },
  { kind: 'importChanges' },
  { kind: 'clearRouting' },
];
for (const intent of intents) {
  const plan = planRepair(intent);
  ok(`plan ${intent.kind} 有官方步骤`, plan.steps.length > 0, plan.steps.map((s) => s.call.split('(')[0]).join(' → '));
  assertParsesAsPlainJs(`plan ${intent.kind} 脚本`, plan.script);
}

console.log('\n[7] finding → repair proposal');
const mk = (code: string, nets: string[] = [], des: string[] = []): AuditFinding => ({
  id: `v-${code}`,
  code,
  domain: code.startsWith('PCB') ? 'PCB_SI' : 'CO_DESIGN',
  severity: 'warning',
  title: code,
  description: '',
  affectedDesignators: des,
  affectedNets: nets,
  fixSuggestion: '',
});
const codes = ['PCB-PWR-WIDTH', 'PCB-POUR-NONE', 'PCB-VIA-SIZE', 'CO-SYNC-01', 'EDA-DRC-01', 'UNKNOWN-XX'];
for (const code of codes) {
  const p = proposeRepairForFinding(mk(code, ['GND'], []));
  ok(`proposal ${code}`, Boolean(p.howTo) && Boolean(p.title), `auto=${p.autoApplicable} intents=${p.intents.length}`);
}

console.log('\n[8] finding → locate mapping');
const locNet = locateRequestForFinding(mk('PCB-POUR-NONE', ['GND']));
ok('纯网络问题走 pcb-net', locNet.kind === 'pcb-net', locNet.kind);
const locDes = locateRequestForFinding(mk('CO-SYNC-01', ['GND'], ['U2']));
ok('带位号问题走 pcb-designator', locDes.kind === 'pcb-designator', locDes.kind);
const locSch = locateRequestForFinding({
  ...mk('ERC-UNCONNECTED', ['VBUS'], []),
  location: { view: 'schematic' },
});
ok('原理图问题走 sch-net', locSch.kind === 'sch-net', locSch.kind);

console.log('\n[9] repair scripts carry the safety net');
const guarded = planRepair({ kind: 'setTrackWidth', nets: ['GND'], toWidthMm: 0.4 }).script;
ok('使用官方命令组', guarded.includes('beginCommandGroup'), '可一键撤销');
ok('失败自动回滚', guarded.includes('rollbackCommandGroup'));
ok('成功提交', guarded.includes('commitCommandGroup'));
ok('改前记录原值', guarded.includes('__report.before'));

console.log('\n[10] catalog artifacts');
ok('generated 文件存在', existsSync(CATALOG_FILE), CATALOG_FILE.replace(ROOT, '.'));
const projectStub = {
  id: 'p',
  name: 'n',
  description: '',
  sourceFormat: 'builtin',
  board: { widthMm: 100, heightMm: 80, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.102, minDrillMm: 0.3 },
  schematic: { components: [], wires: [] },
  pcb: { footprints: [], tracks: [], vias: [], zones: [] },
  datasheets: [],
  capture: { rules: { source: 'official', minTrackWidthMm: 0.127, defaultTrackWidthMm: 0.254, minClearanceMm: 0.102 } },
} as unknown as EdaProject;
const withRules = proposeRepairForFinding(mk('PCB-PWR-WIDTH', ['VBUS']), projectStub);
ok(
  '修复目标线宽取自官方规则',
  withRules.howTo.includes('0.254'),
  withRules.howTo.slice(0, 80)
);

console.log(`\n${fail === 0 ? '✅' : '❌'} official-api verify: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
