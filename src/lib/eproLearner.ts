/**
 * Native EasyEDA Pro (.epro / .eprj3) Schematic & PCB Layout Self-Learning Engine.
 *
 * Parses real user-imported or official JLCEDA Pro archives (ZIP containing .esch + .epcb),
 * extracts quantitative Schematic + PCB layout/routing/via/keepout/silkscreen/LCSC priors,
 * persists them into `data/learned-patterns.json`, and dynamically compiles evolved Markdown
 * guidance (`references/lceda-learned-patterns.md`) for both Sub-Agent prompts and Skill ZIP exports.
 */
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import type {
  CircuitBlockSummary,
  DesignDrawingAction,
  EdaProject,
  PcbFootprint,
  SchematicComponent,
} from '../types/eda.ts';
import { formatInvokeCommand, LcedaScripts } from './lcedaCli.ts';

export interface LearnedSchematicMetrics {
  sheetCount: number;
  sheetWidth10Mil: number;
  sheetHeight10Mil: number;
  realComponentCount: number;
  netFlagCount: number;
  bentoBoxCount: number;
  boxTitles: string[];
  wireCount: number;
  wireSegmentCount: number;
  wireLenMedian10Mil: number;
  wireLenP90_10Mil: number;
  wireLenMax10Mil: number;
  verticalPassiveRatio: number; // % of 2-pin C/R rotated 90/270
  medianNearestNeighbor10Mil: number;
}

export interface LearnedPcbMetrics {
  pcbCount: number;
  boardWidthMm: number;
  boardHeightMm: number;
  layerCount: number;
  footprintCount: number;
  trackCount: number;
  signalTrackMedianMil: number;
  powerTrackMedianMil: number;
  gndTrackMedianMil: number;
  viaCount: number;
  gndViaCount: number;
  gndStitchingRatio: number; // 0..1
  viaModeDrillMil: number;
  viaModeOuterMil: number;
  arcCount: number;
  teardropCount: number;
  keepoutRegionCount: number;
  topSilkCount: number;
  bottomSilkCount: number;
  hasDualSidedSilk: boolean;
}

export interface LearnedLcscPart {
  lcscPart: string;
  designatorPrefix: string;
  value: string;
  name: string;
  footprint: string;
  count: number;
}

export interface LearnedSubcircuitComponent {
  designator: string;
  prefix: string;
  name: string;
  value: string;
  lcscPart: string;
  footprint: string;
  relX: number;
  relY: number;
  rotation: number;
}

export interface LearnedCircuitBlockTemplate {
  blockId: string;
  title: string;
  sourceProject: string;
  category: 'POWER' | 'INTERFACE' | 'CLOCK' | 'CONTROL' | 'MCU_SUPPORT' | 'RF' | 'PERIPHERAL';
  boxWidth10Mil: number;
  boxHeight10Mil: number;
  wireCount: number;
  powerNets: string[];
  components: LearnedSubcircuitComponent[];
}

export interface LearnedEproRecord {
  id: string;
  projectName: string;
  fileName: string;
  ingestedAt: string;
  source: 'upload' | 'local_path' | 'builtin_seed' | 'mcp_agent';
  tags: string[];
  notes: string;
  schematic: LearnedSchematicMetrics;
  pcb: LearnedPcbMetrics;
  lcscParts: LearnedLcscPart[];
  learnedBlocks: LearnedCircuitBlockTemplate[];
  distilledHighlights: string[];
}

export interface AggregatedLcscPart {
  lcscPart: string;
  value: string;
  name: string;
  footprint: string;
  designatorPrefix: string;
  seenInProjects: number;
  totalInstances: number;
  projects: string[];
}

export interface EvolvedDesignPriors {
  revision: number;
  updatedAt: string;
  sampleCount: number;
  schematic: {
    targetSheet10Mil: { width: number; height: number };
    avgBentoBoxCount: number;
    targetNearestNeighbor10Mil: number;
    targetWireMedian10Mil: number;
    targetWireP90_10Mil: number;
    targetVerticalPassiveRatio: number;
  };
  pcb: {
    recommendedSignalWidthMil: number;
    recommendedPowerWidthMil: number;
    recommendedGndWidthMil: number;
    recommendedViaDrillMil: number;
    recommendedViaOuterMil: number;
    targetGndStitchingRatio: number;
    keepoutUsageRate: number;
    dualSidedSilkRate: number;
  };
  goldenLcscCatalog: AggregatedLcscPart[];
  learnedBlocks: LearnedCircuitBlockTemplate[];
  evolvedRules: string[];
}

export interface LearnedLibraryStore {
  version: 1;
  revision: number;
  updatedAt: string;
  records: LearnedEproRecord[];
  priors: EvolvedDesignPriors;
}

const DATA_FILE = path.resolve(process.cwd(), 'data', 'learned-patterns.json');
const REF_MD_FILE = path.resolve(process.cwd(), 'references', 'lceda-learned-patterns.md');

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Number(((s[mid - 1] + s[mid]) / 2).toFixed(2)) : Number(s[mid].toFixed(2));
}

function percentile(nums: number[], p: number): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)));
  return Number(s[idx].toFixed(2));
}

function modeNumber(nums: number[], fallback: number): number {
  if (!nums.length) return fallback;
  const freq = new Map<number, number>();
  for (const n of nums) {
    const key = Math.round(n * 10) / 10;
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }
  let bestVal = fallback;
  let bestCnt = -1;
  for (const [k, cnt] of freq.entries()) {
    if (cnt > bestCnt) {
      bestCnt = cnt;
      bestVal = k;
    }
  }
  return bestVal;
}

function isPowerNetName(n: string): boolean {
  return /^(VCC|VDD|3V3|3\.3V|5V|\+5V|VBUS|VBUS_5V|VIN|VOUT|VBAT|12V|24V|PWR)/i.test(n.trim());
}

function isGndNetName(n: string): boolean {
  return /^(GND|AGND|DGND|PGND|VSS|GND_)/i.test(n.trim());
}

function parseJsonLines(text: string): unknown[][] {
  const out: unknown[][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('[')) continue;
    try {
      const parsed = JSON.parse(line);
      if (Array.isArray(parsed) && parsed.length > 0) out.push(parsed);
    } catch {
      // Skip malformed line
    }
  }
  return out;
}

