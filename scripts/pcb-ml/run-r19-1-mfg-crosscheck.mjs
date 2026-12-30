// R19.1 (Backplane Addendum) — Real Production Files (Gerber / Drill / BOM / PnP) Cross-Check.
//
// Strictly read-only on all designs, exports, and `data/learned-patterns.json`.
// Cross-checks real same-revision exported manufacturing packages against real captured PCB/schematic data,
// reporting exact matches, quantified discrepancies, and explicit uncovered scope.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, '.cache/pcb-ml-r19-1-mfg-crosscheck');
fs.mkdirSync(OUT_DIR, { recursive: true });

function sha256Upper(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toUpperCase();
}

function readTextAutoEncoding(fp) {
  const buf = fs.readFileSync(fp);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  // Heuristic: many null bytes at odd indices => UTF-16LE without BOM
  let zeros = 0;
  for (let i = 1; i < Math.min(buf.length, 200); i += 2) if (buf[i] === 0) zeros++;
  if (zeros > 40) return buf.toString('utf16le');
  return buf.toString('utf8');
}

function unzipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`Invalid ZIP archive: ${zipPath}`);
  const cdCount = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < cdCount; i++) {
    const compMethod = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const cmtLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = compMethod === 8 ? zlib.inflateRawSync(raw) : raw;
    out[name] = data.toString('utf8');
    off += 46 + nameLen + extraLen + cmtLen;
  }
  return out;
}

function parseExcellonDrill(text) {
  const tools = {};
  let currentTool = null;
  const hits = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    const tDef = line.match(/^(T\d+)C([\d.]+)/i);
    if (tDef) {
      tools[tDef[1].toUpperCase()] = Number(tDef[2]);
      continue;
    }
    const tSel = line.match(/^(T\d+)$/i);
    if (tSel && tSel[1].toUpperCase() !== 'T00') {
      currentTool = tSel[1].toUpperCase();
      continue;
    }
    const xy = line.match(/^X([+-]?[\d.]+)Y([+-]?[\d.]+)/i);
    if (xy) {
      hits.push({
        tool: currentTool,
        diameterMm: currentTool ? tools[currentTool] ?? null : null,
        x: Number(xy[1]),
        y: Number(xy[2]),
      });
    }
  }
  return { tools, hitCount: hits.length, hits };
}

function parseGerberOutlineBbox(gkoText) {
  // Parse %FSLAX45Y45*% or standard EasyEDA Pro Gerber decimal/fixed coords
  const fsMatch = gkoText.match(/%FS[LT][AI]X(\d)(\d)Y(\d)(\d)\*%/);
  const scaleX = fsMatch ? Math.pow(10, Number(fsMatch[2])) : 100000;
  const scaleY = fsMatch ? Math.pow(10, Number(fsMatch[4])) : 100000;
  const unitMm = !/%MOIN\*%/.test(gkoText);
  const factor = unitMm ? 1 : 25.4;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let curX = null, curY = null;
  let coordCount = 0;
  for (const rawLine of gkoText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('G04') || line.startsWith('%')) continue;
    const mx = line.match(/X([+-]?\d+)/);
    const my = line.match(/Y([+-]?\d+)/);
    if (mx) curX = (Number(mx[1]) / scaleX) * factor;
    if (my) curY = (Number(my[1]) / scaleY) * factor;
    if ((mx || my) && curX !== null && curY !== null && /D0[123]\*/.test(line)) {
      coordCount++;
      if (curX < minX) minX = curX;
      if (curX > maxX) maxX = curX;
      if (curY < minY) minY = curY;
      if (curY > maxY) maxY = curY;
    }
  }
  return coordCount > 0
    ? {
        coordCount,
        minX: Number(minX.toFixed(3)),
        maxX: Number(maxX.toFixed(3)),
        minY: Number(minY.toFixed(3)),
        maxY: Number(maxY.toFixed(3)),
        widthMm: Number((maxX - minX).toFixed(3)),
        heightMm: Number((maxY - minY).toFixed(3)),
      }
    : null;
}

function parseTsvTable(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const cleanCell = (s) => s.trim().replace(/^"|"$/g, '');
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const headers = lines[0].split(sep).map(cleanCell);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(sep).map(cleanCell);
    const row = {};
    for (let j = 0; j < headers.length; j++) row[headers[j]] = cols[j] ?? '';
    rows.push(row);
  }
  return rows;
}

