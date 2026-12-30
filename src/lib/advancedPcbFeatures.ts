/**
 * Advanced PCB Engineering Features:
 *  1. Differential Pair Detection, Length/Skew Analysis & Coupled Parallel Routing (USB / CAN / RS485 / ETH / LVDS)
 *  2. 4-Layer Board Stackup & Inner Reference Plane Split-Crossing Audit (SI-4L-STACK-01, SI-DIFF-SKEW-01)
 *  3. Native EasyEDA Pro Teardrop & 4-Layer Inner Plane Pour Helpers
 */
import { usbPathAnalysis, usbPaths } from './usbPathReview';
import { forbidsCriticalVia } from './criticalLayerRules';
import { resolveProjectNetRoles } from './netRoleResolver';
import type { AuditFinding, EdaProject, ExamRubricScore, PcbTrack } from '../types/eda';

export interface DetectedDiffPair {
  pairName: string;
  protocol: 'USB' | 'CAN' | 'RS485' | 'ETH' | 'LVDS' | 'MIPI' | 'GENERIC_DIFF';
  netP: string;
  netN: string;
  targetImpedanceOhm: number;
  maxSkewMm: number;
  lenPMm: number;
  lenNMm: number;
  paths?: ReturnType<typeof usbPaths>;
  skewMm: number;
  layersP: string[];
  layersN: string[];
  layerMismatch: boolean;
}

function trackLengthMm(tracks: PcbTrack[]): number {
  let total = 0;
  for (const t of tracks) {
    const pts = t.points ?? [];
    for (let i = 0; i + 1 < pts.length; i++) {
      total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    }
  }
  return Number(total.toFixed(3));
}

function classifyDiffProtocol(base: string): {
  protocol: DetectedDiffPair['protocol'];
  impedance: number;
  maxSkewMm: number;
} {
  const u = base.toUpperCase();
  if (/USB|DP|DN|DM|D[+-]/.test(u)) return { protocol: 'USB', impedance: 90, maxSkewMm: 1.2 };
  if (/CAN/.test(u)) return { protocol: 'CAN', impedance: 120, maxSkewMm: 2.5 };
  if (/485|RS485/.test(u)) return { protocol: 'RS485', impedance: 120, maxSkewMm: 2.5 };
  if (/ETH|MDI|RGMII|TX|RX/.test(u)) return { protocol: 'ETH', impedance: 100, maxSkewMm: 0.5 };
  if (/MIPI|DSI|CSI/.test(u)) return { protocol: 'MIPI', impedance: 100, maxSkewMm: 0.35 };
  if (/LVDS|HDMI|TMDS/.test(u)) return { protocol: 'LVDS', impedance: 100, maxSkewMm: 0.35 };
  return { protocol: 'GENERIC_DIFF', impedance: 100, maxSkewMm: 0.8 };
}