export async function analyzeEproBuffer(
  buffer: Buffer,
  fileName: string,
  options?: { source?: LearnedEproRecord['source']; tags?: string[]; notes?: string }
): Promise<LearnedEproRecord> {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files);

  let projectName = fileName.replace(/\.(epro|eprj3|zip)$/i, '').replace(/^Pro(Prj|Doc)_/i, '').replace(/_\d{4}-\d{2}-\d{2}$/, '');
  const projJsonEntry = zip.file('project.json');
  if (projJsonEntry) {
    try {
      const pj = JSON.parse(await projJsonEntry.async('string')) as Record<string, unknown>;
      if (typeof pj.friendlyName === 'string' && pj.friendlyName.trim()) projectName = pj.friendlyName.trim();
      else if (typeof pj.name === 'string' && pj.name.trim()) projectName = pj.name.trim();
    } catch {
      // ignore
    }
  }

  // --- 1. Parse all Schematic sheets (.esch) ---
  const eschNames = names.filter((n) => /\.esch$/i.test(n));
  let sheetW = 1170;
  let sheetH = 825;
  let realCompCount = 0;
  let netFlagCount = 0;
  let bentoBoxCount = 0;
  const boxTitles: string[] = [];
  let wireCount = 0;
  const wireSegLens: number[] = [];
  let totalPassives = 0;
  let verticalPassives = 0;
  const allNnDists: number[] = [];
  const lcscMap = new Map<string, LearnedLcscPart>();
  const learnedBlocks: LearnedCircuitBlockTemplate[] = [];

  // Map Symbol/Device UUID -> LCSC/Footprint from project.json so subcircuit templates have full BOM metadata
  const devMetaByUuid = new Map<string, { lcscPart: string; footprint: string; name: string; value: string }>();
  if (projJsonEntry) {
    try {
      const pj = JSON.parse(await projJsonEntry.async('string')) as Record<string, unknown>;
      const devices = (pj.devices ?? {}) as Record<string, Record<string, unknown>>;
      for (const [uuid, dev] of Object.entries(devices)) {
        const attrs = (dev.attributes ?? {}) as Record<string, unknown>;
        const sp = String(attrs['Supplier Part'] ?? attrs['LCSC Part'] ?? '').trim().toUpperCase();
        devMetaByUuid.set(uuid, {
          lcscPart: /^C\d{4,}$/.test(sp) ? sp : '',
          footprint: String(attrs['Footprint Name'] ?? attrs.Footprint ?? '').trim(),
          name: String(attrs.Name ?? dev.title ?? '').trim(),
          value: String(attrs.Value ?? '').trim(),
        });
      }
    } catch {
      // ignore
    }
  }

  const classifyBlockCategory = (title: string, compText: string): LearnedCircuitBlockTemplate['category'] => {
    const t = `${title} ${compText}`.toUpperCase();
    if (/LDO|BUCK|BOOST|5V|3\.3V|3V3|电源|供电|稳压|充电|电池|电源开关/.test(t)) return 'POWER';
    if (/晶振|OSC|XTAL|CLOCK|时钟/.test(t)) return 'CLOCK';
    if (/TYPE-?C|USB|CH340|UART|串口|SWD|JTAG|下载|排针|排母|CAN|485/.test(t)) return 'INTERFACE';
    if (/复位|RESET|BOOT|LED|按键|指示/.test(t)) return 'CONTROL';
    if (/去耦|滤波|DECAP|主控电源/.test(t)) return 'MCU_SUPPORT';
    if (/RF|WIFI|BLE|ESP|ANT|天线|NFC/.test(t)) return 'RF';
    return 'PERIPHERAL';
  };

  for (const ef of eschNames) {
    const text = await zip.file(ef)!.async('string');
    const rows = parseJsonLines(text);
    const attrsByParent = new Map<string, Record<string, string>>();
    const comps: unknown[][] = [];
    const sheetRects: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const sheetTexts: Array<{ x: number; y: number; text: string }> = [];
    const sheetWirePts: Array<{ x: number; y: number }> = [];

    for (const r of rows) {
      const tag = String(r[0] || '');
      if (tag === 'ATTR' && r.length >= 5) {
        const pid = String(r[2] || '');
        const key = String(r[3] || '');
        const val = String(r[4] ?? '');
        let bag = attrsByParent.get(pid);
        if (!bag) {
          bag = {};
          attrsByParent.set(pid, bag);
        }
        bag[key] = val;
      } else if (tag === 'COMPONENT') {
        comps.push(r);
      } else if (tag === 'RECT') {
        bentoBoxCount++;
        const rx1 = Number(r[2]), ry1 = Number(r[3]), rx2 = Number(r[4]), ry2 = Number(r[5]);
        if (Number.isFinite(rx1) && Number.isFinite(ry1) && Number.isFinite(rx2) && Number.isFinite(ry2)) {
          sheetRects.push({
            x1: Math.min(rx1, rx2),
            y1: Math.min(ry1, ry2),
            x2: Math.max(rx1, rx2),
            y2: Math.max(ry1, ry2),
          });
        }
      } else if (tag === 'TEXT') {
        const tx = Number(r[2]), ty = Number(r[3]);
        const txt = String(r[5] || '').trim();
        if (txt && txt.length >= 2 && txt.length <= 42) {
          if (!boxTitles.includes(txt)) boxTitles.push(txt);
          if (Number.isFinite(tx) && Number.isFinite(ty)) sheetTexts.push({ x: tx, y: ty, text: txt });
        }
      } else if (tag === 'WIRE') {
        wireCount++;
        const segs = r[2];
        if (Array.isArray(segs)) {
          for (const seg of segs) {
            if (!Array.isArray(seg)) continue;
            if (seg.length >= 2 && Number.isFinite(Number(seg[0])) && Number.isFinite(Number(seg[1]))) {
              sheetWirePts.push({ x: Number(seg[0]), y: Number(seg[1]) });
            }
            for (let i = 0; i + 3 < seg.length; i += 2) {
              const len = Math.abs(Number(seg[i + 2]) - Number(seg[i])) + Math.abs(Number(seg[i + 3]) - Number(seg[i + 1]));
              if (Number.isFinite(len) && len > 0) wireSegLens.push(len);
            }
          }
        }
      }
    }

    const sheetPts: Array<{ x: number; y: number }> = [];
    const sheetRealComps: Array<{
      x: number; y: number; rot: number; des: string; prefix: string; name: string; value: string; lcscPart: string; footprint: string;
    }> = [];
    const sheetPowerFlags: Array<{ x: number; y: number; net: string }> = [];

    for (const c of comps) {
      const cid = String(c[1] || '');
      const sym = String(c[2] || '');
      const x = Number(c[3]);
      const y = Number(c[4]);
      const rot = ((Number(c[5] ?? 0) % 360) + 360) % 360;
      const a = attrsByParent.get(cid) ?? {};
      if (a.Width && a.Height && Number(a.Width) >= 600) {
        sheetW = Number(a.Width);
        sheetH = Number(a.Height);
        continue;
      }
      const des = (a.Designator || '').trim();
      const isFlag =
        !des ||
        des.startsWith('#') ||
        Boolean(a['Global Net Name']) ||
        /GND|VCC|NETFLAG|FLAG/i.test(sym);
      if (isFlag) {
        netFlagCount++;
        const gNet = (a['Global Net Name'] || a.Name || '').trim();
        if (gNet && Number.isFinite(x) && Number.isFinite(y)) sheetPowerFlags.push({ x, y, net: gNet });
        continue;
      }
      realCompCount++;
      if (Number.isFinite(x) && Number.isFinite(y)) sheetPts.push({ x, y });

      if (/^(C|R)\d+$/i.test(des)) {
        totalPassives++;
        if (rot === 90 || rot === 270) verticalPassives++;
      }

      const devMeta = devMetaByUuid.get(a.Device || '');
      const sp = (a['Supplier Part'] || a['LCSC Part'] || a['LCSC'] || devMeta?.lcscPart || '').trim().toUpperCase();
      const prefix = des.replace(/\d+.*$/, '') || 'U';
      const cleanMetaText = (s: string) => (/^=\{.*\}$/.test(s) || /^[0-9a-f]{32}$/i.test(s) ? '' : s);
      const valStr = cleanMetaText((a.Value || devMeta?.value || '').trim());
      const nameStr = cleanMetaText((a.Name || devMeta?.name || sym.replace(/\.\d+$/, '') || '').trim());
      const fpStr = cleanMetaText((a['Footprint Name'] || devMeta?.footprint || a.Footprint || '').trim());
      if (Number.isFinite(x) && Number.isFinite(y)) {
        sheetRealComps.push({ x, y, rot, des, prefix, name: nameStr, value: valStr, lcscPart: /^C\d{4,}$/.test(sp) ? sp : '', footprint: fpStr });
      }

      if (/^C\d{4,}$/.test(sp)) {
        const existing = lcscMap.get(sp);
        if (existing) {
          existing.count++;
        } else {
          lcscMap.set(sp, {
            lcscPart: sp,
            designatorPrefix: prefix,
            value: valStr,
            name: nameStr,
            footprint: fpStr,
            count: 1,
          });
        }
      }
    }

    // Extract reusable subcircuit topology templates from each atomic RECT module box!
    for (let rIdx = 0; rIdx < sheetRects.length; rIdx++) {
      const box = sheetRects[rIdx];
      const bw = Math.round(box.x2 - box.x1);
      const bh = Math.round(box.y2 - box.y1);
      if (bw < 60 || bh < 60 || bw > 950 || bh > 650) continue; // skip sheet borders / tiny decoration boxes
      const inside = sheetRealComps.filter((rc) => rc.x >= box.x1 && rc.x <= box.x2 && rc.y >= box.y1 && rc.y <= box.y2);
      if (inside.length < 2 || inside.length > 14) continue;
      const boxTexts = sheetTexts.filter((t) => t.x >= box.x1 - 15 && t.x <= box.x2 + 15 && t.y >= box.y1 - 20 && t.y <= box.y2 + 20);
      const isNoiseTitle = (t: string) =>
        t.length > 24 || /考虑|注意|选贴|预留|待定|修改|测试|不焊|空贴|仅用于|TODO|FIXME|NOTE:|DNP/i.test(t);
      const validTitle = boxTexts.map((t) => t.text).find((t) => !isNoiseTitle(t));
      if (!validTitle && boxTexts.length > 0 && isNoiseTitle(boxTexts[0].text)) continue;
      const title = validTitle || `${projectName} 子电路 #${rIdx + 1}`;
      const cx = (box.x1 + box.x2) / 2;
      const cy = (box.y1 + box.y2) / 2;
      const boxWires = sheetWirePts.filter((wp) => wp.x >= box.x1 && wp.x <= box.x2 && wp.y >= box.y1 && wp.y <= box.y2).length;
      const pNets = [...new Set(
        sheetPowerFlags
          .filter((pf) => pf.x >= box.x1 && pf.x <= box.x2 && pf.y >= box.y1 && pf.y <= box.y2)
          .map((pf) => pf.net)
      )];
      const slug = `${projectName}_${title}`
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48);
      learnedBlocks.push({
        blockId: `learned_${slug}_${inside.length}p`,
        title,
        sourceProject: projectName,
        category: classifyBlockCategory(title, inside.map((c) => `${c.des} ${c.name} ${c.value}`).join(' ')),
        boxWidth10Mil: bw,
        boxHeight10Mil: bh,
        wireCount: boxWires,
        powerNets: pNets,
        components: inside.map((c) => ({
          designator: c.des,
          prefix: c.prefix,
          name: c.name,
          value: c.value,
          lcscPart: c.lcscPart,
          footprint: c.footprint,
          relX: Math.round(c.x - cx),
          relY: Math.round(c.y - cy),
          rotation: c.rot,
        })),
      });
    }

    for (let i = 0; i < sheetPts.length; i++) {
      let best = Infinity;
      for (let j = 0; j < sheetPts.length; j++) {
        if (i === j) continue;
        const d = Math.hypot(sheetPts[i].x - sheetPts[j].x, sheetPts[i].y - sheetPts[j].y);
        if (d < best) best = d;
      }
      if (Number.isFinite(best) && best > 0) allNnDists.push(best);
    }
  }

  // Also scan project.json / DEVICE metadata for LCSC Supplier Part IDs if not inline in .esch
  if (projJsonEntry) {
    try {
      const pj = JSON.parse(await projJsonEntry.async('string')) as Record<string, unknown>;
      const devices = (pj.devices ?? {}) as Record<string, Record<string, unknown>>;
      for (const dev of Object.values(devices)) {
        const attrs = (dev.attributes ?? {}) as Record<string, unknown>;
        const sp = String(attrs['Supplier Part'] ?? attrs['LCSC Part'] ?? '').trim().toUpperCase();
        if (/^C\d{4,}$/.test(sp) && !lcscMap.has(sp)) {
          lcscMap.set(sp, {
            lcscPart: sp,
            designatorPrefix: String(attrs.Designator ?? 'U').replace(/[?\d]+.*$/, '') || 'U',
            value: String(attrs.Value ?? '').trim(),
            name: String(attrs.Name ?? dev.title ?? '').trim(),
            footprint: String(attrs['Footprint Name'] ?? attrs.Footprint ?? '').trim(),
            count: 1,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  // --- 2. Parse all PCB files (.epcb) ---
  const epcbNames = names.filter((n) => /\.epcb$/i.test(n));
  let boardW = 0;
  let boardH = 0;
  let layerCount = 2;
  let fpCount = 0;
  let trackCount = 0;
  const sigWidths: number[] = [];
  const pwrWidths: number[] = [];
  const gndWidths: number[] = [];
  let viaCount = 0;
  let gndViaCount = 0;
  const viaDrills: number[] = [];
  const viaOuters: number[] = [];
  let arcCount = 0;
  let teardropCount = 0;
  let keepoutRegionCount = 0;
  let topSilkCount = 0;
  let bottomSilkCount = 0;

  for (const pf of epcbNames) {
    const text = await zip.file(pf)!.async('string');
    const rows = parseJsonLines(text);
    const outlineXs: number[] = [];
    const outlineYs: number[] = [];
    const copperLayers = new Set<number>();

    for (const r of rows) {
      const tag = String(r[0] || '');
      if (tag === 'COMPONENT') {
        fpCount++;
      } else if (tag === 'LINE') {
        // ['LINE', id, ?, net, layer, x1, y1, x2, y2, width, ...]
        const net = String(r[3] || '');
        const layer = Number(r[4]);
        const x1 = Number(r[5]), y1 = Number(r[6]), x2 = Number(r[7]), y2 = Number(r[8]);
        const w = Number(r[9]);
        if (layer === 11) {
          if (Number.isFinite(x1) && Number.isFinite(y1)) { outlineXs.push(x1, x2); outlineYs.push(y1, y2); }
        } else if (layer >= 1 && layer <= 2 || (layer >= 15 && layer <= 46)) {
          copperLayers.add(layer);
          trackCount++;
          if (Number.isFinite(w) && w > 0) {
            if (isGndNetName(net)) gndWidths.push(w);
            else if (isPowerNetName(net)) pwrWidths.push(w);
            else sigWidths.push(w);
          }
        }
      } else if (tag === 'POLY') {
        const layer = Number(r[4]);
        if (layer === 11 && Array.isArray(r[6])) {
          const geom = r[6] as unknown[];
          // EasyEDA Pro Rectangle primitive: ['R', x, y, width, height, rot, radius] in 1mil (or 0.01mm -> 10mil) units
          if (geom[0] === 'R' && typeof geom[1] === 'number' && typeof geom[2] === 'number' && typeof geom[3] === 'number' && typeof geom[4] === 'number') {
            outlineXs.push(geom[1], geom[1] + geom[3]);
            outlineYs.push(geom[2], geom[2] - geom[4]);
          } else {
            const collect = (arr: unknown[]) => {
              let i = 0;
              while (i < arr.length) {
                if (Array.isArray(arr[i])) {
                  collect(arr[i] as unknown[]);
                  i++;
                } else if (typeof arr[i] === 'number' && typeof arr[i + 1] === 'number') {
                  outlineXs.push(arr[i] as number);
                  outlineYs.push(arr[i + 1] as number);
                  i += 2;
                } else {
                  i++;
                }
              }
            };
            collect(geom);
          }
        }
      } else if (tag === 'VIA') {
        // ['VIA', id, ?, net, layer, x, y, drill, outer, ...]
        viaCount++;
        const net = String(r[3] || '');
        if (isGndNetName(net)) gndViaCount++;
        const drill = Number(r[7]);
        const outer = Number(r[8]);
        if (Number.isFinite(drill) && drill > 0) viaDrills.push(drill);
        if (Number.isFinite(outer) && outer > 0) viaOuters.push(outer);
      } else if (tag === 'ARC') {
        arcCount++;
      } else if (tag === 'TEARDROP') {
        teardropCount++;
      } else if (tag === 'REGION') {
        keepoutRegionCount++;
      } else if (tag === 'STRING') {
        const layer = Number(r[3]);
        if (layer === 3) topSilkCount++;
        else if (layer === 4) bottomSilkCount++;
      }
    }

    if (outlineXs.length >= 2 && outlineYs.length >= 2) {
      const spanX = Math.max(...outlineXs) - Math.min(...outlineXs);
      const spanY = Math.max(...outlineYs) - Math.min(...outlineYs);
      // EasyEDA Pro .epcb stores coordinates in 1mil (0.0254mm); if span is tiny (<200), treat as 10mil (0.254mm)
      const scale = Math.max(spanX, spanY) > 400 ? 0.0254 : 0.254;
      const wMm = spanX * scale;
      const hMm = spanY * scale;
      if (wMm > 5 && wMm < 600 && hMm > 5 && hMm < 600) {
        boardW = Number(wMm.toFixed(1));
        boardH = Number(hMm.toFixed(1));
      }
    }
    if (copperLayers.size > layerCount) layerCount = copperLayers.size;
  }

  // EasyEDA Pro .epcb stores line widths & via diameters directly in 1mil units (e.g. 4.1, 6, 8, 10, 12, 20, 24).
  // Only sub-2mm millimeter values (<= 1.8) need mm -> mil conversion; never blindly *10 values like 6mil/8mil/10mil!
  const toMil = (v: number) => Number((v > 0 && v <= 1.8 ? v * 39.3701 : v).toFixed(1));
  const sigMedMil = sigWidths.length ? toMil(median(sigWidths)) : 8;
  const pwrMedMil = pwrWidths.length ? toMil(median(pwrWidths)) : 20;
  const gndMedMil = gndWidths.length ? toMil(median(gndWidths)) : 15;
  let drillMil = viaDrills.length ? toMil(modeNumber(viaDrills, 12)) : 12;
  let outerMil = viaOuters.length ? toMil(modeNumber(viaOuters, 20)) : 20;
  if (drillMil >= outerMil) {
    outerMil = Number(Math.max(drillMil + 8, drillMil * 1.67).toFixed(1));
  }
  const stitchRatio = viaCount > 0 ? Number((gndViaCount / viaCount).toFixed(3)) : 0;
  const vertRatio = totalPassives > 0 ? Number((verticalPassives / totalPassives).toFixed(3)) : 0;

  const schematic: LearnedSchematicMetrics = {
    sheetCount: eschNames.length,
    sheetWidth10Mil: sheetW,
    sheetHeight10Mil: sheetH,
    realComponentCount: realCompCount,
    netFlagCount,
    bentoBoxCount,
    boxTitles: boxTitles.slice(0, 16),
    wireCount,
    wireSegmentCount: wireSegLens.length,
    wireLenMedian10Mil: median(wireSegLens),
    wireLenP90_10Mil: percentile(wireSegLens, 0.9),
    wireLenMax10Mil: wireSegLens.length ? Math.round(Math.max(...wireSegLens)) : 0,
    verticalPassiveRatio: vertRatio,
    medianNearestNeighbor10Mil: median(allNnDists),
  };

  const pcb: LearnedPcbMetrics = {
    pcbCount: epcbNames.length,
    boardWidthMm: boardW,
    boardHeightMm: boardH,
    layerCount,
    footprintCount: fpCount,
    trackCount,
    signalTrackMedianMil: sigMedMil,
    powerTrackMedianMil: pwrMedMil,
    gndTrackMedianMil: gndMedMil,
    viaCount,
    gndViaCount,
    gndStitchingRatio: stitchRatio,
    viaModeDrillMil: drillMil,
    viaModeOuterMil: outerMil,
    arcCount,
    teardropCount,
    keepoutRegionCount,
    topSilkCount,
    bottomSilkCount,
    hasDualSidedSilk: topSilkCount >= 5 && bottomSilkCount >= 5,
  };

  const highlights: string[] = [];
  if (schematic.bentoBoxCount >= 4) {
    highlights.push(`原理图采用 ${schematic.bentoBoxCount} 区块紧凑分区（中位紧邻 ${schematic.medianNearestNeighbor10Mil}×10mil，导线中位长 ${schematic.wireLenMedian10Mil}）`);
  }
  if (schematic.verticalPassiveRatio >= 0.45) {
    highlights.push(`阻容立式摆放占比 ${Math.round(schematic.verticalPassiveRatio * 100)}%（Power 在上、GND 在下）`);
  }
  if (pcb.viaCount > 0) {
    highlights.push(`PCB 过孔主规格 ${pcb.viaModeDrillMil}/${pcb.viaModeOuterMil}mil，GND 缝合过孔占比 ${Math.round(pcb.gndStitchingRatio * 100)}%（${pcb.gndViaCount}/${pcb.viaCount}）`);
  }
  if (pcb.keepoutRegionCount > 0) {
    highlights.push(`包含 ${pcb.keepoutRegionCount} 个禁铜/禁区（REGION），可用于晶振或天线隔离学习`);
  }
  if (pcb.hasDualSidedSilk) {
    highlights.push(`采用正反双面功能丝印（Top ${pcb.topSilkCount} / Bottom ${pcb.bottomSilkCount}）`);
  }
  if (lcscMap.size > 0) {
    highlights.push(`沉淀 ${lcscMap.size} 颗实测立创料号（${[...lcscMap.keys()].slice(0, 5).join(', ')}）`);
  }
  if (learnedBlocks.length > 0) {
    highlights.push(`自动抽取 ${learnedBlocks.length} 个可复用子电路模板（${learnedBlocks.slice(0, 4).map((b) => b.title).join('、')}）`);
  }

  return {
    id: `epro-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    projectName,
    fileName,
    ingestedAt: new Date().toISOString(),
    source: options?.source ?? 'upload',
    tags: options?.tags ?? [],
    notes: options?.notes ?? '',
    schematic,
    pcb,
    lcscParts: [...lcscMap.values()].sort((a, b) => b.count - a.count),
    learnedBlocks,
    distilledHighlights: highlights,
  };
}

export function sanitizeLearnedRecord(rec: LearnedEproRecord): LearnedEproRecord {
  const fixMil = (v: number, maxReal: number) => (v > maxReal && v <= 100 ? Number((v / 10).toFixed(1)) : v);
  const cleanText = (s: string) => (/^=\{.*\}$/.test(s) || /^[0-9a-f]{32}$/i.test(s) ? '' : s);
  const isNoiseTitle = (t: string) =>
    t.length > 24 || /考虑|注意|选贴|预留|待定|修改|测试|不焊|空贴|仅用于|TODO|FIXME|NOTE:|DNP/i.test(t);

  const pcb = { ...rec.pcb };
  pcb.signalTrackMedianMil = fixMil(pcb.signalTrackMedianMil, 30);
  pcb.powerTrackMedianMil = fixMil(pcb.powerTrackMedianMil, 50);
  pcb.gndTrackMedianMil = fixMil(pcb.gndTrackMedianMil, 50);
  pcb.viaModeDrillMil = fixMil(pcb.viaModeDrillMil, 35);
  pcb.viaModeOuterMil = fixMil(pcb.viaModeOuterMil, 60);
  if (pcb.viaModeDrillMil >= pcb.viaModeOuterMil && pcb.viaModeDrillMil > 0) {
    pcb.viaModeOuterMil = Number(Math.max(pcb.viaModeDrillMil + 8, pcb.viaModeDrillMil * 1.67).toFixed(1));
  }

  return {
    ...rec,
    pcb,
    lcscParts: rec.lcscParts.map((p) => ({
      ...p,
      value: cleanText(p.value),
      name: cleanText(p.name),
      footprint: cleanText(p.footprint),
    })),
    learnedBlocks: (rec.learnedBlocks ?? []).filter((b) => !isNoiseTitle(b.title)),
  };
}

export function computeEvolvedPriors(records: LearnedEproRecord[], revision: number): EvolvedDesignPriors {
  const cleanRecords = records.map(sanitizeLearnedRecord);
  const schRecs = cleanRecords.filter((r) => r.schematic.sheetCount > 0 && r.schematic.realComponentCount > 0);
  const pcbRecs = cleanRecords.filter((r) => r.pcb.pcbCount > 0 && r.pcb.trackCount > 0);

  const targetW = schRecs.length ? Math.round(median(schRecs.map((r) => r.schematic.sheetWidth10Mil))) : 1170;
  const targetH = schRecs.length ? Math.round(median(schRecs.map((r) => r.schematic.sheetHeight10Mil))) : 825;
  const boxedRecs = schRecs.filter((r) => r.schematic.bentoBoxCount > 0);
  const boxesPerSheet = boxedRecs.map((r) => r.schematic.bentoBoxCount / Math.max(1, r.schematic.sheetCount));
  const avgBoxes = boxesPerSheet.length ? Number(Math.min(12, Math.max(5, median(boxesPerSheet))).toFixed(1)) : 8;
  const targetNN = schRecs.length ? median(schRecs.map((r) => r.schematic.medianNearestNeighbor10Mil).filter((v) => v > 0)) : 50;
  const targetWireMed = schRecs.length ? median(schRecs.map((r) => r.schematic.wireLenMedian10Mil).filter((v) => v > 0)) : 50;
  const targetWireP90 = schRecs.length ? median(schRecs.map((r) => r.schematic.wireLenP90_10Mil).filter((v) => v > 0)) : 75;
  const targetVert = schRecs.length ? Number(median(schRecs.map((r) => r.schematic.verticalPassiveRatio)).toFixed(2)) : 0.65;

  const sigW = pcbRecs.length ? Number(Math.max(6, Math.min(12, median(pcbRecs.map((r) => r.pcb.signalTrackMedianMil)))).toFixed(1)) : 8;
  const pwrW = pcbRecs.length ? Number(Math.max(15, median(pcbRecs.map((r) => r.pcb.powerTrackMedianMil))).toFixed(1)) : 20;
  const gndW = pcbRecs.length ? Number(Math.max(15, median(pcbRecs.map((r) => r.pcb.gndTrackMedianMil))).toFixed(1)) : 15;
  const viaDrill = pcbRecs.length ? modeNumber(pcbRecs.map((r) => r.pcb.viaModeDrillMil), 12) : 12;
  const viaOuter = pcbRecs.length ? modeNumber(pcbRecs.map((r) => r.pcb.viaModeOuterMil), 24) : 24;
  const stitchRecs = pcbRecs.filter((r) => r.pcb.viaCount >= 10);
  const targetStitch = stitchRecs.length ? Number(median(stitchRecs.map((r) => r.pcb.gndStitchingRatio)).toFixed(2)) : 0.6;
  const keepoutRate = pcbRecs.length ? Number((pcbRecs.filter((r) => r.pcb.keepoutRegionCount > 0).length / pcbRecs.length).toFixed(2)) : 0.8;
  const dualSilkRate = pcbRecs.length ? Number((pcbRecs.filter((r) => r.pcb.hasDualSidedSilk).length / pcbRecs.length).toFixed(2)) : 0.5;

  // Aggregate LCSC golden parts across all learned projects
  const aggMap = new Map<string, AggregatedLcscPart>();
  for (const rec of cleanRecords) {
    for (const part of rec.lcscParts) {
      const ex = aggMap.get(part.lcscPart);
      if (ex) {
        ex.seenInProjects += 1;
        ex.totalInstances += part.count;
        if (!ex.projects.includes(rec.projectName)) ex.projects.push(rec.projectName);
        if (!ex.value && part.value) ex.value = part.value;
        if (!ex.name && part.name) ex.name = part.name;
        if (!ex.footprint && part.footprint) ex.footprint = part.footprint;
      } else {
        aggMap.set(part.lcscPart, {
          lcscPart: part.lcscPart,
          value: part.value,
          name: part.name,
          footprint: part.footprint,
          designatorPrefix: part.designatorPrefix,
          seenInProjects: 1,
          totalInstances: part.count,
          projects: [rec.projectName],
        });
      }
    }
  }
  const goldenLcscCatalog = [...aggMap.values()]
    .sort((a, b) => b.seenInProjects - a.seenInProjects || b.totalInstances - a.totalInstances)
    .slice(0, 60);

  const blockDedup = new Map<string, LearnedCircuitBlockTemplate>();
  for (const rec of cleanRecords) {
    for (const blk of rec.learnedBlocks ?? []) {
      if (!blockDedup.has(blk.blockId)) blockDedup.set(blk.blockId, blk);
    }
  }
  const learnedBlocks = [...blockDedup.values()].slice(0, 48);

  const evolvedRules: string[] = [
    `[SCH-LAYOUT] 单页原理图控制紧凑画幅约 ${targetW}×${targetH} (10mil)，分 ${Math.max(5, Math.round(avgBoxes))} 个原子功能框，中位元件紧邻距离约 ${targetNN || 50}×10mil，中位导线长 ≤ ${Math.max(50, Math.round(targetWireMed || 50))}。`,
    `[SCH-ORIENT] 分流电容与上下拉电阻立式占比 ≥ ${Math.round(Math.max(0.55, targetVert) * 100)}%（Power 在上、GND 在下），禁止把去耦电容横排塞入大空白网格。`,
    `[PCB-TRACK] 推荐常规信号线宽 ${sigW}mil（${(sigW * 0.0254).toFixed(2)}mm）、主电源线宽 ≥ ${pwrW}mil（${(pwrW * 0.0254).toFixed(2)}mm）、GND 主干 ≥ ${gndW}mil。`,
    `[PCB-VIA] 标准免费档过孔 ${viaDrill}/${viaOuter}mil（${(viaDrill * 0.0254).toFixed(2)}/${(viaOuter * 0.0254).toFixed(2)}mm），目标 GND 缝合过孔占比约 ${Math.round(targetStitch * 100)}%。`,
    `[PCB-KEEPOUT] ${Math.round(keepoutRate * 100)}% 已学工程配置了 REGION 禁区：晶振顶层固定 [6,7] 禁铜 + 底层连续地平面，RF/ESP32 天线区顶底双层禁铜。`,
    `[PCB-SILK] ${Math.round(dualSilkRate * 100)}% 已学工程采用双面功能丝印：双排排针推荐 Top(layer=3) + Bottom(layer=4) 双面标注且统一传布尔 mirror=false。`,
  ];

  return {
    revision,
    updatedAt: new Date().toISOString(),
    sampleCount: records.length,
    schematic: {
      targetSheet10Mil: { width: targetW, height: targetH },
      avgBentoBoxCount: avgBoxes,
      targetNearestNeighbor10Mil: targetNN || 50,
      targetWireMedian10Mil: targetWireMed || 50,
      targetWireP90_10Mil: targetWireP90 || 75,
      targetVerticalPassiveRatio: targetVert,
    },
    pcb: {
      recommendedSignalWidthMil: sigW,
      recommendedPowerWidthMil: pwrW,
      recommendedGndWidthMil: gndW,
      recommendedViaDrillMil: viaDrill,
      recommendedViaOuterMil: viaOuter,
      targetGndStitchingRatio: targetStitch,
      keepoutUsageRate: keepoutRate,
      dualSidedSilkRate: dualSilkRate,
    },
    goldenLcscCatalog,
    learnedBlocks,
    evolvedRules,
  };
}

export function renderLearnedPatternsMarkdown(store: LearnedLibraryStore): string {
  const { priors, records } = store;
  const lines: string[] = [
    `# 自进化工程学习知识库（Auto-Evolved .epro Patterns · Rev.${store.revision}）`,
    '',
    `> 更新时间：${store.updatedAt} ｜ 已学习真实嘉立创工程：**${records.length} 份**`,
    '> 本文件由 `src/lib/eproLearner.ts` 根据用户/主 Agent 导入的 `.epro` 工程自动蒸馏生成，并实时注入子 Agent 系统提示词与 Skill 导出包。',
    '',
    '## 一、动态进化规则（Evolved Design Priors）',
    '',
    ...priors.evolvedRules.map((r, i) => `${i + 1}. ${r}`),
    '',
    '## 二、已学习工程样本统计',
    '',
    '| 工程名称 | 原理图器件/框数/导线中位 | PCB 尺寸/过孔/GND缝合占比 | 禁铜区 / 双面丝印 | 实测料号 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...records.map((r) => {
      const sch = `${r.schematic.realComponentCount}件 / ${r.schematic.bentoBoxCount}框 / L=${r.schematic.wireLenMedian10Mil}`;
      const pcb = r.pcb.pcbCount > 0
        ? `${r.pcb.boardWidthMm}×${r.pcb.boardHeightMm}mm / ${r.pcb.viaModeDrillMil}/${r.pcb.viaModeOuterMil}mil / ${Math.round(r.pcb.gndStitchingRatio * 100)}%`
        : '仅原理图';
      const extra = r.pcb.pcbCount > 0
        ? `${r.pcb.keepoutRegionCount}区 / ${r.pcb.hasDualSidedSilk ? `双面(${r.pcb.topSilkCount}+${r.pcb.bottomSilkCount})` : `单面(${r.pcb.topSilkCount})`}`
        : '-';
      return `| ${r.projectName} | ${sch} | ${pcb} | ${extra} | ${r.lcscParts.length} 颗 |`;
    }),
    '',
    '## 三、跨工程高频黄金立创料号（按多板实测频次排序）',
    '',
    '| 立创料号 | 类别 | 规格 / 型号 | 封装 | 出现工程数 | 总用量 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...priors.goldenLcscCatalog.slice(0, 25).map(
      (p) => `| \`${p.lcscPart}\` | ${p.designatorPrefix} | ${p.value || p.name || '-'} | ${p.footprint || '-'} | ${p.seenInProjects} | ${p.totalInstances} |`
    ),
    '',
    '## 四、已自动抽取的可复用子电路模板（Learned Circuit Blocks）',
    '',
    '| 模板 ID | 所属工程 | 子电路名称 | 类别 | 器件数 / 框尺寸 | 电源网络 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...(priors.learnedBlocks ?? []).slice(0, 25).map(
      (b) => `| \`${b.blockId}\` | ${b.sourceProject} | ${b.title} | ${b.category} | ${b.components.length}件 (${b.boxWidth10Mil}×${b.boxHeight10Mil}) | ${b.powerNets.join(', ') || '-'} |`
    ),
    '',
  ];
  return lines.join('\n');
}

export async function loadLearnedLibrary(): Promise<LearnedLibraryStore> {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw) as LearnedLibraryStore;
    if (!Array.isArray(parsed?.records) || !Number.isSafeInteger(parsed.revision) || !parsed.priors)
      throw Error('学习库结构异常，已停止更新');
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return {
    version: 1,
    revision: 0,
    updatedAt: new Date().toISOString(),
    records: [],
    priors: computeEvolvedPriors([], 0),
  };
}

