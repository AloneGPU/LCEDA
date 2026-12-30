/**
 * Read-only verified manufacturing export (BOM / Gerber / Pick-and-Place)
 * with ZIP layer-completeness and CSV integrity checks.
 *
 * Designed strictly without editor mutations so `export.bom` / `export.gerber`
 * can be verified deterministically before delivery or capability promotion.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type { EdaProject } from '../types/eda.ts';
import { discoverSession, invokeScript } from './lcedaExecutor.ts';

export type ManufactureArtifactKind = 'bom' | 'gerber' | 'pnp';

export interface ManufactureGateResult {
  ok: boolean;
  ruleCode: 'MFG-GATE-01';
  bomDesignators: string[];
  pnpDesignators: string[];
  missingInPnp: string[];
  extraInPnp: string[];
  missingInBom: string[];
  missingGerberLayers: string[];
  issues: string[];
  summary: string;
}

export interface GerberLayerCheckResult {
  ok: boolean;
  fileCount: number;
  files: string[];
  presentLayers: string[];
  missingLayers: string[];
  expectedCopperLayers: number;
}

export interface BomContentCheckResult {
  ok: boolean;
  rowCount: number;
  header: string;
  sampleRows: string[];
}

export interface VerifiedManufactureExportResult {
  ok: boolean;
  editorVersion: string | null;
  projectName: string;
  copperLayers: number | null;
  outputDir: string;
  artifacts: Array<{
    kind: ManufactureArtifactKind;
    ok: boolean;
    fileName?: string;
    filePath?: string;
    bytes?: number;
    error?: string;
  }>;
  gerberCheck?: GerberLayerCheckResult;
  bomCheck?: BomContentCheckResult;
  pnpCheck?: BomContentCheckResult;
  mfgGate?: ManufactureGateResult;
}

export function buildManufactureExportScript(opts: {
  types: ManufactureArtifactKind[];
  bomName?: string;
  gerberName?: string;
  pnpName?: string;
}): string {
  const spec = JSON.stringify({
    types: opts.types,
    bomName: opts.bomName || 'BOM_Verified',
    gerberName: opts.gerberName || 'Gerber_Verified',
    pnpName: opts.pnpName || 'PnP_Verified',
  });
  return `return (async () => {
const req = ${spec};
const __safe = async (fn, fb) => { try { return await fn(); } catch { return fb; } };
const blobToBase64 = async (blob) => {
  if (!blob || typeof blob.arrayBuffer !== 'function') return null;
  const buf = new Uint8Array(await blob.arrayBuffer());
  if (!buf.length) return null;
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
  }
  return btoa(bin);
};

const editorVersion = await __safe(() => eda.sys_Environment.getEditorCurrentVersion(), null);
const projInfo = await __safe(() => eda.dmt_Project.getCurrentProjectInfo(), null);
const projObj = Array.isArray(projInfo && projInfo.data ? projInfo.data : projInfo)
  ? (projInfo && projInfo.data ? projInfo.data : projInfo)[0]
  : (projInfo && projInfo.data ? projInfo.data : projInfo);
const projectName = String((projObj && (projObj.friendlyName || projObj.name)) || 'LiveProject');

const __arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const actDoc = async (uuid) => {
  if (!uuid) return false;
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(uuid);
    await __safe(() => eda.dmt_EditorControl.waitForDocumentReady(tabId || uuid, 20000), null);
    return true;
  } catch {
    return false;
  }
};

let restoreUuid = null;
const curPcb = await __safe(() => eda.dmt_Pcb.getCurrentPcbInfo(), null);
if (curPcb && curPcb.uuid) restoreUuid = String(curPcb.uuid);
if (!restoreUuid) {
  const curSch = await __safe(() => eda.dmt_Schematic.getCurrentSchematicPageInfo(), null);
  if (curSch && curSch.uuid) restoreUuid = String(curSch.uuid);
}

const pcbInfos = __arr(await __safe(() => eda.dmt_Pcb.getAllPcbsInfo(), []));
const schInfos = __arr(await __safe(() => eda.dmt_Schematic.getAllSchematicsInfo(), []));
const pcbUuid = pcbInfos[0] && pcbInfos[0].uuid ? String(pcbInfos[0].uuid) : null;
let schPageUuid = null;
for (const si of schInfos) {
  const pg = __arr(si && si.page)[0];
  if (pg && pg.uuid) { schPageUuid = String(pg.uuid); break; }
}
if (!schPageUuid && schInfos[0] && schInfos[0].uuid) schPageUuid = String(schInfos[0].uuid);

const files = {};
const errors = {};
let copperLayers = null;

if (req.types.includes('bom')) {
  if (schPageUuid) await actDoc(schPageUuid);
  const f = await __safe(() => eda.sch_ManufactureData.getBomFile(req.bomName, 'csv'), null);
  const b64 = await blobToBase64(f);
  if (b64) {
    files.bom = { name: String((f && f.name) || (req.bomName + '.csv')), base64: b64 };
  } else {
    errors.bom = 'sch_ManufactureData.getBomFile returned empty/unavailable';
  }
}

if (req.types.includes('gerber') || req.types.includes('pnp')) {
  if (pcbUuid) await actDoc(pcbUuid);
  const stackup = await __safe(() => eda.pcb_Layer.getStackup(), null);
  if (Array.isArray(stackup)) {
    const cu = stackup.filter((l) => /cu|copper|signal|plane|top|bottom|inner/i.test(String((l && (l.type || l.name)) || '')));
    if (cu.length >= 2) copperLayers = cu.length;
  } else if (stackup && Number(stackup.copperLayers) >= 2) {
    copperLayers = Number(stackup.copperLayers);
  }
}

if (req.types.includes('gerber')) {
  const f = await __safe(() => eda.pcb_ManufactureData.getGerberFile(req.gerberName), null);
  const b64 = await blobToBase64(f);
  if (b64) {
    files.gerber = { name: String((f && f.name) || (req.gerberName + '.zip')), base64: b64 };
  } else {
    errors.gerber = 'pcb_ManufactureData.getGerberFile returned empty/unavailable';
  }
}

if (req.types.includes('pnp')) {
  const f = await __safe(() => eda.pcb_ManufactureData.getPickAndPlaceFile(req.pnpName, 'csv'), null);
  const b64 = await blobToBase64(f);
  if (b64) {
    files.pnp = { name: String((f && f.name) || (req.pnpName + '.csv')), base64: b64 };
  } else {
    errors.pnp = 'pcb_ManufactureData.getPickAndPlaceFile returned empty/unavailable';
  }
}

if (restoreUuid) await actDoc(restoreUuid);

return {
  ok: true,
  exportedCount: Object.keys(files).length,
  editorVersion: editorVersion ? String(editorVersion) : null,
  projectName,
  copperLayers,
  files,
  errors,
};
})();`;
}

export async function verifyGerberZipBuffer(
  buf: Buffer,
  expectedCopperLayers = 2
): Promise<GerberLayerCheckResult> {
  const zip = await JSZip.loadAsync(buf);
  const files = Object.keys(zip.files)
    .filter((k) => !zip.files[k].dir)
    .sort();

  const matchers: Array<{ label: string; required: boolean; pattern: RegExp }> = [
    { label: 'topCopper', required: true, pattern: /(\.gtl$|toplayer|top\.gbr|f_cu)/i },
    { label: 'bottomCopper', required: true, pattern: /(\.gbl$|bottomlayer|bottom\.gbr|b_cu)/i },
    { label: 'topMask', required: true, pattern: /(\.gts$|topsoldermask|f_mask)/i },
    { label: 'bottomMask', required: true, pattern: /(\.gbs$|bottomsoldermask|b_mask)/i },
    { label: 'topSilk', required: true, pattern: /(\.gto$|topsilk|f_silks)/i },
    { label: 'outline', required: true, pattern: /(\.(gko|gml|gm1)$|boardoutline|edge_cuts|outline)/i },
    { label: 'drill', required: true, pattern: /\.(drl|xln|txt|exc|nc)$/i },
  ];

  const presentLayers: string[] = [];
  const missingLayers: string[] = [];

  for (const m of matchers) {
    let hit = false;
    for (const file of files.filter(f => m.pattern.test(path.basename(f)))) {
      const text = (await zip.file(file)!.async('string')).trim();
      if (m.label === 'drill' ? /^(M48|%)/im.test(text) && /^T\d+.*C[\d.]+/im.test(text) && /^([XY][-+.\d]+)/im.test(text)
        : /G04|%FS|%MO|D0[123]\*/i.test(text)) { hit = true; break; }
    }
    if (hit) {
      presentLayers.push(m.label);
    } else if (m.required) {
      missingLayers.push(m.label);
    }
  }

  if (!Number.isSafeInteger(expectedCopperLayers) || expectedCopperLayers < 2) missingLayers.push('未读取铜层数');
  const inner = new Set<number>();
  for (const file of files) {
    const match = path.basename(file).match(/\.g(\d+)$|innerlayer[_-]?(\d+)|in(\d+)_cu/i);
    if (match && /G04|%FS|%MO|D0[123]\*/i.test(await zip.file(file)!.async('string')))
      inner.add(Number(match[1] || match[2] || match[3]));
  }
  if (expectedCopperLayers >= 2 && inner.size !== expectedCopperLayers - 2) missingLayers.push('innerCopper');
  else if (inner.size) presentLayers.push('innerCopper');
  return {
    ok: files.length > 0 && missingLayers.length === 0,
    fileCount: files.length,
    files,
    presentLayers,
    missingLayers,
    expectedCopperLayers,
  };
}