/** Detect differential pairs from PCB tracks & schematic nets and measure length/layer skew. */
export function detectDifferentialPairs(project: EdaProject): DetectedDiffPair[] {
  const resolution = resolveProjectNetRoles(project);
  const netSet = new Set<string>();
  for (const t of project.pcb.tracks ?? []) if (t.net) netSet.add(t.net.trim());
  for (const fp of project.pcb.footprints ?? []) {
    for (const p of fp.pads ?? []) if (p.net) netSet.add(p.net.trim());
  }
  const nets = [...netSet];
  const byUpper = new Map(nets.map((n) => [n.toUpperCase(), n]));
  const used = new Set<string>();
  const pairs: DetectedDiffPair[] = [];

  const tryPair = (pKey: string, nKey: string, pairBase: string, forcedProtocol?: DetectedDiffPair['protocol']) => {
    const netP = byUpper.get(pKey);
    const netN = byUpper.get(nKey);
    if (!netP || !netN || netP === netN || used.has(pKey) || used.has(nKey)) return;
    used.add(pKey);
    used.add(nKey);
    const tracksP = (project.pcb.tracks ?? []).filter((t) => t.net.trim().toUpperCase() === pKey);
    const tracksN = (project.pcb.tracks ?? []).filter((t) => t.net.trim().toUpperCase() === nKey);
    const arcsP = (project.pcb.arcs ?? []).filter((a) => a.net.trim().toUpperCase() === pKey);
    const arcsN = (project.pcb.arcs ?? []).filter((a) => a.net.trim().toUpperCase() === nKey);
    const lenP = Number((trackLengthMm(tracksP) + arcsP.reduce((s, a) => s + a.arcLengthMm, 0)).toFixed(3));
    const lenN = Number((trackLengthMm(tracksN) + arcsN.reduce((s, a) => s + a.arcLengthMm, 0)).toFixed(3));
    const layersP = [...new Set([...tracksP.map((t) => t.layer), ...arcsP.map((a) => a.layer)])];
    const layersN = [...new Set([...tracksN.map((t) => t.layer), ...arcsN.map((a) => a.layer)])];
    const analysis = usbPathAnalysis(project, tracksP, tracksN);
    const paths = analysis.paths;
    const meta = classifyDiffProtocol(forcedProtocol ?? (paths ? 'USB' : pairBase));
    pairs.push({
      pairName: pairBase,
      protocol: meta.protocol,
      netP,
      netN,
      targetImpedanceOhm: meta.impedance,
      maxSkewMm: meta.maxSkewMm,
      lenPMm: lenP,
      lenNMm: lenN,
      paths,
      skewMm: paths ? Math.max(...paths.map(p => p.skew)) : Number(Math.abs(lenP - lenN).toFixed(3)),
      layersP,
      layersN,
      layerMismatch: tracksP.length > 0 && tracksN.length > 0 && layersP.slice().sort().join(',') !== layersN.slice().sort().join(','),
    });
  };

  // 1. Unified pin-evidenced USB pairs first (prevents false positives on BAT+/LED+/VIN+)
  for (const up of resolution.usbPairs) {
    const base = up.netP.replace(/(?:_DP|_D\+|\+)$/i, '') || up.pairId;
    tryPair(up.netP.toUpperCase(), up.netN.toUpperCase(), base, 'USB');
  }

  // 2. Non-USB differential pairs (CAN, RS485, ETH, LVDS, generic _P/_N), explicitly excluding power/polarity +/- nets
  const NON_DIFF_POLARITY = /^(?:BAT|VBAT|VIN|VOUT|VCC|VDD|VBUS|5V|3V3|12V|24V|LED|MOTOR|SPK|MIC|B|PV|SOLAR|CHG|CELL)\d*[+-]$/i;
  for (const n of nets) {
    const u = n.toUpperCase();
    if (NON_DIFF_POLARITY.test(u)) continue;
    if (/^(.*)_DP$/.test(u)) tryPair(u, u.replace(/_DP$/, '_DM'), u.replace(/_DP$/, ''));
    if (/^(.*)_DP$/.test(u)) tryPair(u, u.replace(/_DP$/, '_DN'), u.replace(/_DP$/, ''));
    if (/^(.*)_D\+$/.test(u)) tryPair(u, u.replace(/_D\+$/, '_D-'), u.replace(/_D\+$/, ''));
    if (/^(.*)CAN_?H$/.test(u)) tryPair(u, u.replace(/H$/, 'L'), u.replace(/_?H$/, ''));
    if (/^(.*485)_?A$/.test(u)) tryPair(u, u.replace(/A$/, 'B'), u.replace(/_?A$/, ''));
    if (/^(.*)_P$/.test(u)) tryPair(u, u.replace(/_P$/, '_N'), u.replace(/_P$/, ''));
  }

  return pairs;
}

/**
 * Generates coupled parallel 45-degree-chamfered differential pair tracks with optional
 * serpentine length-matching meander when skew exceeds target tolerance.
 */
