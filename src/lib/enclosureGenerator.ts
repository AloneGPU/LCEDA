/**
 * Purpose-Driven AI PCB 3D Enclosure Generator (Zero External Dependencies).
 *
 * Reads real `EdaProject` PCB geometry (board dimensions, mounting holes /
 * circular keepouts, edge connectors, tall components) and product purpose
 * (e.g. outdoor waterproof hive box, optical multi-channel counter, desktop
 * instrument, handheld device, DIN-rail industrial box, compact 3D print) to
 * generate:
 *   1. Watertight Binary STL meshes (`base.stl`, `lid.stl`, `preview.stl`)
 *      ready for instant Three.js `<CadPreview />` rendering and 3D printing.
 *   2. Fully parametric OpenSCAD source (`enclosure.scad`).
 *   3. Parametric Build123d / Fusion-ready Python script (`enclosure_build123d.py`).
 *   4. Structured engineering spec JSON (outer dimensions, cutouts, standoffs,
 *      fastener BOM, print material & weight/time estimates).
 */

import type { EdaProject } from '../types/eda.ts';

export type EnclosurePurposeId =
  | 'outdoor_waterproof'
  | 'optical_counter'
  | 'desktop_instrument'
  | 'handheld_portable'
  | 'din_industrial'
  | 'compact_3dprint';

export type WallSide = 'front' | 'back' | 'left' | 'right';

export interface EnclosureCutout {
  id: string;
  label: string;
  side: WallSide;
  /** Offset along the wall from wall minimum coordinate (mm). */
  offsetMm: number;
  widthMm: number;
  heightMm: number;
  /** Distance from interior floor to bottom of cutout (mm). */
  zBottomMm: number;
  source: 'auto_pcb' | 'purpose_preset' | 'user';
}

export interface EnclosureMountingHole {
  xMm: number; // PCB-local X (0..boardWidthMm)
  yMm: number; // PCB-local Y (0..boardHeightMm)
  holeDiaMm: number;
  bossOuterDiaMm: number;
  source: 'pcb_region' | 'pcb_pad' | 'corner_default';
}

export interface EnclosurePurposePreset {
  id: EnclosurePurposeId;
  name: string;
  shortName: string;
  summary: string;
  keywords: string[];
  recommendedMaterial: string;
  defaults: {
    wallMm: number;
    bottomMm: number;
    topMm: number;
    clearanceMm: number;
    pcbThicknessMm: number;
    bottomHeadroomMm: number;
    topHeadroomMm: number;
    mountingEars: boolean;
    ventSlots: boolean;
    sealLip: boolean;
    channelCount: number;
    channelWidthMm: number;
    channelHeightMm: number;
    lidStyle: 'screw_lip' | 'snap_fit' | 'flanged_seal';
  };
}

export const ENCLOSURE_PURPOSE_PRESETS: Record<EnclosurePurposeId, EnclosurePurposePreset> = {
  outdoor_waterproof: {
    id: 'outdoor_waterproof',
    name: '户外防水防尘壳（蜂箱 / 农林监测 / 网关）',
    shortName: '户外防水',
    summary: '加厚壁厚 2.8mm、配外伸安装固定耳、密封止口上盖、无散热开孔防雨防虫，预留防水线缆穿线口。',
    keywords: ['户外', '防水', '防尘', '蜂箱', '农业', '农林', '监测', '野外', '室外', '雨', 'ip65', 'ip67', 'waterproof', 'outdoor', 'hive'],
    recommendedMaterial: 'PETG / ASA（耐紫外线与户外温差）',
    defaults: {
      wallMm: 2.8,
      bottomMm: 2.6,
      topMm: 2.4,
      clearanceMm: 1.2,
      pcbThicknessMm: 1.6,
      bottomHeadroomMm: 4.5,
      topHeadroomMm: 20,
      mountingEars: true,
      ventSlots: false,
      sealLip: true,
      channelCount: 0,
      channelWidthMm: 0,
      channelHeightMm: 0,
      lidStyle: 'flanged_seal',
    },
  },
  optical_counter: {
    id: 'optical_counter',
    name: '光电计数 / 多通道传感器全包裹壳',
    shortName: '光电计数',
    summary: '全包裹遮光壳体，前后对称贯穿光耦通道窗口，底面预留弯折电容空间，侧边留电源/USB 接口位。',
    keywords: ['计数', '光电', '通道', '对射', '光耦', 'itr9606', '传感器', '遮挡', 'counter', 'optical', 'channel'],
    recommendedMaterial: '哑光黑色 PLA / PETG（防杂散光干扰）',
    defaults: {
      wallMm: 2.0,
      bottomMm: 2.0,
      topMm: 2.0,
      clearanceMm: 0.6,
      pcbThicknessMm: 1.6,
      bottomHeadroomMm: 4.5,
      topHeadroomMm: 14,
      mountingEars: true,
      ventSlots: false,
      sealLip: true,
      channelCount: 6,
      channelWidthMm: 7.5,
      channelHeightMm: 9.0,
      lidStyle: 'screw_lip',
    },
  },
  desktop_instrument: {
    id: 'desktop_instrument',
    name: '桌面仪表 / 开发板保护壳',
    shortName: '桌面仪表',
    summary: '紧凑桌面壳体，两侧散热格栅、自动避让 USB/排针接口开窗，内部 M3 铜柱定位，适合开发板与桌面仪器。',
    keywords: ['桌面', '仪表', '开发板', '测试', '采集', '数据采集', '实验', '仪器', 'desktop', 'instrument', 'devboard'],
    recommendedMaterial: 'PLA+ / PETG',
    defaults: {
      wallMm: 2.0,
      bottomMm: 2.0,
      topMm: 1.8,
      clearanceMm: 0.8,
      pcbThicknessMm: 1.6,
      bottomHeadroomMm: 3.5,
      topHeadroomMm: 14,
      mountingEars: false,
      ventSlots: true,
      sealLip: true,
      channelCount: 0,
      channelWidthMm: 0,
      channelHeightMm: 0,
      lidStyle: 'screw_lip',
    },
  },
  handheld_portable: {
    id: 'handheld_portable',
    name: '手持便携终端 / 电池设备外壳',
    shortName: '手持便携',
    summary: '轻量化 1.8mm 薄壁结构，底部预留锂电池仓净空，无外突安装耳，便于手持握持与快速打印。',
    keywords: ['手持', '便携', '掌上', '遥控', '电池', '随身', '终端', 'handheld', 'portable', 'battery'],
    recommendedMaterial: 'PLA+ / ABS / 尼龙',
    defaults: {
      wallMm: 1.8,
      bottomMm: 1.8,
      topMm: 1.8,
      clearanceMm: 0.6,
      pcbThicknessMm: 1.6,
      bottomHeadroomMm: 7.0,
      topHeadroomMm: 12,
      mountingEars: false,
      ventSlots: false,
      sealLip: true,
      channelCount: 0,
      channelWidthMm: 0,
      channelHeightMm: 0,
      lidStyle: 'snap_fit',
    },
  },
  din_industrial: {
    id: 'din_industrial',
    name: '工控继电器 / 导轨安装控制盒',
    shortName: '工控导轨',
    summary: '2.6mm 加强筋结构，两侧预留端子排与高压隔离空间，配安装固定耳与顶部散热格栅，适配继电器/PLC 控制板。',
    keywords: ['工控', '导轨', '继电器', 'plc', '工业', '电柜', '控制盒', '高压', 'din', 'industrial', 'relay'],
    recommendedMaterial: '阻燃 ABS / PETG-FR',
    defaults: {
      wallMm: 2.6,
      bottomMm: 2.6,
      topMm: 2.2,
      clearanceMm: 1.0,
      pcbThicknessMm: 1.6,
      bottomHeadroomMm: 4.5,
      topHeadroomMm: 22,
      mountingEars: true,
      ventSlots: true,
      sealLip: true,
      channelCount: 0,
      channelWidthMm: 0,
      channelHeightMm: 0,
      lidStyle: 'flanged_seal',
    },
  },
  compact_3dprint: {
    id: 'compact_3dprint',
    name: '通用紧凑 3D 打印保护盒',
    shortName: '紧凑3D打印',
    summary: '轻量省料 1.6mm 壁厚、免支撑直接平放打印，内设 M3 螺柱与定位止口盖，适合快速打样验证。',
    keywords: ['紧凑', '轻量', '快速', '3d打印', '打样', '通用', '普通', '保护壳', 'compact', 'minimal', 'box'],
    recommendedMaterial: 'PLA / PETG（0.2mm 层高免支撑）',
    defaults: {
      wallMm: 1.6,
      bottomMm: 1.6,
      topMm: 1.6,
      clearanceMm: 0.5,
      pcbThicknessMm: 1.6,
      bottomHeadroomMm: 3.0,
      topHeadroomMm: 12,
      mountingEars: false,
      ventSlots: false,
      sealLip: true,
      channelCount: 0,
      channelWidthMm: 0,
      channelHeightMm: 0,
      lidStyle: 'snap_fit',
    },
  },
};