export function decodeExportTextBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

export function verifyBomContent(rawText: string): BomContentCheckResult {
  const clean = rawText.replace(/^\uFEFF/, '');
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const header = lines[0] ?? '';
  const dataLines = lines.slice(1);
  return {
    ok: lines.length >= 2 && /[,;\t]/.test(header),
    rowCount: dataLines.length,
    header,
    sampleRows: dataLines.slice(0, 5),
  };
}

function splitCsvRow(line: string, delimiter: string): string[] {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

export function extractDesignatorsFromCsv(rawText: string): string[] {
  const clean = rawText.replace(/^\uFEFF/, '');
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const headerLine = lines[0];
  const delimiter = headerLine.includes('\t') ? '\t' : headerLine.includes(';') && !headerLine.includes(',') ? ';' : ',';
  const headers = splitCsvRow(headerLine, delimiter).map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase());
  const desIdx = headers.findIndex((h) => /(designator|refdes|reference|位号|元件位号)/i.test(h));
  const colIdx = desIdx >= 0 ? desIdx : 0;
  const out = new Set<string>();
  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitCsvRow(lines[i], delimiter);
    const cell = (cols[colIdx] ?? '').replace(/^"|"$/g, '').trim();
    if (!cell) continue;
    for (const token of cell.split(/[\s,;/]+/)) {
      const norm = token.trim().toUpperCase();
      if (/^[A-Z]{1,4}\d+[A-Z]?$/.test(norm)) out.add(norm);
    }
  }
  return [...out].sort();
}