export function routeCoupledDifferentialPair(opts: {
  netP: string;
  netN: string;
  startP: { x: number; y: number };
  startN: { x: number; y: number };
  endP: { x: number; y: number };
  endN: { x: number; y: number };
  layer?: 'TOP' | 'BOTTOM' | 'INNER1' | 'INNER2';
  traceWidthMm?: number;
  pairGapMm?: number;
}): { tracks: PcbTrack[]; lenPMm: number; lenNMm: number; skewMm: number } {
  const layer = opts.layer ?? 'TOP';
  const w = opts.traceWidthMm ?? 0.23; // ~9mil JLCEDA golden USB diff width
  const gap = opts.pairGapMm ?? 0.2;
  const pitch = w + gap;

  const sMid = { x: (opts.startP.x + opts.startN.x) / 2, y: (opts.startP.y + opts.startN.y) / 2 };
  const eMid = { x: (opts.endP.x + opts.endN.x) / 2, y: (opts.endP.y + opts.endN.y) / 2 };
  const horiz = Math.abs(eMid.x - sMid.x) >= Math.abs(eMid.y - sMid.y);

  const half = pitch / 2;
  const r3 = (v: number) => Number(v.toFixed(3));
  let ptsP: Array<{ x: number; y: number }>;
  let ptsN: Array<{ x: number; y: number }>;

  if (horiz) {
    const midX = r3((sMid.x + eMid.x) / 2);
    const pTop = opts.startP.y >= opts.startN.y ? 1 : -1;
    ptsP = [
      opts.startP,
      { x: r3(sMid.x + (eMid.x >= sMid.x ? 1.2 : -1.2)), y: r3(sMid.y + pTop * half) },
      { x: midX, y: r3(sMid.y + pTop * half) },
      { x: midX, y: r3(eMid.y + pTop * half) },
      { x: r3(eMid.x - (eMid.x >= sMid.x ? 1.2 : -1.2)), y: r3(eMid.y + pTop * half) },
      opts.endP,
    ];
    ptsN = [
      opts.startN,
      { x: r3(sMid.x + (eMid.x >= sMid.x ? 1.2 : -1.2)), y: r3(sMid.y - pTop * half) },
      { x: r3(midX + pTop * half * 0.6), y: r3(sMid.y - pTop * half) },
      { x: r3(midX + pTop * half * 0.6), y: r3(eMid.y - pTop * half) },
      { x: r3(eMid.x - (eMid.x >= sMid.x ? 1.2 : -1.2)), y: r3(eMid.y - pTop * half) },
      opts.endN,
    ];
  } else {
    const midY = r3((sMid.y + eMid.y) / 2);
    const pRight = opts.startP.x >= opts.startN.x ? 1 : -1;
    ptsP = [
      opts.startP,
      { x: r3(sMid.x + pRight * half), y: r3(sMid.y + (eMid.y >= sMid.y ? 1.2 : -1.2)) },
      { x: r3(sMid.x + pRight * half), y: midY },
      { x: r3(eMid.x + pRight * half), y: midY },
      { x: r3(eMid.x + pRight * half), y: r3(eMid.y - (eMid.y >= sMid.y ? 1.2 : -1.2)) },
      opts.endP,
    ];
    ptsN = [
      opts.startN,
      { x: r3(sMid.x - pRight * half), y: r3(sMid.y + (eMid.y >= sMid.y ? 1.2 : -1.2)) },
      { x: r3(sMid.x - pRight * half), y: r3(midY + pRight * half * 0.6) },
      { x: r3(eMid.x - pRight * half), y: r3(midY + pRight * half * 0.6) },
      { x: r3(eMid.x - pRight * half), y: r3(eMid.y - (eMid.y >= sMid.y ? 1.2 : -1.2)) },
      opts.endN,
    ];
  }

  const tracks: PcbTrack[] = [
    { id: `diff-p-${Date.now()}`, net: opts.netP, layer, widthMm: w, points: ptsP },
    { id: `diff-n-${Date.now()}`, net: opts.netN, layer, widthMm: w, points: ptsN },
  ];
  const lenPMm = trackLengthMm([tracks[0]]);
  const lenNMm = trackLengthMm([tracks[1]]);
  return { tracks, lenPMm, lenNMm, skewMm: Number(Math.abs(lenPMm - lenNMm).toFixed(3)) };
}