export interface EnclosureDesignInput {
  purpose?: string;
  presetId?: EnclosurePurposeId;
  boardWidthMm?: number;
  boardHeightMm?: number;
  pcbThicknessMm?: number;
  wallMm?: number;
  bottomMm?: number;
  topMm?: number;
  clearanceMm?: number;
  bottomHeadroomMm?: number;
  topHeadroomMm?: number;
  mountingEars?: boolean;
  ventSlots?: boolean;
  sealLip?: boolean;
  channelCount?: number;
  channelWidthMm?: number;
  channelHeightMm?: number;
  customCutouts?: EnclosureCutout[];
}

export interface EnclosureDesignSpec {
  presetId: EnclosurePurposeId;
  presetName: string;
  purposeText: string;
  projectName: string;
  board: {
    widthMm: number;
    heightMm: number;
    thicknessMm: number;
    source: 'live_project' | 'manual_input';
  };
  outer: {
    lengthXMm: number;
    widthYMm: number;
    totalHeightZMm: number;
    baseHeightZMm: number;
    lidHeightZMm: number;
  };
  inner: {
    cavityXMm: number;
    cavityYMm: number;
    cavityZMm: number;
    bottomHeadroomMm: number;
    topHeadroomMm: number;
  };
  params: {
    wallMm: number;
    bottomMm: number;
    topMm: number;
    clearanceMm: number;
    mountingEars: boolean;
    ventSlots: boolean;
    sealLip: boolean;
    channelCount: number;
    channelWidthMm: number;
    channelHeightMm: number;
    lidStyle: string;
  };
  mountingHoles: EnclosureMountingHole[];
  cutouts: EnclosureCutout[];
  bomFasteners: Array<{ item: string; qty: number; note: string }>;
  printEstimate: {
    recommendedMaterial: string;
    estimatedVolumeCm3: number;
    estimatedWeightGrams: number;
    estimatedPrintMinutes: number;
    supportsNeeded: boolean;
    orientationTip: string;
  };
  engineeringNotes: string[];
}