export function evaluateManufactureDeliverablesGate(input: {
  project?: EdaProject | null;
  gerberCheck?: GerberLayerCheckResult;
  bomText?: string;
  pnpText?: string;
}): ManufactureGateResult {
  const issues: string[] = [];
  if (!input.gerberCheck && !input.bomText && !input.pnpText) issues.push('未提供制造文件');
  const missingGerberLayers = input.gerberCheck ? [...input.gerberCheck.missingLayers] : [];
  if (input.gerberCheck && !input.gerberCheck.ok) {
    issues.push(
      missingGerberLayers.length
        ? `Gerber 缺失必需层：${missingGerberLayers.join(', ')}`
        : 'Gerber 压缩包为空或结构异常'
    );
  }

  const bomDesignators = input.bomText ? extractDesignatorsFromCsv(input.bomText) : [];
  const pnpDesignators = input.pnpText ? extractDesignatorsFromCsv(input.pnpText) : [];
  const bomSet = new Set(bomDesignators);
  const pnpSet = new Set(pnpDesignators);

  if (input.bomText !== undefined && bomDesignators.length === 0) {
    issues.push('BOM CSV 未解析出任何有效位号');
  }
  if (input.pnpText !== undefined && pnpDesignators.length === 0) {
    issues.push('坐标文件 (PnP) CSV 未解析出任何有效位号');
  }

  const missingInPnp = bomDesignators.length && pnpDesignators.length ? bomDesignators.filter((d) => !pnpSet.has(d)) : [];
  const extraInPnp = bomDesignators.length && pnpDesignators.length ? pnpDesignators.filter((d) => !bomSet.has(d)) : [];
  if (missingInPnp.length > 0) {
    issues.push(`BOM 中有 ${missingInPnp.length} 个位号缺失于 PnP 坐标文件（${missingInPnp.slice(0, 8).join(', ')}）`);
  }
  if (extraInPnp.length > 0) {
    issues.push(`PnP 坐标文件多出 ${extraInPnp.length} 个未在 BOM 登记的位号（${extraInPnp.slice(0, 8).join(', ')}）`);
  }

  const missingInBom: string[] = [];
  if (input.project && bomDesignators.length > 0) {
    for (const c of input.project.schematic.components) {
      const d = c.designator.trim().toUpperCase();
      if (!d || /^(TP|FID|MH|H)\d*$/i.test(d)) continue;
      if (!bomSet.has(d)) missingInBom.push(d);
    }
    if (missingInBom.length > 0) {
      issues.push(`原理图有 ${missingInBom.length} 个位号缺失于导出 BOM（${missingInBom.slice(0, 8).join(', ')}）`);
    }
  }

  const ok = issues.length === 0;
  return {
    ok,
    ruleCode: 'MFG-GATE-01',
    bomDesignators,
    pnpDesignators,
    missingInPnp,
    extraInPnp,
    missingInBom,
    missingGerberLayers,
    issues,
    summary: ok
      ? [input.bomText && 'BOM '+bomDesignators.length+' 位号',input.pnpText && 'PnP '+pnpDesignators.length+' 位号',input.gerberCheck ? 'Gerber 层结构已检查':'未检查 Gerber'].filter(Boolean).join(' · ')
      : `MFG-GATE-01 FAIL（${issues.length} 项：${issues.join('；')}）`,
  };
}