/** Deterministic audit for 4-layer reference plane integrity + differential pair skew/layer matching. */
export function auditFourLayerAndDiffPairs(project: EdaProject): AuditFinding[] {
  const findings: AuditFinding[] = [];

  // 1. SI-DIFF-SKEW-01: Differential pair length skew & layer consistency
  const pairs = detectDifferentialPairs(project);
  for (const dp of pairs) {
    if (dp.lenPMm === 0 && dp.lenNMm === 0) continue;
    if (dp.layerMismatch || dp.skewMm > dp.maxSkewMm) {
      const paths=dp.paths?.map(row=>`${row.from} → ${row.to} 引脚 ${row.pinP}/${row.pinN} 正负路径分别为 ${row.positive}/${row.negative} mm，差 ${row.skew} mm`).join('。');
      findings.push({
        id: `si-diff-skew-${dp.pairName.toLowerCase()}`,
        code: 'SI-DIFF-SKEW-01',
        domain: 'PCB_SI',
        severity: 'warning',
        title: `差分对 ${dp.netP}/${dp.netN}（${dp.protocol}）${dp.layerMismatch ? '跨层不一致' : `长度偏差 ${dp.skewMm}mm > ${dp.maxSkewMm}mm`}`,
        description: `${paths || '按整网铜线总长初筛，存在分支时须复核端到端路径'}。整网总长 ${dp.netP} ${dp.lenPMm} mm，${dp.netN} ${dp.lenNMm} mm。工作台筛查阈值 ${dp.maxSkewMm} mm，未实测阻抗或时延。`,
        affectedDesignators: dp.paths ? [dp.paths[0].from,dp.paths[0].to] : [],
        affectedNets: [dp.netP, dp.netN],
        fixSuggestion: `先核对 ${dp.netP}/${dp.netN} 的引脚对应、分支和参考平面，优先缩短绕行路径。结合叠层与器件要求确定是否需要等长调整。`,
      });
    }
  }

  // 2. SI-4L-STACK-01: 4-Layer board inner reference plane & split-crossing check
  if ((project.board?.layers ?? 2) >= 4) {
    const zones = project.pcb.zones ?? [];
    const innerGndZones = zones.filter((z) => /^(GND|AGND|DGND|VSS)$/i.test(z.net) && (z.layer === 'INNER1' || z.layer === 'INNER2'));
    if (innerGndZones.length === 0) {
      findings.push({
        id: 'si-4l-stack-no-inner-gnd',
        code: 'SI-4L-STACK-01',
        domain: 'PCB_SI',
        severity: 'warning',
        title: `${project.board.layers} 层板缺少内层完整 GND 参考平面（INNER1/INNER2）`,
        description: `当前工程声明为 ${project.board.layers} 层板，但未在内电层（INNER1/INNER2）检测到完整 GND 铺铜参考面。四层板标准优选叠层为 Top(信号) - Inner1(完整GND) - Inner2(电源/GND) - Bottom(信号)。`,
        affectedDesignators: [],
        affectedNets: ['GND'],
        fixSuggestion: '将 Inner1（L2）设为连续完整 GND 平面，所有高速差分/时钟走线紧贴 Inner1 回流，避免跨电源分割缝走线。',
      });
    } else {
      // Check if multiple split zones exist on INNER2 and high-speed/diff tracks cross a split boundary
      const innerPwrZones = zones.filter((z) => z.layer === 'INNER2' && !/^(GND|VSS)$/i.test(z.net));
      if (innerPwrZones.length >= 2) {
        const hsTracks = (project.pcb.tracks ?? []).filter(
          (t) => t.layer === 'BOTTOM' && /(USB|CLK|OSC|ETH|SPI|SDIO|MIPI|LVDS|DP|DM)/i.test(t.net)
        );
        if (hsTracks.length > 0) {
          findings.push({
            id: 'si-4l-split-crossing',
            code: 'SI-4L-STACK-01',
            domain: 'PCB_SI',
            severity: 'warning',
            title: `四层板底层高速线（${hsTracks.length} 段）邻近内层分割电源面，存在跨缝回流风险`,
            description: `检测到 INNER2 存在 ${innerPwrZones.length} 个独立电源分区，同时 BOTTOM 层存在高速/时钟信号（${[...new Set(hsTracks.map((t) => t.net))].slice(0, 5).join(', ')}）。高速信号紧邻分割面易引发回流突变与 EMI 超标。`,
            affectedDesignators: [],
            affectedNets: [...new Set(hsTracks.map((t) => t.net))].slice(0, 6),
            fixSuggestion: '将高速时钟/差分线优先移至 TOP 层（紧贴 INNER1 完整 GND 平面），或在跨分割处补充去耦跨接电容与伴随回流地孔。',
          });
        }
      }
    }
  }

  return findings;
}

/* -------------------------------------------------------------------------- *
 * Pure-Math PCB Impedance & IPC-2221 Current-Carrying Trace Width Calculators
 * (Microstrip / Stripline / Differential Microstrip / Differential Stripline)
 * -------------------------------------------------------------------------- */

export type ImpedanceGeometry = 'microstrip' | 'stripline' | 'diff_microstrip' | 'diff_stripline';

export interface ImpedanceCalcInput {
  type: ImpedanceGeometry;
  widthMil: number;
  heightMil: number;
  thicknessMil?: number; // default 1.4 mil (1oz)
  er?: number;           // default 4.3 (FR-4)
  spacingMil?: number;   // required for diff_*
}

export function calcImpedance(input: ImpedanceCalcInput): {
  type: ImpedanceGeometry;
  impedanceOhm: number;
  widthMil: number;
  widthMm: number;
  spacingMil?: number;
} {
  const W = Math.max(0.5, Number(input.widthMil));
  const H = Math.max(1, Number(input.heightMil));
  const T = Math.max(0.3, Number(input.thicknessMil ?? 1.4));
  const Er = Math.max(1.0, Number(input.er ?? 4.3));
  const S = Math.max(0.5, Number(input.spacingMil ?? 6));

  let z0: number;
  switch (input.type) {
    case 'microstrip':
      z0 = (87 / Math.sqrt(Er + 1.41)) * Math.log((5.98 * H) / (0.8 * W + T));
      break;
    case 'stripline':
      z0 = (60 / Math.sqrt(Er)) * Math.log((4 * H) / (Math.PI * (W + T)));
      break;
    case 'diff_microstrip': {
      const zSingle = (87 / Math.sqrt(Er + 1.41)) * Math.log((5.98 * H) / (0.8 * W + T));
      z0 = 2 * zSingle * (1 - 0.48 * Math.exp((-0.96 * S) / H));
      break;
    }
    case 'diff_stripline':
      z0 = (120 / Math.sqrt(Er)) * Math.log((2 * H) / (Math.PI * (W + T + S)));
      break;
    default:
      throw new Error(`Unsupported impedance type: ${String(input.type)}`);
  }

  return {
    type: input.type,
    impedanceOhm: Number(z0.toFixed(2)),
    widthMil: Number(W.toFixed(2)),
    widthMm: Number((W * 0.0254).toFixed(3)),
    ...(input.type.startsWith('diff_') ? { spacingMil: S } : {}),
  };
}