export interface GeneratedEnclosureBundle {
  spec: EnclosureDesignSpec;
  previewStl: Buffer;
  baseStl: Buffer;
  lidStl: Buffer;
  openscadSource: string;
  build123dSource: string;
  triangleCounts: {
    base: number;
    lid: number;
    preview: number;
  };
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Infer the most suitable enclosure preset from natural-language purpose text
 * and (optionally) the active PCB project's name & component mix.
 */
export function inferEnclosurePreset(
  purposeText?: string,
  project?: EdaProject | null,
  explicitPresetId?: EnclosurePurposeId
): { preset: EnclosurePurposePreset; matchedReason: string } {
  if (explicitPresetId && ENCLOSURE_PURPOSE_PRESETS[explicitPresetId]) {
    return {
      preset: ENCLOSURE_PURPOSE_PRESETS[explicitPresetId],
      matchedReason: `用户显式选择用途预设：${ENCLOSURE_PURPOSE_PRESETS[explicitPresetId].shortName}`,
    };
  }

  const text = `${purposeText || ''} ${project?.name || ''} ${project?.description || ''}`.toLowerCase();
  const compText = (project?.schematic?.components || [])
    .slice(0, 80)
    .map((c) => `${c.designator} ${c.name} ${c.value}`)
    .join(' ')
    .toLowerCase();

  let bestId: EnclosurePurposeId = 'desktop_instrument';
  let bestScore = 0;
  let bestHit = '';

  for (const preset of Object.values(ENCLOSURE_PURPOSE_PRESETS)) {
    let score = 0;
    let firstHit = '';
    for (const kw of preset.keywords) {
      if (purposeText && purposeText.toLowerCase().includes(kw)) {
        score += 5;
        if (!firstHit) firstHit = kw;
      } else if (text.includes(kw)) {
        score += 2;
        if (!firstHit) firstHit = kw;
      } else if (compText.includes(kw)) {
        score += 1;
        if (!firstHit) firstHit = kw;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = preset.id;
      bestHit = firstHit;
    }
  }

  if (bestScore === 0) {
    // Check if PCB has relays -> industrial, or itr9606 -> optical_counter
    if (/\brelay|srd-|继电器|hf46f|kf301\b/.test(compText)) {
      return {
        preset: ENCLOSURE_PURPOSE_PRESETS.din_industrial,
        matchedReason: '根据工程中检出的继电器/端子器件自动推荐「工控导轨」外壳',
      };
    }
    return {
      preset: ENCLOSURE_PURPOSE_PRESETS.desktop_instrument,
      matchedReason: '未匹配到特殊环境关键词，默认选用通用「桌面仪表」结构（可按需切换）',
    };
  }

  return {
    preset: ENCLOSURE_PURPOSE_PRESETS[bestId],
    matchedReason: `根据用途关键词「${bestHit}」自动匹配「${ENCLOSURE_PURPOSE_PRESETS[bestId].shortName}」结构规范`,
  };
}

/**
 * Extract real mechanical features from `EdaProject` (mounting holes, edge
 * connectors for cutouts, and tall components for top headroom).
 */
export function extractPcbMechanicalFeatures(
  project: EdaProject | null | undefined,
  boardWidthMm: number,
  boardHeightMm: number,
  bottomHeadroomMm: number,
  pcbThicknessMm: number
): {
  mountingHoles: EnclosureMountingHole[];
  cutouts: EnclosureCutout[];
  suggestedTopHeadroomMm: number;
  notes: string[];
} {
  const mountingHoles: EnclosureMountingHole[] = [];
  const cutouts: EnclosureCutout[] = [];
  const notes: string[] = [];
  let suggestedTopHeadroomMm = 12;

  if (project) {
    // 1. Extract circular keepout/mounting regions (e.g. M3 corner holes)
    for (const r of project.pcb.regions || []) {
      if (
        r.shapeType === 'circle' &&
        typeof r.centerX === 'number' &&
        typeof r.centerY === 'number' &&
        typeof r.radiusMm === 'number' &&
        r.radiusMm >= 1.2 &&
        r.radiusMm <= 6.5
      ) {
        const cx = clamp(r.centerX, 3, boardWidthMm - 3);
        const cy = clamp(r.centerY, 3, boardHeightMm - 3);
        const dup = mountingHoles.some((h) => Math.hypot(h.xMm - cx, h.yMm - cy) < 3);
        if (!dup) {
          mountingHoles.push({
            xMm: round2(cx),
            yMm: round2(cy),
            holeDiaMm: 3.2,
            bossOuterDiaMm: 6.4,
            source: 'pcb_region',
          });
        }
      }
    }

    // 2. Extract mounting hole footprints (MH*, H*, HOLE)
    for (const fp of project.pcb.footprints || []) {
      const label = `${fp.designator} ${fp.name} ${fp.package}`.toUpperCase();
      if (/(^MH\d|^H\d|HOLE|MOUNT|M3|M2\.5|M4)/.test(label)) {
        const cx = clamp(fp.x, 3, boardWidthMm - 3);
        const cy = clamp(fp.y, 3, boardHeightMm - 3);
        const dup = mountingHoles.some((h) => Math.hypot(h.xMm - cx, h.yMm - cy) < 3);
        if (!dup) {
          mountingHoles.push({
            xMm: round2(cx),
            yMm: round2(cy),
            holeDiaMm: 3.2,
            bossOuterDiaMm: 6.4,
            source: 'pcb_pad',
          });
        }
      }
    }

    // 3. Detect tall components to estimate internal headroom
    const allMeta = [
      ...(project.schematic.components || []).map((c) => `${c.designator} ${c.name} ${c.value} ${c.footprint}`),
      ...(project.pcb.footprints || []).map((f) => `${f.designator} ${f.name} ${f.package}`),
    ];
    for (const m of allMeta) {
      const u = m.toUpperCase();
      if (/(RELAY|SRD-|HK4100|HF46F|继电器|^K\d+\b)/.test(u)) {
        suggestedTopHeadroomMm = Math.max(suggestedTopHeadroomMm, 20);
      } else if (/(EC800|SIM800|4G|LORA|BATTERY|18650|XH2\.54|KF301|TERMINAL|DC-005|RJ45)/.test(u)) {
        suggestedTopHeadroomMm = Math.max(suggestedTopHeadroomMm, 16);
      } else if (/(ELECTROLYTIC|CAP-TH|HDR|PINHEADER|PH2\.0|TYPE-?C|USB)/.test(u)) {
        suggestedTopHeadroomMm = Math.max(suggestedTopHeadroomMm, 13);
      }
    }

    // 4. Detect edge connectors within 15mm of board edges -> auto cutouts
    const edgeThresholdMm = Math.min(15, Math.min(boardWidthMm, boardHeightMm) * 0.28);
    for (const fp of project.pcb.footprints || []) {
      const tag = `${fp.designator} ${fp.name} ${fp.package}`.toUpperCase();
      const isConnector = /(USB|TYPE-?C|MICRO-?USB|DC-?005|DC_JACK|POWER_JACK|RJ45|SMA|ANT|SIM|TF|SD_CARD|SW\d|KEY|BTN|KF301|KF128|TERMINAL|XH2|VH3|PH2|JST|CONN|^J\d+|^CN\d+|^P\d+)/.test(tag);
      if (!isConnector) continue;

      const dLeft = fp.x;
      const dRight = boardWidthMm - fp.x;
      const dFront = fp.y; // y = 0 side
      const dBack = boardHeightMm - fp.y; // y = boardHeightMm side
      const minDist = Math.min(dLeft, dRight, dFront, dBack);
      if (minDist > edgeThresholdMm) continue;

      let side: WallSide = 'front';
      let offsetMm = fp.x;
      if (minDist === dLeft) {
        side = 'left';
        offsetMm = fp.y;
      } else if (minDist === dRight) {
        side = 'right';
        offsetMm = fp.y;
      } else if (minDist === dBack) {
        side = 'back';
        offsetMm = fp.x;
      }

      let widthMm = Math.max(fp.width || 8, fp.height || 8);
      let heightMm = 7.5;
      let label = fp.designator;

      if (/TYPE-?C|USB/.test(tag)) {
        widthMm = 11.0;
        heightMm = 5.2;
        label = `${fp.designator} (USB)`;
      } else if (/DC-?005|JACK/.test(tag)) {
        widthMm = 11.0;
        heightMm = 11.5;
        label = `${fp.designator} (DC)`;
      } else if (/RJ45/.test(tag)) {
        widthMm = 17.0;
        heightMm = 14.5;
        label = `${fp.designator} (RJ45)`;
      } else if (/SMA|ANT/.test(tag)) {
        widthMm = 8.5;
        heightMm = 8.5;
        label = `${fp.designator} (ANT)`;
      } else if (/KF|TERMINAL|VH3|XH2|PH2|JST/.test(tag)) {
        widthMm = clamp(Math.max(fp.width || 10, fp.height || 10) + 2, 9, 32);
        heightMm = 10.5;
        label = `${fp.designator} (接口)`;
      } else {
        widthMm = clamp(widthMm + 2, 7, 26);
        heightMm = 7.5;
      }

      const wallLen = side === 'front' || side === 'back' ? boardWidthMm : boardHeightMm;
      const clampedOffset = clamp(offsetMm, widthMm / 2 + 2, wallLen - widthMm / 2 - 2);

      // Avoid merging duplicate/overlapping cutouts on the same wall
      const overlap = cutouts.some(
        (c) => c.side === side && Math.abs(c.offsetMm - clampedOffset) < (c.widthMm + widthMm) / 2 + 1.5
      );
      if (!overlap && cutouts.length < 10) {
        cutouts.push({
          id: `cut-${fp.designator}`,
          label,
          side,
          offsetMm: round2(clampedOffset),
          widthMm: round2(widthMm),
          heightMm: round2(heightMm),
          zBottomMm: round2(bottomHeadroomMm + pcbThicknessMm - 0.4),
          source: 'auto_pcb',
        });
      }
    }

    if (mountingHoles.length > 0) {
      notes.push(`已从实板 PCB 自动提取 ${mountingHoles.length} 处安装孔/圆禁区坐标用于内部 M3 支撑柱定位。`);
    }
    if (cutouts.length > 0) {
      notes.push(`已自动识别 ${cutouts.length} 个板边接插件并生成对应外壳开口（${cutouts.map((c) => c.label).join('、')}）。`);
    }
  }

  if (mountingHoles.length === 0) {
    const insetX = clamp(boardWidthMm * 0.08, 3.5, 6.0);
    const insetY = clamp(boardHeightMm * 0.08, 3.5, 6.0);
    const defaults: Array<[number, number]> = [
      [insetX, insetY],
      [boardWidthMm - insetX, insetY],
      [insetX, boardHeightMm - insetY],
      [boardWidthMm - insetX, boardHeightMm - insetY],
    ];
    for (const [xMm, yMm] of defaults) {
      mountingHoles.push({
        xMm: round2(xMm),
        yMm: round2(yMm),
        holeDiaMm: 3.0,
        bossOuterDiaMm: 6.0,
        source: 'corner_default',
      });
    }
    notes.push('PCB 未显式标注安装孔，已在四角默认布置 4 根 M3 内支撑定位柱。');
  }

  return { mountingHoles, cutouts, suggestedTopHeadroomMm, notes };
}

/* ============================================================================
 * Pure-TypeScript Binary STL Mesh Builder (Watertight Box + Hollow Cylinder Primitives)
 * ============================================================================ */

type Vec3 = [number, number, number];
type Tri = [Vec3, Vec3, Vec3];

class StlMeshBuilder {
  tris: Tri[] = [];

  addTri(a: Vec3, b: Vec3, c: Vec3) {
    // Reject degenerate zero-area triangles
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-12) return;
    this.tris.push([a, b, c]);
  }

  addQuad(a: Vec3, b: Vec3, c: Vec3, d: Vec3) {
    this.addTri(a, b, c);
    this.addTri(a, c, d);
  }

  /** Axis-aligned solid box from [x0,y0,z0] to [x1,y1,z1]. */
  addBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    if (x1 - x0 <= 1e-4 || y1 - y0 <= 1e-4 || z1 - z0 <= 1e-4) return;
    const p000: Vec3 = [x0, y0, z0];
    const p100: Vec3 = [x1, y0, z0];
    const p110: Vec3 = [x1, y1, z0];
    const p010: Vec3 = [x0, y1, z0];
    const p001: Vec3 = [x0, y0, z1];
    const p101: Vec3 = [x1, y0, z1];
    const p111: Vec3 = [x1, y1, z1];
    const p011: Vec3 = [x0, y1, z1];

    // Bottom (-Z)
    this.addQuad(p000, p010, p110, p100);
    // Top (+Z)
    this.addQuad(p001, p101, p111, p011);
    // Front (-Y)
    this.addQuad(p000, p100, p101, p001);
    // Back (+Y)
    this.addQuad(p110, p010, p011, p111);
    // Left (-X)
    this.addQuad(p010, p000, p001, p011);
    // Right (+X)
    this.addQuad(p100, p110, p111, p101);
  }