let pendingUpdate = Promise.resolve();
function updateLibrary<T>(operation: () => Promise<T>): Promise<T> {
  const next = pendingUpdate.then(operation);
  pendingUpdate = next.then(() => undefined, () => undefined);
  return next;
}

async function replaceFile(target: string, contents: string) {
  const tmp = target + '.' + randomUUID() + '.tmp';
  await fs.mkdir(path.dirname(target), {recursive:true});
  try {
    await fs.writeFile(tmp, contents, {encoding:'utf8', flag:'wx'});
    await fs.rename(tmp, target);
  } finally { await fs.rm(tmp, {force:true}); }
}

export function syncLearnedReference() {
  return updateLibrary(async () => {
    const store = await loadLearnedLibrary();
    await replaceFile(REF_MD_FILE, renderLearnedPatternsMarkdown(store));
    return store;
  });
}

async function saveLearnedLibrary(store: LearnedLibraryStore): Promise<void> {
  const markdown = renderLearnedPatternsMarkdown(store);
  let previous: string | undefined;
  try { previous = await fs.readFile(DATA_FILE,'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  if (previous) await replaceFile(DATA_FILE + '.previous', previous);
  await replaceFile(DATA_FILE, JSON.stringify(store,null,2));
  try { await replaceFile(REF_MD_FILE, markdown); }
  catch { throw Error('学习库已保存，但说明文件刷新失败。请重新同步 Skill。'); }
}

export async function ingestEproAndEvolve(
  buffer: Buffer,
  fileName: string,
  options?: { source?: LearnedEproRecord['source']; tags?: string[]; notes?: string }
): Promise<{ record: LearnedEproRecord; store: LearnedLibraryStore; replacedExisting: boolean }> {
  const record = await analyzeEproBuffer(buffer, fileName, options);
  return persistRecord(record);
}

export function persistRecord(record: LearnedEproRecord, matchFileName = true, expectedRevision?:number) {
  return updateLibrary(async () => {
    const store = await loadLearnedLibrary();
    if(expectedRevision!==undefined && store.revision!==expectedRevision)throw Error('学习库已变化，请重新评估候选');
    const prevIdx = store.records.findIndex(
      (r) => r.projectName.toLowerCase() === record.projectName.toLowerCase() || (matchFileName && r.fileName.toLowerCase() === record.fileName.toLowerCase())
    );
    const replacedExisting = prevIdx >= 0;
    if (replacedExisting) {
      record.id = store.records[prevIdx].id;
      store.records[prevIdx] = record;
    } else {
      store.records.unshift(record);
    }
    store.revision = (store.revision || 0) + 1;
    store.updatedAt = new Date().toISOString();
    store.priors = computeEvolvedPriors(store.records, store.revision);
    await saveLearnedLibrary(store);
    return { record, store, replacedExisting };
  });
}

/**
 * Analyzes an unpacked EasyEDA Pro `.eprj3` project folder (or `.eprj3` index file)
 * containing JSON-lines `.esch2` (schematic) and `.epcb2` (PCB) source records!
 */
export async function analyzeEprj3Directory(
  inputPath: string,
  options?: { source?: LearnedEproRecord['source']; tags?: string[]; notes?: string }
): Promise<LearnedEproRecord> {
  const abs = path.resolve(inputPath);
  const st = await fs.stat(abs);
  const rootDir = st.isDirectory() ? abs : path.dirname(abs);
  const entries = await fs.readdir(rootDir);
  const indexFile = entries.find((f) => /\.eprj3$/i.test(f));
  const projectName = indexFile ? indexFile.replace(/\.eprj3$/i, '') : path.basename(rootDir);

  const walkExt = async (dir: string, ext: string): Promise<string[]> => {
    const found: string[] = [];
    try {
      const list = await fs.readdir(dir, { withFileTypes: true });
      for (const item of list) {
        if (item.name === 'node_modules' || item.name === '.git') continue;
        const full = path.join(dir, item.name);
        if (item.isDirectory()) found.push(...(await walkExt(full, ext)));
        else if (item.name.toLowerCase().endsWith(ext)) found.push(full);
      }
    } catch {
      // Directory may not exist
    }
    return found;
  };

  const esch2Files = await walkExt(rootDir, '.esch2');
  const epcb2Files = await walkExt(rootDir, '.epcb2');

  let realCompCount = 0;
  let netFlagCount = 0;
  let bentoBoxCount = 0;
  const boxTitles: string[] = [];
  let wireCount = 0;
  const wireSegLens: number[] = [];
  let totalPassives = 0;
  let verticalPassives = 0;
  const allNnDists: number[] = [];
  const lcscMap = new Map<string, LearnedLcscPart>();

  for (const sf of esch2Files) {
    const raw = await fs.readFile(sf, 'utf8');
    const pts: Array<{ x: number; y: number }> = [];
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      let obj: Record<string, unknown>;
      try { obj = JSON.parse(t) as Record<string, unknown>; } catch { continue; }
      const type = String(obj.type || '').toUpperCase();
      if (type === 'RECT' || type === 'RECTANGLE') {
        bentoBoxCount++;
      } else if (type === 'TEXT') {
        const txt = String(obj.text ?? obj.content ?? '').trim();
        if (txt && txt.length >= 2 && txt.length <= 42 && !boxTitles.includes(txt)) boxTitles.push(txt);
      } else if (type === 'WIRE') {
        wireCount++;
        const seg = Array.isArray(obj.points) ? obj.points : Array.isArray(obj.line) ? obj.line : [];
        for (let i = 0; i + 3 < seg.length; i += 2) {
          const d = Math.abs(Number(seg[i + 2]) - Number(seg[i])) + Math.abs(Number(seg[i + 3]) - Number(seg[i + 1]));
          if (Number.isFinite(d) && d > 0) wireSegLens.push(d);
        }
      } else if (type === 'NETFLAG' || type === 'NET_FLAG' || type === 'POWER' || type === 'GROUND') {
        netFlagCount++;
      } else if (type === 'COMPONENT' || type === 'PART') {
        const props = (obj.properties ?? obj.attributes ?? {}) as Record<string, unknown>;
        const des = String(obj.designator ?? props.Designator ?? '').trim();
        if (!des || des.startsWith('#')) { netFlagCount++; continue; }
        realCompCount++;
        const x = Number(obj.x ?? 0), y = Number(obj.y ?? 0);
        const rot = ((Number(obj.rotation ?? 0) % 360) + 360) % 360;
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
        if (/^(C|R)\d+$/i.test(des)) {
          totalPassives++;
          if (rot === 90 || rot === 270) verticalPassives++;
        }
        const sp = String(props['Supplier Part'] ?? props['LCSC Part'] ?? obj.lcscPart ?? '').trim().toUpperCase();
        if (/^C\d{4,}$/.test(sp)) {
          const ex = lcscMap.get(sp);
          if (ex) ex.count++;
          else lcscMap.set(sp, {
            lcscPart: sp,
            designatorPrefix: des.replace(/\d+.*$/, '') || 'U',
            value: String(props.Value ?? obj.value ?? '').trim(),
            name: String(props.Name ?? obj.name ?? '').trim(),
            footprint: String(props.Footprint ?? obj.footprint ?? '').trim(),
            count: 1,
          });
        }
      }
    }
    for (let i = 0; i < pts.length; i++) {
      let best = Infinity;
      for (let j = 0; j < pts.length; j++) {
        if (i === j) continue;
        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        if (d < best) best = d;
      }
      if (Number.isFinite(best) && best > 0) allNnDists.push(best);
    }
  }

  let fpCount = 0;
  let trackCount = 0;
  const sigWidths: number[] = [];
  const pwrWidths: number[] = [];
  const gndWidths: number[] = [];
  let viaCount = 0;
  let gndViaCount = 0;
  const viaDrills: number[] = [];
  const viaOuters: number[] = [];
  let arcCount = 0;
  let teardropCount = 0;
  let keepoutRegionCount = 0;
  let topSilkCount = 0;
  let bottomSilkCount = 0;

  for (const pf of epcb2Files) {
    const raw = await fs.readFile(pf, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      let obj: Record<string, unknown>;
      try { obj = JSON.parse(t) as Record<string, unknown>; } catch { continue; }
      const type = String(obj.type || '').toUpperCase();
      if (type === 'COMPONENT' || type === 'FOOTPRINT') fpCount++;
      else if (type === 'LINE' || type === 'TRACK') {
        const layer = Number(obj.layer ?? 1);
        if (layer === 1 || layer === 2 || (layer >= 15 && layer <= 46)) {
          trackCount++;
          const net = String(obj.net ?? '');
          const w = Number(obj.lineWidth ?? obj.width ?? 0);
          if (Number.isFinite(w) && w > 0) {
            if (isGndNetName(net)) gndWidths.push(w);
            else if (isPowerNetName(net)) pwrWidths.push(w);
            else sigWidths.push(w);
          }
        }
      } else if (type === 'VIA') {
        viaCount++;
        if (isGndNetName(String(obj.net ?? ''))) gndViaCount++;
        const d = Number(obj.holeDiameter ?? obj.drill ?? 0);
        const o = Number(obj.diameter ?? obj.outer ?? 0);
        if (Number.isFinite(d) && d > 0) viaDrills.push(d);
        if (Number.isFinite(o) && o > 0) viaOuters.push(o);
      } else if (type === 'ARC') arcCount++;
      else if (type === 'TEARDROP') teardropCount++;
      else if (type === 'REGION' || type === 'KEEPOUT') keepoutRegionCount++;
      else if (type === 'STRING' || type === 'TEXT') {
        const layer = Number(obj.layer ?? 0);
        if (layer === 3) topSilkCount++;
        else if (layer === 4) bottomSilkCount++;
      }
    }
  }

  const toMil = (v: number) => Number((v > 0 && v <= 1.8 ? v * 39.3701 : v).toFixed(1));
  const record: LearnedEproRecord = {
    id: `eprj3-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    projectName,
    fileName: indexFile || path.basename(rootDir),
    ingestedAt: new Date().toISOString(),
    source: options?.source ?? 'local_path',
    tags: [...new Set([...(options?.tags ?? []), 'eprj3'])],
    notes: options?.notes ?? '',
    schematic: {
      sheetCount: esch2Files.length,
      sheetWidth10Mil: 1170,
      sheetHeight10Mil: 825,
      realComponentCount: realCompCount,
      netFlagCount,
      bentoBoxCount,
      boxTitles: boxTitles.slice(0, 16),
      wireCount,
      wireSegmentCount: wireSegLens.length,
      wireLenMedian10Mil: median(wireSegLens),
      wireLenP90_10Mil: percentile(wireSegLens, 0.9),
      wireLenMax10Mil: wireSegLens.length ? Math.round(Math.max(...wireSegLens)) : 0,
      verticalPassiveRatio: totalPassives > 0 ? Number((verticalPassives / totalPassives).toFixed(3)) : 0,
      medianNearestNeighbor10Mil: median(allNnDists),
    },
    pcb: {
      pcbCount: epcb2Files.length,
      boardWidthMm: 0,
      boardHeightMm: 0,
      layerCount: 2,
      footprintCount: fpCount,
      trackCount,
      signalTrackMedianMil: sigWidths.length ? toMil(median(sigWidths)) : 8,
      powerTrackMedianMil: pwrWidths.length ? toMil(median(pwrWidths)) : 20,
      gndTrackMedianMil: gndWidths.length ? toMil(median(gndWidths)) : 15,
      viaCount,
      gndViaCount,
      gndStitchingRatio: viaCount > 0 ? Number((gndViaCount / viaCount).toFixed(3)) : 0,
      viaModeDrillMil: viaDrills.length ? toMil(modeNumber(viaDrills, 12)) : 12,
      viaModeOuterMil: viaOuters.length ? toMil(modeNumber(viaOuters, 20)) : 20,
      arcCount,
      teardropCount,
      keepoutRegionCount,
      topSilkCount,
      bottomSilkCount,
      hasDualSidedSilk: topSilkCount >= 5 && bottomSilkCount >= 5,
    },
    lcscParts: [...lcscMap.values()].sort((a, b) => b.count - a.count),
    learnedBlocks: [],
    distilledHighlights: [
      `从原生 .eprj3 目录解析 ${esch2Files.length} 页 .esch2 与 ${epcb2Files.length} 份 .epcb2`,
      `共识别 ${realCompCount} 颗原理图器件、${viaCount} 颗过孔、${keepoutRegionCount} 个禁铜区、${lcscMap.size} 颗实测 LCSC 料号`,
    ],
  };
  return record;
}

/** Auto-dispatches packed `.epro` (ZIP) vs unpacked `.eprj3` directory/index file! */
export async function ingestProjectPathAndEvolve(
  inputPath: string,
  options?: { fileName?: string; source?: LearnedEproRecord['source']; tags?: string[]; notes?: string }
): Promise<{ record: LearnedEproRecord; store: LearnedLibraryStore; replacedExisting: boolean }> {
  const abs = path.resolve(inputPath);
  const st = await fs.stat(abs);
  if (st.isDirectory() || /\.eprj3$/i.test(abs)) {
    const record = await analyzeEprj3Directory(abs, options);
    return persistRecord(record, false);
  }
  const buf = await fs.readFile(abs);
  return ingestEproAndEvolve(buf, options?.fileName || path.basename(abs), options);
}

export async function removeLearnedRecord(id: string): Promise<{ removed: boolean; store: LearnedLibraryStore }> {
  return updateLibrary(async () => {
    const store = await loadLearnedLibrary();
    const next = store.records.filter((r) => r.id !== id);
    const removed = next.length !== store.records.length;
    if (removed) {
      store.records = next;
      store.revision = (store.revision || 0) + 1;
      store.updatedAt = new Date().toISOString();
      store.priors = computeEvolvedPriors(store.records, store.revision);
      await saveLearnedLibrary(store);
    }
    return { removed, store };
  });
}

/** Instantiate a learned .epro subcircuit template into a real DesignDrawingAction ready for preview or live sync! */
export function instantiateLearnedCircuitBlock(
  block: LearnedCircuitBlockTemplate,
  opts?: { project?: EdaProject | null; targetRail?: string; mode?: 'new_project' | 'append' }
): { drawing: DesignDrawingAction; summary: CircuitBlockSummary; attachedToExistingRails: string[] } {
  const targetRail = opts?.targetRail || block.powerNets.find((n) => !/^GND$/i.test(n)) || '3V3';
  const mode = opts?.mode ?? (opts?.project ? 'append' : 'new_project');
  const existingDes = new Set((opts?.project?.schematic.components ?? []).map((c) => c.designator.toUpperCase()));
  const prefixCount: Record<string, number> = {};
  const alloc = (prefix: string, orig: string) => {
    const clean = orig.toUpperCase();
    if (!existingDes.has(clean)) {
      existingDes.add(clean);
      return clean;
    }
    let idx = prefixCount[prefix] ?? 1;
    while (existingDes.has(`${prefix}${idx}`)) idx++;
    prefixCount[prefix] = idx + 1;
    const next = `${prefix}${idx}`;
    existingDes.add(next);
    return next;
  };

  const components: SchematicComponent[] = [];
  const footprints: PcbFootprint[] = [];
  const basePcbX = 12;
  const basePcbY = 12;

  for (let i = 0; i < block.components.length; i++) {
    const c = block.components[i];
    const des = alloc(c.prefix || 'U', c.designator || `${c.prefix || 'U'}${i + 1}`);
    const isPassive = /^(C|R|L|FB|D|LED)$/i.test(c.prefix);
    const pins: SchematicComponent['pins'] = isPassive
      ? [
          { number: '1', name: '1', type: 'IO', net: targetRail },
          { number: '2', name: '2', type: 'GND', net: 'GND' },
        ]
      : [
          { number: '1', name: 'VCC', type: 'POWER_IN', net: targetRail },
          { number: '2', name: 'GND', type: 'GND', net: 'GND' },
          { number: '3', name: 'IO1', type: 'IO', net: `${des}_SIG1` },
          { number: '4', name: 'IO2', type: 'IO', net: `${des}_SIG2` },
        ];
    components.push({
      id: `lcb-sch-${des}-${Date.now()}-${i}`,
      designator: des,
      name: c.name || c.value || des,
      value: c.value || c.name || des,
      lcscPart: c.lcscPart || undefined,
      footprint: c.footprint || (isPassive ? '0603' : 'SMD'),
      category: isPassive ? 'PASSIVE' : block.category === 'POWER' ? 'POWER' : block.category === 'INTERFACE' ? 'INTERFACE' : 'MCU',
      x: 420 + c.relX,
      y: 320 - c.relY,
      width: isPassive ? 58 : 110,
      height: isPassive ? 30 : 75,
      pins,
    });
    const col = i % 4;
    const row = Math.floor(i / 4);
    footprints.push({
      id: `lcb-pcb-${des}-${Date.now()}-${i}`,
      designator: des,
      name: c.value || c.name || des,
      package: c.footprint || (isPassive ? '0603' : 'SMD'),
      x: Number((basePcbX + col * 6.5).toFixed(2)),
      y: Number((basePcbY + row * 6.5).toFixed(2)),
      rotation: c.rotation || 0,
      layer: 'TOP',
      width: isPassive ? 2.0 : 5.5,
      height: isPassive ? 1.2 : 4.5,
      pads: pins.map((p, idx) => ({
        number: p.number,
        net: p.net,
        x: idx % 2 === 0 ? -0.9 : 0.9,
        y: Math.floor(idx / 2) * 1.2 - 0.6,
        width: 0.75,
        height: 0.85,
        shape: 'rect' as const,
      })),
    });
  }

  const summary: CircuitBlockSummary = {
    id: block.blockId,
    name: `[已学] ${block.title}（来自 ${block.sourceProject}）`,
    category:
      block.category === 'POWER'
        ? 'POWER'
        : block.category === 'INTERFACE'
          ? 'INTERFACE'
          : block.category === 'CONTROL'
            ? 'INDICATOR'
            : 'MCU',
    description: `自动抽取自真实嘉立创工程「${block.sourceProject}」的子电路模板（${block.components.length} 器件，框尺寸 ${block.boxWidth10Mil}×${block.boxHeight10Mil}）。`,
    requiredRails: block.powerNets.length ? block.powerNets : [targetRail, 'GND'],
    providedRails: block.category === 'POWER' ? [targetRail] : [],
    keyParts: block.components.slice(0, 6).map((c) => ({
      role: c.designator,
      part: c.value || c.name || c.designator,
      lcscPart: c.lcscPart || '',
      footprint: c.footprint || 'SMD',
    })),
    designNotes: [`来源工程：${block.sourceProject}`, `原框尺寸：${block.boxWidth10Mil}×${block.boxHeight10Mil} (10mil)`],
  };

  const boardW = Math.max(36, Math.min(80, Math.ceil(block.components.length / 2) * 8 + 16));
  const boardH = Math.max(28, Math.min(60, Math.ceil(block.components.length / 4) * 9 + 16));
  const scriptBody = LcedaScripts.syncFullDesignToNewBoard({
    boardLabel: summary.name,
    boardWidthMm: boardW,
    boardHeightMm: boardH,
    outline: [
      { x: 0, y: 0 },
      { x: boardW, y: 0 },
      { x: boardW, y: boardH },
      { x: 0, y: boardH },
    ],
    schematicComponents: components,
    pcbFootprints: footprints,
    pcbTracks: [],
    pcbVias: [],
  });

  const drawing: DesignDrawingAction = {
    id: `draw-lcb-${block.blockId}-${Date.now()}`,
    label: `复用已学子电路: ${block.title}`,
    mode,
    projectName: mode === 'new_project' ? block.title : undefined,
    description: summary.description,
    evidenceRefs: [
      {
        sourceType: 'audit_rule',
        sourceId: `learned-block:${block.blockId}`,
        label: `自学习 .epro 子电路模板（来源：${block.sourceProject}）`,
      },
    ],
    board: { widthMm: boardW, heightMm: boardH, layers: opts?.project?.board.layers ?? 2 },
    schematicComponents: components,
    schematicWires: [],
    pcbFootprints: footprints,
    pcbTracks: [],
    pcbVias: [],
    pcbZones: [],
    cliScript: formatInvokeCommand(scriptBody),
  };

  return { drawing, summary, attachedToExistingRails: block.powerNets };
}

/** Compact prompt block injected into Sub-Agent & AI Chat system prompts so learned .epro rules take effect immediately! */
export async function buildLearnedPatternsPromptBlock(): Promise<string> {
  const store = await loadLearnedLibrary();
  if (!store.records.length) return '';
  const topParts = store.priors.goldenLcscCatalog
    .slice(0, 10)
    .map((p) => `${p.lcscPart}(${p.value || p.name || p.designatorPrefix})`)
    .join('、');
  const topBlocks = (store.priors.learnedBlocks ?? [])
    .slice(0, 8)
    .map((b) => `${b.blockId}("${b.title}",${b.components.length}件)`)
    .join('、');
  return [
    `\n【已自学习真实嘉立创工程先验（Rev.${store.revision}，共 ${store.records.length} 份 .epro）】`,
    ...store.priors.evolvedRules.map((r) => `- ${r}`),
    topParts ? `- 跨板高频实测立创料号优先选用：${topParts}` : '',
    topBlocks ? `- 已自动抽取可复用子电路模板（可经 apply_circuit_block 直接复用）：${topBlocks}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function evaluateLearning(record:LearnedEproRecord,matchFileName:boolean){
  const store=await loadLearnedLibrary();
  if(!record.pcb.trackCount&&!record.schematic.realComponentCount)throw Error('工程无可用器件或布线');
  const prior=store.records.find(r=>r.projectName.toLowerCase()===record.projectName.toLowerCase()||
    (matchFileName&&r.fileName.toLowerCase()===record.fileName.toLowerCase()));
  const others=store.records.filter(r=>r!==prior);
  const next=computeEvolvedPriors([record,...others],store.revision+1);
  const {mapPcbPriors}=await import('./learnedPriorsRuntime.ts');
  const before=mapPcbPriors(store.priors),after=mapPcbPriors(next);
  const widths=others.filter(r=>r.pcb.trackCount>0&&Number.isFinite(r.pcb.signalTrackMedianMil)&&r.pcb.signalTrackMedianMil>0)
    .map(r=>r.pcb.signalTrackMedianMil*0.0254);
  const mae=(mm:number)=>widths.length?Number((widths.reduce((a,b)=>a+Math.abs(b-mm),0)/widths.length).toFixed(5)):null;
  return {revision:store.revision,projectName:record.projectName,replaces:prior?.projectName,before,after,
    compareCount:widths.length,previousDeviation:mae(before.signalWidthMm),candidateDeviation:mae(after.signalWidthMm)};
}

async function previousLearning(){
  const prev=JSON.parse(await fs.readFile(DATA_FILE+'.previous','utf8')) as LearnedLibraryStore;
  if(prev.version!==1||!Number.isSafeInteger(prev.revision)||!Array.isArray(prev.records)||!prev.priors||
    prev.priors.revision!==prev.revision||prev.records.some(r=>!r?.id||!r?.pcb||!r?.schematic))
    throw Error('备份结构异常，拒绝恢复');
  return prev;
}
export async function availableRollback(revision:number){
  try{const prev=await previousLearning();return prev.revision===revision-1?prev.revision:null}
  catch{return null}
}
export function rollbackLearning(revision:number){
  return updateLibrary(async()=>{
    const current=await loadLearnedLibrary();
    const prev=await previousLearning();
    if(current.revision!==revision||prev.revision!==revision-1)throw Error('版本已变化，请刷新后重新确认');
    const updatedAt=new Date().toISOString();
    const restored={...prev,revision:revision+1,updatedAt,priors:{...prev.priors,revision:revision+1,updatedAt}};
    await saveLearnedLibrary(restored);
    return restored;
  });
}