function parseMmVal(str) {
  const n = Number(String(str ?? '').replace(/mm$/i, '').trim());
  return Number.isFinite(n) ? n : null;
}

// 1. Primary Same-Revision Cross-Check: stm32f103c8t6-compact-44x30-2026-12-16 vs live-capture-final2.json
const compactCapturePath = path.join(ROOT, 'data/designs/stm32f103c8t6-min-live-2026-12-16/compact/live-capture-final2.json');
const compactExportDir = path.join(ROOT, 'data/exports/stm32f103c8t6-compact-44x30-2026-12-16');
const compactProject = JSON.parse(fs.readFileSync(compactCapturePath, 'utf8'));
const gerberFiles = unzipEntries(path.join(compactExportDir, 'Gerber_Verified.zip'));
const bomRows = parseTsvTable(readTextAutoEncoding(path.join(compactExportDir, 'BOM_Verified.csv')));
const pnpRows = parseTsvTable(readTextAutoEncoding(path.join(compactExportDir, 'PnP_Verified')));

const required2LLayers = [
  'Gerber_TopLayer.GTL',
  'Gerber_BottomLayer.GBL',
  'Gerber_TopSilkscreenLayer.GTO',
  'Gerber_BottomSilkscreenLayer.GBO',
  'Gerber_TopSolderMaskLayer.GTS',
  'Gerber_BottomSolderMaskLayer.GBS',
  'Gerber_TopPasteMaskLayer.GTP',
  'Gerber_BoardOutlineLayer.GKO',
  'Drill_PTH_Through.DRL',
  'Drill_NPTH_Through.DRL',
  'Drill_PTH_Through_Via.DRL',
];
const missingLayers = required2LLayers.filter((f) => !gerberFiles[f] || gerberFiles[f].trim().length === 0);
const gkoBbox = parseGerberOutlineBbox(gerberFiles['Gerber_BoardOutlineLayer.GKO'] ?? '');
const drillPth = parseExcellonDrill(gerberFiles['Drill_PTH_Through.DRL'] ?? '');
const drillVia = parseExcellonDrill(gerberFiles['Drill_PTH_Through_Via.DRL'] ?? '');
const drillNpth = parseExcellonDrill(gerberFiles['Drill_NPTH_Through.DRL'] ?? '');

// BOM designators vs Schematic & PCB
const bomDesignators = [];
const bomMissingLcsc = [];
for (const r of bomRows) {
  const desList = String(r.Designator ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const d of desList) bomDesignators.push(d);
  if (!/^C\d+$/i.test(String(r['Supplier Part'] ?? '').trim())) {
    bomMissingLcsc.push({ designator: r.Designator, supplierPart: r['Supplier Part'] });
  }
}
const schDesignators = (compactProject.schematic?.components ?? []).map((c) => c.designator).sort();
const pcbDesignators = (compactProject.pcb?.footprints ?? []).map((f) => f.designator).sort();
const bomDesSet = new Set(bomDesignators);
const pcbDesSet = new Set(pcbDesignators);
const pnpDesSet = new Set(pnpRows.map((r) => r.Designator).filter(Boolean));

const inPcbNotBom = pcbDesignators.filter((d) => !bomDesSet.has(d));
const inBomNotPcb = [...bomDesSet].filter((d) => !pcbDesSet.has(d));
const inPcbNotPnp = pcbDesignators.filter((d) => !pnpDesSet.has(d));
const inPnpNotPcb = [...pnpDesSet].filter((d) => !pcbDesSet.has(d));

// PnP coordinate rigid-offset & layer/rotation check against live-capture-final2.json
const fpByDes = new Map((compactProject.pcb?.footprints ?? []).map((f) => [f.designator, f]));
const offsets = [];
const layerMismatches = [];
const rotationDiffs = [];
for (const r of pnpRows) {
  const fp = fpByDes.get(r.Designator);
  if (!fp) continue;
  const px = parseMmVal(r['Mid X']);
  const py = parseMmVal(r['Mid Y']);
  if (px !== null && py !== null) {
    offsets.push({ des: r.Designator, dx: Number((px - fp.x).toFixed(4)), dy: Number((py - fp.y).toFixed(4)) });
  }
  const pnpLayer = r.Layer === 'T' ? 'TOP' : r.Layer === 'B' ? 'BOTTOM' : r.Layer;
  if (pnpLayer !== fp.layer) {
    layerMismatches.push({ des: r.Designator, pnpLayer, pcbLayer: fp.layer });
  }
  const pnpRot = ((Number(r.Rotation) % 360) + 360) % 360;
  const pcbRot = ((Number(fp.rotation ?? 0) % 360) + 360) % 360;
  if (Math.abs(pnpRot - pcbRot) > 0.5) {
    rotationDiffs.push({ des: r.Designator, pnpRot, pcbRot });
  }
}
const medDx = offsets.length ? offsets[Math.floor(offsets.length / 2)].dx : 0;
const medDy = offsets.length ? offsets[Math.floor(offsets.length / 2)].dy : 0;
const coordOutliers = offsets
  .map((o) => ({ des: o.des, errX: Number((o.dx - medDx).toFixed(4)), errY: Number((o.dy - medDy).toFixed(4)), errDist: Number(Math.hypot(o.dx - medDx, o.dy - medDy).toFixed(4)) }))
  .filter((o) => o.errDist > 0.15);