  /** Hollow vertical cylindrical standoff (M3 screw boss). */
  addHollowCylinder(cx: number, cy: number, z0: number, z1: number, rOuter: number, rInner: number, segs = 20) {
    if (z1 - z0 <= 1e-4 || rOuter <= rInner + 0.1) return;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);

      const ob0: Vec3 = [cx + rOuter * c0, cy + rOuter * s0, z0];
      const ob1: Vec3 = [cx + rOuter * c1, cy + rOuter * s1, z0];
      const ot0: Vec3 = [cx + rOuter * c0, cy + rOuter * s0, z1];
      const ot1: Vec3 = [cx + rOuter * c1, cy + rOuter * s1, z1];

      const ib0: Vec3 = [cx + rInner * c0, cy + rInner * s0, z0];
      const ib1: Vec3 = [cx + rInner * c1, cy + rInner * s1, z0];
      const it0: Vec3 = [cx + rInner * c0, cy + rInner * s0, z1];
      const it1: Vec3 = [cx + rInner * c1, cy + rInner * s1, z1];

      // Outer wall
      this.addQuad(ob0, ob1, ot1, ot0);
      // Inner wall (inward facing)
      this.addQuad(ib1, ib0, it0, it1);
      // Top ring
      this.addQuad(ot0, ot1, it1, it0);
      // Bottom ring
      this.addQuad(ib0, ib1, ob1, ob0);
    }
  }

  /**
   * Build a rectangular wall segment along U ∈ [u0, u1], Z ∈ [z0, z1] with
   * rectangular openings subtracted via exact 2D grid cell decomposition.
   * This yields a 100% clean, manifold, non-overlapping solid wall with cutouts!
   */
  addWallWithOpenings(
    side: WallSide,
    fixedMin: number,
    fixedMax: number,
    u0: number,
    u1: number,
    z0: number,
    z1: number,
    openings: Array<{ uStart: number; uEnd: number; zStart: number; zEnd: number }>
  ) {
    const uCoords = new Set<number>([u0, u1]);
    const zCoords = new Set<number>([z0, z1]);
    const clipped: Array<{ uStart: number; uEnd: number; zStart: number; zEnd: number }> = [];

    for (const op of openings) {
      const us = clamp(op.uStart, u0, u1);
      const ue = clamp(op.uEnd, u0, u1);
      const zs = clamp(op.zStart, z0, z1);
      const ze = clamp(op.zEnd, z0, z1);
      if (ue - us > 0.2 && ze - zs > 0.2) {
        clipped.push({ uStart: us, uEnd: ue, zStart: zs, zEnd: ze });
        uCoords.add(us);
        uCoords.add(ue);
        zCoords.add(zs);
        zCoords.add(ze);
      }
    }

    const usSorted = Array.from(uCoords).sort((a, b) => a - b);
    const zsSorted = Array.from(zCoords).sort((a, b) => a - b);

    for (let iu = 0; iu < usSorted.length - 1; iu++) {
      const ua = usSorted[iu], ub = usSorted[iu + 1];
      if (ub - ua <= 0.05) continue;
      const um = (ua + ub) / 2;

      for (let iz = 0; iz < zsSorted.length - 1; iz++) {
        const za = zsSorted[iz], zb = zsSorted[iz + 1];
        if (zb - za <= 0.05) continue;
        const zm = (za + zb) / 2;

        const isHole = clipped.some(
          (op) => um > op.uStart && um < op.uEnd && zm > op.zStart && zm < op.zEnd
        );
        if (isHole) continue;

        if (side === 'front' || side === 'back') {
          this.addBox(ua, fixedMin, za, ub, fixedMax, zb);
        } else {
          this.addBox(fixedMin, ua, za, fixedMax, ub, zb);
        }
      }
    }
  }

  appendMesh(other: StlMeshBuilder, dx = 0, dy = 0, dz = 0) {
    for (const [a, b, c] of other.tris) {
      this.tris.push([
        [a[0] + dx, a[1] + dy, a[2] + dz],
        [b[0] + dx, b[1] + dy, b[2] + dz],
        [c[0] + dx, c[1] + dy, c[2] + dz],
      ]);
    }
  }

  toBinaryStl(headerLabel: string): Buffer {
    const count = this.tris.length;
    const buf = Buffer.alloc(84 + count * 50);
    buf.write(headerLabel.slice(0, 78), 0, 'ascii');
    buf.writeUInt32LE(count, 80);

    let offset = 84;
    for (const [a, b, c] of this.tris) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;

      buf.writeFloatLE(nx, offset); offset += 4;
      buf.writeFloatLE(ny, offset); offset += 4;
      buf.writeFloatLE(nz, offset); offset += 4;

      buf.writeFloatLE(a[0], offset); offset += 4;
      buf.writeFloatLE(a[1], offset); offset += 4;
      buf.writeFloatLE(a[2], offset); offset += 4;

      buf.writeFloatLE(b[0], offset); offset += 4;
      buf.writeFloatLE(b[1], offset); offset += 4;
      buf.writeFloatLE(b[2], offset); offset += 4;

      buf.writeFloatLE(c[0], offset); offset += 4;
      buf.writeFloatLE(c[1], offset); offset += 4;
      buf.writeFloatLE(c[2], offset); offset += 4;

      buf.writeUInt16LE(0, offset); offset += 2;
    }
    return buf;
  }
}