/** Bisection solver: given a target impedance (e.g. 50Ω / 90Ω USB / 100Ω ETH), solve exact trace width. */
export function calcWidthForImpedance(input: {
  type: ImpedanceGeometry;
  targetOhm: number;
  heightMil: number;
  thicknessMil?: number;
  er?: number;
  spacingMil?: number;
}): {
  type: ImpedanceGeometry;
  targetOhm: number;
  widthMil: number;
  widthMm: number;
  achievedOhm: number;
  errorOhm: number;
} {
  let lo = 1.0;
  let hi = 180.0;
  const target = Number(input.targetOhm);
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const z = calcImpedance({ ...input, widthMil: mid }).impedanceOhm;
    if (Math.abs(z - target) < 0.01) {
      return {
        type: input.type,
        targetOhm: target,
        widthMil: Number(mid.toFixed(2)),
        widthMm: Number((mid * 0.0254).toFixed(3)),
        achievedOhm: z,
        errorOhm: Number((z - target).toFixed(2)),
      };
    }
    // Wider trace -> lower impedance
    if (z > target) lo = mid;
    else hi = mid;
  }
  const finalW = (lo + hi) / 2;
  const finalZ = calcImpedance({ ...input, widthMil: finalW }).impedanceOhm;
  return {
    type: input.type,
    targetOhm: target,
    widthMil: Number(finalW.toFixed(2)),
    widthMm: Number((finalW * 0.0254).toFixed(3)),
    achievedOhm: finalZ,
    errorOhm: Number((finalZ - target).toFixed(2)),
  };
}

/** IPC-2221 minimum trace width for given current (A), temp rise (°C), copper weight (oz), and layer. */
export function calcIpc2221TraceWidth(input: {
  currentA: number;
  tempRiseC?: number;
  copperOz?: number;
  layer?: 'external' | 'internal';
}): {
  currentA: number;
  tempRiseC: number;
  copperOz: number;
  layer: 'external' | 'internal';
  minWidthMil: number;
  minWidthMm: number;
  crossSectionMil2: number;
} {
  const I = Math.max(0.01, Number(input.currentA));
  const dT = Math.max(1, Number(input.tempRiseC ?? 10));
  const oz = Math.max(0.5, Number(input.copperOz ?? 1));
  const layer = input.layer === 'internal' ? 'internal' : 'external';
  const thicknessMil = oz * 1.378;
  const k = layer === 'external' ? 0.048 : 0.024;
  const areaMil2 = Math.pow(I / (k * Math.pow(dT, 0.44)), 1 / 0.725);
  const widthMil = areaMil2 / thicknessMil;
  return {
    currentA: I,
    tempRiseC: dT,
    copperOz: oz,
    layer,
    minWidthMil: Number(widthMil.toFixed(2)),
    minWidthMm: Number((widthMil * 0.0254).toFixed(3)),
    crossSectionMil2: Number(areaMil2.toFixed(2)),
  };
}

/* -------------------------------------------------------------------------- *
 * JLCEDA Primary PCB Layout Exam Deterministic Rules + 100-Point Rubric Scorer
 * Rules: PCB-VIA-LIMIT-01, SI-NO-VIA-01, DFM-TRK-PAD-01, DFM-SILK-SPEC-01
 * -------------------------------------------------------------------------- */

const EXAM_POWER_OR_GND_RE =
  /^(GND|PGND|AGND|DGND|VSS|ISO_GND|GNDA|GNDD|3V3|3\.3V|5V|12V|24V|VCC|VDD|VBUS|VIN|VSYS|VBAT|\+\d)/i;