// Count through-hole pads in PCB
const thPadsCount = (compactProject.pcb?.footprints ?? []).reduce(
  (sum, fp) => sum + (fp.pads ?? []).filter((p) => p.throughHole).length,
  0
);
const pcbViaCount = (compactProject.pcb?.vias ?? []).length;

// 2. Secondary Real Export Packages Internal Cross-Check (BOM <-> PnP <-> Gerber layers)
const secondaryPackages = [
  'stm32f103c8t6-full-56x44-2026-12-16',
  'stm32f103c8t6-min-2026-12-16',
  'drill-v4126',
].map((name) => {
  const dir = path.join(ROOT, 'data/exports', name);
  const zipPath = fs.existsSync(path.join(dir, 'Gerber_Verified.zip'))
    ? path.join(dir, 'Gerber_Verified.zip')
    : path.join(dir, 'Gerber_Verified');
  const gFiles = unzipEntries(zipPath);
  const gko = parseGerberOutlineBbox(gFiles['Gerber_BoardOutlineLayer.GKO'] ?? '');
  const pth = parseExcellonDrill(gFiles['Drill_PTH_Through.DRL'] ?? '');
  const via = parseExcellonDrill(gFiles['Drill_PTH_Through_Via.DRL'] ?? '');
  const npth = parseExcellonDrill(gFiles['Drill_NPTH_Through.DRL'] ?? '');
  const bRows = parseTsvTable(readTextAutoEncoding(path.join(dir, 'BOM_Verified.csv')));
  const pRows = parseTsvTable(readTextAutoEncoding(path.join(dir, 'PnP_Verified')));
  const bDes = new Set(
    bRows.flatMap((r) =>
      String(r.Designator ?? '')
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
  const pDes = new Set(pRows.map((r) => r.Designator).filter(Boolean));
  return {
    packageName: name,
    exportDir: `data/exports/${name}`,
    gerberEntryCount: Object.keys(gFiles).length,
    missing2LCoreLayers: required2LLayers.filter((f) => !gFiles[f] || !gFiles[f].trim()),
    gkoBboxMm: gko,
    drillCounts: { pthTotal: pth.hitCount, viaOnly: via.hitCount, npth: npth.hitCount, pthToolsMm: pth.tools, viaToolsMm: via.tools },
    bomDesignatorCount: bDes.size,
    pnpDesignatorCount: pDes.size,
    bomMinusPnp: [...bDes].filter((d) => !pDes.has(d)),
    pnpMinusBom: [...pDes].filter((d) => !bDes.has(d)),
  };
});

const report = {
  verifiedAt: new Date().toISOString(),
  checkEngine: 'r19.1-production-files-crosscheck-v1',
  primarySameRevisionCheck: {
    designName: 'STM32F103C8T6 最小系统板 紧凑版 (44×30mm, 2层)',
    captureFile: 'data/designs/stm32f103c8t6-min-live-2026-12-16/compact/live-capture-final2.json',
    captureSha256: sha256Upper(compactCapturePath),
    exportDir: 'data/exports/stm32f103c8t6-compact-44x30-2026-12-16',
    officialDrcAtCapture: compactProject.capture?.officialDrc ?? null,
    gerber: {
      totalZipEntries: Object.keys(gerberFiles).length,
      missingRequiredLayers: missingLayers,
      outlineGkoBboxMm: gkoBbox,
      designBoardSizeMm: { widthMm: compactProject.board.widthMm, heightMm: compactProject.board.heightMm },
      outlineSizeDiffMm: gkoBbox
        ? {
            dWidthMm: Number(Math.abs(gkoBbox.widthMm - compactProject.board.widthMm).toFixed(3)),
            dHeightMm: Number(Math.abs(gkoBbox.heightMm - compactProject.board.heightMm).toFixed(3)),
          }
        : null,
      outlineMatchWithin01mm: Boolean(
        gkoBbox &&
          Math.abs(gkoBbox.widthMm - compactProject.board.widthMm) <= 0.1 &&
          Math.abs(gkoBbox.heightMm - compactProject.board.heightMm) <= 0.1
      ),
    },
    drill: {
      pcbViaCount,
      excellonViaHitCount: drillVia.hitCount,
      viaCountExactMatch: pcbViaCount === drillVia.hitCount,
      pcbThroughHolePadCount: thPadsCount,
      excellonPthHitCount: drillPth.hitCount,
      excellonNpthHitCount: drillNpth.hitCount,
      pthToolsMm: drillPth.tools,
      viaToolsMm: drillVia.tools,
      npthToolsMm: drillNpth.tools,
      note: 'Drill_PTH_Through.DRL 包含过孔 + 插件焊盘 + 接插件定位金属孔（如 Type-C 4个金属外壳固定孔），故 PTH 孔数 >= via + thPads 属正常工艺现象',
    },
    bomAndPnp: {
      schematicCount: schDesignators.length,
      pcbFootprintCount: pcbDesignators.length,
      bomDesignatorCount: bomDesSet.size,
      pnpDesignatorCount: pnpDesSet.size,
      inPcbNotBom,
      inBomNotPcb,
      inPcbNotPnp,
      inPnpNotPcb,
      bomMissingLcsc,
      layerMismatches,
      rotationDiffs,
      rigidTranslationMm: { dx: medDx, dy: medDy },
      coordOutliersOver015mm: coordOutliers,
      allDesignators1to1Matched:
        inPcbNotBom.length === 0 &&
        inBomNotPcb.length === 0 &&
        inPcbNotPnp.length === 0 &&
        inPnpNotPcb.length === 0 &&
        layerMismatches.length === 0 &&
        coordOutliers.length === 0,
    },
  },
  secondaryRealExportChecks: secondaryPackages,
  explicitUncoveredScope: [
    '三块独立 holdout 板卡（泰山派 / ESP32 / 地阔星）仅在本地进行了离线几何导出与局部布线评测，仓库中无对应同版 Gerber/Drill/BOM/PnP 导出包，不计入 R19.1 生产文件交叉核验通过范围。',
    '本交叉核验覆盖层完整性、外框尺寸、钻孔数/孔径、BOM/PnP/原理图/PCB 位号与坐标对齐；不含物理制板、飞针实测、SMT 首件、限流上电与示波器实板验证。',
  ],
};

const outPath = path.join(OUT_DIR, 'r19-1-mfg-crosscheck-report.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(
  JSON.stringify(
    {
      outPath,
      primaryGerberMissing: report.primarySameRevisionCheck.gerber.missingRequiredLayers,
      primaryOutlineMatch: report.primarySameRevisionCheck.gerber.outlineMatchWithin01mm,
      primaryOutlineGko: report.primarySameRevisionCheck.gerber.outlineGkoBboxMm,
      primaryViaMatch: `${report.primarySameRevisionCheck.drill.pcbViaCount} vs ${report.primarySameRevisionCheck.drill.excellonViaHitCount} (${report.primarySameRevisionCheck.drill.viaCountExactMatch})`,
      primaryPthNpth: { pth: drillPth.hitCount, npth: drillNpth.hitCount, thPads: thPadsCount },
      primaryBomPnp1to1: report.primarySameRevisionCheck.bomAndPnp.allDesignators1to1Matched,
      primaryCoordOutliers: coordOutliers.length,
      primaryRotDiffs: rotationDiffs.length,
      secondaryCount: secondaryPackages.length,
      secondarySummary: secondaryPackages.map((s) => ({
        name: s.packageName,
        missingLayers: s.missing2LCoreLayers.length,
        gko: s.gkoBboxMm ? `${s.gkoBboxMm.widthMm}x${s.gkoBboxMm.heightMm}` : null,
        via: s.drillCounts.viaOnly,
        bomVsPnp: `${s.bomDesignatorCount} vs ${s.pnpDesignatorCount}`,
      })),
    },
    null,
    2
  )
);