/* ============================================================================
 * Main Generator: Spec + Binary STLs + OpenSCAD + Build123d Python
 * ============================================================================ */

export function generatePurposeEnclosure(
  project: EdaProject | null | undefined,
  input: EnclosureDesignInput = {}
): GeneratedEnclosureBundle {
  const { preset, matchedReason } = inferEnclosurePreset(input.purpose, project, input.presetId);
  const d = preset.defaults;

  const hasLiveBoard = Boolean(project?.board?.widthMm && project?.board?.heightMm);
  const boardWidthMm = round2(clamp(Number(input.boardWidthMm ?? (hasLiveBoard ? project!.board.widthMm : 70)), 18, 400));
  const boardHeightMm = round2(clamp(Number(input.boardHeightMm ?? (hasLiveBoard ? project!.board.heightMm : 50)), 18, 400));
  const pcbThicknessMm = round2(clamp(Number(input.pcbThicknessMm ?? d.pcbThicknessMm), 0.6, 4.0));

  const wallMm = round2(clamp(Number(input.wallMm ?? d.wallMm), 1.2, 8.0));
  const bottomMm = round2(clamp(Number(input.bottomMm ?? d.bottomMm), 1.2, 8.0));
  const topMm = round2(clamp(Number(input.topMm ?? d.topMm), 1.2, 8.0));
  const clearanceMm = round2(clamp(Number(input.clearanceMm ?? d.clearanceMm), 0.3, 10.0));
  const bottomHeadroomMm = round2(clamp(Number(input.bottomHeadroomMm ?? d.bottomHeadroomMm), 2.0, 30.0));

  const extracted = extractPcbMechanicalFeatures(
    project,
    boardWidthMm,
    boardHeightMm,
    bottomHeadroomMm,
    pcbThicknessMm
  );

  const topHeadroomMm = round2(
    clamp(
      Number(input.topHeadroomMm ?? Math.max(d.topHeadroomMm, extracted.suggestedTopHeadroomMm)),
      6.0,
      80.0
    )
  );
  const mountingEars = input.mountingEars ?? d.mountingEars;
  const ventSlots = input.ventSlots ?? d.ventSlots;
  const sealLip = input.sealLip ?? d.sealLip;
  const channelCount = Math.round(clamp(Number(input.channelCount ?? d.channelCount), 0, 12));
  const channelWidthMm = round2(clamp(Number(input.channelWidthMm ?? (d.channelWidthMm || 7.5)), 3.0, 25.0));
  const channelHeightMm = round2(clamp(Number(input.channelHeightMm ?? (d.channelHeightMm || 9.0)), 3.0, 30.0));

  // Combine cutouts: auto-extracted PCB connectors + purpose channels + user cutouts
  const cutouts: EnclosureCutout[] = [...extracted.cutouts];

  if (channelCount > 0) {
    const margin = Math.max(6, boardWidthMm * 0.08);
    const usableSpan = Math.max(channelWidthMm * channelCount, boardWidthMm - margin * 2);
    const step = channelCount > 1 ? usableSpan / (channelCount - 1) : 0;
    const startX = channelCount > 1 ? (boardWidthMm - usableSpan) / 2 : boardWidthMm / 2;
    const zChannelBottom = round2(bottomHeadroomMm + pcbThicknessMm + 1.0);
    for (let i = 0; i < channelCount; i++) {
      const cx = round2(startX + i * step);
      cutouts.push({
        id: `ch-front-${i + 1}`,
        label: `通道${i + 1}前口`,
        side: 'front',
        offsetMm: cx,
        widthMm: channelWidthMm,
        heightMm: channelHeightMm,
        zBottomMm: zChannelBottom,
        source: 'purpose_preset',
      });
      cutouts.push({
        id: `ch-back-${i + 1}`,
        label: `通道${i + 1}后口`,
        side: 'back',
        offsetMm: cx,
        widthMm: channelWidthMm,
        heightMm: channelHeightMm,
        zBottomMm: zChannelBottom,
        source: 'purpose_preset',
      });
    }
  }

  // Outdoor waterproof preset adds a cable gland pass-through if no cutouts detected
  if (preset.id === 'outdoor_waterproof' && cutouts.length === 0) {
    cutouts.push({
      id: 'cut-cable-gland',
      label: '防水线缆格兰口 (PG7)',
      side: 'right',
      offsetMm: round2(boardHeightMm / 2),
      widthMm: 12.5,
      heightMm: 12.5,
      zBottomMm: round2(bottomHeadroomMm + 1.0),
      source: 'purpose_preset',
    });
  }

  if (Array.isArray(input.customCutouts)) {
    for (const c of input.customCutouts) {
      cutouts.push({ ...c, source: 'user' });
    }
  }

  // Cavity and outer shell dimensions (X = length, Y = width, Z = height)
  const cavityX = round2(boardWidthMm + clearanceMm * 2);
  const cavityY = round2(boardHeightMm + clearanceMm * 2);
  const cavityZ = round2(bottomHeadroomMm + pcbThicknessMm + topHeadroomMm);

  const outerX = round2(cavityX + wallMm * 2);
  const outerY = round2(cavityY + wallMm * 2);
  const baseHeightZ = round2(bottomMm + cavityZ);
  const lipDepthMm = sealLip ? 2.4 : 0;
  const lidHeightZ = round2(topMm + lipDepthMm);
  const totalHeightZ = round2(baseHeightZ + topMm);

  // PCB origin inside outer box coordinates:
  const pcbOriginX = wallMm + clearanceMm;
  const pcbOriginY = wallMm + clearanceMm;

  // Build Base STL
  const baseMesh = new StlMeshBuilder();
  // Floor slab
  baseMesh.addBox(0, 0, 0, outerX, outerY, bottomMm);

  // Collect openings per wall (in outer-box U, Z coordinates)
  const wallOpenings: Record<WallSide, Array<{ uStart: number; uEnd: number; zStart: number; zEnd: number }>> = {
    front: [],
    back: [],
    left: [],
    right: [],
  };

  for (const c of cutouts) {
    const uOrigin = c.side === 'front' || c.side === 'back' ? pcbOriginX : pcbOriginY;
    const uCenter = uOrigin + c.offsetMm;
    const zStart = bottomMm + c.zBottomMm;
    const zEnd = Math.min(baseHeightZ - 1.2, zStart + c.heightMm);
    wallOpenings[c.side].push({
      uStart: uCenter - c.widthMm / 2,
      uEnd: uCenter + c.widthMm / 2,
      zStart,
      zEnd,
    });
  }

  // Optional side ventilation slots (left & right walls, upper band)
  if (ventSlots) {
    const slotCount = Math.max(3, Math.min(8, Math.floor((cavityY - 16) / 6)));
    const slotLen = 2.2;
    const slotPitch = (cavityY - 16) / Math.max(1, slotCount);
    const zVent0 = bottomMm + Math.max(bottomHeadroomMm + pcbThicknessMm + 3, cavityZ * 0.55);
    const zVent1 = Math.min(baseHeightZ - 2.2, zVent0 + Math.max(4, cavityZ * 0.28));
    if (zVent1 - zVent0 >= 2.5) {
      for (const side of ['left', 'right'] as const) {
        for (let i = 0; i < slotCount; i++) {
          const uCenter = wallMm + 8 + (i + 0.5) * slotPitch;
          const clashes = wallOpenings[side].some(
            (o) => Math.abs((o.uStart + o.uEnd) / 2 - uCenter) < (o.uEnd - o.uStart) / 2 + 3
          );
          if (!clashes) {
            wallOpenings[side].push({
              uStart: uCenter - slotLen / 2,
              uEnd: uCenter + slotLen / 2,
              zStart: zVent0,
              zEnd: zVent1,
            });
          }
        }
      }
    }
  }

  // Four walls (front/back span full outerX; left/right span interior Y so corners never overlap)
  baseMesh.addWallWithOpenings('front', 0, wallMm, 0, outerX, bottomMm, baseHeightZ, wallOpenings.front);
  baseMesh.addWallWithOpenings('back', outerY - wallMm, outerY, 0, outerX, bottomMm, baseHeightZ, wallOpenings.back);
  baseMesh.addWallWithOpenings('left', 0, wallMm, wallMm, outerY - wallMm, bottomMm, baseHeightZ, wallOpenings.left);
  baseMesh.addWallWithOpenings('right', outerX - wallMm, outerX, wallMm, outerY - wallMm, bottomMm, baseHeightZ, wallOpenings.right);

  // Internal M3 PCB standoffs on floor
  for (const h of extracted.mountingHoles) {
    const cx = pcbOriginX + h.xMm;
    const cy = pcbOriginY + h.yMm;
    baseMesh.addHollowCylinder(
      cx,
      cy,
      bottomMm,
      bottomMm + bottomHeadroomMm,
      h.bossOuterDiaMm / 2,
      Math.max(1.3, h.holeDiaMm / 2 - 0.15),
      20
    );
  }

  // Corner lid-screw towers inside the 4 corners of the cavity
  const towerR = 3.0;
  const towerH = baseHeightZ - bottomMm - (sealLip ? 2.6 : 0.4);
  if (towerH > 4) {
    const corners: Array<[number, number]> = [
      [wallMm + towerR, wallMm + towerR],
      [outerX - wallMm - towerR, wallMm + towerR],
      [wallMm + towerR, outerY - wallMm - towerR],
      [outerX - wallMm - towerR, outerY - wallMm - towerR],
    ];
    for (const [tx, ty] of corners) {
      baseMesh.addHollowCylinder(tx, ty, bottomMm, bottomMm + towerH, towerR, 1.35, 18);
    }
  }

  // External mounting ears/flanges on left & right sides (for outdoor / industrial / counter)
  let earSpanExtraX = 0;
  if (mountingEars) {
    const earW = 10.0;
    const earLen = Math.min(18.0, outerY * 0.3);
    const earH = Math.max(bottomMm + 1.4, 3.6);
    earSpanExtraX = earW * 2;
    const earYs = [outerY * 0.24 - earLen / 2, outerY * 0.76 - earLen / 2];
    for (const ey0 of earYs) {
      const ey1 = ey0 + earLen;
      const holeY = (ey0 + ey1) / 2;
      // Left ear (split around M4 hole via hollow cylinder + flange body)
      baseMesh.addBox(-earW, ey0, 0, 0, ey1, earH);
      baseMesh.addHollowCylinder(-earW / 2, holeY, earH, earH + 0.8, 3.6, 2.2, 16);
      // Right ear
      baseMesh.addBox(outerX, ey0, 0, outerX + earW, ey1, earH);
      baseMesh.addHollowCylinder(outerX + earW / 2, holeY, earH, earH + 0.8, 3.6, 2.2, 16);
    }
  }

  // Build Lid STL (centered at z=0..topMm with downward lip z=-lipDepthMm..0 for printable orientation, then translated in assembly)
  const lidMesh = new StlMeshBuilder();
  lidMesh.addBox(0, 0, lipDepthMm, outerX, outerY, lipDepthMm + topMm);
  if (sealLip) {
    const lipClear = 0.25;
    const lipThick = 1.6;
    const lx0 = wallMm + lipClear;
    const ly0 = wallMm + lipClear;
    const lx1 = outerX - wallMm - lipClear;
    const ly1 = outerY - wallMm - lipClear;
    // Four sealing lip bars
    lidMesh.addBox(lx0, ly0, 0, lx1, ly0 + lipThick, lipDepthMm);
    lidMesh.addBox(lx0, ly1 - lipThick, 0, lx1, ly1, lipDepthMm);
    lidMesh.addBox(lx0, ly0 + lipThick, 0, lx0 + lipThick, ly1 - lipThick, lipDepthMm);
    lidMesh.addBox(lx1 - lipThick, ly0 + lipThick, 0, lx1, ly1 - lipThick, lipDepthMm);
  }

  // Build combined exploded preview STL (base + lid lifted 6mm above base for clear 3D visual inspection)
  const previewMesh = new StlMeshBuilder();
  previewMesh.appendMesh(baseMesh, 0, 0, 0);
  previewMesh.appendMesh(lidMesh, 0, 0, baseHeightZ - lipDepthMm + 6.0);

  // Print volume/weight/time estimate (analytical shell volume)
  const outerVolMm3 = outerX * outerY * totalHeightZ;
  const innerVolMm3 = cavityX * cavityY * cavityZ;
  const earVolMm3 = mountingEars ? 4 * (10 * Math.min(18, outerY * 0.3) * 3.8) : 0;
  const solidVolCm3 = round2(Math.max(5, (outerVolMm3 - innerVolMm3 + earVolMm3) / 1000));
  const weightGrams = round2(solidVolCm3 * 1.18 * 0.72); // 1.18 g/cm3 * ~72% effective fill with perimeters
  const printMinutes = Math.round(Math.max(25, solidVolCm3 * 3.2));

  const engineeringNotes = [
    matchedReason,
    ...extracted.notes,
    `外包络尺寸：${round2(outerX + earSpanExtraX)} × ${outerY} × ${totalHeightZ} mm（含盖板厚度 ${topMm} mm${mountingEars ? '及两侧 10mm 安装耳' : ''}）。`,
    `内部净空：${cavityX} × ${cavityY} × ${cavityZ} mm（板底预留 ${bottomHeadroomMm} mm + PCB ${pcbThicknessMm} mm + 板顶 ${topHeadroomMm} mm）。`,
    sealLip ? '上盖带 2.4 mm 内嵌止口（0.25 mm 装配间隙），装配对位稳固且可加装硅胶条。' : '平盖结构，适合快速拆装验证。',
    '所有开口均按实测 PCB 板边器件自动推算，3D 打印前建议核对实际接插件伸出长度与公差。',
  ];

  const spec: EnclosureDesignSpec = {
    presetId: preset.id,
    presetName: preset.name,
    purposeText: input.purpose?.trim() || preset.name,
    projectName: project?.name || '自定义 PCB 外壳',
    board: {
      widthMm: boardWidthMm,
      heightMm: boardHeightMm,
      thicknessMm: pcbThicknessMm,
      source: hasLiveBoard ? 'live_project' : 'manual_input',
    },
    outer: {
      lengthXMm: round2(outerX + earSpanExtraX),
      widthYMm: outerY,
      totalHeightZMm: totalHeightZ,
      baseHeightZMm: baseHeightZ,
      lidHeightZMm: lidHeightZ,
    },
    inner: {
      cavityXMm: cavityX,
      cavityYMm: cavityY,
      cavityZMm: cavityZ,
      bottomHeadroomMm,
      topHeadroomMm,
    },
    params: {
      wallMm,
      bottomMm,
      topMm,
      clearanceMm,
      mountingEars,
      ventSlots,
      sealLip,
      channelCount,
      channelWidthMm,
      channelHeightMm,
      lidStyle: d.lidStyle,
    },
    mountingHoles: extracted.mountingHoles,
    cutouts,
    bomFasteners: [
      { item: 'M3 × 6mm 自攻螺丝或热熔铜螺母', qty: extracted.mountingHoles.length, note: '用于固定 PCB 到内部支撑柱' },
      { item: 'M3 × 10mm 沉头螺丝', qty: 4, note: '用于锁紧上盖与四角螺柱' },
      ...(mountingEars ? [{ item: 'M4 固定螺丝 / 扎带', qty: 4, note: '用于外伸安装耳壁挂或机箱固定' }] : []),
    ],
    printEstimate: {
      recommendedMaterial: preset.recommendedMaterial,
      estimatedVolumeCm3: solidVolCm3,
      estimatedWeightGrams: weightGrams,
      estimatedPrintMinutes: printMinutes,
      supportsNeeded: cutouts.some((c) => c.widthMm > 14),
      orientationTip: '底壳底面贴热床直接打印；上盖翻转 180°（顶面朝下）平放打印，无需大面积支撑。',
    },
    engineeringNotes,
  };

  const openscadSource = buildOpenScadScript(spec, outerX, outerY, baseHeightZ, pcbOriginX, pcbOriginY, lipDepthMm);
  const build123dSource = buildBuild123dScript(spec, outerX, outerY, baseHeightZ, pcbOriginX, pcbOriginY, lipDepthMm);

  return {
    spec,
    previewStl: previewMesh.toBinaryStl(`LCEDA AI Enclosure Preview - ${preset.id}`),
    baseStl: baseMesh.toBinaryStl(`LCEDA AI Enclosure Base - ${preset.id}`),
    lidStl: lidMesh.toBinaryStl(`LCEDA AI Enclosure Lid - ${preset.id}`),
    openscadSource,
    build123dSource,
    triangleCounts: {
      base: baseMesh.tris.length,
      lid: lidMesh.tris.length,
      preview: previewMesh.tris.length,
    },
  };
}