export async function runVerifiedManufactureExport(opts: {
  types?: ManufactureArtifactKind[];
  sessionId?: string;
  outputSubdir?: string;
}): Promise<VerifiedManufactureExportResult> {
  const types: ManufactureArtifactKind[] =
    opts.types && opts.types.length ? opts.types : ['bom', 'gerber', 'pnp'];
  const sessionId = opts.sessionId || (await discoverSession()) || undefined;
  const outputDir = path.resolve(process.cwd(), 'data', 'exports', opts.outputSubdir || `export-${Date.now()}`);

  const script = buildManufactureExportScript({ types });
  const res = await invokeScript(script, { sessionId, timeoutMs: 180_000, mutating: false });
  if (!res.ok) {
    throw new Error(res.error?.message || 'Manufacture export script failed');
  }

  const val = (res.value ?? {}) as {
    editorVersion?: string | null;
    projectName?: string;
    copperLayers?: number;
    files?: Partial<Record<ManufactureArtifactKind, { name: string; base64: string }>>;
    errors?: Partial<Record<ManufactureArtifactKind, string>>;
  };

  await fs.mkdir(outputDir, { recursive: true });
  const artifacts: VerifiedManufactureExportResult['artifacts'] = [];
  let gerberCheck: GerberLayerCheckResult | undefined;
  let bomCheck: BomContentCheckResult | undefined;
  let pnpCheck: BomContentCheckResult | undefined;
  let bomRawText: string | undefined;
  let pnpRawText: string | undefined;
  const copperLayers = Number.isSafeInteger(val.copperLayers) && val.copperLayers! >= 2 ? val.copperLayers! : null;

  for (const kind of types) {
    const fileEntry = val.files?.[kind];
    if (!fileEntry || !fileEntry.base64) {
      artifacts.push({
        kind,
        ok: false,
        error: val.errors?.[kind] || `${kind} export unavailable`,
      });
      continue;
    }

    const buf = Buffer.from(fileEntry.base64, 'base64');
    const safeName = path.basename(fileEntry.name || `${kind}.bin`).replace(/[^\w.-]+/g, '_');
    const fullPath = path.join(outputDir, safeName);
    await fs.writeFile(fullPath, buf);

    let kindOk = buf.length > 0;
    if (kind === 'gerber') {
      gerberCheck = await verifyGerberZipBuffer(buf, copperLayers ?? 0);
      kindOk = gerberCheck.ok;
    } else if (kind === 'bom') {
      const text = decodeExportTextBuffer(buf);
      bomRawText = text;
      bomCheck = verifyBomContent(text);
      kindOk = bomCheck.ok;
    } else if (kind === 'pnp') {
      const text = decodeExportTextBuffer(buf);
      pnpRawText = text;
      pnpCheck = verifyBomContent(text);
      kindOk = pnpCheck.ok;
    }

    artifacts.push({
      kind,
      ok: kindOk,
      fileName: safeName,
      filePath: fullPath,
      bytes: buf.length,
    });
  }

  const mfgGate = evaluateManufactureDeliverablesGate({
    gerberCheck,
    bomText: bomRawText,
    pnpText: pnpRawText,
  });

  return {
    ok: artifacts.length > 0 && artifacts.every((a) => a.ok) && mfgGate.ok,
    editorVersion: val.editorVersion ?? null,
    projectName: val.projectName || 'LiveProject',
    copperLayers,
    outputDir,
    artifacts,
    gerberCheck,
    bomCheck,
    pnpCheck,
    mfgGate,
  };
}