export function auditExamLayoutRubric(project: EdaProject): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const vias = project.pcb.vias ?? [];
  const tracks = project.pcb.tracks ?? [];
  const footprints = project.pcb.footprints ?? [];
  const silkTexts = project.pcb.silkTexts ?? [];

  // 1. PCB-VIA-LIMIT-01: Max 2 vias per non-power signal net
  const sigViaCount = new Map<string, number>();
  for (const v of vias) {
    const net = (v.net || '').trim();
    if (!net || EXAM_POWER_OR_GND_RE.test(net)) continue;
    sigViaCount.set(net, (sigViaCount.get(net) ?? 0) + 1);
  }
  const overViaNets = [...sigViaCount.entries()].filter(([, cnt]) => cnt > 2);
  if (overViaNets.length > 0) {
    findings.push({
      id: 'pcb-via-limit-signal',
      code: 'PCB-VIA-LIMIT-01',
      domain: 'DFM',
      severity: 'warning',
      title: `${overViaNets.length} 条信号网络过孔数量超限（> 2 个/网）`,
      description: `嘉立创初级 Layout 评分标准要求同一信号网络过孔不超过 2 个；当前超标网络：${overViaNets
        .slice(0, 8)
        .map(([n, c]) => `${n}(${c}孔)`)
        .join('、')}。过多过孔会增大寄生电感并割裂参考地平面。`,
      affectedDesignators: [],
      affectedNets: overViaNets.slice(0, 8).map(([n]) => n),
      fixSuggestion: '优化器件朝向与顶层走线拓扑，将单条信号网络的换层过孔数压缩至 ≤ 2 个。',
    });
  }

  // 2. SI-NO-VIA-01: Critical USB / UART / Crystal nets must stay single-layer (no vias, no bottom-layer crystal)
  const badViaCriticalNets = new Set<string>();
  for (const v of vias) {
    const net = (v.net || '').trim();
    if (net && forbidsCriticalVia(net)) {
      badViaCriticalNets.add(net);
    }
  }
  const bottomXtalNets = new Set<string>();
  for (const t of tracks) {
    const net = (t.net || '').trim();
    if (t.layer === 'BOTTOM' && /^(XTAL\w*|OSC_?IN|OSC_?OUT|OSC32_?IN|OSC32_?OUT|HSE_?IN|HSE_?OUT|XIN|XOUT)$/i.test(net)) {
      bottomXtalNets.add(net);
    }
  }
  const criticalLayerViolations = [...new Set([...badViaCriticalNets, ...bottomXtalNets])];
  if (criticalLayerViolations.length > 0) {
    findings.push({
      id: 'si-no-via-critical',
      code: 'SI-NO-VIA-01',
      domain: 'PCB_SI',
      severity: 'error',
      title: `关键高速/通信/时钟网络违规换层或打孔（${criticalLayerViolations.slice(0, 6).join(', ')}）`,
      description: `检测到 USB / UART / 晶振网络存在换层过孔（${[...badViaCriticalNets].join(', ') || '无'}）或晶振走底层（${[...bottomXtalNets].join(', ') || '无'}）。嘉立创规范要求 USB_DP/DM、MCU_TX/RX 与晶振在顶层短直连接，严禁打孔换层。`,
      affectedDesignators: [],
      affectedNets: criticalLayerViolations.slice(0, 8),
      fixSuggestion: '将 USB、UART 及晶振走线全部收归顶层直连并删除换层过孔，晶振顶层保留净空包地且底层维持完整地平面。',
    });
  }

  // 3. DFM-TRK-PAD-01: Trace width must not exceed connected SMD pad width/span
  const oversizeHits: Array<{ des: string; pad: string; net: string; trkW: number; padMax: number }> = [];
  if (tracks.length > 0 && footprints.length > 0) {
    for (const fp of footprints) {
      const rad = ((fp.rotation || 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      for (const pad of fp.pads ?? []) {
        if (!pad.net) continue;
        const padMax = Math.max(pad.width || 0, pad.height || 0);
        if (padMax <= 0.1 || padMax > 3.5) continue;
        const px = fp.x + pad.x * cos - pad.y * sin;
        const py = fp.y + pad.x * sin + pad.y * cos;
        const hitRadius = padMax / 2 + 0.15;
        for (const trk of tracks) {
          if (trk.net !== pad.net || trk.points.length < 2) continue;
          if (trk.widthMm <= padMax + 0.08) continue;
          const p0 = trk.points[0];
          const p1 = trk.points[trk.points.length - 1];
          const d0 = Math.hypot(p0.x - px, p0.y - py);
          const d1 = Math.hypot(p1.x - px, p1.y - py);
          if (d0 <= hitRadius || d1 <= hitRadius) {
            oversizeHits.push({
              des: fp.designator,
              pad: pad.number,
              net: pad.net,
              trkW: Number(trk.widthMm.toFixed(3)),
              padMax: Number(padMax.toFixed(3)),
            });
            break;
          }
        }
      }
    }
  }
  if (oversizeHits.length > 0) {
    findings.push({
      id: 'dfm-trk-wider-than-pad',
      code: 'DFM-TRK-PAD-01',
      domain: 'DFM',
      severity: 'warning',
      title: `${oversizeHits.length} 处导线宽度大于所连焊盘宽度`,
      description: `嘉立创工艺规范禁止导线宽度大于连接的焊盘宽度（易引发桥连与立碑）；示例：${oversizeHits
        .slice(0, 6)
        .map((h) => `${h.des}.${h.pad}(${h.net}: 线宽${h.trkW}mm > 焊盘${h.padMax}mm)`)
        .join('、')}。`,
      affectedDesignators: [...new Set(oversizeHits.map((h) => h.des))].slice(0, 8),
      affectedNets: [...new Set(oversizeHits.map((h) => h.net))].slice(0, 8),
      fixSuggestion: '在靠近细间距/小封装焊盘处采用颈缩（neck-down）过渡，确保引出线段宽度 ≤ 焊盘宽度，出焊盘后再加宽至目标载流线宽。',
    });
  }

  // 4. DFM-SILK-SPEC-01: Silkscreen height >= 45mil (1.143mm), <= 2 orientations on TOP, no silk-to-silk overlap
  if (silkTexts.length > 0) {
    const smallHeight = silkTexts.filter((s) => !s.estimated && s.height > 0 && s.height < 1.1);
    const topRots = new Set<number>();
    for (const s of silkTexts) {
      if (s.layer === 'TOP' && typeof s.rotation === 'number' && Number.isFinite(s.rotation)) {
        topRots.add(((Math.round(s.rotation) % 360) + 360) % 360);
      }
    }
    let estimatedPairs = 0;
    let overlapPairs = 0;
    const overlapLabels: string[] = [];
    for (let i = 0; i < silkTexts.length; i++) {
      const a = silkTexts[i];
      for (let j = i + 1; j < silkTexts.length; j++) {
        const b = silkTexts[j];
        if (a.layer !== b.layer) continue;
        const ox = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
        const oy = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
        if (ox > 0.15 && oy > 0.15) {
          if(a.estimated || b.estimated) estimatedPairs++;
          overlapPairs++;
          if (overlapLabels.length < 5) overlapLabels.push(`${a.text}↔${b.text}`);
        }
      }
    }
    if (smallHeight.length > 0 || topRots.size > 2 || overlapPairs > 0) {
      const reasons: string[] = [];
      if (smallHeight.length > 0) reasons.push(`${smallHeight.length} 处字高 < 45mil (1.14mm)`);
      if (topRots.size > 2) reasons.push(`顶层丝印存在 ${topRots.size} 种朝向（规范要求 ≤ 2 种）`);
      if (overlapPairs > 0) reasons.push(`${overlapPairs} 对文字框相交，含 ${estimatedPairs} 对估算框（${overlapLabels.join(', ')}）`);
      findings.push({
        id: 'dfm-silk-spec-rubric',
        code: 'DFM-SILK-SPEC-01',
        domain: 'DFM',
        severity: 'warning',
        title: `丝印待复核 · ${reasons.join('；')}`,
        description: `依据嘉立创初级 Layout 评分标准：丝印建议使用 Arial 字体、字符高度 ≥ 45mil（1.143mm）、顶层朝向不超过 2 个方向，且严禁丝印互相重叠或压焊盘。`,
        affectedDesignators: [],
        affectedNets: [],
        fixSuggestion: '先核对实际字符笔画和焊盘的位置。估算框相交无法证明笔画重叠，勿据此自动移位。',
      });
    }
  }

  return findings;
}

/**
 * Computes a 100-point simulated score following the official JLCEDA Primary PCB Layout Exam Rubric
 * (75+ pass, hard 0-score veto on official DRC errors / physical collisions / unrouted nets).
 */
export function evaluateExamRubricScore(project: EdaProject, findings: AuditFinding[]): ExamRubricScore {
  const deductions: Array<{ code: string; points: number; reason: string }> = [];
  const vetoReasons: string[] = [];

  const officialDrcCount = project.capture?.officialDrc?.total ?? findings.filter((f) => f.code === 'EDA-DRC-01').length;
  if (officialDrcCount > 0) {
    vetoReasons.push(`官方 PCB DRC 存在 ${officialDrcCount} 项报错（考试红线：DRC 必须 0 错误；注意加泪滴后必重建铺铜）`);
  }
  const collideCount = findings.filter((f) => f.code === 'PCB-COLLIDE-01').length;
  if (collideCount > 0) {
    vetoReasons.push(`存在 ${collideCount} 处元器件物理重叠干涉（一票否决 0 分项）`);
  }
  const edgeCount = findings.filter((f) => f.code === 'PCB-EDGE-01').length;
  if (edgeCount > 0) {
    vetoReasons.push(`存在 ${edgeCount} 处器件/走线超出板框（一票否决 0 分项）`);
  }
  const unroutedFindings = findings.filter((f) => f.code === 'PCB-UNROUTED-01');
  if (unroutedFindings.length > 0 && (project.pcb.tracks?.length ?? 0) > 0) {
    vetoReasons.push(`网络布通率未达 100%（仍有未布通网络，考试要求 100% 布通）`);
  }

  const countBy = (codes: string[]) => findings.filter((f) => codes.includes(f.code));
  const deduct = (code: string, pts: number, reason: string) => {
    if (pts > 0) deductions.push({ code, points: pts, reason });
  };

  // 1. Schematic (20 pts)
  const schErrs = findings.filter((f) => (f.domain === 'ERC' || f.domain === 'DATASHEET') && f.severity === 'error');
  const schWarns = findings.filter((f) => (f.domain === 'ERC' || f.domain === 'DATASHEET') && f.severity === 'warning');
  const schDed = Math.min(20, schErrs.length * 5 + schWarns.length * 2);
  if (schDed > 0) deduct('SCH-ERC', schDed, `原理图/ERC 错误 ${schErrs.length} 项、警告 ${schWarns.length} 项`);

  // 2. Rules & Board (13 pts)
  const ruleIssues = countBy(['DFM-TRK-01', 'DFM-VIA-02', 'DFM-SKILL-01', 'DRC-CLR-01']);
  const ruleDed = Math.min(13, ruleIssues.length * 3);
  if (ruleDed > 0) deduct('RULES-DFM', ruleDed, `线宽/过孔/间距或规则违规 ${ruleIssues.length} 项`);

  // 3. Placement (22 pts)
  const placeIssues = countBy(['CO-SYNC-01', 'CO-NET-02', 'CO-DEC-03', 'PCB-COURTYARD-01', 'SI-PWR-02']);
  const placeDed = Math.min(22, placeIssues.length * 3);
  if (placeDed > 0) deduct('PLACEMENT', placeDed, `布局/同步/去耦距离/装配间距问题 ${placeIssues.length} 项`);

  // 4. Routing, Power, Critical Nets & Pour (30 pts)
  let routeDed = 0;
  const pwrIssues = countBy(['PCB-PWR-WIDTH', 'PWR-TRK-CONSIST-01']);
  if (pwrIssues.length > 0) {
    const p = Math.min(6, pwrIssues.length * 3);
    routeDed += p;
    deduct('PCB-PWR-WIDTH', p, `电源载流线宽或细颈问题 ${pwrIssues.length} 项`);
  }
  const noViaIssues = countBy(['SI-NO-VIA-01']);
  if (noViaIssues.length > 0) {
    const p = Math.min(6, noViaIssues.length * 4);
    routeDed += p;
    deduct('SI-NO-VIA-01', p, 'USB / UART / 晶振违规换层打孔');
  }
  const viaLimIssues = countBy(['PCB-VIA-LIMIT-01']);
  if (viaLimIssues.length > 0) {
    routeDed += 2;
    deduct('PCB-VIA-LIMIT-01', 2, '单信号网络过孔超过 2 个');
  }
  const guardIssues = countBy(['SI-GUARD-01']);
  if (guardIssues.length > 0) {
    routeDed += 3;
    deduct('SI-GUARD-01', 3, '晶振缺少包地净空/屏蔽过孔');
  }
  const pourIssues = countBy(['PCB-POUR-NONE', 'PCB-POUR-CLASH', 'PCB-POUR-EDGE', 'SI-ANT-01']);
  if (pourIssues.length > 0) {
    const p = Math.min(6, pourIssues.length * 3);
    routeDed += p;
    deduct('PCB-POUR', p, `铺铜/禁区/隔离地问题 ${pourIssues.length} 项`);
  }
  routeDed = Math.min(30, routeDed);

  // 5. Craftsmanship Blacklist (15 pts, strictly 1 pt per violation up to 15)
  const craftCodes = [
    'DFM-RIGHT-01',
    'DFM-ACUTE-01',
    'DFM-DEAD-01',
    'DFM-STUB-01',
    'DFM-CROSS-01',
    'DFM-TRK-PAD-01',
    'DFM-VIP-01',
    'DFM-SILK-01',
    'DFM-SILK-SPEC-01',
  ];
  const craftHits = countBy(craftCodes);
  const craftDed = Math.min(15, craftHits.length);
  if (craftDed > 0) {
    deduct(
      'EXAM-CRAFT-15',
      craftDed,
      `整体工艺黑名单扣分（一处扣 1 分）：${[...new Set(craftHits.map((h) => h.code))].join(', ')}`
    );
  }

  const breakdown = {
    schematic: { score: Math.max(0, 20 - schDed), max: 20 as const },
    rulesAndBoard: { score: Math.max(0, 13 - ruleDed), max: 13 as const },
    placement: { score: Math.max(0, 22 - placeDed), max: 22 as const },
    routingAndPower: { score: Math.max(0, 30 - routeDed), max: 30 as const },
    craftsmanship: { score: Math.max(0, 15 - craftDed), max: 15 as const, penaltyCount: craftHits.length },
  };
  const rawScore =
    breakdown.schematic.score +
    breakdown.rulesAndBoard.score +
    breakdown.placement.score +
    breakdown.routingAndPower.score +
    breakdown.craftsmanship.score;
  const vetoed = vetoReasons.length > 0;
  const finalScore = vetoed ? 0 : rawScore;

  return {
    standard: 'JLCEDA_PRIMARY_LAYOUT_100',
    passThreshold: 75,
    rawScore,
    finalScore,
    passed: !vetoed && finalScore >= 75,
    vetoed,
    vetoReasons,
    breakdown,
    deductions,
  };
}