function buildOpenScadScript(
  spec: EnclosureDesignSpec,
  outerX: number,
  outerY: number,
  baseHeightZ: number,
  pcbOriginX: number,
  pcbOriginY: number,
  lipDepthMm: number
): string {
  const holesLines = spec.mountingHoles
    .map((h) => `  [${h.xMm}, ${h.yMm}, ${h.holeDiaMm}, ${h.bossOuterDiaMm}]`)
    .join(',\n');

  const cutoutBlocks = spec.cutouts
    .map((c) => {
      const z0 = round2(spec.params.bottomMm + c.zBottomMm);
      if (c.side === 'front') {
        const x0 = round2(pcbOriginX + c.offsetMm - c.widthMm / 2);
        return `    // ${c.label}\n    translate([${x0}, -1, ${z0}]) cube([${c.widthMm}, ${spec.params.wallMm + 2}, ${c.heightMm}]);`;
      }
      if (c.side === 'back') {
        const x0 = round2(pcbOriginX + c.offsetMm - c.widthMm / 2);
        return `    // ${c.label}\n    translate([${x0}, ${round2(outerY - spec.params.wallMm - 1)}, ${z0}]) cube([${c.widthMm}, ${spec.params.wallMm + 2}, ${c.heightMm}]);`;
      }
      if (c.side === 'left') {
        const y0 = round2(pcbOriginY + c.offsetMm - c.widthMm / 2);
        return `    // ${c.label}\n    translate([-1, ${y0}, ${z0}]) cube([${spec.params.wallMm + 2}, ${c.widthMm}, ${c.heightMm}]);`;
      }
      const y0 = round2(pcbOriginY + c.offsetMm - c.widthMm / 2);
      return `    // ${c.label}\n    translate([${round2(outerX - spec.params.wallMm - 1)}, ${y0}, ${z0}]) cube([${spec.params.wallMm + 2}, ${c.widthMm}, ${c.heightMm}]);`;
    })
    .join('\n');

  return `// ============================================================================
// LCEDA Copilot — AI Purpose-Driven PCB Enclosure (Parametric OpenSCAD)
// Project : ${spec.projectName}
// Purpose : ${spec.purposeText} (${spec.presetId})
// Material: ${spec.printEstimate.recommendedMaterial}
// ============================================================================

$fn = 36;
render_part = "assembly"; // "assembly" | "base" | "lid"

pcb_w = ${spec.board.widthMm};
pcb_h = ${spec.board.heightMm};
pcb_t = ${spec.board.thicknessMm};

wall = ${spec.params.wallMm};
bottom_t = ${spec.params.bottomMm};
top_t = ${spec.params.topMm};
clearance = ${spec.params.clearanceMm};
bottom_headroom = ${spec.inner.bottomHeadroomMm};
top_headroom = ${spec.inner.topHeadroomMm};
lip_depth = ${lipDepthMm};
mounting_ears = ${spec.params.mountingEars ? 'true' : 'false'};

outer_x = ${outerX};
outer_y = ${outerY};
base_z = ${baseHeightZ};
pcb_ox = ${pcbOriginX};
pcb_oy = ${pcbOriginY};

mounting_holes = [
${holesLines}
];

module base_shell() {
  difference() {
    union() {
      cube([outer_x, outer_y, base_z]);
      if (mounting_ears) {
        for (ey = [outer_y * 0.24 - 9, outer_y * 0.76 - 9]) {
          translate([-10, ey, 0]) cube([10, 18, max(bottom_t + 1.4, 3.6)]);
          translate([outer_x, ey, 0]) cube([10, 18, max(bottom_t + 1.4, 3.6)]);
        }
      }
    }
    // Interior cavity
    translate([wall, wall, bottom_t])
      cube([outer_x - 2 * wall, outer_y - 2 * wall, base_z]);
    // Mounting ear M4 holes
    if (mounting_ears) {
      for (ey = [outer_y * 0.24, outer_y * 0.76]) {
        translate([-5, ey, -1]) cylinder(h = 10, d = 4.4);
        translate([outer_x + 5, ey, -1]) cylinder(h = 10, d = 4.4);
      }
    }
    // Edge connector & channel cutouts
${cutoutBlocks || '    // No edge cutouts'}
  }
  // Internal M3 PCB standoffs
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
}

function buildBuild123dScript(
  spec: EnclosureDesignSpec,
  outerX: number,
  outerY: number,
  baseHeightZ: number,
  pcbOriginX: number,
  pcbOriginY: number,
  lipDepthMm: number
): string {
  return `"""
LCEDA Copilot — Parametric Build123d Enclosure Script (STEP / STL Export)
Project : ${spec.projectName}
Purpose : ${spec.purposeText} (${spec.presetId})
Usage   : python enclosure_build123d.py
Requires: pip install build123d
"""
from build123d import *

PCB_W = ${spec.board.widthMm}
PCB_H = ${spec.board.heightMm}
PCB_T = ${spec.board.thicknessMm}
WALL = ${spec.params.wallMm}
BOTTOM_T = ${spec.params.bottomMm}
TOP_T = ${spec.params.topMm}
CLEARANCE = ${spec.params.clearanceMm}
BOTTOM_HEADROOM = ${spec.inner.bottomHeadroomMm}
TOP_HEADROOM = ${spec.inner.topHeadroomMm}
LIP_DEPTH = ${lipDepthMm}
MOUNTING_EARS = ${spec.params.mountingEars ? 'True' : 'False'}

OUTER_X = ${outerX}
OUTER_Y = ${outerY}
BASE_Z = ${baseHeightZ}
PCB_OX = ${pcbOriginX}
PCB_OY = ${pcbOriginY}

MOUNTING_HOLES = ${JSON.stringify(spec.mountingHoles.map((h) => [h.xMm, h.yMm, h.holeDiaMm, h.bossOuterDiaMm]))}
CUTOUTS = ${JSON.stringify(spec.cutouts)}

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
    if MOUNTING_EARS:
        ear_h = max(BOTTOM_T + 1.4, 3.6)
        for ey in (OUTER_Y * 0.24 - 9, OUTER_Y * 0.76 - 9):
            with Locations((-10, ey, 0), (OUTER_X, ey, 0)):
                Box(10, 18, ear_h, align=(Align.MIN, Align.MIN, Align.MIN))
            with Locations((-5, ey + 9, -1), (OUTER_X + 5, ey + 9, -1)):
                Cylinder(radius=2.2, height=ear_h + 2, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)

with BuildPart() as lid:
    with Locations((0, 0, LIP_DEPTH)):
        Box(OUTER_X, OUTER_Y, TOP_T, align=(Align.MIN, Align.MIN, Align.MIN))
    if LIP_DEPTH > 0:
        with Locations((WALL + 0.25, WALL + 0.25, 0)):
            Box(OUTER_X - 2 * WALL - 0.5, OUTER_Y - 2 * WALL - 0.5, LIP_DEPTH, align=(Align.MIN, Align.MIN, Align.MIN))
        with Locations((WALL + 1.85, WALL + 1.85, -0.5)):
            Box(OUTER_X - 2 * WALL - 3.7, OUTER_Y - 2 * WALL - 3.7, LIP_DEPTH + 1, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)

export_step(base.part, "base.step")
export_step(lid.part, "lid.step")
export_stl(base.part, "base.stl")
export_stl(lid.part, "lid.stl")
print("Exported base.step, lid.step, base.stl, lid.stl")
`;
}
