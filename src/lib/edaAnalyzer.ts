import {traceSchematic} from './schematicEvidence';
import {crystalBounds} from './boardCorrection';
import JSZip from 'jszip';
import { auditExamLayoutRubric, auditFourLayerAndDiffPairs, evaluateExamRubricScore } from './advancedPcbFeatures';
import {
  AuditCoverageItem,
  AuditFinding,
  AuditReportBundle,
  BoardSelfReviewMetrics,
  CustomSkillProfile,
  CustomSkillRule,
  DesignDrawingAction,
  DesignPatchAction,
  EdaProject,
  EvidenceRef,
  GeometryMetrics,
  PcbArc,
  PcbFootprint,
  PcbTrack,
  PcbVia,
  PcbZone,
  RuleConflict,
  SchematicComponent,
  SchematicPin,
  SchematicWire,
} from '../types/eda';
import { formatInvokeCommand, LcedaScripts } from './lcedaCli';
import { checkPcbConnectivity } from './pcbConnectivity';
import { inferRailNominalVolts, isGroundNet, isPowerRailNet } from './topologyAnalyzer';

function parseResistanceOhms(val: string): number | null {
  const clean = val.trim().toLowerCase().replace(/ω|ohm|ohms/g, '');
  const m = clean.match(/^([0-9]+(?:\.[0-9]+)?)\s*([kmg]?)$/);
  if (!m) return null;
  const num = parseFloat(m[1]);
  const unit = m[2];
  if (unit === 'k') return num * 1_000;
  if (unit === 'm') return num * 1_000_000;
  if (unit === 'g') return num * 1_000_000_000;
  return num;
}

function distMm(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentToSegmentDist(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number }
): number {
  const ccw = (p1: { x: number; y: number }, p2: { x: number; y: number }, p3: { x: number; y: number }) =>
    (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
  const intersects =
    ccw(a1, b1, b2) !== ccw(a2, b1, b2) && ccw(a1, a2, b1) !== ccw(a1, a2, b2);
  if (intersects) return 0;

  return Math.min(
    pointToSegmentDist(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y),
    pointToSegmentDist(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y),
    pointToSegmentDist(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y),
    pointToSegmentDist(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y)
  );
}

function computeTrackLengthMm(track: PcbTrack): number {
  let len = 0;
  for (let i = 1; i < track.points.length; i++) {
    len += distMm(
      track.points[i - 1].x,
      track.points[i - 1].y,
      track.points[i].x,
      track.points[i].y
    );
  }
  return len;
}

const CONTROL_SENSE_NET_PREFIX = /^(PG|PGOOD|SS|SOFTSTART|MON|ADC|SENSE|FB|EN|SHDN|FLT|FAULT|STAT|DET|WAKE|RST|RESET|INT|PWM|CTRL|LED|BTN|KEY|SW_EN|DET_)($|_)/i;

function isPowerRailName(net?: string): boolean {
  if (!net) return false;
  const u = net.trim().toUpperCase().replace(/^\+/, '');
  // Exclude logic/status/soft-start/monitor/feedback/enable signals that merely carry a rail suffix (e.g. PG_3V3, SS_3V3, MON_5V)
  if (CONTROL_SENSE_NET_PREFIX.test(u)) return false;
  return (
    /^(3V3|3\.3V|5V|1V8|1V2|2V5|12V|24V)($|[_-])/.test(u) ||
    /^(VCC|VDD|VBUS|VIN|VBAT|VSYS|AVDD|DVDD|AVCC|DVCC|V_SD|VGPS|VIR|RTC_VDD|BAT_BUS|PACK)($|[_-])/.test(u) ||
    /(_3V3|_5V|_12V|_VDD|_VCC)$/.test(u) ||
    u.includes('3.3V')
  );
}

/**
 * B02: Topology-aware power rail check combining schematic pin roles, copper pour backing,
 * and electrical naming (never relies purely on a raw voltage substring).
 */
function isElectricalPowerRail(
  net: string,
  netPins: Map<string, Array<{ comp: SchematicComponent; pinName: string; pinNum: string; pinType: string }>>,
  zones: PcbZone[]
): boolean {
  if (!net) return false;
  const u = net.trim().toUpperCase().replace(/^\+/, '');
  if (CONTROL_SENSE_NET_PREFIX.test(u)) return false;
  const pins = netPins.get(net) ?? [];
  const hasPowerPin = pins.some((p) => p.pinType === 'POWER_IN' || p.pinType === 'POWER_OUT');
  const hasPour = zones.some((z) => z.net === net && !z.geometryEstimated);
  if (isPowerRailName(net)) {
    // If netlist pins exist and ZERO pins are power/passive/connector/power-IC (e.g. pure MCU GPIO/ADC sense net), require pour or power pin
    if (pins.length > 0 && !hasPowerPin && !hasPour) {
      const hasPassiveOrPowerComp = pins.some((p) => p.comp.category === 'POWER' || p.comp.category === 'CONNECTOR' || /^(L|FB|F|D|Q|U)\d/i.test(p.comp.designator));
      return hasPassiveOrPowerComp;
    }
    return true;
  }
  return hasPowerPin && hasPour;
}

function pointInRegion(px: number, py: number, r: { shapeType?: string; centerX?: number; centerY?: number; radiusMm?: number; polygon?: Array<{ x: number; y: number }>; x: number; y: number; width: number; height: number; geometryEstimated?: boolean }): boolean {
  if (r.geometryEstimated) return false;
  if (r.shapeType === 'circle' && Number.isFinite(r.centerX) && Number.isFinite(r.centerY) && Number.isFinite(r.radiusMm) && (r.radiusMm as number) > 0) {
    return Math.hypot(px - (r.centerX as number), py - (r.centerY as number)) <= (r.radiusMm as number);
  }
  if (r.polygon && r.polygon.length >= 3) return pointInPolygon(px, py, r.polygon);
  if (r.width > 0 && r.height > 0) {
    return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
  }
  return false;
}

function pointInPolygon(px: number, py: number, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function segmentsProperlyIntersect(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number }
): boolean {
  const cross = (o: { x: number; y: number }, p: { x: number; y: number }, q: { x: number; y: number }) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(a1, a2, b1), d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1), d4 = cross(b1, b2, a2);
  return ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
         ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6));
}

function polygonsOverlap(
  polyA: Array<{ x: number; y: number }>,
  polyB: Array<{ x: number; y: number }>
): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  for (const pt of polyA) if (pointInPolygon(pt.x, pt.y, polyB)) return true;
  for (const pt of polyB) if (pointInPolygon(pt.x, pt.y, polyA)) return true;
  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i], a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j], b2 = polyB[(j + 1) % polyB.length];
      if (segmentsProperlyIntersect(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/**
 * Buck switch nodes are named SW / SW1 / BUCK_SW / LX / LX1. A plain substring
 * test also swallowed SWCLK, SWDIO and SWO — debug signals that carry no power
 * current — so the token has to end the name.
 */
function isHighCurrentNet(net?: string): boolean {
  if (!net) return false;
  const u = net.toUpperCase();
  if (u === 'GND' || u === 'PGND' || u === 'AGND') return true;
  if (isPowerRailName(net)) return true;
  return /(^|[_/.-])(SW|LX)\d*$/.test(u);
}

/**
 * Power-track width floor, taken from the rule set the editor's DRC engine
 * actually enforces. Falls back to the JLCPCB 2-layer default only when the
 * capture could not read a rule profile.
 */
function defaultTrackWidthOf(project: EdaProject): number {
  const v = project.capture?.rules?.defaultTrackWidthMm ?? project.capture?.rules?.minTraceMm;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0.254;
}

/**
 * Topology-driven Industrial Co-Design Audit Engine:
 * Zero hardcoded designators — dynamically discovers ICs, Buck/LDO regulators,
 * decoupling capacitors, differential pairs, keepouts, and DFM rules.
 */
export function runCoDesignAudit(
  project: EdaProject,
  customSkill?: CustomSkillProfile | null
): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const components = project.schematic.components;
  const footprints = project.pcb.footprints;

  const effectiveMinTraceMm = Math.max(
    project.board.minTraceMm,
    customSkill?.fabConstraints?.minTraceMm ?? 0
  );
  const effectiveMinSpaceMm = Math.max(
    project.board.minSpaceMm,
    customSkill?.fabConstraints?.minSpaceMm ?? 0
  );
  const effectiveMinDrillMm = Math.max(
    project.board.minDrillMm,
    customSkill?.fabConstraints?.minDrillMm ?? 0
  );
  const skillContextText = customSkill
    ? `${customSkill.id} ${customSkill.name} ${customSkill.targetDomain} ${customSkill.hardwareBrief} ${customSkill.compiledSkillMd}`
    : '';
  const isHighSpeedSkill = Boolean(
    customSkill && /高速|si|mipi|ddr|hdmi|usb|差分|阻抗/i.test(skillContextText)
  );

  // Build net -> pins map
  const netPins = new Map<
    string,
    Array<{ comp: SchematicComponent; pinName: string; pinNum: string; pinType: string }>
  >();
  for (const comp of components) {
    for (const pin of comp.pins) {
      if (!pin.net) continue;
      const list = netPins.get(pin.net) ?? [];
      list.push({ comp, pinName: pin.name, pinNum: pin.number, pinType: pin.type });
      netPins.set(pin.net, list);
    }
  }

  // 1. Floating single-pin nets & critical EN/NRST checks (ERC)
  for (const [net, pins] of netPins.entries()) {
    if (pins.length === 1 && net !== 'GND' && net !== 'PGND' && net !== 'AGND' && !net.startsWith('NC')) {
      const target = pins[0];
      const isEnPin =
        target.pinName.toUpperCase().includes('EN') || target.pinName.toUpperCase().includes('NRST');
      findings.push({
        id: `erc-float-${net}-${target.comp.designator}`,
        code: 'ERC-001',
        domain: isEnPin ? 'DATASHEET' : 'ERC',
        severity: 'error',
        title: `${target.comp.designator}.${target.pinName} 引脚悬空 (网络 ${net})`,
        description: isEnPin
          ? `使能/复位引脚 ${target.pinName} 禁止悬空。当前仅连接至单端网络 ${net}，将导致器件无法可靠上电启动。`
          : `网络 ${net} 仅连接了 ${target.comp.designator}.${target.pinName} 一个引脚，存在未连接或网络标号拼写错误风险。`,
        affectedDesignators: [target.comp.designator],
        affectedNets: [net],
        location: { view: 'schematic', x: target.comp.x, y: target.comp.y },
        fixSuggestion: isEnPin
          ? `添加 10kΩ 上拉电阻至系统电源轨并并联 >= 100nF 对地电容构成 RC 上电延时网络。`
          : `核对原理图网络标签或将该引脚标为 NC。`,
        patchAction: isEnPin
          ? {
              id: `patch-pullup-${target.comp.designator}-${target.pinName}`,
              label: `为 ${target.comp.designator}.${target.pinName} 添加 10kΩ 上拉电阻`,
              target: 'both',
              description: `在原理图和 PCB 中添加 R_${target.comp.designator}_EN (10kΩ, C25804) 连接至 3V3`,
              changes: {
                addPullupResistors: {
                  net,
                  rail: '3V3',
                  value: '10k',
                  designator: `R_${target.comp.designator}_EN`,
                },
              },
              cliScript: formatInvokeCommand(
                LcedaScripts.createComponentsBatch([
                  { designator: `R_${target.comp.designator}_EN`, value: '10k', lcscPart: 'C25804', x: target.comp.x + 120, y: target.comp.y - 45 },
                ])
              ),
            }
          : undefined,
      });
    }

    // Multi-driver POWER_OUT conflict check
    const powerOuts = pins.filter((p) => p.pinType === 'POWER_OUT');
    if (powerOuts.length > 1) {
      findings.push({
        id: `erc-pwr-conflict-${net}`,
        code: 'ERC-PWR-04',
        domain: 'ERC',
        severity: 'error',
        title: `电源输出冲突: 网络 ${net} 存在 ${powerOuts.length} 个 POWER_OUT 驱动源`,
        description: `${powerOuts.map((p) => `${p.comp.designator}.${p.pinName}`).join(' 与 ')} 同时作为电源输出驱动网络 ${net}，可能造成电源倒灌或烧毁。`,
        affectedDesignators: powerOuts.map((p) => p.comp.designator),
        affectedNets: [net],
        location: { view: 'schematic', x: powerOuts[0].comp.x, y: powerOuts[0].comp.y },
        fixSuggestion: `使用肖特基二极管或理想二极管选择器隔离双电源输出，或检查引脚电气属性定义。`,
      });
    }
  }

  // 2. Buck/LDO Feedback Voltage Math vs Downstream IC Abs Max
  for (const ds of project.datasheets) {
    if (!ds.vrefVolts) continue;
    const regComp = components.find(
      (c) =>
        c.datasheetId === ds.id ||
        c.name.toLowerCase().includes(ds.partNumber.toLowerCase().slice(0, 6)) ||
        c.value.toLowerCase().includes(ds.partNumber.toLowerCase().slice(0, 6))
    );
    if (!regComp) continue;
    const fbPin = regComp.pins.find((p) => p.name.toUpperCase() === 'FB' || p.name.toUpperCase() === 'ADJ');
    if (!fbPin?.net) continue;
    const fbPeers = (netPins.get(fbPin.net) ?? []).filter((p) => p.comp.id !== regComp.id);
    if (fbPeers.length >= 2) {
      const rTopCand = fbPeers.find((p) =>
        p.comp.pins.some((pin) => pin.net && pin.net !== fbPin.net && pin.net !== 'GND')
      );
      const rBotCand = fbPeers.find((p) => p.comp.pins.some((pin) => pin.net === 'GND'));
      if (rTopCand && rBotCand) {
        const rTop = parseResistanceOhms(rTopCand.comp.value);
        const rBot = parseResistanceOhms(rBotCand.comp.value);
        if (rTop && rBot) {
          const vout = ds.vrefVolts * (1 + rTop / rBot);
          const targetRail = rTopCand.comp.pins.find((p) => p.net !== fbPin.net)?.net ?? '3V3';
          const targetNominal = targetRail.includes('3V3') || targetRail.includes('3.3')
            ? 3.3
            : targetRail.includes('5V')
            ? 5.0
            : targetRail.includes('1V8')
            ? 1.8
            : targetRail.includes('12V')
            ? 12.0
            : 3.3;
          const errPct = ((vout - targetNominal) / targetNominal) * 100;
          if (Math.abs(errPct) > 4) {
            const idealRbotK = (rTop / (targetNominal / ds.vrefVolts - 1) / 1000).toFixed(1);
            const evRef: EvidenceRef[] = [
              {
                sourceType: 'datasheet',
                sourceId: ds.id,
                label: `${ds.partNumber} Vref=${ds.vrefVolts}V`,
                detail: `FB 分压公式 Vout = Vref * (1 + Rtop/Rbot)`,
              },
              {
                sourceType: 'schematic_net',
                sourceId: fbPin.net,
                label: `网表 ${rTopCand.comp.designator}/${rBotCand.comp.designator}`,
              },
            ];
            findings.push({
              id: `ds-vout-${regComp.designator}`,
              code: 'DS-PWR-01',
              domain: 'DATASHEET',
              severity: 'error',
              title: `${regComp.designator} 输出电压计算为 ${vout.toFixed(2)}V，超出 ${targetRail} 目标 (${errPct > 0 ? '+' : ''}${errPct.toFixed(1)}%)`,
              description: `基于 ${ds.partNumber} 手册基准 Vref=${ds.vrefVolts}V 与分压电阻 ${rTopCand.comp.designator}=${rTopCand.comp.value} / ${rBotCand.comp.designator}=${rBotCand.comp.value}，计算得 Vout=${vout.toFixed(3)}V，偏离目标轨 ${targetNominal}V。`,
              affectedDesignators: [regComp.designator, rTopCand.comp.designator, rBotCand.comp.designator],
              affectedNets: [fbPin.net, targetRail],
              location: { view: 'schematic', x: rBotCand.comp.x, y: rBotCand.comp.y },
              fixSuggestion: `保持 ${rTopCand.comp.designator}=${rTopCand.comp.value}，将下偏置电阻 ${rBotCand.comp.designator} 调整为 ${idealRbotK}kΩ。`,
              evidenceRefs: evRef,
              patchAction: {
                id: `patch-fb-${rBotCand.comp.designator}`,
                label: `修正 ${rBotCand.comp.designator} 阻值为 ${idealRbotK}kΩ`,
                target: 'schematic',
                description: `将 ${rBotCand.comp.designator} 从 ${rBotCand.comp.value} 更新为 ${idealRbotK}k`,
                evidenceRefs: evRef,
                changes: {
                  updateComponentValue: {
                    designator: rBotCand.comp.designator,
                    newValue: `${idealRbotK}k`,
                  },
                },
                cliScript: formatInvokeCommand(
                  LcedaScripts.updateComponentValue(rBotCand.comp.designator, `${idealRbotK}k`)
                ),
              },
            });
          }
        }
      }
    }
  }

  // 2.5 Executable Datasheet Constraints & AbsMax Voltage Checks
  for (const ds of project.datasheets) {
    const matchedComps = components.filter(
      (c) =>
        c.datasheetId === ds.id ||
        c.name.toLowerCase().includes(ds.partNumber.toLowerCase().slice(0, 6)) ||
        c.value.toLowerCase().includes(ds.partNumber.toLowerCase().slice(0, 6))
    );
    if (matchedComps.length === 0) continue;

    const absVddConstraint = ds.constraints?.find((c) => c.executable && typeof c.absMaxVolts === 'number');
    let maxAllowedVolts: number | null = absVddConstraint?.absMaxVolts ?? null;
    if (maxAllowedVolts === null) {
      const rating = ds.absMaxRatings.find((r) => /vdd|vcc|vin|supply/i.test(r.parameter) && /v/i.test(r.unit));
      if (rating) {
        const parsedMax = parseFloat(rating.max);
        if (Number.isFinite(parsedMax)) maxAllowedVolts = parsedMax;
      }
    }

    if (maxAllowedVolts !== null) {
      for (const comp of matchedComps) {
        for (const pin of comp.pins.filter((p) => p.type === 'POWER_IN' && isPowerRailName(p.net))) {
          const u = pin.net!.toUpperCase();
          const railV = u.includes('24V')
            ? 24
            : u.includes('12V')
            ? 12
            : u.includes('5V') || u.includes('VBUS')
            ? 5
            : u.includes('3V3') || u.includes('3.3')
            ? 3.3
            : u.includes('1V8')
            ? 1.8
            : null;
          if (railV !== null && railV > maxAllowedVolts) {
            findings.push({
              id: `ds-absmax-${comp.designator}-${pin.number}`,
              code: 'DS-ABS-02',
              domain: 'DATASHEET',
              severity: 'error',
              title: `过压烧毁风险: ${comp.designator}.${pin.name} 接入 ${pin.net} (${railV}V) 超出手册极限 ${maxAllowedVolts}V`,
              description: `根据 ${ds.partNumber} 手册绝对最大额定值限制 (<= ${maxAllowedVolts}V)，当前原理图将其电源引脚连接至 ${pin.net}，存在器件击穿风险。`,
              affectedDesignators: [comp.designator],
              affectedNets: [pin.net!],
              location: { view: 'schematic', x: comp.x, y: comp.y },
              fixSuggestion: `核对供电网络，通过降压或电平隔离将 ${comp.designator}.${pin.name} 供电控制在 ${maxAllowedVolts}V 以内。`,
              evidenceRefs: [
                {
                  sourceType: 'datasheet',
                  sourceId: ds.id,
                  label: `${ds.partNumber} AbsMax <= ${maxAllowedVolts}V`,
                },
                {
                  sourceType: 'schematic_net',
                  sourceId: pin.net!,
                  label: `${comp.designator}.${pin.name} -> ${pin.net}`,
                },
              ],
            });
          }
        }
      }
    }
  }

  // 3. Dynamic I2C Pull-Up Check (matches any net containing SDA or SCL; traverses passive series resistors <= 1kOhm)
  for (const [netName, peers] of netPins.entries()) {
    const upper = netName.toUpperCase();
    if (!(upper.includes('SDA') || upper.includes('SCL')) || peers.length < 2) continue;
    const isSeriesResistor = (comp: SchematicComponent): boolean => {
      if (comp.category !== 'PASSIVE') return false;
      if (!/^R\d+/i.test(comp.designator)) return false;
      if (comp.pins.length !== 2) return false;
      const ohms = parseResistanceOhms(`${comp.value} ${comp.name}`);
      return ohms === null || (ohms >= 0 && ohms <= 1000);
    };
    const isPullupResistor = (comp: SchematicComponent): boolean =>
      comp.category === 'PASSIVE' &&
      /^R\d+/i.test(comp.designator) &&
      comp.pins.some((pin) => isPowerRailName(pin.net));

    // Bounded BFS across passive series damping resistors (never crossing ICs, switches, capacitors, diodes)
    const visitedNets = new Set<string>([netName]);
    const queue: Array<{ net: string; depth: number }> = [{ net: netName, depth: 0 }];
    let hasPullup = false;
    while (queue.length > 0 && !hasPullup) {
      const cur = queue.shift()!;
      const curPeers = netPins.get(cur.net) ?? [];
      for (const p of curPeers) {
        if (isPullupResistor(p.comp)) {
          hasPullup = true;
          break;
        }
        if (cur.depth < 3 && isSeriesResistor(p.comp)) {
          for (const otherPin of p.comp.pins) {
            if (otherPin.net && !visitedNets.has(otherPin.net) && !isGroundNet(otherPin.net) && !isPowerRailName(otherPin.net)) {
              visitedNets.add(otherPin.net);
              queue.push({ net: otherPin.net, depth: cur.depth + 1 });
            }
          }
        }
      }
    }
    if (!hasPullup) {
      const resDes = `R_${netName.replace(/[^A-Za-z0-9]/g, '')}`;
      findings.push({
        id: `erc-i2c-${netName}`,
        code: 'ERC-I2C-02',
        domain: 'ERC',
        severity: 'warning',
        title: `I2C 总线 ${netName} 缺少上拉电阻`,
        description: `开漏总线 ${netName} 连接了 ${peers.map((p) => p.comp.designator).join('、')}，但未检测到上拉至电源轨的电阻，通信将无法拉高电平。`,
        affectedDesignators: peers.map((p) => p.comp.designator),
        affectedNets: [netName, '3V3'],
        location: { view: 'schematic', x: peers[0].comp.x, y: peers[0].comp.y },
        fixSuggestion: `在 ${netName} 与 3V3 之间添加 4.7kΩ (0603) 上拉电阻。`,
        patchAction: {
          id: `patch-i2c-${netName}`,
          label: `为 ${netName} 添加 4.7kΩ 上拉`,
          target: 'both',
          description: `添加 4.7kΩ 上拉电阻连接 ${netName} 到 3V3`,
          changes: {
            addPullupResistors: {
              net: netName,
              rail: '3V3',
              value: '4.7k',
              designator: resDes,
            },
          },
          cliScript: formatInvokeCommand(
            LcedaScripts.createComponentsBatch([
              { designator: resDes, value: '4.7k', lcscPart: 'C23162', x: peers[0].comp.x + 120, y: peers[0].comp.y - 45 },
            ])
          ),
        },
      });
    }
  }

  // 4. USB DP / DM Polarity Swap Check
  for (const mcu of components.filter((c) => c.category === 'MCU' || c.category === 'INTERFACE')) {
    const dpPin = mcu.pins.find((p) => p.name.toUpperCase().includes('DP') || p.name.includes('D+'));
    const dnPin = mcu.pins.find((p) => p.name.toUpperCase().includes('DM') || p.name.toUpperCase().includes('DN') || p.name.includes('D-'));
    if (dpPin?.net && dnPin?.net) {
      const dpNetU = dpPin.net.toUpperCase();
      const dnNetU = dnPin.net.toUpperCase();
      if ((dpNetU.includes('DM') || dpNetU.includes('DN') || dpNetU.includes('D-')) && (dnNetU.includes('DP') || dnNetU.includes('D+'))) {
        findings.push({
          id: `erc-usb-swap-${mcu.designator}`,
          code: 'ERC-USB-03',
          domain: 'ERC',
          severity: 'error',
          title: `USB 差分极性反接: ${mcu.designator} 引脚 ${dpPin.name} 错连至 ${dpPin.net}`,
          description: `原理图中 ${mcu.designator} 的 ${dpPin.name} (Pin ${dpPin.number}) 连接了 ${dpPin.net}，而 ${dnPin.name} (Pin ${dnPin.number}) 连接了 ${dnPin.net}，极性相反会导致枚举失败。`,
          affectedDesignators: [mcu.designator],
          affectedNets: [dpPin.net, dnPin.net],
          location: { view: 'schematic', x: mcu.x, y: mcu.y },
          fixSuggestion: `交换 ${mcu.designator} Pin ${dpPin.number} 与 Pin ${dnPin.number} 的网络标签。`,
          patchAction: {
            id: `patch-usb-swap-${mcu.designator}`,
            label: `交换修正 ${mcu.designator} USB DP/DM 网络`,
            target: 'schematic',
            description: `交换 ${mcu.designator} Pin ${dpPin.number} 与 Pin ${dnPin.number} 网络`,
            changes: {
              swapPins: {
                designator: mcu.designator,
                pinA: dpPin.number,
                pinB: dnPin.number,
              },
            },
            cliScript: formatInvokeCommand(LcedaScripts.importChangesAndRunDrc()),
          },
        });
      }
    }
  }

  // 5. Schematic <-> PCB Consistency & Pad-to-Pin Netlist Verification
  // When running in single-netlist / schematic-only degraded mode (zero PCB primitives),
  // do NOT emit hundreds of spurious CO-SYNC-01 errors; record a single missing-data info notice.
  const hasPcbGeometry =
    footprints.length > 0 ||
    project.pcb.tracks.length > 0 ||
    (project.pcb.arcs?.length ?? 0) > 0 ||
    project.pcb.vias.length > 0;
  if (!hasPcbGeometry && components.length > 0) {
    findings.push({
      id: 'codesign-pcb-missing-data',
      code: 'CO-SYNC-01',
      domain: 'CO_DESIGN',
      severity: 'info',
      title: '缺少 PCB 封装与几何数据，跳过跨板同步校验（CO-SYNC-01）',
      description: `当前输入仅含原理图/网表（${components.length} 个器件），未包含任何 PCB 封装、走线或过孔数据，无法判定原理图器件是否已同步至 PCB。`,
      affectedDesignators: [],
      affectedNets: [],
      location: { view: 'schematic' },
      fixSuggestion: '请使用完整在线采集（/api/live/capture）或同时提供 PCB 数据后再执行跨板同步核对。',
      source: 'heuristic',
      confidence: 'high',
    });
  }
  for (const comp of hasPcbGeometry ? components : []) {
    const fp = footprints.find((f) => f.designator === comp.designator);
    if (!fp) {
      findings.push({
        id: `codesign-missing-fp-${comp.designator}`,
        code: 'CO-SYNC-01',
        domain: 'CO_DESIGN',
        severity: 'error',
        title: `原理图器件 ${comp.designator} (${comp.name}) 尚未导入 PCB`,
        description: `协同检查发现 ${comp.designator} 存在于原理图，但 PCB 封装列表中缺失对应实体。`,
        affectedDesignators: [comp.designator],
        affectedNets: [],
        location: { view: 'both', x: comp.x, y: comp.y },
        fixSuggestion: `执行“更新/转换原理图到 PCB”或通过 CLI 同步器件封装 ${comp.footprint}。`,
        cliPatchScript: formatInvokeCommand(LcedaScripts.importChangesAndRunDrc()),
      });
    } else if (fp.pads.length > 0 && comp.pins.length > 0) {
      // Auto-generated names ($2N87) are per-document counters, not real nets:
      // comparing them across schematic and PCB always produced false diffs.
      const isNamedNet = (n?: string) => Boolean(n) && !n!.startsWith('$');
      for (const pad of fp.pads) {
        const schPin = comp.pins.find((p) => p.number === pad.number);
        if (
          schPin?.net &&
          pad.net &&
          schPin.net !== pad.net &&
          isNamedNet(schPin.net) &&
          isNamedNet(pad.net)
        ) {
          findings.push({
            id: `codesign-net-mismatch-${comp.designator}-${pad.number}`,
            code: 'CO-NET-02',
            domain: 'CO_DESIGN',
            severity: 'error',
            title: `网表不同步: ${comp.designator} 焊盘 ${pad.number} 在原理图为 ${schPin.net}，PCB 为 ${pad.net}`,
            description: `原理图修改后尚未重新导入变更至 PCB，导致焊盘网络与原理图网表冲突。`,
            affectedDesignators: [comp.designator],
            affectedNets: [schPin.net, pad.net],
            location: { view: 'both', x: fp.x, y: fp.y },
            fixSuggestion: `同步原理图网表变更至 PCB，更新焊盘网络属性。`,
            cliPatchScript: formatInvokeCommand(LcedaScripts.importChangesAndRunDrc()),
          });
        }
      }
    }
  }

  for (const fp of footprints) {
    if (!components.some((c) => c.designator === fp.designator)) {
      findings.push({
        id: `codesign-orphan-fp-${fp.designator}`,
        code: 'CO-SYNC-03',
        domain: 'CO_DESIGN',
        severity: 'warning',
        title: `PCB 存在孤立封装 ${fp.designator} (${fp.package})`,
        description: `PCB 上存在 ${fp.designator}，但在当前原理图网表中未找到该位号。`,
        affectedDesignators: [fp.designator],
        affectedNets: [],
        location: { view: 'pcb', x: fp.x, y: fp.y },
        fixSuggestion: `确认是否为结构定位孔/散热件，否则请从 PCB 移除或补全原理图符号。`,
      });
    }
  }

  // 6. PCB Keepout vs Copper Pour Collision
  for (const fp of footprints) {
    if (!fp.keepoutZones) continue;
    for (const ko of fp.keepoutZones) {
      const koLeft = fp.x + ko.relX - ko.width / 2;
      const koRight = fp.x + ko.relX + ko.width / 2;
      const koTop = fp.y + ko.relY - ko.height / 2;
      const koBottom = fp.y + ko.relY + ko.height / 2;

      for (const zone of project.pcb.zones) {
        const layerBlocked =
          ko.restrictedLayers.includes('ALL') ||
          ((zone.layer === 'TOP' || zone.layer === 'BOTTOM') && ko.restrictedLayers.includes(zone.layer));
        if (!layerBlocked) continue;
        const overlaps =
          zone.x < koRight &&
          zone.x + zone.width > koLeft &&
          zone.y < koBottom &&
          zone.y + zone.height > koTop;
        if (overlaps) {
          findings.push({
            id: `pcb-ko-${fp.designator}-${zone.id}`,
            code: 'SI-ANT-01',
            domain: 'PCB_SI',
            severity: 'error',
            title: `${fp.designator} 净空区被 ${zone.layer} 层 ${zone.net} 铺铜覆盖`,
            description: `${fp.designator} 的“${ko.label}”与铺铜区域 ${zone.id} (${zone.net}) 发生空间重叠，会影响射频性能或隔离耐压。`,
            affectedDesignators: [fp.designator],
            affectedNets: [zone.net],
            location: { view: 'pcb', x: fp.x + ko.relX, y: fp.y + ko.relY },
            fixSuggestion: `在 ${fp.designator} 净空区域内添加禁止铺铜区 (Keepout Region) 或裁剪 ${zone.net} 铺铜边界。`,
            patchAction: {
              id: `patch-trim-zone-${zone.id}`,
              label: `裁剪 ${zone.layer} 层铺铜以避让净空区`,
              target: 'pcb',
              description: `自动收缩铺铜边界，使 ${fp.designator} 净空区域无铜皮遮挡`,
              changes: {
                trimZoneOutsideKeepout: {
                  zoneId: zone.id,
                  keepoutDesignator: fp.designator,
                },
              },
              cliScript: formatInvokeCommand(LcedaScripts.runDrcErc()),
            },
          });
        }
      }
    }
  }

  // 7. Dynamic Buck Switching Loop Check (any POWER IC with SW pin + connected Inductor)
  for (const pwrComp of components.filter((c) => c.category === 'POWER')) {
    const swPin = pwrComp.pins.find((p) => p.name.toUpperCase() === 'SW' || p.name.toUpperCase() === 'LX');
    if (!swPin?.net) continue;
    const indPeer = (netPins.get(swPin.net) ?? []).find(
      (p) => p.comp.id !== pwrComp.id && (p.comp.designator.startsWith('L') || p.comp.name.toUpperCase().includes('IND'))
    );
    if (!indPeer) continue;
    const pwrFp = footprints.find((f) => f.designator === pwrComp.designator);
    const indFp = footprints.find((f) => f.designator === indPeer.comp.designator);
    if (pwrFp && indFp) {
      const swDist = distMm(pwrFp.x, pwrFp.y, indFp.x, indFp.y);
      if (swDist > 8) {
        findings.push({
          id: `pcb-buck-loop-${pwrComp.designator}-${indPeer.comp.designator}`,
          code: 'SI-PWR-02',
          domain: 'PCB_SI',
          severity: 'warning',
          title: `Buck 开关节点 ${swPin.net} 环路过长 (${pwrFp.designator} ↔ ${indFp.designator} 距 ${swDist.toFixed(1)}mm)`,
          description: `功率电感 ${indFp.designator} 距离开关稳压芯片 ${pwrFp.designator} 达 ${swDist.toFixed(1)}mm，大电流热环路面积过大易产生 EMI 辐射与输出纹波恶化。`,
          affectedDesignators: [pwrFp.designator, indFp.designator],
          affectedNets: [swPin.net],
          location: { view: 'pcb', x: (pwrFp.x + indFp.x) / 2, y: (pwrFp.y + indFp.y) / 2 },
          fixSuggestion: `将 ${indFp.designator} 移至紧靠 ${pwrFp.designator} SW 引脚处（中心距 < 6mm），并将 ${swPin.net} 铜皮加宽 >= 0.8mm。`,
          patchAction: {
            id: `patch-move-${indFp.designator}`,
            label: `拉近 ${indFp.designator} 至 ${pwrFp.designator} 旁并加宽开关铜皮`,
            target: 'pcb',
            description: `移动 ${indFp.designator} 至 (${(pwrFp.x + 4.5).toFixed(1)}, ${pwrFp.y.toFixed(1)}) 并加宽 ${swPin.net} 至 0.8mm`,
            changes: {
              moveFootprint: {
                designator: indFp.designator,
                newX: Number((pwrFp.x + 4.5).toFixed(1)),
                newY: Number(pwrFp.y.toFixed(1)),
              },
              updateTrackWidth: {
                net: swPin.net,
                newWidthMm: 0.8,
              },
            },
            cliScript: formatInvokeCommand(
              `${LcedaScripts.moveFootprint(indFp.designator, Number((pwrFp.x + 4.5).toFixed(1)), Number(pwrFp.y.toFixed(1)))}\n${LcedaScripts.widenNetTracks(swPin.net, 0.8)}`
            ),
          },
        });
      }
    }
  }

  // 8. Dynamic Decoupling Capacitor Proximity Check (for any MCU / SENSOR IC)
  for (const ic of components.filter((c) => c.category === 'MCU' || c.category === 'SENSOR')) {
    const icFp = footprints.find((f) => f.designator === ic.designator);
    if (!icFp) continue;
    const pwrPins = ic.pins.filter((p) => p.type === 'POWER_IN' && isPowerRailName(p.net));
    for (const pwrPin of pwrPins) {
      const rail = pwrPin.net!;
      const caps = (netPins.get(rail) ?? [])
        .map((p) => p.comp)
        .filter(
          (c) =>
            c.category === 'PASSIVE' &&
            c.designator.startsWith('C') &&
            c.pins.some((pin) => pin.net === 'GND' || pin.net === 'AGND')
        );
      if (caps.length === 0) continue;
      let nearestCapFp: PcbFootprint | null = null;
      let minDist = Infinity;
      for (const cap of caps) {
        const capFp = footprints.find((f) => f.designator === cap.designator);
        if (capFp) {
          const d = distMm(icFp.x, icFp.y, capFp.x, capFp.y);
          if (d < minDist) {
            minDist = d;
            nearestCapFp = capFp;
          }
        }
      }
      const decapMarginMm = customSkill ? 3.0 : 4.0;
      if (nearestCapFp && minDist > Math.max(icFp.width, icFp.height) * 0.75 + decapMarginMm) {
        const targetX = Number(Math.max(3, icFp.x - icFp.width / 2 - 2.2).toFixed(1));
        const targetY = Number(icFp.y.toFixed(1));
        findings.push({
          id: `pcb-decouple-${nearestCapFp.designator}-${icFp.designator}`,
          code: 'CO-DEC-03',
          domain: 'CO_DESIGN',
          severity: 'warning',
          title: `去耦电容 ${nearestCapFp.designator} 距离 ${icFp.designator} (${rail}) 过远 (${minDist.toFixed(1)}mm)`,
          description: `芯片 ${icFp.designator} 的电源引脚 ${rail} 最近去耦电容 ${nearestCapFp.designator} 中心距达 ${minDist.toFixed(1)}mm${customSkill ? '（超出当前激活 Skill 严控退耦距离阈值）' : ''}，过长引线电感会削弱高频瞬态退耦能力。`,
          affectedDesignators: [nearestCapFp.designator, icFp.designator],
          affectedNets: [rail, 'GND'],
          location: { view: 'pcb', x: nearestCapFp.x, y: nearestCapFp.y },
          fixSuggestion: `将 ${nearestCapFp.designator} 挪至紧贴 ${icFp.designator} 电源引脚侧 (${targetX}mm, ${targetY}mm)。`,
          patchAction: {
            id: `patch-move-${nearestCapFp.designator}`,
            label: `将 ${nearestCapFp.designator} 移至 ${icFp.designator} 电源引脚旁`,
            target: 'pcb',
            description: `移动 ${nearestCapFp.designator} 至 (${targetX}, ${targetY}) 缩短退耦回流路径`,
            changes: {
              moveFootprint: { designator: nearestCapFp.designator, newX: targetX, newY: targetY },
            },
            cliScript: formatInvokeCommand(LcedaScripts.moveFootprint(nearestCapFp.designator, targetX, targetY)),
          },
        });
      }
    }
  }

  // 9. Dynamic Differential Pair Length Skew Check
  const trackByNet = new Map<string, PcbTrack[]>();
  for (const trk of project.pcb.tracks) {
    const arr = trackByNet.get(trk.net) ?? [];
    arr.push(trk);
    trackByNet.set(trk.net, arr);
  }
  const checkedPairs = new Set<string>();
  for (const net of trackByNet.keys()) {
    const u = net.toUpperCase();
    let mate: string | null = null;
    if (u.endsWith('_DP')) mate = net.slice(0, -3) + '_DM';
    else if (u.endsWith('_P')) mate = net.slice(0, -2) + '_N';
    else if (u.endsWith('P') && trackByNet.has(net.slice(0, -1) + 'N')) mate = net.slice(0, -1) + 'N';
    else if (u === 'CAN_H') mate = 'CAN_L';

    if (mate && trackByNet.has(mate)) {
      const pairKey = [net, mate].sort().join('::');
      if (checkedPairs.has(pairKey)) continue;
      checkedPairs.add(pairKey);

      const lenA = (trackByNet.get(net) ?? []).reduce((s, t) => s + computeTrackLengthMm(t), 0);
      const lenB = (trackByNet.get(mate) ?? []).reduce((s, t) => s + computeTrackLengthMm(t), 0);
      const skew = Math.abs(lenA - lenB);
      const diffSkewLimitMm = isHighSpeedSkill ? 0.15 : 0.5;
      if (skew > diffSkewLimitMm) {
        findings.push({
          id: `si-diff-${pairKey}`,
          code: 'SI-DIFF-03',
          domain: 'PCB_SI',
          severity: skew > diffSkewLimitMm * 3 ? 'warning' : 'info',
          title: `差分对 ${net}/${mate} 存在长度偏差 (ΔL = ${skew.toFixed(2)}mm)`,
          description: `${net} 总长 ${lenA.toFixed(2)}mm，${mate} 总长 ${lenB.toFixed(2)}mm。${isHighSpeedSkill ? '当前已激活高速 SI 规则，' : ''}建议差分线控制等长误差 < ${diffSkewLimitMm}mm。`,
          affectedDesignators: [],
          affectedNets: [net, mate],
          location: { view: 'pcb', x: trackByNet.get(net)?.[0]?.points[0]?.x, y: trackByNet.get(net)?.[0]?.points[0]?.y },
          fixSuggestion: `使用蛇形等长绕线 (Meander Tuning) 将 ΔL 控制在 < ${diffSkewLimitMm}mm${isHighSpeedSkill ? `（因激活「${customSkill?.name ?? '高速 SI Skill'}」收紧）` : '（默认门限）'}。`,
          cliPatchScript: formatInvokeCommand(LcedaScripts.runDrcErc()),
        });
      }
    }
  }

  // 10. Geometric Segment-to-Segment PCB Clearance DRC (2D spatial grid for O(N) performance on 3,000+ tracks)
  const tracks = project.pcb.tracks;
  const clearanceViolations = new Map<
    string,
    { netA: string; netB: string; layer: string; minClearance: number; x?: number; y?: number }
  >();
  const CLR_CELL = 2.0; // mm
  const segGrid = new Map<string, number[]>();
  const trackBBoxes = tracks.map((t) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of t.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const pad = t.widthMm / 2 + effectiveMinSpaceMm;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  });
  for (let i = 0; i < tracks.length; i++) {
    const bb = trackBBoxes[i];
    if (!Number.isFinite(bb.minX)) continue;
    const x0 = Math.floor(bb.minX / CLR_CELL), x1 = Math.floor(bb.maxX / CLR_CELL);
    const y0 = Math.floor(bb.minY / CLR_CELL), y1 = Math.floor(bb.maxY / CLR_CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = `${tracks[i].layer}:${cx},${cy}`;
        let bucket = segGrid.get(key);
        if (!bucket) { bucket = []; segGrid.set(key, bucket); }
        bucket.push(i);
      }
    }
  }
  const checkedTrackPairs = new Set<string>();
  for (const bucket of segGrid.values()) {
    for (let bi = 0; bi < bucket.length; bi++) {
      const i = bucket[bi];
      const tA = tracks[i];
      const bbA = trackBBoxes[i];
      for (let bj = bi + 1; bj < bucket.length; bj++) {
        const j = bucket[bj];
        const tB = tracks[j];
        if (tA.net === tB.net) continue;
        const pairKey = i < j ? `${i}:${j}` : `${j}:${i}`;
        if (checkedTrackPairs.has(pairKey)) continue;
        checkedTrackPairs.add(pairKey);
        const bbB = trackBBoxes[j];
        if (bbA.maxX < bbB.minX || bbB.maxX < bbA.minX || bbA.maxY < bbB.minY || bbB.maxY < bbA.minY) continue;
        let minClearance = Infinity;
        for (let sa = 1; sa < tA.points.length; sa++) {
          for (let sb = 1; sb < tB.points.length; sb++) {
            const centerDist = segmentToSegmentDist(
              tA.points[sa - 1],
              tA.points[sa],
              tB.points[sb - 1],
              tB.points[sb]
            );
            const edgeClearance = centerDist - (tA.widthMm + tB.widthMm) / 2;
            if (edgeClearance < minClearance) minClearance = edgeClearance;
          }
        }
        if (minClearance >= effectiveMinSpaceMm) continue;
        const [lo, hi] = [tA.net, tB.net].sort();
        const key = `${tA.layer}|${lo}|${hi}`;
        const prev = clearanceViolations.get(key);
        if (!prev) {
          clearanceViolations.set(key, {
            netA: lo,
            netB: hi,
            layer: tA.layer,
            minClearance,
            x: tA.points[0]?.x,
            y: tA.points[0]?.y,
          });
        } else if (minClearance < prev.minClearance) {
          prev.minClearance = minClearance;
          prev.x = tA.points[0]?.x;
          prev.y = tA.points[0]?.y;
        }
      }
    }
  }
  for (const v of clearanceViolations.values()) {
    findings.push({
      id: `drc-clr-${v.layer}-${v.netA}-${v.netB}`,
      code: 'DRC-CLR-01',
      domain: 'DFM',
      severity: 'error',
      title: `走线安全间距违例: ${v.netA} 与 ${v.netB} 净间距 ${Math.max(0, v.minClearance).toFixed(3)}mm < ${effectiveMinSpaceMm}mm`,
      description: `${v.layer} 层上的 ${v.netA} 与 ${v.netB} 走线边缘间距低于板厂最小线距 ${effectiveMinSpaceMm}mm，存在短路或蚀刻桥连风险。`,
      affectedDesignators: [],
      affectedNets: [v.netA, v.netB],
      location: { view: 'pcb', x: v.x, y: v.y },
      fixSuggestion: `拉大 ${v.netA} 与 ${v.netB} 间距至 >= ${effectiveMinSpaceMm}mm，或将其中一条移至底层走线。`,
      cliPatchScript: formatInvokeCommand(LcedaScripts.runDrcErc()),
    });
  }

  // 11. JLCPCB DFM Trace Width & Via Drill Checks
  for (const trk of project.pcb.tracks) {
    if (trk.widthMm < effectiveMinTraceMm) {
      findings.push({
        id: `dfm-trk-${trk.id}`,
        code: 'DFM-TRK-01',
        domain: 'DFM',
        severity: 'error',
        title: `走线 ${trk.net} 线宽 ${trk.widthMm}mm 低于工艺下限 (${effectiveMinTraceMm}mm)`,
        description: `网络 ${trk.net} 的走线宽度仅 ${trk.widthMm}mm，在标准板厂制程中良率下降且可能导致过流发热。`,
        affectedDesignators: [],
        affectedNets: [trk.net],
        location: { view: 'pcb', x: trk.points[0]?.x, y: trk.points[0]?.y },
        fixSuggestion: `将 ${trk.net} 走线线宽提升至 >= ${Math.max(0.15, effectiveMinTraceMm)}mm。`,
        patchAction: {
          id: `patch-widen-${trk.id}`,
          label: `加宽 ${trk.net} 走线至 ${Math.max(0.15, effectiveMinTraceMm)}mm`,
          target: 'pcb',
          description: `更新 ${trk.id} 线宽为 ${Math.max(0.15, effectiveMinTraceMm)}mm 满足 DFM`,
          changes: {
            updateTrackWidth: { trackId: trk.id, net: trk.net, newWidthMm: Math.max(0.15, effectiveMinTraceMm) },
          },
          cliScript: formatInvokeCommand(LcedaScripts.widenNetTracks(trk.net, Math.max(0.15, effectiveMinTraceMm))),
        },
      });
    }
  }

  for (const via of project.pcb.vias) {
    // Allow 0.002 mm (2 µm < 0.1 mil) tolerance for EasyEDA Pro's internal mil quantization
    // (e.g., 0.30 mm nominal drill stored as 11.80 mil = 0.29972 mm).
    const QUANT_TOL = 0.002;
    if (via.drillMm + QUANT_TOL < effectiveMinDrillMm || via.outerMm - via.drillMm + QUANT_TOL < 0.2) {
      const targetDrill = Math.max(0.3, effectiveMinDrillMm);
      const targetOuter = Number((targetDrill + 0.3).toFixed(2));
      findings.push({
        id: `dfm-via-${via.id}`,
        code: 'DFM-VIA-02',
        domain: 'DFM',
        severity: 'warning',
        title: `过孔 ${via.id} (${via.net}) 孔径 ${via.drillMm}mm / 外径 ${via.outerMm}mm 低于工艺标准`,
        description: `标准免费打样推荐过孔内径 >= ${effectiveMinDrillMm}mm、焊环 >= 0.1mm。当前过孔 (${via.x}mm, ${via.y}mm) 可能触发额外加价或破孔。`,
        affectedDesignators: [],
        affectedNets: [via.net],
        location: { view: 'pcb', x: via.x, y: via.y },
        fixSuggestion: `将过孔修改为内径 ${targetDrill}mm / 外径 ${targetOuter}mm。`,
        patchAction: {
          id: `patch-via-${via.id}`,
          label: `修正 ${via.net} 过孔至 ${targetDrill}/${targetOuter}mm`,
          target: 'pcb',
          description: `调整过孔 ${via.id} 内径为 ${targetDrill}mm、外径为 ${targetOuter}mm`,
          changes: {
            updateViaSize: { viaId: via.id, net: via.net, drillMm: targetDrill, outerMm: targetOuter },
          },
          cliScript: formatInvokeCommand(LcedaScripts.updateViasByNet(via.net, targetDrill, targetOuter)),
        },
      });
    }
  }

  // 12. Self-Drawn Board Schematic Usability Checks (Power Source, Decoupling, Crystal Load Caps)
  for (const [net, pins] of netPins.entries()) {
    if (!isPowerRailName(net)) continue;
    const hasPowerIn = pins.some((p) => p.pinType === 'POWER_IN');
    const hasSupply = pins.some(
      (p) => p.pinType === 'POWER_OUT' || p.comp.category === 'CONNECTOR' || p.comp.category === 'POWER'
    ) || pins.some(({comp}) => {
      // Trace one series ferrite. Never count the bead itself as a source.
      if (comp.pins.length !== 2 || !/^FB\d+$/i.test(comp.designator) ||
          !/BLM\d|ferrite|磁珠/i.test(comp.name + ' ' + comp.value + ' ' + comp.footprint)) return false;
      const upstream = comp.pins.find(p => p.net && p.net !== net)?.net;
      if (!upstream || !isPowerRailName(upstream)) return false;
      return netPins.get(upstream)?.some(p => p.pinType === 'POWER_OUT' ||
        (p.comp.category === 'POWER' && /^(VOUT|OUT)\d*$/i.test(p.pinName)));
    });
    if (hasPowerIn && !hasSupply) {
      findings.push({
        id: `sch-pwr-src-${net}`,
        code: 'SCH-PWR-SRC',
        domain: 'ERC',
        severity: 'error',
        title: `电源轨 ${net} 缺少供电输出源 (无 POWER_OUT / 电源芯片 / 供电接口)`,
        description: `网络 ${net} 连接了用电芯片 (${pins.map((p) => p.comp.designator).join(', ')})，但原理图中未找到该电源轨的稳压输出或供电连接器，板子实际无法上电。`,
        affectedDesignators: Array.from(new Set(pins.map((p) => p.comp.designator))),
        affectedNets: [net],
        location: { view: 'schematic', x: pins[0].comp.x, y: pins[0].comp.y },
        fixSuggestion: `确认 ${net} 是否由 LDO/Buck 或外部排针/Type-C 提供，并将供电引脚标为 POWER_OUT 或检查网络标号拼写。`,
      });
    }

    const hasBypassCap = pins.some(
      (p) =>
        p.comp.category === 'PASSIVE' &&
        p.comp.designator.toUpperCase().startsWith('C') &&
        p.comp.pins.some((cp) => {
          const cn = cp.net?.toUpperCase() ?? '';
          return cn === 'GND' || cn === 'PGND' || cn === 'AGND';
        })
    );
    if (hasPowerIn && !hasBypassCap) {
      const targetComp = pins.find((p) => p.pinType === 'POWER_IN')?.comp ?? pins[0].comp;
      const targetFp = footprints.find((f) => f.designator === targetComp.designator);
      const capDes = `C_DEC_${targetComp.designator.replace(/[^A-Za-z0-9]/g, '')}`;
      const capX = targetFp ? Number(Math.max(3, targetFp.x - targetFp.width / 2 - 2.2).toFixed(1)) : 12;
      const capY = targetFp ? Number(targetFp.y.toFixed(1)) : 12;
      findings.push({
        id: `sch-cap-${net}`,
        code: 'SCH-CAP-01',
        domain: 'ERC',
        severity: 'warning',
        title: `电源轨 ${net} 缺少去耦/储能电容`,
        description: `电源网络 ${net} 上未检出任何对地旁路电容 (C*)，上电瞬间及数字电路开关切换时可能引起电压跌落、MCU 复位或严重纹波。`,
        affectedDesignators: Array.from(new Set(pins.map((p) => p.comp.designator))),
        affectedNets: [net],
        location: { view: 'schematic', x: targetComp.x, y: targetComp.y },
        fixSuggestion: `在 ${net} 与 GND 之间至少就近放置 100nF (0402/0603) 高频去耦电容，并配合 4.7uF~10uF 储能电容。`,
        patchAction: {
          id: `patch-decouple-${net}-${targetComp.designator}`,
          label: `为 ${targetComp.designator} (${net}) 添加 100nF 去耦电容`,
          target: 'both',
          description: `在原理图和 PCB ${targetComp.designator} 旁添加 100nF (C14663) 对地退耦电容`,
          changes: {
            addDecouplingCap: {
              targetDesignator: targetComp.designator,
              rail: net,
              value: '100nF',
              designator: capDes,
              pcbX: capX,
              pcbY: capY,
            },
          },
          cliScript: formatInvokeCommand(
            LcedaScripts.createComponentsBatch([
              { designator: capDes, value: '100nF', lcscPart: 'C14663', x: targetComp.x + 110, y: targetComp.y + 30 },
            ])
          ),
        },
      });
    }
  }

  for (const xtal of components.filter((c) => c.category === 'CRYSTAL')) {
    const sigNets = xtal.pins
      .map((p) => p.net)
      .filter((n): n is string => Boolean(n && !['GND', 'PGND', 'AGND'].includes(n.toUpperCase())));
    const hasLoadCap = sigNets.some((net) =>
      (netPins.get(net) ?? []).some(
        (p) =>
          p.comp.category === 'PASSIVE' &&
          p.comp.designator.toUpperCase().startsWith('C') &&
          p.comp.pins.some((cp) => cp.net?.toUpperCase() === 'GND')
      )
    );
    if (sigNets.length > 0 && !hasLoadCap) {
      findings.push({
        id: `sch-xtal-${xtal.designator}`,
        code: 'SCH-XTAL-01',
        domain: 'ERC',
        severity: 'warning',
        title: `无源晶振 ${xtal.designator} 缺少负载起振电容`,
        description: `晶振 ${xtal.designator} (${xtal.value}) 网络 (${sigNets.join(', ')}) 未检测到对地匹配电容，可能导致不起振或频偏过大。`,
        affectedDesignators: [xtal.designator],
        affectedNets: sigNets,
        location: { view: 'schematic', x: xtal.x, y: xtal.y },
        fixSuggestion: `依据晶振手册 CL 参数在两端对 GND 各加 12pF~22pF 负载电容（若为有源晶振可忽略）。`,
      });
    }
  }

  // 12b. Deterministic Schematic Visual & Geometric Quality Audit (catches messy AI schematics even when ERC = 0!)
  // 12b.1 SCH-LAYOUT-OVERFLOW-01: Symbol overflows Bento-Grid module frame or overlaps another symbol's real pinBounds
  const schBoxes = project.schematic.boxes ?? [];
  const moduleBoxes = schBoxes.filter((b) => !(b.width >= 1200 && b.height >= 800));
  const compsWithBounds = components.filter((c) => Boolean(c.pinBounds));
  if (moduleBoxes.length >= 2 && compsWithBounds.length >= 4) {
    const overflowComps: string[] = [];
    for (const c of compsWithBounds) {
      const pb = c.pinBounds!;
      const cx = (pb.minX + pb.maxX) / 2;
      const cy = (pb.minY + pb.maxY) / 2;
      const host = moduleBoxes.find(
        (b) => cx >= b.x - 10 && cx <= b.x + b.width + 10 && cy <= b.yTop + 10 && cy >= b.yTop - b.height - 10
      );
      if (!host) continue;
      const boxBot = host.yTop - host.height;
      const outLeft = pb.minX < host.x - 6;
      const outRight = pb.maxX > host.x + host.width + 6;
      const outTop = pb.maxY > host.yTop + 6;
      const outBot = pb.minY < boxBot + 10;
      if (outLeft || outRight || outTop || outBot) {
        overflowComps.push(c.designator);
      }
    }
    if (overflowComps.length > 0) {
      findings.push({
        id: 'sch-layout-overflow',
        code: 'SCH-LAYOUT-OVERFLOW-01',
        domain: 'ERC',
        severity: 'warning',
        title: `原理图 ${overflowComps.length} 个器件越出模块蓝框或侵入标题区 (${overflowComps.slice(0, 6).join(', ')})`,
        description: `实测符号引脚包围盒超出所属 Bento-Grid 分区边框或压到底部标题行（常见于 41 脚 MCU / 卡槽被塞入固定小格）。`,
        affectedDesignators: overflowComps,
        affectedNets: [],
        location: { view: 'schematic' },
        fixSuggestion: '先读取 getAllPinsByPrimitiveId 实测符号真实宽高，动态撑开模块边框高度并在底部预留 >=35 单位标题留白，或调用最新版 drawSchematicComplete 重绘。',
      });
    }
  }
  if (compsWithBounds.length >= 2) {
    const collidingPairs: string[] = [];
    const collidingRefs = new Set<string>();
    for (let i = 0; i < compsWithBounds.length; i++) {
      const a = compsWithBounds[i];
      const pa = a.pinBounds!;
      if (pa.maxX - pa.minX < 10 || pa.maxY - pa.minY < 10) continue;
      for (let j = i + 1; j < compsWithBounds.length; j++) {
        const b = compsWithBounds[j];
        const pb = b.pinBounds!;
        if (pb.maxX - pb.minX < 10 || pb.maxY - pb.minY < 10) continue;
        const ox = Math.min(pa.maxX, pb.maxX) - Math.max(pa.minX, pb.minX);
        const oy = Math.min(pa.maxY, pb.maxY) - Math.max(pa.minY, pb.minY);
        if (ox >= 8 && oy >= 8) {
          collidingPairs.push(`${a.designator}↔${b.designator}`);
          collidingRefs.add(a.designator);
          collidingRefs.add(b.designator);
        }
      }
    }
    if (collidingPairs.length > 0) {
      findings.push({
        id: 'sch-symbol-overlap',
        code: 'SCH-LAYOUT-OVERFLOW-01',
        domain: 'ERC',
        severity: 'warning',
        title: `原理图存在 ${collidingPairs.length} 组器件符号重叠 (${collidingPairs.slice(0, 5).join(', ')})`,
        description: `多个原理图符号的实测引脚包围盒互相侵入 >=8 单位，导致图纸混乱与连线短路风险。`,
        affectedDesignators: Array.from(collidingRefs),
        affectedNets: [],
        location: { view: 'schematic' },
        fixSuggestion: '按真实符号包围盒重新拉大行列间距，避免将多脚 IC/接插件与阻容叠放在同一坐标区。',
      });
    }
  }

  // 12b.2 SCH-MPN-CLUTTER-01: Raw >=12-char MPN strings visible on passives/connectors
  const MPN_CLUTTER_RE = /^(?:0402|0603|0805|1206|CC0|CL\d{2}|GRM\d|RC0|WR0|CR0|RT0|ERJ|VJ0|KF2EDG|KH-TYPE|C\d{5,}|[A-Z0-9_-]{14,})/i;
  const clutteredRefs: string[] = [];
  for (const c of components) {
    const isPassiveOrConn = /^(R|C|L|D|LED|J|SW)\d/i.test(c.designator);
    if (!isPassiveOrConn) continue;
    const labels = c.visibleLabels && c.visibleLabels.length ? c.visibleLabels : [];
    const hasClutter = labels.some((lbl) => lbl.length >= 12 && MPN_CLUTTER_RE.test(lbl));
    if (hasClutter) clutteredRefs.push(c.designator);
  }
  if (clutteredRefs.length >= 3) {
    findings.push({
      id: 'sch-mpn-clutter',
      code: 'SCH-MPN-CLUTTER-01',
      domain: 'ERC',
      severity: 'warning',
      title: `原理图 ${clutteredRefs.length} 颗阻容/接插件暴露冗长厂家料号 (${clutteredRefs.slice(0, 6).join(', ')})`,
      description: '原理图直接显示 12+ 位原始 MPN（如 0402WGF1002TCE / CC0805KRX7R9BB104），会导致严重叠字且难以读出阻容工程值。',
      affectedDesignators: clutteredRefs,
      affectedNets: [],
      location: { view: 'schematic' },
      fixSuggestion: '隐藏 Manufacturer Part / 冗长 Value 属性，仅保留简洁工程值（如 10k / 100nF / 5.1k / TYPE-C）。',
    });
  }

  // 12b.3 SCH-GND-ORIENT-01: Sideways/upside-down GND flags or colliding GND flags
  const schFlags = project.schematic.netFlags ?? [];
  const gndFlags = schFlags.filter((f) => f.kind === 'Ground');
  if (gndFlags.length > 0) {
    const badRotGnd = gndFlags.filter((f) => ((Math.round(f.rotation) % 360) + 360) % 360 !== 0);
    let stackedGndPairs = 0;
    for (let i = 0; i < gndFlags.length; i++) {
      for (let j = i + 1; j < gndFlags.length; j++) {
        if (Math.hypot(gndFlags[i].x - gndFlags[j].x, gndFlags[i].y - gndFlags[j].y) < 14) {
          stackedGndPairs += 1;
        }
      }
    }
    if (badRotGnd.length > 0 || stackedGndPairs > 0) {
      const evidence=traceSchematic(project.schematic.wires??[],components);
      const consistent=stackedGndPairs===0 && project.capture?.schematicCheck?.errors===0 &&
        badRotGnd.every(f=>evidence.groundConfirmed(f));
      findings.push({
        id: 'sch-gnd-orient',
        code: 'SCH-GND-ORIENT-01',
        domain: 'ERC',
        severity: consistent?'info':'warning',
        title: consistent?`GND 符号方向提示（${badRotGnd.length} 处均已追溯至 GND 引脚）`:`GND 符号待复核（${badRotGnd.length} 个非零旋转，${stackedGndPairs} 组间距不足）`,
        description: `按旋转角及间距小于 14 个图页单位筛查，未判定文字碰撞。非零旋转位置（图页坐标）${badRotGnd.map(f=>`(${f.x}, ${f.y}) ${f.rotation}°`).join('、') || '无'}。`,
        affectedDesignators: [],
        affectedNets: ['GND'],
        location: { view: 'schematic' },
        fixSuggestion: '逐处检查地符号和引脚文字。若确有遮挡，保留原网络连接并调整引线与符号朝向。',
      });
    }
  }

  // 12b.4 SCH-PIN-WIRE-SHORT-01: Wire passing directly across an unrelated pin coordinate
  const realPinsFlat: Array<{ des: string; num: string; net: string; x: number; y: number }> = [];
  for (const c of components) {
    for (const p of c.pins) {
      if (Number.isFinite(p.x as number) && Number.isFinite(p.y as number) && p.net) {
        realPinsFlat.push({ des: c.designator, num: p.number, net: p.net, x: p.x!, y: p.y! });
      }
    }
  }
  const schWiresList = project.schematic.wires ?? [];
  if (realPinsFlat.length >= 4 && schWiresList.length >= 4) {
    const shortHits: Array<{ pin: string; pinNet: string; wireNet: string }> = [];
    const seenHit = new Set<string>();
    for (const w of schWiresList) {
      const pts = w.points;
      if (!pts || pts.length < 2) continue;
      // Determine wire net from explicit label or from pins sitting on its endpoints
      let wNet = w.net && !/^NET_W\d+$/.test(w.net) ? w.net : '';
      if (!wNet) {
        const endA = pts[0];
        const endB = pts[pts.length - 1];
        const epPin = realPinsFlat.find(
          (p) => Math.hypot(p.x - endA.x, p.y - endA.y) <= 1.5 || Math.hypot(p.x - endB.x, p.y - endB.y) <= 1.5
        );
        if (epPin) wNet = epPin.net;
      }
      if (!wNet) continue;
      for (let s = 0; s + 1 < pts.length; s++) {
        const a = pts[s], b = pts[s + 1];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        if (segLen < 8) continue;
        const isHoriz = Math.abs(b.y - a.y) < 0.5;
        const isVert = Math.abs(b.x - a.x) < 0.5;
        if (!isHoriz && !isVert) continue;
        for (const pin of realPinsFlat) {
          if (pin.net === wNet) continue;
          const hit = isVert
            ? Math.abs(pin.x - a.x) < 1.5 && pin.y > Math.min(a.y, b.y) + 2 && pin.y < Math.max(a.y, b.y) - 2
            : Math.abs(pin.y - a.y) < 1.5 && pin.x > Math.min(a.x, b.x) + 2 && pin.x < Math.max(a.x, b.x) - 2;
          if (hit) {
            const hk = `${pin.des}.${pin.num}:${wNet}`;
            if (!seenHit.has(hk)) {
              seenHit.add(hk);
              shortHits.push({ pin: `${pin.des}.${pin.num}`, pinNet: pin.net, wireNet: wNet });
            }
          }
        }
      }
    }
    if (shortHits.length > 0) {
      findings.push({
        id: 'sch-pin-wire-short',
        code: 'SCH-PIN-WIRE-SHORT-01',
        domain: 'ERC',
        severity: 'error',
        title: `原理图导线直穿异网引脚端点 (${shortHits.slice(0, 4).map((h) => `${h.pin}[${h.pinNet}]×${h.wireNet}`).join(', ')})`,
        description: `共检测到 ${shortHits.length} 处正交导线直接穿过其他网络引脚坐标，极易在原理图中形成隐性短接节点（典型于多脚 IC 管脚列垂直拉线）。`,
        affectedDesignators: Array.from(new Set(shortHits.map((h) => h.pin.split('.')[0]))),
        affectedNets: Array.from(new Set(shortHits.flatMap((h) => [h.pinNet, h.wireNet]))),
        location: { view: 'schematic' },
        fixSuggestion: '所有引脚必须先水平引出安全距离再做垂直拐弯；被信号引脚夹在中间的电源/地脚应使用水平网络标签或向外绕行后再汇入总线。',
      });
    }
  }

  // 12b.5 SCH-TOPOLOGY-STUB-01: Drafting style check (NOT an electrical ERC error).
  // B02: Never fire when schematic capture is partial or module boxes were not readable.
  const schCov = project.schematic.captureCoverage;
  const boxesMissing = Boolean(schCov?.partialCapture || schCov?.missingCategories?.some((m) => m.category === 'boxes'));
  if (project.sourceFormat === 'epro' && components.length >= 12 && schWiresList.length > 0 && !boxesMissing) {
    const twoPinPassives = components.filter(
      (c) => /^(R|C)\d/i.test(c.designator) && c.pins.length === 2 && Number.isFinite(c.rotation as number)
    );
    const flatHorizCount = twoPinPassives.filter((c) => (((Math.round(c.rotation!) % 180) + 180) % 180) === 0).length;
    if (twoPinPassives.length >= 8 && flatHorizCount / twoPinPassives.length >= 0.85 && moduleBoxes.length < 2) {
      findings.push({
        id: 'sch-topology-stub-soup',
        code: 'SCH-TOPOLOGY-STUB-01',
        domain: 'ERC',
        severity: 'info',
        title: `绘图规范提示：原理图缺少模块分区框与竖直阻容排布 (${flatHorizCount}/${twoPinPassives.length} 颗阻容水平排布，模块框 ${moduleBoxes.length} 个)`,
        description: '此项为原理图可读性与绘图风格提示（非电气连接错误）。大于 12 颗器件的原理图建议按功能模块加框并采用竖直阻容拓扑。',
        affectedDesignators: twoPinPassives.slice(0, 8).map((c) => c.designator),
        affectedNets: [],
        location: { view: 'schematic' },
        fixSuggestion: '按功能模块添加分区框，并将去耦电容与上下拉电阻竖直摆放以提升可读性。',
      });
    }
  }

  // 13. Self-Drawn PCB Layout: Unrouted Nets, Power Trace Ampacity, Footprint Collisions, Edge Clearances, Copper Pour Rationality
  const pcbDesSet = new Set(footprints.map((f) => f.designator));
  const routedNetSet = new Set(tracks.map((t) => t.net));
  const hasGndPour = project.pcb.zones.some((z) => ['GND', 'PGND', 'AGND'].includes(z.net.toUpperCase()));
  const copperGaps = project.sourceFormat === 'ai-generated' && tracks.length
    ? new Map(checkPcbConnectivity(project.pcb).gaps.map(gap => [gap.net, gap.islands.length - 1]))
    : new Map<string, number>();

  if (footprints.length >= 2) {
    // Auto-generated net names carry a per-document counter ($1N51 in the PCB
    // vs $2N51 in the schematic), so a name match across the two documents is
    // meaningless and used to report every auto net as "unrouted".
    const isAutoNet = (n: string) => /^\$\d*N\d+$/i.test(n.trim());
    const sharedNetsOnly = tracks.some((t) => !isAutoNet(t.net));
    for (const [net, pins] of netPins.entries()) {
      if (!sharedNetsOnly || isAutoNet(net)) continue;
      const uniquePcbComps = new Set(pins.map((p) => p.comp.designator).filter((d) => pcbDesSet.has(d)));
      if (uniquePcbComps.size < 2) continue;
      const isGnd = ['GND', 'PGND', 'AGND'].includes(net.toUpperCase());
      if (isGnd && hasGndPour) continue;
      if (!routedNetSet.has(net) || copperGaps.has(net)) {
        findings.push({
          id: `pcb-unrouted-${net}`,
          code: 'PCB-UNROUTED-01',
          domain: 'CO_DESIGN',
          severity: 'error',
          title: `PCB 未布线飞线网络: ${net} (连接 ${uniquePcbComps.size} 个器件)`,
          description: `原理图网络 ${net} 连接了 ${Array.from(uniquePcbComps).join(', ')}，PCB 铜线和过孔尚未接通所有端点。`,
          affectedDesignators: Array.from(uniquePcbComps),
          affectedNets: [net],
          location: { view: 'pcb' },
          fixSuggestion: isGnd
            ? `为底层/顶层添加完整 GND 铺铜并通过过孔就近连接所有地焊盘。`
            : `在 PCB 编辑器中完成网络 ${net} 的全部走线并消除飞线。`,
        });
      }
    }
  }

  // Aggregate per net: a routed rail is split into dozens of short segments, so
  // a per-segment push buries every other rule under hundreds of duplicates.
  // The threshold is the editor's own default track width (JLCPCB 2-layer:
  // 0.254 mm). A board routed at exactly the default is compliant, so flagging
  // it was pure noise.
  const powerWidthFloor = defaultTrackWidthOf(project);
  const thinPowerNets = new Map<string, { net: string; minWidth: number; segments: number; trackId: string; x?: number; y?: number }>();
  for (const trk of tracks) {
    const isPowerOrSw = isElectricalPowerRail(trk.net, netPins, project.pcb.zones) || /(^|[_/.-])(SW|LX)\d*$/i.test(trk.net) || /^(GND|PGND|AGND)$/i.test(trk.net);
    if (!isPowerOrSw || trk.widthMm < project.board.minTraceMm || trk.widthMm >= powerWidthFloor - 0.002) continue;
    const cur = thinPowerNets.get(trk.net);
    if (!cur) {
      thinPowerNets.set(trk.net, {
        net: trk.net,
        minWidth: trk.widthMm,
        segments: 1,
        trackId: trk.id,
        x: trk.points[0]?.x,
        y: trk.points[0]?.y,
      });
    } else {
      cur.segments += 1;
      if (trk.widthMm < cur.minWidth) {
        cur.minWidth = trk.widthMm;
        cur.trackId = trk.id;
        cur.x = trk.points[0]?.x;
        cur.y = trk.points[0]?.y;
      }
    }
  }
  for (const agg of thinPowerNets.values()) {
    findings.push({
      id: `pcb-pwr-width-${agg.net}`,
      code: 'PCB-PWR-WIDTH',
      domain: 'PCB_SI',
      severity: 'warning',
      title: `电源/大电流走线 ${agg.net} 偏细 (最窄 ${agg.minWidth}mm < 0.35mm，共 ${agg.segments} 段)`,
      description: `电源或开关节点网络 ${agg.net} 最窄线宽 ${agg.minWidth}mm（共 ${agg.segments} 段低于 0.35mm），压降与温升风险偏高，建议主干 >= 0.4mm~0.8mm。`,
      affectedDesignators: [],
      affectedNets: [agg.net],
      location: { view: 'pcb', x: agg.x, y: agg.y },
      fixSuggestion: `将 ${agg.net} 主干走线加宽至 >= 0.5mm (约 20mil)，大电流路径优先铺铜连接。`,
      patchAction: {
        id: `patch-pwr-width-${agg.net}`,
        label: `加宽电源线 ${agg.net} 至 0.5mm`,
        target: 'pcb',
        description: `将 ${agg.net} 走线线宽提升至 0.5mm 降低压降与温升`,
        changes: {
          updateTrackWidth: { trackId: agg.trackId, net: agg.net, newWidthMm: 0.5 },
        },
        cliScript: formatInvokeCommand(LcedaScripts.widenNetTracks(agg.net, 0.5)),
      },
    });
  }

  // Power Net Track Width Consistency Check (PWR-TRK-CONSIST-01)
  // Excludes <1.0mm short fanout/test stubs and cross-layer transitions; flags significant bottlenecks (k = 0.5).
  const pwrWidthByLayerNet = new Map<
    string,
    { net: string; layer: string; minWidth: number; maxWidth: number; count: number; minPt?: { x: number; y: number } }
  >();
  for (const trk of tracks) {
    if (!isHighCurrentNet(trk.net) || trk.widthMm <= 0) continue;
    if (computeTrackLengthMm(trk) < 1.0) continue;
    const key = `${trk.layer}::${trk.net}`;
    const entry = pwrWidthByLayerNet.get(key);
    if (!entry) {
      pwrWidthByLayerNet.set(key, {
        net: trk.net,
        layer: trk.layer,
        minWidth: trk.widthMm,
        maxWidth: trk.widthMm,
        count: 1,
        minPt: trk.points[0],
      });
    } else {
      entry.count += 1;
      if (trk.widthMm < entry.minWidth) {
        entry.minWidth = trk.widthMm;
        entry.minPt = trk.points[0];
      }
      if (trk.widthMm > entry.maxWidth) entry.maxWidth = trk.widthMm;
    }
  }
  for (const g of pwrWidthByLayerNet.values()) {
    if (g.count >= 2 && g.maxWidth >= 0.4 && g.minWidth < g.maxWidth * 0.5) {
      findings.push({
        id: `pwr-trk-consist-${g.layer}-${g.net}`,
        code: 'PWR-TRK-CONSIST-01',
        domain: 'DFM',
        severity: 'warning',
        title: `电源网络 ${g.net} (${g.layer}) 走线存在显著细颈 (${g.minWidth.toFixed(2)}mm vs 主干 ${g.maxWidth.toFixed(2)}mm)`,
        description: `同层电源/大电流网络 ${g.net} 最窄走线段仅 ${g.minWidth.toFixed(2)}mm，低于同层主干线宽 ${g.maxWidth.toFixed(2)}mm 的 50% (k=0.5)，易在细颈处产生局部压降与温升热点（已排除 <1.0mm 短扇出桩与跨层段）。`,
        affectedDesignators: [],
        affectedNets: [g.net],
        location: g.minPt ? { view: 'pcb', x: g.minPt.x, y: g.minPt.y } : undefined,
        fixSuggestion: `核查 ${g.net} (${g.layer}) 细颈段并按主干载流要求统一加宽。`,
      });
    }
  }

  // Footprint Courtyard Collisions (same layer AABB overlap)
  for (let i = 0; i < footprints.length; i++) {
    for (let j = i + 1; j < footprints.length; j++) {
      const a = footprints[i];
      const b = footprints[j];
      if (a.layer !== b.layer) continue;
      const overlapX = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
      const overlapY = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
      if (overlapX > 0.05 && overlapY > 0.05) {
        findings.push({
          id: `pcb-collide-${a.designator}-${b.designator}`,
          code: 'PCB-COLLIDE-01',
          domain: 'DFM',
          severity: 'error',
          title: `器件封装干涉碰撞: ${a.designator} 与 ${b.designator} (${a.layer} 面)`,
          description: `${a.designator} (${a.width}×${a.height}mm) 与 ${b.designator} (${b.width}×${b.height}mm) 封装占位数重合约 ${overlapX.toFixed(2)}×${overlapY.toFixed(2)}mm，贴片将物理打架无法焊接。`,
          affectedDesignators: [a.designator, b.designator],
          affectedNets: [],
          location: { view: 'pcb', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
          fixSuggestion: `移动 ${b.designator} 与 ${a.designator} 保持 >= 0.4mm 的装配安全间距。`,
        });
      }
    }
  }

  // Board Outline Edge Clearances
  const bw = project.board.widthMm;
  const bh = project.board.heightMm;
  for (const fp of footprints) {
    const left = fp.x - fp.width / 2;
    const right = bw - (fp.x + fp.width / 2);
    const top = fp.y - fp.height / 2;
    const bottom = bh - (fp.y + fp.height / 2);
    const minEdge = Math.min(left, right, top, bottom);
    const isEdgeConnector =
      fp.package.toUpperCase().includes('USB') ||
      fp.package.toUpperCase().includes('TYPE-C') ||
      fp.designator.toUpperCase().startsWith('J');
    if (minEdge < 0 && !isEdgeConnector) {
      findings.push({
        id: `pcb-edge-out-${fp.designator}`,
        code: 'PCB-EDGE-01',
        domain: 'DFM',
        severity: 'error',
        title: `器件 ${fp.designator} 超出板框边界 (${minEdge.toFixed(2)}mm)`,
        description: `${fp.designator} 封装占位超出板框轮廓 (${bw}×${bh}mm)，铣槽加工时将被切损。`,
        affectedDesignators: [fp.designator],
        affectedNets: [],
        location: { view: 'pcb', x: fp.x, y: fp.y },
        fixSuggestion: `将 ${fp.designator} 向板内回缩，确保距板边至少 0.5mm（V-Cut 拼板需 >= 1mm）。`,
      });
    } else if (minEdge >= 0 && minEdge < 0.3 && !isEdgeConnector) {
      findings.push({
        id: `pcb-edge-near-${fp.designator}`,
        code: 'PCB-EDGE-01',
        domain: 'DFM',
        severity: 'warning',
        title: `器件 ${fp.designator} 距离板边过近 (${minEdge.toFixed(2)}mm < 0.3mm)`,
        description: `${fp.designator} 距离板框边缘仅 ${minEdge.toFixed(2)}mm，V-Cut 分板或机械应力可能导致元件开裂或掉焊盘。`,
        affectedDesignators: [fp.designator],
        affectedNets: [],
        location: { view: 'pcb', x: fp.x, y: fp.y },
        fixSuggestion: `将 ${fp.designator} 移至距板边 >= 0.5mm 处。`,
      });
    }
  }

  // Copper Pour Rationality Checks
  if (footprints.length >= 2 && !hasGndPour) {
    findings.push({
      id: `pcb-pour-none`,
      code: 'PCB-POUR-NONE',
      domain: 'PCB_SI',
      severity: 'warning',
      title: `PCB 未设置 GND 参考地铺铜区`,
      description: `当前板卡未检测到任何 GND 铺铜区域，高速信号与电源回流阻抗高、EMI 抗扰度差且不利于芯片散热。`,
      affectedDesignators: [],
      affectedNets: ['GND'],
      location: { view: 'pcb' },
      fixSuggestion: `建议在底层 (BOTTOM) 整板铺设 GND 铜皮并内缩板边 0.4mm，配合多个接地过孔缝合。`,
      patchAction: {
        id: 'patch-add-gnd-pour',
        label: '一键添加底层 GND 整板铺铜 (内缩 0.4mm)',
        target: 'pcb',
        description: '在 PCB BOTTOM 层添加完整 GND 参考地平面并自动避让板边',
        changes: {
          addGndCopperPour: { layer: 'BOTTOM', marginMm: 0.4 },
        },
        cliScript: formatInvokeCommand(LcedaScripts.runDrcErc()),
      },
    });
  }

  const zones = project.pcb.zones;
  for (let i = 0; i < zones.length; i++) {
    const za = zones[i];
    // Never run geometric edge/overlap maths on estimated full-board placeholder boxes (A03)
    if (za.geometryEstimated) continue;
    const zEdge = za.polygon && za.polygon.length >= 3
      ? Math.min(...za.polygon.map((pt) => Math.min(pt.x, pt.y, bw - pt.x, bh - pt.y)))
      : Math.min(za.x, za.y, bw - (za.x + za.width), bh - (za.y + za.height));
    if (zEdge < 0.25) {
      findings.push({
        id: `pcb-pour-edge-${za.id}`,
        code: 'PCB-POUR-EDGE',
        domain: 'DFM',
        severity: 'warning',
        title: `铺铜 ${za.net} (${za.layer}) 距板边过近 (${zEdge.toFixed(2)}mm < 0.25mm)`,
        description: `${za.layer} 层 ${za.net} 铺铜边缘距板框仅 ${zEdge.toFixed(2)}mm，分板铣边易产生露铜毛刺或层间短路风险。`,
        affectedDesignators: [],
        affectedNets: [za.net],
        location: { view: 'pcb', x: za.x + za.width / 2, y: za.y + za.height / 2 },
        fixSuggestion: `在铺铜规则中设置铜皮距板框内缩 >= 0.3mm (建议 0.4mm)。`,
      });
    }

    for (let j = i + 1; j < zones.length; j++) {
      const zb = zones[j];
      if (zb.geometryEstimated) continue;
      if (za.layer !== zb.layer || za.net === zb.net) continue;
      // In EasyEDA Pro, nested pours on the same layer with explicit distinct priorities
      // (e.g., USB_REF GND priority 0..2 inside L3 3V3_D priority 3) are priority-carved
      // with automatic clearance by the pour engine, not a short circuit.
      if (
        typeof za.priority === 'number' &&
        typeof zb.priority === 'number' &&
        za.priority !== zb.priority
      ) {
        continue;
      }
      const ox = Math.min(za.x + za.width, zb.x + zb.width) - Math.max(za.x, zb.x);
      const oy = Math.min(za.y + za.height, zb.y + zb.height) - Math.max(za.y, zb.y);
      if (ox <= 0 || oy <= 0) continue;
      const realOverlap =
        za.polygon && zb.polygon && za.polygon.length >= 3 && zb.polygon.length >= 3
          ? polygonsOverlap(za.polygon, zb.polygon)
          : true;
      if (realOverlap) {
        findings.push({
          id: `pcb-pour-clash-${za.id}-${zb.id}`,
          code: 'PCB-POUR-CLASH',
          domain: 'DFM',
          severity: 'error',
          title: `同层异网络铺铜重叠冲突: ${za.net} 与 ${zb.net} (${za.layer})`,
          description: `${za.layer} 层上网络 ${za.net} 与 ${zb.net} 的铺铜多边形存在真实几何重叠，将引发直接短路或铺铜优先级错乱。`,
          affectedDesignators: [],
          affectedNets: [za.net, zb.net],
          location: { view: 'pcb', x: Math.max(za.x, zb.x), y: Math.max(za.y, zb.y) },
          fixSuggestion: `拆分同层不同网络铺铜边界并保持 >= 0.25mm 铜皮间距，或为嵌套铺铜设置明确优先级。`,
        });
      }
    }
  }

  // 14. USB Type-C CC1 / CC2 5.1k Pull-Down Check
  for (const conn of components.filter(
    (c) =>
      c.category === 'CONNECTOR' &&
      (c.name.toUpperCase().includes('TYPE-C') ||
        c.value.toUpperCase().includes('TYPE-C') ||
        c.footprint.toUpperCase().includes('TYPE-C') ||
        c.footprint.toUpperCase().includes('USB-C'))
  )) {
    const cc1Pin = conn.pins.find((p) => p.name.toUpperCase() === 'CC1');
    const cc2Pin = conn.pins.find((p) => p.name.toUpperCase() === 'CC2');
    if (cc1Pin && cc2Pin) {
      const hasCc1Rd =
        cc1Pin.net &&
        (netPins.get(cc1Pin.net) ?? []).some(
          (p) => p.comp.category === 'PASSIVE' && p.comp.pins.some((cp) => isGroundNet(cp.net))
        );
      const hasCc2Rd =
        cc2Pin.net &&
        (netPins.get(cc2Pin.net) ?? []).some(
          (p) => p.comp.category === 'PASSIVE' && p.comp.pins.some((cp) => isGroundNet(cp.net))
        );
      const ccShared = Boolean(
        cc1Pin.net &&
          cc2Pin.net &&
          cc1Pin.net.trim().toUpperCase() === cc2Pin.net.trim().toUpperCase()
      );
      if (!hasCc1Rd || !hasCc2Rd || ccShared) {
        const cc1Net = cc1Pin.net || 'USB_CC1';
        const cc2Net = cc2Pin.net || 'USB_CC2';
        findings.push({
          id: `erc-typec-cc-${conn.designator}`,
          code: 'ERC-TYPEC-01',
          domain: 'ERC',
          severity: 'error',
          title: ccShared
            ? `Type-C 接口 ${conn.designator} 的 CC1 与 CC2 短接共用电阻（违反 USB-C 规范）`
            : `Type-C 接口 ${conn.designator} 缺少 5.1kΩ CC 下拉电阻`,
          description: ccShared
            ? `${conn.designator} 的 CC1 与 CC2 被短接到同一网络 ${cc1Net} 共用下拉电阻，使用带 E-Marker 芯片的 C-to-C 线缆时将导致 VCONN 冲突并拒绝输出 5V 供电。`
            : `${conn.designator} 的 CC1/CC2 引脚未各自独立通过 5.1kΩ 电阻接地，插入 C-to-C PD 充电头或笔记本 Type-C 口时主机将拒绝输出 VBUS 5V 供电。`,
          affectedDesignators: [conn.designator],
          affectedNets: [cc1Net, cc2Net],
          location: { view: 'schematic', x: conn.x, y: conn.y },
          fixSuggestion: `在 ${cc1Net} 与 GND、${cc2Net} 与 GND 之间分别独立连接一颗 5.1kΩ (1%, C25905) 电阻。`,
          patchAction: {
            id: `patch-typec-cc-${conn.designator}`,
            label: `为 ${conn.designator} 补全双 5.1kΩ CC 下拉电阻`,
            target: 'both',
            description: `在原理图和 PCB 中添加 R_CC1 / R_CC2 (5.1kΩ, C25905) 对地电阻`,
            changes: {
              addTypecCcResistors: {
                connectorDesignator: conn.designator,
                cc1Net,
                cc2Net,
              },
            },
            cliScript: formatInvokeCommand(
              LcedaScripts.createComponentsBatch([
                { designator: `R_${conn.designator}_CC1`, value: '5.1k', lcscPart: 'C25905', x: conn.x + 125, y: conn.y - 20 },
                { designator: `R_${conn.designator}_CC2`, value: '5.1k', lcscPart: 'C25905', x: conn.x + 125, y: conn.y + 20 },
              ])
            ),
          },
        });
      }
    }
  }

  // 15. Cross-Voltage-Domain Signal Level Mismatch Check (e.g. 5V IC driving 3.3V/1.8V IC directly)
  const icSupplyVolts = new Map<string, { volts: number; rail: string }>();
  for (const c of components) {
    if (c.category === 'PASSIVE' || c.category === 'CRYSTAL') continue;
    const supplyVolts = c.pins
      .filter((p) => p.type === 'POWER_IN' && isPowerRailNet(p.net))
      .map((p) => ({ volts: inferRailNominalVolts(p.net), rail: p.net! }))
      .filter((x): x is { volts: number; rail: string } => x.volts !== null);
    if (supplyVolts.length > 0) {
      const maxSupply = supplyVolts.sort((a, b) => b.volts - a.volts)[0];
      icSupplyVolts.set(c.designator, maxSupply);
    }
  }
  for (const [net, peers] of netPins.entries()) {
    if (isPowerRailNet(net) || isGroundNet(net) || /USB_D|DP|DM|D\+|D-|CC1|CC2/i.test(net)) continue;
    const activeDomains = peers
      .map((p) => ({ des: p.comp.designator, sup: icSupplyVolts.get(p.comp.designator) }))
      .filter((x): x is { des: string; sup: { volts: number; rail: string } } => Boolean(x.sup));
    if (activeDomains.length < 2) continue;
    const maxDom = activeDomains.reduce((a, b) => (a.sup.volts >= b.sup.volts ? a : b));
    const minDom = activeDomains.reduce((a, b) => (a.sup.volts <= b.sup.volts ? a : b));
    if (maxDom.sup.volts - minDom.sup.volts >= 1.5) {
      findings.push({
        id: `erc-level-${net}`,
        code: 'ERC-LEVEL-01',
        domain: 'ERC',
        severity: 'warning',
        title: `跨电压域直连风险: 网络 ${net} (${maxDom.des}@${maxDom.sup.volts}V ↔ ${minDom.des}@${minDom.sup.volts}V)`,
        description: `信号网络 ${net} 直接连接了 ${maxDom.sup.volts}V 供电芯片 ${maxDom.des} 与 ${minDom.sup.volts}V 芯片 ${minDom.des}，可能触发 IO 钳位二极管倒灌或耐压击穿。`,
        affectedDesignators: [maxDom.des, minDom.des],
        affectedNets: [net],
        location: { view: 'schematic' },
        fixSuggestion: `核对 ${minDom.des} 手册 IO 耐压 (是否支持 5V Tolerant)，否则增加双向电平转换器 (如 TXS0102/BSS138) 或 1kΩ 限流隔离电阻。`,
      });
    }
  }

  // 16. Pin-by-Pin Datasheet Compliance & Critical Pin External Component Verification
  for (const ds of project.datasheets) {
    const matchedComps = components.filter(
      (c) =>
        c.datasheetId === ds.id ||
        c.name.toLowerCase().includes(ds.partNumber.toLowerCase().slice(0, 6)) ||
        c.value.toLowerCase().includes(ds.partNumber.toLowerCase().slice(0, 6))
    );
    for (const comp of matchedComps) {
      for (const rule of ds.pinRules.filter((r) => r.critical)) {
        const pin = comp.pins.find(
          (p) => p.number === rule.pinNumber || p.name.toUpperCase() === rule.pinName.toUpperCase()
        );
        if (!pin) continue;
        if (!pin.net || pin.net.toUpperCase().startsWith('NC')) {
          findings.push({
            id: `ds-pin-nc-${comp.designator}-${pin.number}`,
            code: 'DS-PIN-01',
            domain: 'DATASHEET',
            severity: 'error',
            title: `手册关键引脚未连接: ${comp.designator}.${pin.name} (${ds.partNumber})`,
            description: `器件手册标明引脚 ${rule.pinName} (Pin ${rule.pinNumber}) 为关键约束引脚：${rule.requirement}，但当前原理图中未连接有效网络。`,
            affectedDesignators: [comp.designator],
            affectedNets: [],
            location: { view: 'schematic', x: comp.x, y: comp.y },
            fixSuggestion: rule.requirement,
            evidenceRefs: [{ sourceType: 'datasheet', sourceId: ds.id, label: `${ds.partNumber} Pin ${rule.pinNumber} (${rule.pinName})` }],
          });
          continue;
        }
        const reqLower = rule.requirement.toLowerCase();
        const needsCap = /电容|cap|100nf|1uf|2\.2uf|退耦|去耦|旁路|bootstrap|自举/.test(reqLower);
        if (needsCap) {
          const peers = netPins.get(pin.net) ?? [];
          const hasCap = peers.some(
            (p) => p.comp.category === 'PASSIVE' && p.comp.designator.toUpperCase().startsWith('C')
          );
          if (!hasCap) {
            findings.push({
              id: `ds-pin-cap-${comp.designator}-${pin.number}`,
              code: 'DS-PIN-01',
              domain: 'DATASHEET',
              severity: 'warning',
              title: `手册引脚缺少外接电容: ${comp.designator}.${pin.name} (${pin.net})`,
              description: `${ds.partNumber} 手册要求 ${pin.name} 引脚需外接电容（${rule.requirement}），但网络 ${pin.net} 未检测到电容元件。`,
              affectedDesignators: [comp.designator],
              affectedNets: [pin.net],
              location: { view: 'schematic', x: comp.x, y: comp.y },
              fixSuggestion: rule.requirement,
              evidenceRefs: [{ sourceType: 'datasheet', sourceId: ds.id, label: `${ds.partNumber} Pin ${rule.pinNumber} (${rule.pinName})` }],
            });
          }
        }
      }
    }
  }

  // 17. Buck Regulator Bootstrap Capacitor Check
  for (const pwrComp of components.filter((c) => c.category === 'POWER')) {
    const bstPin = pwrComp.pins.find((p) => /^(BOOT|BST|CBST)$/i.test(p.name));
    if (bstPin?.net) {
      const hasBstCap = (netPins.get(bstPin.net) ?? []).some(
        (p) => p.comp.category === 'PASSIVE' && p.comp.designator.toUpperCase().startsWith('C')
      );
      if (!hasBstCap) {
        findings.push({
          id: `pwr-bst-${pwrComp.designator}`,
          code: 'PWR-BUCK-CAP',
          domain: 'ERC',
          severity: 'error',
          title: `Buck 电源芯片 ${pwrComp.designator} 缺少自举电容 (${bstPin.name})`,
          description: `${pwrComp.designator} 的 ${bstPin.name} 引脚网络 ${bstPin.net} 未连接自举电容至 SW 节点，高端 MOSFET 将无法导通。`,
          affectedDesignators: [pwrComp.designator],
          affectedNets: [bstPin.net],
          location: { view: 'schematic', x: pwrComp.x, y: pwrComp.y },
          fixSuggestion: `在 ${bstPin.name} (${bstPin.net}) 与 SW 引脚间就近放置 100nF (16V/25V) X7R 电容。`,
        });
      }
    }
  }

  // 18. Tight Footprint Courtyard Assembly Clearance (< 0.25mm without overlapping)
  for (let i = 0; i < footprints.length; i++) {
    for (let j = i + 1; j < footprints.length; j++) {
      const a = footprints[i];
      const b = footprints[j];
      if (a.layer !== b.layer) continue;
      const gapX = Math.max(0, Math.abs(a.x - b.x) - (a.width + b.width) / 2);
      const gapY = Math.max(0, Math.abs(a.y - b.y) - (a.height + b.height) / 2);
      const edgeGap = Math.hypot(gapX, gapY);
      const overlaps =
        Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2) > 0.05 &&
        Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2) > 0.05;
      if (!overlaps && edgeGap > 0 && edgeGap < 0.25) {
        findings.push({
          id: `pcb-courtyard-${a.designator}-${b.designator}`,
          code: 'PCB-COURTYARD-01',
          domain: 'DFM',
          severity: 'warning',
          title: `封装装配间距过窄: ${a.designator} 与 ${b.designator} 净距 ${edgeGap.toFixed(2)}mm < 0.25mm`,
          description: `${a.designator} 与 ${b.designator} (${a.layer} 面) 虽未物理重叠，但间距小于 SMT 贴片与返修安全间距 (0.25mm)。`,
          affectedDesignators: [a.designator, b.designator],
          affectedNets: [],
          location: { view: 'pcb', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
          fixSuggestion: `保持 ${a.designator} 与 ${b.designator} 占位数外框间隔 >= 0.3mm 以便回流焊与返修。`,
        });
      }
    }
  }

  // 19. Push-Pull Output Contention (same net, >=2 actively driven outputs)
  //     Conservative semantics borrowed from eda-ai-review R001: only OUTPUT
  //     electrical type counts, open-drain / tri-state stays a suspicion.
  for (const [net, pins] of netPins.entries()) {
    if (isGroundNet(net) || isPowerRailNet(net)) continue;
    const drivers = pins.filter((p) => p.pinType === 'OUTPUT');
    if (drivers.length < 2) continue;
    const passiveOnNet = pins.some((p) => p.comp.category === 'PASSIVE');
    findings.push({
      id: `erc-pushpull-${net}`,
      code: 'ERC-PP-01',
      domain: 'ERC',
      severity: passiveOnNet ? 'info' : 'warning',
      title: `疑似推挽输出冲突: 网络 ${net} 并联 ${drivers.length} 个输出引脚`,
      description: `${drivers
        .map((p) => `${p.comp.designator}.${p.pinName}`)
        .join(' / ')} 的电气类型均为 OUTPUT 并连接在同一网络 ${net}。${
        passiveOnNet
          ? '网络中存在无源器件，可能已通过串阻隔离，需人工确认。'
          : '若两侧均为推挽输出，高电平驱动低电平将产生大电流并可能损坏 IO。'
      }仅凭 OUT 电气类型不能确认推挽，请核对驱动模式（开漏/三态不构成本告警）。`,
      affectedDesignators: drivers.map((p) => p.comp.designator),
      affectedNets: [net],
      location: { view: 'schematic', x: drivers[0].comp.x, y: drivers[0].comp.y },
      fixSuggestion: `确认至少一侧为开漏/三态，或串联 33~100Ω 隔离电阻，或改为单向缓冲器。`,
    });
  }

  // 20. Critical pin deliberately marked NC (EN/NRST/BOOT/AVDD...) — device will not start
  for (const comp of components) {
    for (const pin of comp.pins) {
      // TI TPS54302 SLVSDG6C, Table 4-1 and section 5.1. EN has its own rating.
      const tpsEnable = /\bTPS54302(?:DDC[RT]?)?\b/i.test(`${comp.name} ${comp.value}`) &&
        (pin.number === '5' || /^EN$/i.test(pin.name));
      if (tpsEnable) {
        const net = pin.net?.trim() ?? '';
        const voltage = net.match(/(?:^|[_+\-])(\d+(?:\.\d+)?)V(\d*)(?:$|[_\-])/i);
        const volts = voltage ? Number(voltage[1] + (voltage[2] ? '.' + voltage[2] : '')) : inferRailNominalVolts(net);
        if (volts != null && volts > 7) findings.push({
          id: `ds-abs-en-${comp.designator}-${pin.number}`, code: 'DS-ABS-02', domain: 'DATASHEET', severity: 'error',
          title: `${comp.designator} 的 EN 连接 ${net}，超过 7V 绝对最大值`,
          description: 'TI TPS54302 数据手册 SLVSDG6C 第 5.1 节规定引脚 5 的上限为 7V。请在通电前修正。',
          affectedDesignators: [comp.designator], affectedNets: [net],
          location: { view: 'schematic', x: comp.x, y: comp.y },
          fixSuggestion: '按表 4-1，可将 EN 悬空使能。如需外部控制，请核对电平与上电过程。',
        });
        if (!net || /^NC(?:$|[_-])/i.test(net)) continue;
      }
      const isNc = Boolean(pin.net && pin.net.toUpperCase().startsWith('NC')) || pin.type === 'NC';
      if (!isNc) continue;
      const n = pin.name.toUpperCase();
      if (!/(^|_)(EN|NRST|RESET|BOOT|BOOT0|AVDD|VDDA|VREF|V3|VDD|VCC)(_|$)/.test(n)) continue;
      findings.push({
        id: `erc-nc-critical-${comp.designator}-${pin.number}`,
        code: 'ERC-NC-01',
        domain: 'DATASHEET',
        severity: 'error',
        title: `关键引脚被标记 NC: ${comp.designator}.${pin.name}`,
        description: `${comp.designator} 的关键引脚 ${pin.name} (Pin ${pin.number}) 被标记为未连接。${n.includes('EN') || n.includes('NRST') ? '使能/复位悬空将导致器件无法启动或随机复位。' : '关键供电/基准引脚未连接将导致器件不工作。'}`,
        affectedDesignators: [comp.designator],
        affectedNets: pin.net ? [pin.net] : [],
        location: { view: 'schematic', x: comp.x, y: comp.y },
        fixSuggestion: `按手册连接该引脚（上拉/去耦/接电源），确认无需连接时在手册中标注并保留证据。`,
      });
    }
  }

  // 21. Two distinct power rails shorted onto one net (R003 semantics, geometry-free)
  for (const [net, pins] of netPins.entries()) {
    const declared = Array.from(
      new Set(
        pins
          .filter((p) => p.pinType === 'POWER_IN' || p.pinType === 'POWER_OUT' || p.pinType === 'GND')
          .map((p) => ({ name: p.pinName.toUpperCase(), volts: inferRailNominalVolts(p.pinName) }))
          .filter((p) => p.volts !== null)
          .map((p) => `${p.name}@${p.volts}V`)
      )
    );
    if (declared.length < 2) continue;
    const volts = new Set(declared.map((d) => d.split('@')[1]));
    if (volts.size < 2) continue;
    findings.push({
      id: `erc-rail-short-${net}`,
      code: 'ERC-RAIL-SHORT-01',
      domain: 'ERC',
      severity: 'error',
      title: `电源轨直连短路风险: 网络 ${net} 同时出现 ${declared.length} 个不同电压域标识`,
      description: `网络 ${net} 上的引脚名分别指示 ${declared.join('、')}。不同电压域被短接会造成稳压器过流、器件过压击穿。`,
      affectedDesignators: Array.from(new Set(pins.map((p) => p.comp.designator))),
      affectedNets: [net],
      location: { view: 'schematic' },
      fixSuggestion: `拆分网络命名并核对电源树；若确为同一电压域，请统一网络标签以消除歧义。`,
    });
  }

  // 22. Silkscreen text over exposed pads (assembly / readability issue)
  const silkTexts = project.pcb.silkTexts ?? [];
  if (silkTexts.length > 0) {
    for (const fp of footprints) {
      for (const pad of fp.pads) {
        if (!(pad.width > 0) || !(pad.height > 0)) continue;
        const padX = fp.x + pad.x;
        const padY = fp.y + pad.y;
        const padL = padX - pad.width / 2;
        const padR = padX + pad.width / 2;
        const padB = padY - pad.height / 2;
        const padT = padY + pad.height / 2;
        for (const s of silkTexts) {
          if (!pad.throughHole && (pad.layer ?? fp.layer) !== s.layer) continue;
          const sL = s.x - s.width / 2;
          const sR = s.x + s.width / 2;
          const sB = s.y - s.height / 2;
          const sT = s.y + s.height / 2;
          const overlapW = Math.min(padR, sR) - Math.max(padL, sL);
          const overlapH = Math.min(padT, sT) - Math.max(padB, sB);
          if (overlapW <= 0.05 || overlapH <= 0.05) continue;
          if (s.text.trim().toUpperCase() === fp.designator.toUpperCase()) continue;
          findings.push({
            id: `dfm-silk-${fp.designator}-${pad.number}-${s.id}`,
            code: 'DFM-SILK-01',
            domain: 'DFM',
            severity: 'warning',
            title: s.estimated ? `丝印估算框与 ${fp.designator} 焊盘 ${pad.number} 相交，需复核` : `丝印压焊盘: 「${s.text}」与 ${fp.designator} 焊盘 ${pad.number} 重叠`,
            description: s.estimated ? `「${s.text}」估算框与焊盘相交，无法据此确认实际笔画压焊盘。` : `丝印文字「${s.text}」与 ${fp.designator} 的焊盘 ${pad.number} 重叠约 ${overlapW.toFixed(2)}×${overlapH.toFixed(2)}mm，会造成开窗处丝印脱落、焊接不良与位号不可读。`,
            affectedDesignators: [fp.designator],
            affectedNets: pad.net ? [pad.net] : [],
            location: { view: 'pcb', x: s.x, y: s.y },
            fixSuggestion: `移动该丝印文字到器件外框外侧，或在 PCB 规则中启用「丝印转焊盘间距」检查。`,
            evidenceRefs: s.estimated
              ? [{ sourceType: 'audit_rule', sourceId: 'DFM-SILK-01', label: '丝印包围盒为估算值，建议目视复核' }]
              : undefined,
          });
        }
      }
    }
  }

  // 23. JLCEDA Wiki error-01: BJT Base directly driven by MCU push-pull GPIO without series resistor
  for (const comp of components) {
    const des = comp.designator.toUpperCase();
    const ident = `${comp.name} ${comp.value} ${comp.footprint}`.toUpperCase();
    const isBjt =
      des.startsWith('Q') &&
      /(NPN|PNP|BJT|8050|8550|3904|3906|9012|9013|9014|9015|9018|2222|2907|5401|5551|BC84|BC85)/.test(ident) &&
      !/(DTC|DTA|MOS|AO34|SI23|2N7002|BSS138)/.test(ident);
    if (!isBjt) continue;
    const basePin = comp.pins.find((p) => /^(B|BASE|1)$/i.test(p.name) && p.type !== 'POWER_IN');
    if (!basePin?.net || isPowerRailName(basePin.net) || basePin.net === 'GND') continue;
    const peers = (netPins.get(basePin.net) ?? []).filter((p) => p.comp.id !== comp.id);
    const directMcuPeer = peers.find((p) => p.comp.category === 'MCU');
    if (directMcuPeer) {
      findings.push({
        id: `erc-bjt-gpio-${comp.designator}`,
        code: 'ERC-BJT-01',
        domain: 'ERC',
        severity: 'warning',
        title: `三极管 ${comp.designator} 基极直连 ${directMcuPeer.comp.designator} 引脚 (${basePin.net}) 缺少限流电阻`,
        description: `嘉立创 Wiki 实测报错案例 (error-01)：三极管 ${comp.designator} 的 B-E 结导通压降会将推挽高电平 GPIO 强行钳位在 ~0.7V，导致 ${directMcuPeer.comp.designator} 内部上管承受大压降过流而异常发烫。`,
        affectedDesignators: [comp.designator, directMcuPeer.comp.designator],
        affectedNets: [basePin.net],
        location: { view: 'schematic', x: comp.x, y: comp.y },
        fixSuggestion: `在 ${directMcuPeer.comp.designator} 输出引脚与 ${comp.designator} 基极之间串联一颗 330Ω ~ 1kΩ 限流电阻，或改用内置偏置电阻的数字晶体管 / 逻辑电平 MOSFET。`,
      });
    }
  }

  // 24. JLCEDA Wiki routing-guidance #6: Acute-angle (< 75°) PCB trace bends (acid trap & SI discontinuity)
  const acuteReportedNets = new Set<string>();
  for (const trk of project.pcb.tracks) {
    if (trk.points.length < 3 || acuteReportedNets.has(`${trk.layer}:${trk.net}`)) continue;
    for (let k = 1; k < trk.points.length - 1; k++) {
      const pPrev = trk.points[k - 1];
      const pCur = trk.points[k];
      const pNext = trk.points[k + 1];
      const v1x = pPrev.x - pCur.x;
      const v1y = pPrev.y - pCur.y;
      const v2x = pNext.x - pCur.x;
      const v2y = pNext.y - pCur.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      if (len1 < 0.25 || len2 < 0.25) continue;
      const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
      const deg = (Math.acos(cosA) * 180) / Math.PI;
      if (deg > 5 && deg < 75) {
        acuteReportedNets.add(`${trk.layer}:${trk.net}`);
        findings.push({
          id: `dfm-acute-${trk.id}-${k}`,
          code: 'DFM-ACUTE-01',
          domain: 'DFM',
          severity: 'warning',
          title: `走线锐角拐弯: 网络 ${trk.net} (${trk.layer}) 夹角仅 ${deg.toFixed(0)}°`,
          description: `嘉立创走线规范 (routing-guidance #6)：走线在 (${pCur.x.toFixed(2)}, ${pCur.y.toFixed(2)})mm 处形成 ${deg.toFixed(0)}° 锐角（<75°），蚀刻时易滞留药水形成酸角，高频下引发局部电荷集中与阻抗突变。`,
          affectedDesignators: [],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: pCur.x, y: pCur.y },
          fixSuggestion: `将网络 ${trk.net} 在该处的折角改为两段 135° 钝角或平滑圆弧走线，必要时添加泪滴过渡。`,
        });
        break;
      }
    }
  }

  // 24b. LCEDA 画板红线（原「人工核查项」编译为可机检）：拐角形态、长斜线、碎线段、死端、T 型、穿器件、冗余双线、晶振包地
  const trackList = project.pcb.tracks ?? [];
  const viaList = project.pcb.vias ?? [];
  const padCenters = footprints.flatMap((fp) =>
    fp.pads.map((pad) => ({ ...pad, net: pad.net ?? '', x: fp.x + pad.x, y: fp.y + pad.y }))
  );
  const endKey = (p: { x: number; y: number }) => `${p.x.toFixed(2)}|${p.y.toFixed(2)}`;
  const sameNetTrackEnds = new Map<string, Array<{ key: string; trackId: string }>>();
  for (const trk of trackList) {
    if (!trk.points || trk.points.length < 2) continue;
    const list = sameNetTrackEnds.get(trk.net) ?? [];
    list.push({ key: endKey(trk.points[0]), trackId: trk.id });
    list.push({ key: endKey(trk.points[trk.points.length - 1]), trackId: trk.id });
    sameNetTrackEnds.set(trk.net, list);
  }
  const joinedToOtherTrack = (net: string, trackId: string, a: { x: number; y: number }, b: { x: number; y: number }) => {
    const aKey = endKey(a), bKey = endKey(b);
    return (sameNetTrackEnds.get(net) ?? []).some(
      (e) => e.trackId !== trackId && (e.key === aKey || e.key === bKey)
    );
  };
  const endpointKey = (t: typeof trackList[number], p: {x:number; y:number}) => JSON.stringify([t.net,t.layer,endKey(p)]);
  const endpointTally = new Map<string, number>();
  for (const trk of trackList) {
    for (const p of [trk.points?.[0], trk.points?.[trk.points.length - 1]]) {
      if (!p) continue;
      endpointTally.set(endpointKey(trk,p), (endpointTally.get(endpointKey(trk,p)) ?? 0) + 1);
    }
  }
  const rightDone = new Set<string>();
  const diagDone = new Set<string>();
  const stubDone = new Set<string>();
  const deadDone = new Set<string>();
  const teeDone = new Set<string>();
  const crossDone = new Set<string>();
  const redundantDone = new Set<string>();
  const angleAt = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) => {
    const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) return 180;
    return (Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)))) * 180) / Math.PI;
  };

  for (const trk of trackList) {
    if (!trk.points || trk.points.length < 2) continue;
    const tag = `${trk.layer}:${trk.net}`;
    const leadPoint = (p: { x: number; y: number }) =>
      padCenters.some((c) => c.net === trk.net && Math.hypot(c.x - p.x, c.y - p.y) <= 0.26) ||
      viaList.some((v) => v.net === trk.net && Math.hypot(v.x - p.x, v.y - p.y) <= 0.36);
    for (let k = 1; k < trk.points.length - 1; k++) {
      const deg = angleAt(trk.points[k - 1], trk.points[k], trk.points[k + 1]);
      // 焊盘/过孔引出点处的直角是被焊盘位置决定的必要扇出转折（官方允许过孔处上下 90°），不计入硬折
      const atLead =
        leadPoint(trk.points[k - 1]) || leadPoint(trk.points[k]) || leadPoint(trk.points[k + 1]);
      if (deg >= 80 && deg <= 100 && !atLead && !rightDone.has(tag)) {
        rightDone.add(tag);
        const p = trk.points[k];
        findings.push({
          id: `dfm-right-${trk.id}-${k}`,
          code: 'DFM-RIGHT-01',
          domain: 'DFM',
          severity: 'warning',
          title: `走线存在 90° 直角硬折: 网络 ${trk.net} (${trk.layer})`,
          description: `走线在 (${p.x.toFixed(2)}, ${p.y.toFixed(2)})mm 处形成 ${deg.toFixed(0)}° 硬折角。直角拐弯在蚀刻时易残留药水，并在高频下造成阻抗突变与尖端放电。`,
          affectedDesignators: [],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: p.x, y: p.y },
          fixSuggestion: `将网络 ${trk.net} 该折角改为两条 45° 段构成的 135° 钝角过渡，或使用圆弧走线。`,
        });
      }
    }
    const arcsOnLayerNet = (project.pcb.arcs || []).filter((arc) => arc.layer === trk.layer && arc.net === trk.net);
    const tracksOnLayerNet = trackList.filter((o) => o.id !== trk.id && o.layer === trk.layer && o.net === trk.net);
    const zonesOnLayerNet = project.pcb.zones.filter((z) => z.layer === trk.layer && z.net === trk.net && !z.geometryEstimated && z.polygon && z.polygon.length >= 3);
    const ptDistToSeg = (px: number, py: number, s1: { x: number; y: number }, s2: { x: number; y: number }) => {
      const dx = s2.x - s1.x, dy = s2.y - s1.y, l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) return Math.hypot(px - s1.x, py - s1.y);
      const t = Math.max(0, Math.min(1, ((px - s1.x) * dx + (py - s1.y) * dy) / l2));
      return Math.hypot(px - (s1.x + t * dx), py - (s1.y + t * dy));
    };
    const ptTouchesArc = (pt: { x: number; y: number }, arc: PcbArc, segW: number) => {
      // Exact endpoint contact (coordinate quantization <= 0.015mm) or real copper body contact
      const epTol = 0.015;
      if (Math.hypot(arc.startX - pt.x, arc.startY - pt.y) <= epTol || Math.hypot(arc.endX - pt.x, arc.endY - pt.y) <= epTol) {
        return true;
      }
      if (Number.isFinite(arc.centerX) && Number.isFinite(arc.centerY) && Number.isFinite(arc.radiusMm) && (arc.radiusMm as number) > 0) {
        const cx = arc.centerX as number, cy = arc.centerY as number, r = arc.radiusMm as number;
        const radialErr = Math.abs(Math.hypot(pt.x - cx, pt.y - cy) - r);
        const copperTouchTol = (arc.widthMm + segW) / 2 + 0.01;
        if (radialErr <= copperTouchTol) {
          const aStart = Math.atan2(arc.startY - cy, arc.startX - cx);
          const aPt = Math.atan2(pt.y - cy, pt.x - cx);
          const sweepRad = (arc.sweepAngleDeg * Math.PI) / 180;
          let delta = aPt - aStart;
          if (sweepRad >= 0) {
            while (delta < -1e-4) delta += Math.PI * 2;
            if (delta <= sweepRad + 0.03) return true;
          } else {
            while (delta > 1e-4) delta -= Math.PI * 2;
            if (delta >= sweepRad - 0.03) return true;
          }
        }
      }
      return false;
    };
    const isEndpointPhysicallyConnected = (pt: { x: number; y: number }, segW: number) => {
      if (padCenters.some((c) => {
        if (c.net !== trk.net || (c.layer && !c.throughHole && c.layer !== trk.layer)) return false;
        const hw = Math.max(0.15, (c.width || 0.4) / 2 + segW / 2 + 0.02);
        const hh = Math.max(0.15, (c.height || 0.4) / 2 + segW / 2 + 0.02);
        return Math.abs(c.x - pt.x) <= hw && Math.abs(c.y - pt.y) <= hh;
      })) return true;
      if (viaList.some((v) => v.net === trk.net && Math.hypot(v.x - pt.x, v.y - pt.y) <= Math.max(0.25, v.outerMm / 2 + segW / 2 + 0.02))) return true;
      if (tracksOnLayerNet.some((o) => {
        const tol = (o.widthMm + segW) / 2 + 0.01;
        for (let oi = 1; oi < o.points.length; oi++) {
          if (ptDistToSeg(pt.x, pt.y, o.points[oi - 1], o.points[oi]) <= tol) return true;
        }
        return false;
      })) return true;
      if (arcsOnLayerNet.some((arc) => ptTouchesArc(pt, arc, segW))) return true;
      if (zonesOnLayerNet.some((z) => pointInPolygon(pt.x, pt.y, z.polygon!))) return true;
      return false;
    };

    for (let k = 1; k < trk.points.length; k++) {
      const a = trk.points[k - 1], b = trk.points[k];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      // B06: Physics-based stub check — a short segment (<0.5mm) is only a legitimate transition
      // when BOTH endpoints physically connect to copper (pad/via/track/arc-endpoint-or-body/pour).
      // A segment with only ONE end touching an arc and the other end dangling is a REAL stub!
      const prevConnected = k > 1 || isEndpointPhysicallyConnected(a, trk.widthMm);
      const nextConnected = k < trk.points.length - 1 || isEndpointPhysicallyConnected(b, trk.widthMm);
      const bothEndsConnected = prevConnected && nextConnected;
      const roundoff = Number.EPSILON * Math.max(1, Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)) * 2;
      if (len > 0 && len + roundoff < 0.5 && !bothEndsConnected && !stubDone.has(tag)) {
        stubDone.add(tag);
        findings.push({
          id: `dfm-stub-${trk.id}-${k}`,
          code: 'DFM-STUB-01',
          domain: 'DFM',
          severity: 'warning',
          title: `存在 ${len.toFixed(2)}mm 碎线段: 网络 ${trk.net} (${trk.layer})`,
          description: `走线段长度 ${len.toFixed(2)}mm 小于 0.5mm，属于无意义碎段，易形成毛刺并干扰等长与阻抗计算。`,
          affectedDesignators: [],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: a.x, y: a.y },
          fixSuggestion: `合并或删除网络 ${trk.net} 的碎线段，保持单段连续。`,
        });
      }
      if (len > 3 && Math.abs(b.x - a.x) > 0.05 && Math.abs(b.y - a.y) > 0.05 && !diagDone.has(tag)) {
        diagDone.add(tag);
        findings.push({
          id: `dfm-diag-${trk.id}-${k}`,
          code: 'DFM-DIAG-01',
          domain: 'DFM',
          severity: 'warning',
          title: `存在 ${len.toFixed(1)}mm 长斜线: 网络 ${trk.net} (${trk.layer})`,
          description: `走线为 ${len.toFixed(1)}mm 的斜线段（dx=${Math.abs(b.x - a.x).toFixed(2)}mm, dy=${Math.abs(b.y - a.y).toFixed(2)}mm），超过 3mm 上限。长斜线使布线难以复用与检查，且与相邻线间距不可控。`,
          affectedDesignators: [],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: a.x, y: a.y },
          fixSuggestion: `将网络 ${trk.net} 改为横平竖直主干 + 45° 转角过渡，单段斜线控制在 3mm 内。`,
        });
      }
    }
  }

  for (const trk of trackList) {
    if (!trk.points || trk.points.length < 2) continue;
    const tag = `${trk.layer}:${trk.net}`;
    for (const p of [trk.points[0], trk.points[trk.points.length - 1]]) {
      if (!p) continue;
      if ((endpointTally.get(endpointKey(trk,p)) ?? 0) > 1) continue;
      const onPad = padCenters.some((c) => {
        if (c.net !== trk.net || (c.layer && !c.throughHole && c.layer !== trk.layer)) return false;
        const dx = Math.abs(c.x - p.x), dy = Math.abs(c.y - p.y);
        if (!project.capture || !(c.width > 0 && c.height > 0)) return Math.hypot(dx,dy) <= 0.25;
        const w = c.width / 2, h = c.height / 2;
        // A round trace end may overlap the pad even when its centre lies outside.
        const endRadius = Math.max(0,trk.widthMm / 2);
        if (c.shape === 'circle') return (dx/w)**2 + (dy/h)**2 <= 1 || Math.hypot(dx,dy) < Math.min(w,h) + endRadius;
        if (c.shape === 'oval') {
          const radius = Math.min(w,h);
          return Math.hypot(Math.max(0,dx-w+radius), Math.max(0,dy-h+radius)) < radius + endRadius;
        }
        return Math.hypot(Math.max(0,dx-w),Math.max(0,dy-h)) < endRadius || (dx <= w && dy <= h);
      });
      const onVia = viaList.some((v) => v.net === trk.net && Math.hypot(v.x - p.x, v.y - p.y) <= 0.35);
      // Native arcs (A02) & real polygonal copper pours (A03) also form valid copper connections
      const onArc = (project.pcb.arcs ?? []).some(
        (a) =>
          a.layer === trk.layer &&
          a.net === trk.net &&
          (Math.hypot(a.startX - p.x, a.startY - p.y) <= Math.max(0.08, (trk.widthMm + a.widthMm) / 2) ||
            Math.hypot(a.endX - p.x, a.endY - p.y) <= Math.max(0.08, (trk.widthMm + a.widthMm) / 2))
      );
      const onZone = project.pcb.zones.some(
        (z) =>
          !z.geometryEstimated &&
          z.layer === trk.layer &&
          z.net === trk.net &&
          z.polygon &&
          z.polygon.length >= 3 &&
          pointInPolygon(p.x, p.y, z.polygon)
      );
      const onTrack = trackList.some((o) =>
        o !== trk && o.layer === trk.layer && o.net === trk.net &&
        (o.points ?? []).slice(1).some((q, i) =>
          pointToSegmentDist(p.x, p.y, o.points[i].x, o.points[i].y, q.x, q.y) <= 0.06
        )
      );
      // Exclude the preceding segment at the opposite end of a short stub.
      const otherEnd = p === trk.points[0] ? trk.points[trk.points.length-1] : trk.points[0];
      const copperContact = project.capture && !onPad && !onVia && !onArc && !onZone && !onTrack && trackList.some(o =>
        o !== trk && o.layer === trk.layer && o.net === trk.net && o.points.length >= 2 &&
        !o.points.some(q => Math.hypot(q.x-otherEnd.x,q.y-otherEnd.y) < 0.001) &&
        [o.points[0],o.points[o.points.length-1]].some(q =>
          Math.hypot(q.x-p.x,q.y-p.y) < (trk.widthMm + o.widthMm)/2));
      // 端点落在焊盘/过孔/圆弧/铺铜上属于合法连接点，不是走线中部的 T 型分叉
      if (onTrack && !onPad && !onVia && !onArc && !onZone && !teeDone.has(tag)) {
        teeDone.add(tag);
        findings.push({
          id: `dfm-tee-${trk.id}-${endKey(p)}`,
          code: 'DFM-TEE-01',
          domain: 'DFM',
          severity: 'warning',
          title: `走线 T 型分叉: 网络 ${trk.net} (${trk.layer})`,
          description: `网络 ${trk.net} 的走线端点直接搭接在另一段走线中部形成 T 型分叉（${p.x.toFixed(2)}, ${p.y.toFixed(2)}）mm。T 型分叉在蚀刻后易出现铜箔凹口，回流路径也随之不连续。`,
          affectedDesignators: [],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: p.x, y: p.y },
          fixSuggestion: `改为从焊盘或过孔引出分支，避免主干中部 T 型搭接。`,
        });
      } else if (!onPad && !onVia && !onArc && !onZone && !onTrack && !copperContact && !deadDone.has(tag)) {
        deadDone.add(tag);
        findings.push({
          id: `dfm-dead-${trk.id}-${endKey(p)}`,
          code: 'DFM-DEAD-01',
          domain: 'DFM',
          severity: 'error',
          title: `走线悬空死端: 网络 ${trk.net} (${trk.layer})`,
          description: `网络 ${trk.net} 的走线端点 (${p.x.toFixed(2)}, ${p.y.toFixed(2)})mm 既不落在同网焊盘、过孔上，也未与其它同网走线相接，属于悬空死端线头，会形成天线效应并造成飞线残留。`,
          affectedDesignators: [],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: p.x, y: p.y },
          fixSuggestion: `删除该死端线头，或延伸至目标焊盘/过孔完成连接。`,
        });
      }
    }
  }

  for (const fp of footprints) {
    const twoPin = fp.pads.filter((pad) => pad.net && pad.width > 0 && pad.height > 0);
    if (twoPin.length !== 2) continue;
    if (Math.max(fp.width, fp.height) > 4.5) continue;
    const a = { x: fp.x + twoPin[0].x, y: fp.y + twoPin[0].y };
    const b = { x: fp.x + twoPin[1].x, y: fp.y + twoPin[1].y };
    const span = Math.hypot(b.x - a.x, b.y - a.y);
    if (span < 0.3) continue;
    const ownNets = [twoPin[0].net, twoPin[1].net];
    for (const trk of trackList) {
      if (!trk.points || trk.points.length < 2 || ownNets.includes(trk.net)) continue;
      for (let k = 1; k < trk.points.length; k++) {
        const p = trk.points[k - 1], q = trk.points[k];
        if (pointToSegmentDist(p.x, p.y, a.x, a.y, b.x, b.y) > 0.35) continue;
        if (pointToSegmentDist(q.x, q.y, a.x, a.y, b.x, b.y) > 0.35) continue;
        const midX = (p.x + q.x) / 2, midY = (p.y + q.y) / 2;
        const midOffset = Math.hypot(midX - (a.x + b.x) / 2, midY - (a.y + b.y) / 2);
        if (midOffset > span / 2) continue;
        const key = `${fp.designator}:${trk.net}`;
        if (crossDone.has(key)) continue;
        crossDone.add(key);
        findings.push({
          id: `dfm-cross-${fp.designator}-${trk.id}-${k}`,
          code: 'DFM-CROSS-01',
          domain: 'DFM',
          severity: 'warning',
          title: `走线穿过 ${fp.designator} 两焊盘之间（器件内部）`,
          description: `网络 ${trk.net} 的走线从 ${fp.designator} 两个焊盘中心连线内侧 0.35mm 内穿过。贴片阻容感器件内部走线会造成焊接散热不均、立碑与装配短路风险。`,
          affectedDesignators: [fp.designator],
          affectedNets: trk.net ? [trk.net] : [],
          location: { view: 'pcb', x: midX, y: midY },
          fixSuggestion: `将网络 ${trk.net} 改为从 ${fp.designator} 外侧绕行，不穿越两焊盘中心。`,
        });
      }
    }
  }

  for (let i = 0; i < trackList.length; i++) {
    const A = trackList[i];
    if (!A.points || A.points.length < 2 || !A.net) continue;
    const a1 = A.points[0], a2 = A.points[A.points.length - 1];
    for (let j = i + 1; j < trackList.length; j++) {
      const B = trackList[j];
      if (!B.points || B.points.length < 2 || B.net !== A.net || B.layer !== A.layer) continue;
      const b1 = B.points[0], b2 = B.points[B.points.length - 1];
      const nearEnd = Math.min(
        Math.hypot(a1.x - b1.x, a1.y - b1.y),
        Math.hypot(a1.x - b2.x, a1.y - b2.y),
        Math.hypot(a2.x - b1.x, a2.y - b1.y),
        Math.hypot(a2.x - b2.x, a2.y - b2.y)
      );
      if (nearEnd > 2) continue;
      const same =
        (Math.hypot(a1.x - b1.x, a1.y - b1.y) < 0.05 && Math.hypot(a2.x - b2.x, a2.y - b2.y) < 0.05) ||
        (Math.hypot(a1.x - b2.x, a1.y - b2.y) < 0.05 && Math.hypot(a2.x - b1.x, a2.y - b1.y) < 0.05);
      if (!same) continue;
      // Adjacent short bends can have both endpoints inside the matching tolerance.
      const tolerance = Math.min(0.05, Math.hypot(a2.x-a1.x,a2.y-a1.y)/4, Math.hypot(b2.x-b1.x,b2.y-b1.y)/4);
      if (A.points.length !== B.points.length || ![B.points, [...B.points].reverse()].some(path =>
        A.points.every((p,k) => Math.hypot(p.x-path[k].x,p.y-path[k].y) <= tolerance))) continue;
      const key = `${A.net}:${A.layer}`;
      if (redundantDone.has(key)) continue;
      redundantDone.add(key);
      findings.push({
        id: `dfm-redundant-${A.id}-${B.id}`,
        code: 'DFM-REDUNDANT-01',
        domain: 'DFM',
        severity: 'warning',
        title: `存在冗余并行重复走线: 网络 ${A.net} (${A.layer})`,
        description: `同一网络 ${A.net} 在 ${A.layer} 层有两段起止点几乎重合的走线（${a1.x.toFixed(2)}, ${a1.y.toFixed(2)}）→（${a2.x.toFixed(2)}, ${a2.y.toFixed(2)}）mm，属于冗余双线，会虚增铜量并干扰阻抗判断。`,
        affectedDesignators: [],
        affectedNets: A.net ? [A.net] : [],
        location: { view: 'pcb', x: a1.x, y: a1.y },
        fixSuggestion: `删除网络 ${A.net} 的重复走线，只保留一条。`,
      });
    }
  }

  const crystalParts = footprints.filter((fp) => /^(Y|X|XTAL)\d/i.test(fp.designator));
  for (const fp of crystalParts) {
    // 包地过孔 = 落在晶振焊盘外围 2.54mm 环带内的 GND 过孔；不要把无关的远处地孔卷入统计
    const {left,right,bottom,top}=crystalBounds(fp);
    const distToFootprintRect = (vx: number, vy: number) => {
      const dx = vx < left ? left - vx : vx > right ? vx - right : 0;
      const dy = vy < bottom ? bottom - vy : vy > top ? vy - top : 0;
      return Math.hypot(dx, dy);
    };
    const grounds = viaList.filter(
      (v) => isGroundNet(v.net ?? '') && distToFootprintRect(v.x, v.y) > 0 && distToFootprintRect(v.x, v.y) <= 2.54
    );
    // 「50-100mil 间距」指相邻包地过孔的间距，取每个过孔到最近邻的距离再求最大；
    // 不能取全集合最大两两距离（那是包地环的直径，会把正常环形阵列误判）。
    let maxGap = 0;
    for (let i = 0; i < grounds.length; i++) {
      let nearest = Infinity;
      for (let j = 0; j < grounds.length; j++) {
        if (i === j) continue;
        nearest = Math.min(nearest, Math.hypot(grounds[i].x - grounds[j].x, grounds[i].y - grounds[j].y));
      }
      if (nearest !== Infinity) maxGap = Math.max(maxGap, nearest);
    }
    if (grounds.length < 8 || maxGap > 2.54) {
      findings.push({
        id: `si-guard-${fp.designator}`,
        code: 'SI-GUARD-01',
        domain: 'PCB_SI',
        severity: 'warning',
        title: `${fp.designator} 晶振区域缺少 GND 包地过孔阵列`,
        description: `${fp.designator} 封装和焊盘外围 2.54mm 环带内检测到 ${grounds.length} 个 GND 过孔${grounds.length > 1 ? `，最大相邻间距 ${maxGap.toFixed(2)}mm` : ''}。晶振走线应按 50–100mil（1.27–2.54mm）间距布置屏蔽地过孔形成包地，否则时钟谐波会通过空间耦合干扰邻近敏感网络。`,
        affectedDesignators: [fp.designator],
        affectedNets: [],
        location: { view: 'pcb', x: fp.x, y: fp.y },
        fixSuggestion: `沿 ${fp.designator} 走线周围按 50–100mil 间距补充 GND 过孔，并在同层做净空隔离。`,
      });
    }
  }

  // 25. JLCEDA Wiki routing-guidance #8 & tombstone-effect: Unplugged Via-in-Pad on small SMD components
  if ((project.board.layers ?? 2) < 6 && project.pcb.vias.length > 0) {
    const vipSeen = new Set<string>();
    for (const fp of footprints) {
      const isSmallSmd =
        /^(R|C|L|FB|D|LED)\d+/i.test(fp.designator) ||
        /(0201|0402|0603|0805|1206|SOD|SOT-23)/i.test(fp.package);
      if (!isSmallSmd) continue;
      for (const pad of fp.pads) {
        if (!(pad.width > 0) || !(pad.height > 0)) continue;
        // Skip large center thermal EPADs where thermal vias are intentional
        if (pad.width >= 2.2 && pad.height >= 2.2) continue;
        const padX = fp.x + pad.x;
        const padY = fp.y + pad.y;
        const hitVia = project.pcb.vias.find(
          (v) => Math.abs(v.x - padX) <= pad.width / 2 && Math.abs(v.y - padY) <= pad.height / 2
        );
        if (hitVia && !vipSeen.has(fp.designator)) {
          vipSeen.add(fp.designator);
          findings.push({
            id: `dfm-vip-${fp.designator}-${pad.number}`,
            code: 'DFM-VIP-01',
            domain: 'DFM',
            severity: 'warning',
            title: `非盘中孔工艺焊盘打孔: ${fp.designator} 焊盘 ${pad.number} 内含过孔`,
            description: `嘉立创 DFM 与防立碑规范 (via-in-pad / tombstone-effect)：当前为 ${project.board.layers ?? 2} 层常规板，过孔 (${hitVia.x.toFixed(2)}, ${hitVia.y.toFixed(2)})mm 直接打在 ${fp.designator} (${fp.package}) 贴片焊盘上，未做树脂塞孔+电镀盖帽会导致回流焊锡膏顺孔流失，引发虚焊与片式元件立碑现象。`,
            affectedDesignators: [fp.designator],
            affectedNets: pad.net ? [pad.net] : hitVia.net ? [hitVia.net] : [],
            location: { view: 'pcb', x: hitVia.x, y: hitVia.y },
            fixSuggestion: `将过孔从 ${fp.designator} 焊盘移出 ≥0.3~0.5mm 并用短导线扇出连接（去耦电容推荐 U 字型扇出），或下单升级树脂塞孔电镀盖帽盘中孔工艺。`,
          });
        }
      }
    }
  }

  // 26. JLCEDA Wiki vol-creepage-clearance (IEC 60664-1 PD2 FR-4): High-voltage net clearance / creepage
  const inferHighVoltageSpec = (netName: string): { volts: number; minCreepMm: number } | null => {
    const u = netName.toUpperCase();
    if (/\b(AC_?220|AC_?230|AC_?240|AC_?L|AC_?N|MAINS|LIVE|NEUTRAL|HV_?AC)\b/.test(u)) {
      return { volts: 250, minCreepMm: 2.5 };
    }
    const vMatch = u.match(/(?:^|[_+-])([1-9][0-9]{2,3})V(?:$|[_+-]|DC|AC)/);
    if (!vMatch) return null;
    const v = Number(vMatch[1]);
    if (!Number.isFinite(v) || v < 60) return null;
    if (v >= 500) return { volts: v, minCreepMm: 8.0 };
    if (v >= 350) return { volts: v, minCreepMm: 5.0 };
    if (v >= 280) return { volts: v, minCreepMm: 3.2 };
    if (v >= 180) return { volts: v, minCreepMm: 2.5 };
    return { volts: v, minCreepMm: 1.0 };
  };
  const hvReportedPairs = new Set<string>();
  for (let i = 0; i < project.pcb.tracks.length; i++) {
    const tA = project.pcb.tracks[i];
    const hvA = tA.net ? inferHighVoltageSpec(tA.net) : null;
    for (let j = i + 1; j < project.pcb.tracks.length; j++) {
      const tB = project.pcb.tracks[j];
      if (tA.layer !== tB.layer || !tA.net || !tB.net || tA.net === tB.net) continue;
      const hvB = inferHighVoltageSpec(tB.net);
      const spec =
        hvA && hvB
          ? hvA.minCreepMm >= hvB.minCreepMm
            ? hvA
            : hvB
          : hvA ?? hvB;
      if (!spec) continue;
      const pairKey = `${tA.layer}:${[tA.net, tB.net].sort().join('::')}`;
      if (hvReportedPairs.has(pairKey)) continue;
      let minEdgeMm = Infinity;
      let hitPt = tA.points[0] ?? { x: 0, y: 0 };
      for (let sa = 1; sa < tA.points.length; sa++) {
        for (let sb = 1; sb < tB.points.length; sb++) {
          const cDist = segmentToSegmentDist(tA.points[sa - 1], tA.points[sa], tB.points[sb - 1], tB.points[sb]);
          const edge = Math.max(0, cDist - (tA.widthMm + tB.widthMm) / 2);
          if (edge < minEdgeMm) {
            minEdgeMm = edge;
            hitPt = tA.points[sa];
          }
        }
      }
      if (minEdgeMm < spec.minCreepMm) {
        hvReportedPairs.add(pairKey);
        findings.push({
          id: `drc-hv-${tA.layer}-${tA.net}-${tB.net}`,
          code: 'DRC-HV-01',
          domain: 'DFM',
          severity: 'error',
          title: `高压爬电距离不足: ${tA.net} 与 ${tB.net} 净距仅 ${minEdgeMm.toFixed(2)}mm (要求 ≥${spec.minCreepMm}mm)`,
          description: `依据嘉立创 Wiki 电压安全规范 (IEC 60664-1, PD2, FR-4 IIIa 组)：约 ${spec.volts}V 高压网络在 ${tA.layer} 层与异网 ${hvA ? tB.net : tA.net} 最小边缘间距仅 ${minEdgeMm.toFixed(2)}mm，低于最小爬电距离 ${spec.minCreepMm}mm，存在潮湿污染表面闪络或空气击穿风险。`,
          affectedDesignators: [],
          affectedNets: [tA.net, tB.net],
          location: { view: 'pcb', x: hitPt.x, y: hitPt.y },
          fixSuggestion: `将高压网络与低压/异网导体间距拉大至 ≥${spec.minCreepMm}mm（初次级加强绝缘建议 ≥6.4mm），高压铜角做圆弧倒角防尖端放电，空间受限时在两网之间铣 ≥1.5~2mm 隔离槽。`,
        });
      }
    }
  }

  // 14. Custom / Wiki Skill Process & Stackup Gates (DFM-SKILL-01)
  if (customSkill) {
    if (customSkill.fabConstraints.boardLayers > project.board.layers) {
      findings.push({
        id: `dfm-skill-layers-${customSkill.id}`,
        code: 'DFM-SKILL-01',
        domain: 'DFM',
        severity: 'warning',
        title: `板层数不足：当前 ${project.board.layers} 层，激活技能「${customSkill.name}」要求至少 ${customSkill.fabConstraints.boardLayers} 层`,
        description: `当前 PCB 设为 ${project.board.layers} 层板，低于激活 Skill「${customSkill.name}」要求的 ${customSkill.fabConstraints.boardLayers} 层叠层规范（高速阻抗控制/多电源内电层建议升级四层或以上）。`,
        affectedDesignators: [],
        affectedNets: [],
        fixSuggestion: `将板卡层数调整为 ${customSkill.fabConstraints.boardLayers} 层并设置对应参考地平面。`,
      });
    }

    const freeProtoGate = /10\s*[×xX*]\s*10|100\s*[×xX*]\s*100|免费打样|dfm/i.test(skillContextText);
    if (freeProtoGate && (project.board.widthMm > 100 || project.board.heightMm > 100)) {
      findings.push({
        id: `dfm-skill-boardsize-${customSkill.id}`,
        code: 'DFM-SKILL-01',
        domain: 'DFM',
        severity: 'warning',
        title: `板框尺寸 ${project.board.widthMm.toFixed(1)}×${project.board.heightMm.toFixed(1)}mm 超出嘉立创免费打样 100×100mm 上限`,
        description: `依据激活 Skill「${customSkill.name}」与嘉立创免费打样工艺红线，单板外框长宽均应 ≤100mm（10×10cm）；当前板框超限将触发额外收费制板档位。`,
        affectedDesignators: [],
        affectedNets: [],
        fixSuggestion: `收紧模块化布局并将板框外廓控制在 100×100mm 以内。`,
      });
    }

    if (customSkill.fabConstraints.minDrillMm > project.board.minDrillMm) {
      const badSkillVias = project.pcb.vias.filter(
        (v) => v.drillMm < customSkill.fabConstraints.minDrillMm || v.outerMm - v.drillMm < 0.15
      );
      if (badSkillVias.length > 0) {
        findings.push({
          id: `dfm-skill-vias-${customSkill.id}`,
          code: 'DFM-SKILL-01',
          domain: 'DFM',
          severity: 'warning',
          title: `${badSkillVias.length} 个过孔低于激活 Skill 孔径/焊环门槛（要求钻孔 ≥${customSkill.fabConstraints.minDrillMm}mm）`,
          description: `激活 Skill「${customSkill.name}」要求过孔钻孔 ≥${customSkill.fabConstraints.minDrillMm}mm 且外径-钻孔余量 ≥0.15mm，当前有 ${badSkillVias.length} 颗过孔超出免费/标准工艺窗口。`,
          affectedDesignators: [],
          affectedNets: Array.from(new Set(badSkillVias.map((v) => v.net))).slice(0, 6),
          location: badSkillVias[0] ? { view: 'pcb', x: badSkillVias[0].x, y: badSkillVias[0].y } : undefined,
          fixSuggestion: `将过孔规格统一上调至 ≥${customSkill.fabConstraints.minDrillMm}mm/${(customSkill.fabConstraints.minDrillMm + 0.15).toFixed(2)}mm。`,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Official DRC takes precedence over our own geometry heuristics.
  //
  // The editor ships the rules the board is actually fabricated to, and the
  // user sees the same result in the DRC panel. Re-deriving clearance/collision
  // from captured primitives produced ~50 "violations" on boards that pass
  // JLC's own DRC, which destroys trust in the whole report. So: when the
  // official engine ran, drop the heuristic equivalents and keep only its
  // verdict; everything else stays as an advisory.
  // -------------------------------------------------------------------------
  const officialDrc = project.capture?.officialDrc;
  if (officialDrc) {
    const GEOMETRY_CODES = new Set([
      'DRC-CLR-01',
      'PCB-COLLIDE-01',
      'PCB-COURTYARD-01',
      'PCB-EDGE-01',
      'PCB-POUR-EDGE',
      'PCB-POUR-CLASH',
      'DFM-TRK-01',
      'DFM-VIA-02',
      // The editor's DRC owns these two: pad↔pin net sync (Netlist Error) and
      // silk-over-pad. Our versions depend on heuristic pad binding and
      // estimated text boxes, so they only produced noise.
      'CO-NET-02',
      'DFM-SILK-01',
      'DFM-ACUTE-01',
    ]);
    for (let i = findings.length - 1; i >= 0; i -= 1) {
      if (GEOMETRY_CODES.has(findings[i].code)) findings.splice(i, 1);
    }

    const DRC_LABELS: Record<string, string> = {
      'No Connection': '焊盘/过孔未连接到任何网络',
      'Netlist Error': 'PCB 与原理图网表不一致',
      Clearance: '安全间距不足',
      'Short Circuit': '不同网络短路',
      Short: '不同网络短路',
      'Trace Width': '走线宽度小于工艺能力',
      'Silk To Pad': '丝印压焊盘',
      'Through Hole Size': '过孔/通孔尺寸超工艺能力',
      'Board Outline': '板框异常',
      'Copper To Board Edge': '铜皮距板边过近',
      'Acute Angle': '走线锐角',
      'Annular Ring': '焊环不足',
    };
    const DRC_HINTS: Record<string, string> = {
      'No Connection':
        '这类通常出现在安装孔、测试点、定位柱焊盘或泪滴上——它们在设计上就不接网络。' +
        '如果确认如此，可在 PCB 里把这些焊盘/过孔的网络设为「无网络」（或勾选忽略），本条即消失；' +
        '如果是本该连接的引脚，说明该引脚漏连线或漏布线。',
    };

    for (const v of officialDrc.violations) {
      const label = DRC_LABELS[v.errorType] ?? `EDA 官方 DRC：${v.errorType}`;
      // "No Connection" is the editor's way of flagging unnetted pads/vias —
      // mounting holes, test points and teardrops live there by design, so it
      // is surfaced as a warning, not a hard error. Real rule breaks stay red.
      const severity: AuditFinding['severity'] = v.errorType === 'No Connection' ? 'warning' : 'error';
      findings.unshift({
        id: `drc-${officialDrc.document || 'pcb'}-${v.globalIndex || `${v.errorType}-${v.x}-${v.y}`}`,
        code: 'EDA-DRC-01',
        domain: 'DFM',
        severity,
        title: `${label}${v.objType ? `（${v.objType}）` : ''}`,
        description:
          `嘉立创EDA 官方 DRC 在「${officialDrc.document || 'PCB'}」报告：${label}` +
          `${v.ruleName ? `，规则组 ${v.ruleName}` : ''}` +
          `${typeof v.x === 'number' && typeof v.y === 'number' ? `，位置 (${v.x.toFixed(2)}, ${v.y.toFixed(2)}) mm` : ''}。` +
          `该结论直接来自 EDA 规则引擎，与编辑器 DRC 面板一致。` +
          `${DRC_HINTS[v.errorType] ? ` ${DRC_HINTS[v.errorType]}` : ''}`,
        affectedDesignators: [],
        affectedNets: [],
        location:
          typeof v.x === 'number' && typeof v.y === 'number'
            ? { view: 'pcb', x: v.x, y: v.y }
            : { view: 'pcb' },
        fixSuggestion:
          v.errorType === 'No Connection'
            ? '确认该焊盘/过孔是否本应联网；若是安装孔或工艺点，请在 PCB 中标记为「无网络」或加入 DRC 豁免列表。'
            : v.errorType === 'Netlist Error'
            ? '在 PCB 中执行「更新/导入网表」使器件连接与原理图一致，再重新运行 DRC。'
            : '按 DRC 面板提示调整间距/线宽/丝印后重新运行 DRC。',
        source: 'official',
        confidence: 'high',
      });
    }

    // Everything else is our own inference: label it, and never let an
    // advisory masquerade as a DRC error.
    const ADVISORY_CODES = new Set([
      'PCB-UNROUTED-01',
      'PCB-PWR-WIDTH',
      'PCB-POUR-NONE',
      'CO-DEC-03',
      'SI-ANT-01',
      'SI-PWR-02',
      'SI-DIFF-03',
      'DFM-SILK-01',
      'DFM-VIP-01',
      'DRC-HV-01',
      'PWR-TRK-CONSIST-01',
    ]);
    for (const f of findings) {
      if (f.source) continue;
      f.source = 'heuristic';
      f.confidence = 'low';
      if (f.domain === 'DFM' || f.domain === 'PCB_SI' || ADVISORY_CODES.has(f.code)) {
        f.severity = 'info';
      } else if (f.severity === 'error') {
        // Netlist/co-design checks stay meaningful, but the editor's DRC is
        // the only authority allowed to raise a hard error.
        f.severity = 'warning';
      }
    }
  }

  // ---------------------------------------------------------------------------
  // MFG-GATE-01: Production Deliverable Readiness Gate (BOM LCSC + Sch↔PCB Designators)
  // ---------------------------------------------------------------------------
  if (components.length > 0 && project.pcb.footprints.length > 0) {
    const isVirtualOrMech = (des: string) => /^(TP|FID|MH|LOGO|NT|GND|VCC)\d*$/i.test(des.trim());
    const schDesSet = new Set(
      components
        .map((c) => c.designator.trim().toUpperCase())
        .filter((d) => Boolean(d) && !isVirtualOrMech(d))
    );
    const pcbDesSet = new Set(
      project.pcb.footprints
        .map((fp) => fp.designator.trim().toUpperCase())
        .filter((d) => Boolean(d) && !isVirtualOrMech(d))
    );
    const missingInPcb = [...schDesSet].filter((d) => !pcbDesSet.has(d));
    const extraInPcb = [...pcbDesSet].filter((d) => !schDesSet.has(d));
    const validLcscComps = components.filter((c) => c.lcscPart && /^C\d{4,}$/i.test(c.lcscPart.trim()));
    const missingLcscComps = components.filter(
      (c) =>
        !isVirtualOrMech(c.designator) &&
        !(c.lcscPart && /^C\d{4,}$/i.test(c.lcscPart.trim()))
    );

    const conflicts=components.filter(c=>c.supplierConflict);
    const mfgIssues: string[] = conflicts.map(c=>c.supplierConflict!);
    if (missingInPcb.length > 0) {
      mfgIssues.push(`原理图有 ${missingInPcb.length} 个位号缺失 PCB 封装（${missingInPcb.slice(0, 6).join(', ')}）`);
    }
    if (extraInPcb.length > 0) {
      mfgIssues.push(`PCB 有 ${extraInPcb.length} 个孤立封装未在原理图 BOM 登记（${extraInPcb.slice(0, 6).join(', ')}）`);
    }
    if (validLcscComps.length > 0 && missingLcscComps.length > 0) {
      mfgIssues.push(
        `BOM 中有 ${missingLcscComps.length} 个器件缺少有效立创商城 C 编号（${missingLcscComps
          .slice(0, 6)
          .map((c) => c.designator)
          .join(', ')}），SMT 贴片无法自动匹配料号`
      );
    }

    if (mfgIssues.length > 0) {
      findings.push({
        id: 'mfg-gate-01-readiness',
        code: 'MFG-GATE-01',
        domain: 'DFM',
        severity: 'warning',
        title: `生产交付门禁未就绪（${mfgIssues.length} 项 BOM/位号一致性缺口）`,
        description: `${mfgIssues.join('；')}。导出 Gerber / BOM / 坐标文件前必须补齐位号与 LCSC 料号绑定。`,
        affectedDesignators: [
          ...new Set([
            ...missingInPcb,
            ...extraInPcb,
            ...conflicts.map(c=>c.designator),
            ...missingLcscComps.map((c) => c.designator),
          ]),
        ].slice(0, 12),
        affectedNets: [],
        fixSuggestion:
          '核对原理图与 PCB 位号一一对应（执行 importChanges），为全部贴片器件绑定真实立创商城 C 编号，并使用验证导出核对 BOM / PnP / Gerber 7 层完整度。',
      });
    }
  }

  // SI-DIFF-SKEW-01 & SI-4L-STACK-01: Differential pair skew/layer match & 4-layer inner plane split audit
  findings.push(...auditFourLayerAndDiffPairs(project));

  // PCB-VIA-LIMIT-01, SI-NO-VIA-01, DFM-TRK-PAD-01, DFM-SILK-SPEC-01: JLCEDA Primary Layout Exam deterministic checks
  findings.push(...auditExamLayoutRubric(project));

  const seenFindingIds = new Map<string, number>();
  for (const f of findings) {
    const count = seenFindingIds.get(f.id) ?? 0;
    seenFindingIds.set(f.id, count + 1);
    if (count > 0) {
      f.id = `${f.id}#${count + 1}`;
    }
  }

  return findings;
}

export function evaluateGeometryMetrics(project: EdaProject, findings: AuditFinding[]): GeometryMetrics {
  const buckFindings = findings.filter((f) => f.code === 'SI-PWR-02');
  const decFindings = findings.filter((f) => f.code === 'CO-DEC-03');
  const diffFindings = findings.filter((f) => f.code === 'SI-DIFF-03');

  const components = project.schematic.components;
  const footprints = project.pcb.footprints;

  const netPins = new Map<string, SchematicComponent[]>();
  for (const comp of components) {
    for (const pin of comp.pins) {
      if (!pin.net) continue;
      const list = netPins.get(pin.net) ?? [];
      list.push(comp);
      netPins.set(pin.net, list);
    }
  }

  let buckLoopCount = 0;
  let maxBuckLoopDistMm: number | null = null;
  for (const pwrComp of components.filter((c) => c.category === 'POWER')) {
    const swPin = pwrComp.pins.find((p) => {
      const pn = p.name.toUpperCase();
      const nn = (p.net ?? '').toUpperCase();
      return pn === 'SW' || pn === 'LX' || pn === 'PH' || /^(SW|LX|PH)(_|$|\d)/.test(nn);
    });
    if (!swPin?.net) continue;
    const indPeer = (netPins.get(swPin.net) ?? []).find(
      (c) => c.id !== pwrComp.id && (/^L\d+/i.test(c.designator) || c.name.toUpperCase().includes('IND'))
    );
    if (!indPeer) continue;
    const pwrFp = footprints.find((f) => f.designator === pwrComp.designator);
    const indFp = footprints.find((f) => f.designator === indPeer.designator);
    if (pwrFp && indFp) {
      buckLoopCount++;
      const d = Number(distMm(pwrFp.x, pwrFp.y, indFp.x, indFp.y).toFixed(2));
      maxBuckLoopDistMm = maxBuckLoopDistMm === null ? d : Math.max(maxBuckLoopDistMm, d);
    }
  }

  let decouplingCount = 0;
  let maxDecouplingDistMm: number | null = null;
  for (const ic of components.filter((c) => c.category === 'MCU' || c.category === 'SENSOR' || c.category === 'POWER')) {
    const icFp = footprints.find((f) => f.designator === ic.designator);
    if (!icFp) continue;
    const seenRails = new Set<string>();
    for (const pwrPin of ic.pins.filter((p) => isPowerRailName(p.net))) {
      if (!pwrPin.net || seenRails.has(pwrPin.net)) continue;
      seenRails.add(pwrPin.net);
      const caps = (netPins.get(pwrPin.net) ?? []).filter(
        (c) => c.category === 'PASSIVE' && /^C\d+/i.test(c.designator) && c.pins.some((p) => isGroundNet(p.net))
      );
      let minDist = Infinity;
      for (const cap of caps) {
        const capFp = footprints.find((f) => f.designator === cap.designator);
        if (capFp) minDist = Math.min(minDist, distMm(icFp.x, icFp.y, capFp.x, capFp.y));
      }
      if (minDist < Infinity) {
        decouplingCount++;
        const rounded = Number(minDist.toFixed(2));
        maxDecouplingDistMm = maxDecouplingDistMm === null ? rounded : Math.max(maxDecouplingDistMm, rounded);
      }
    }
  }

  // Fast 2D spatial grid for minTrackClearanceMm (avoids O(N^2) 45s stall on 2,000+ track boards)
  const tracks = project.pcb.tracks;
  let minTrackClearanceMm: number | null = null;
  const M_CELL = 2.0;
  const mGrid = new Map<string, number[]>();
  const mBB = tracks.map((t) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of t.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const pad = t.widthMm / 2 + 1.0;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  });
  for (let i = 0; i < tracks.length; i++) {
    const bb = mBB[i];
    if (!Number.isFinite(bb.minX)) continue;
    const x0 = Math.floor(bb.minX / M_CELL), x1 = Math.floor(bb.maxX / M_CELL);
    const y0 = Math.floor(bb.minY / M_CELL), y1 = Math.floor(bb.maxY / M_CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = `${tracks[i].layer}:${cx},${cy}`;
        let b = mGrid.get(k);
        if (!b) { b = []; mGrid.set(k, b); }
        b.push(i);
      }
    }
  }
  const mChecked = new Set<string>();
  for (const bucket of mGrid.values()) {
    for (let bi = 0; bi < bucket.length; bi++) {
      const i = bucket[bi];
      const tA = tracks[i];
      const bbA = mBB[i];
      for (let bj = bi + 1; bj < bucket.length; bj++) {
        const j = bucket[bj];
        const tB = tracks[j];
        if (tA.net === tB.net) continue;
        const pk = i < j ? `${i}:${j}` : `${j}:${i}`;
        if (mChecked.has(pk)) continue;
        mChecked.add(pk);
        const bbB = mBB[j];
        if (bbA.maxX < bbB.minX || bbB.maxX < bbA.minX || bbA.maxY < bbB.minY || bbB.maxY < bbA.minY) continue;
        for (let sa = 1; sa < tA.points.length; sa++) {
          for (let sb = 1; sb < tB.points.length; sb++) {
            const centerDist = segmentToSegmentDist(tA.points[sa - 1], tA.points[sa], tB.points[sb - 1], tB.points[sb]);
            const clr = Math.max(0, centerDist - (tA.widthMm + tB.widthMm) / 2);
            minTrackClearanceMm = minTrackClearanceMm === null ? Number(clr.toFixed(3)) : Math.min(minTrackClearanceMm, Number(clr.toFixed(3)));
          }
        }
      }
    }
  }

  const lenByNet = new Map<string, number>();
  for (const trk of tracks) {
    lenByNet.set(trk.net, (lenByNet.get(trk.net) ?? 0) + computeTrackLengthMm(trk));
  }
  for (const arc of project.pcb.arcs ?? []) {
    lenByNet.set(arc.net, (lenByNet.get(arc.net) ?? 0) + arc.arcLengthMm);
  }
  let diffPairMaxSkewMm: number | null = null;
  for (const net of lenByNet.keys()) {
    const u = net.toUpperCase();
    const mate = u.endsWith('_DP')
      ? net.slice(0, -3) + '_DM'
      : u.endsWith('_P')
      ? net.slice(0, -2) + '_N'
      : u === 'CAN_H'
      ? 'CAN_L'
      : null;
    if (mate && lenByNet.has(mate)) {
      const lenA = lenByNet.get(net) ?? 0;
      const lenB = lenByNet.get(mate) ?? 0;
      const skew = Number(Math.abs(lenA - lenB).toFixed(2));
      diffPairMaxSkewMm = diffPairMaxSkewMm === null ? skew : Math.max(diffPairMaxSkewMm, skew);
    }
  }

  // Penalties are capped and per-item weight is modest: a board with six
  // official DRC violations is "needs a look", not "10/100".
  const errPenalty = Math.min(60, findings.filter((f) => f.severity === 'error').length * 3);
  const warnPenalty = Math.min(
    25,
    (findings.filter((f) => f.severity === 'warning').length + buckFindings.length + decFindings.length + diffFindings.length) * 2
  );
  const layoutScore = Math.max(15, Math.min(100, 100 - errPenalty - warnPenalty));

  return {
    layoutScore,
    buckLoopCount,
    maxBuckLoopDistMm,
    decouplingCount,
    maxDecouplingDistMm,
    diffPairMaxSkewMm,
    minTrackClearanceMm,
  };
}

export function evaluateBoardSelfReview(
  project: EdaProject,
  customSkill?: CustomSkillProfile | null
): {
  metrics: BoardSelfReviewMetrics;
  findings: AuditFinding[];
} {
  const findings = runCoDesignAudit(project, customSkill);
  const geom = evaluateGeometryMetrics(project, findings);

  const unroutedNets = findings
    .filter((f) => f.code === 'PCB-UNROUTED-01')
    .flatMap((f) => f.affectedNets);
  const thinPowerTracks = Array.from(
    project.pcb.tracks
      .filter((trk) => isHighCurrentNet(trk.net) && trk.widthMm < defaultTrackWidthOf(project) - 0.002)
      // One entry per net: a rail is split into hundreds of segments, and
      // counting each segment dragged every real board's score down to 10/100.
      .reduce((acc, t) => {
        acc.set(t.net, Math.min(acc.get(t.net) ?? Infinity, t.widthMm));
        return acc;
      }, new Map<string, number>())
      .entries()
  ).map(([net, widthMm]) => ({ net, widthMm: Number(widthMm.toFixed(3)) }));

  const footprintCollisions = findings
    .filter((f) => f.code === 'PCB-COLLIDE-01')
    .map((f) => ({
      a: f.affectedDesignators[0] ?? '?',
      b: f.affectedDesignators[1] ?? '?',
      layer: 'SAME',
    }));

  const boardEdgeViolations: Array<{ target: string; clearanceMm: number }> = [];
  const bw = project.board.widthMm;
  const bh = project.board.heightMm;
  for (const fp of project.pcb.footprints) {
    const isEdgeConnector =
      fp.package.toUpperCase().includes('USB') ||
      fp.package.toUpperCase().includes('TYPE-C') ||
      fp.designator.toUpperCase().startsWith('J');
    if (isEdgeConnector) continue;
    const minEdge = Math.min(
      fp.x - fp.width / 2,
      bw - (fp.x + fp.width / 2),
      fp.y - fp.height / 2,
      bh - (fp.y + fp.height / 2)
    );
    if (minEdge < 0.3) {
      boardEdgeViolations.push({ target: fp.designator, clearanceMm: Number(minEdge.toFixed(2)) });
    }
  }

  const powerRailsWithoutSource = findings
    .filter((f) => f.code === 'SCH-PWR-SRC')
    .flatMap((f) => f.affectedNets);
  const powerRailsWithoutDecoupling = findings
    .filter((f) => f.code === 'SCH-CAP-01')
    .flatMap((f) => f.affectedNets);
  const crystalsWithoutLoadCaps = findings
    .filter((f) => f.code === 'SCH-XTAL-01')
    .flatMap((f) => f.affectedDesignators);

  const boardArea = Math.max(1, bw * bh);
  const topPourArea = project.pcb.zones
    .filter((z) => z.layer === 'TOP')
    .reduce((sum, z) => sum + Math.max(0, z.width * z.height), 0);
  const bottomPourArea = project.pcb.zones
    .filter((z) => z.layer === 'BOTTOM')
    .reduce((sum, z) => sum + Math.max(0, z.width * z.height), 0);

  const topPourCoveragePct = Number(Math.min(100, (topPourArea / boardArea) * 100).toFixed(1));
  const bottomPourCoveragePct = Number(Math.min(100, (bottomPourArea / boardArea) * 100).toFixed(1));
  const hasGndPour = project.pcb.zones.some((z) => ['GND', 'PGND', 'AGND'].includes(z.net.toUpperCase()));

  const zoneConflicts: Array<{ zoneA: string; zoneB: string; netA: string; netB: string; layer: string }> = [];
  for (let i = 0; i < project.pcb.zones.length; i++) {
    for (let j = i + 1; j < project.pcb.zones.length; j++) {
      const za = project.pcb.zones[i];
      const zb = project.pcb.zones[j];
      // A zone whose outline the editor could not serialise falls back to the
      // full board box; comparing that box would fake an overlap with anything.
      if (za.geometryEstimated || zb.geometryEstimated) continue;
      if (za.layer !== zb.layer || za.net === zb.net) continue;
      const ox = Math.min(za.x + za.width, zb.x + zb.width) - Math.max(za.x, zb.x);
      const oy = Math.min(za.y + za.height, zb.y + zb.height) - Math.max(za.y, zb.y);
      if (ox > 0 && oy > 0) {
        zoneConflicts.push({ zoneA: za.id, zoneB: zb.id, netA: za.net, netB: zb.net, layer: za.layer });
      }
    }
  }

  const schErrs = findings.filter((f) => (f.domain === 'ERC' || f.domain === 'DATASHEET') && f.severity === 'error').length;
  const schWarns = findings.filter((f) => (f.domain === 'ERC' || f.domain === 'DATASHEET') && f.severity === 'warning').length;
  const schematicScore = Math.max(10, Math.min(100, 100 - schErrs * 18 - schWarns * 7));

  const routingScore = Math.max(
    10,
    Math.min(
      100,
      100 -
        unroutedNets.length * 16 -
        thinPowerTracks.length * 6 -
        findings.filter((f) => f.code === 'DFM-TRK-01' || f.code === 'SI-PWR-02' || f.code === 'SI-DIFF-03').length * 8
    )
  );

  const drcClrErrs = findings.filter((f) => f.code === 'DRC-CLR-01').length;
  // When the editor's own DRC ran, that verdict is the only thing that may
  // lower this score: our courtyard/edge geometry is inferred and was scoring
  // perfectly good boards at 10/100.
  const officialViolationCount = project.capture?.officialDrc?.violations.length ?? 0;
  const clearanceScore = project.capture?.officialDrc
    ? Math.max(10, Math.min(100, 100 - officialViolationCount * 6))
    : Math.max(
        10,
        Math.min(100, 100 - footprintCollisions.length * 22 - drcClrErrs * 16 - boardEdgeViolations.length * 8)
      );

  const keepoutClash = findings.filter((f) => f.code === 'SI-ANT-01').length;
  const pourEdgeWarns = findings.filter((f) => f.code === 'PCB-POUR-EDGE').length;
  const pourScore = Math.max(
    10,
    Math.min(
      100,
      100 - (hasGndPour ? 0 : 25) - zoneConflicts.length * 28 - keepoutClash * 22 - pourEdgeWarns * 8
    )
  );

  const examRubric = evaluateExamRubricScore(project, findings);

  return {
    metrics: {
      schematicScore,
      routingScore,
      clearanceScore,
      pourScore,
      unroutedNets,
      thinPowerTracks,
      footprintCollisions,
      boardEdgeViolations,
      powerRailsWithoutSource,
      powerRailsWithoutDecoupling,
      crystalsWithoutLoadCaps,
      topPourCoveragePct,
      bottomPourCoveragePct,
      zoneConflicts,
      hasGndPour,
      minTrackClearanceMm: geom.minTrackClearanceMm,
      examRubric,
    },
    findings,
  };
}

export interface RuleCatalogEntry {
  code: string;
  domain: AuditFinding['domain'];
  severity: AuditFinding['severity'];
  title: string;
  /** Deterministic evidence the rule needs (netlist / geometry / datasheet / silk). */
  basis: string;
  /** Extra data that must be captured for the rule to run at all. */
  requiresData?: string;
  autoFix: boolean;
}

/**
 * Self-describing rule catalog so agents can discover coverage instead of
 * guessing rule codes (`GET /api/v1/rules`, MCP `lceda_list_rules`).
 */
export const RULE_CATALOG: RuleCatalogEntry[] = [
  { code: 'ERC-001', domain: 'ERC', severity: 'error', title: '单端悬空网络（含 EN/NRST 高危）', basis: 'netlist', autoFix: true },
  { code: 'ERC-PWR-04', domain: 'ERC', severity: 'error', title: '同一网络多个 POWER_OUT 驱动源', basis: 'netlist + pin electrical type', autoFix: false },
  { code: 'ERC-PP-01', domain: 'ERC', severity: 'warning', title: '疑似推挽输出冲突（≥2 个 OUTPUT 同网）', basis: 'netlist + pin electrical type', autoFix: false },
  { code: 'ERC-NC-01', domain: 'DATASHEET', severity: 'error', title: '关键引脚被标记 NC', basis: 'netlist + pin names', autoFix: false },
  { code: 'ERC-RAIL-SHORT-01', domain: 'ERC', severity: 'error', title: '不同电压域电源轨短接', basis: 'netlist + pin names', autoFix: false },
  { code: 'ERC-TYPEC-01', domain: 'ERC', severity: 'error', title: 'Type-C CC1/CC2 缺少 5.1kΩ 下拉', basis: 'netlist + connector recognition', autoFix: true },
  { code: 'ERC-I2C-02', domain: 'ERC', severity: 'warning', title: 'I2C 总线缺少上拉电阻', basis: 'netlist', autoFix: true },
  { code: 'ERC-USB-03', domain: 'ERC', severity: 'error', title: 'USB D+/D- 极性交叉错连', basis: 'netlist', autoFix: true },
  { code: 'ERC-LEVEL-01', domain: 'ERC', severity: 'warning', title: '跨电压域信号直连', basis: 'netlist + rail inference', autoFix: false },
  { code: 'DS-PWR-01', domain: 'DATASHEET', severity: 'error', title: '反馈分压实际输出偏离标称 > 4%', basis: 'netlist + Vref', requiresData: 'datasheet.vrefVolts', autoFix: true },
  { code: 'DS-ABS-02', domain: 'DATASHEET', severity: 'error', title: '电源轨超过下游器件绝对最大额定值', basis: 'netlist + absMax', requiresData: 'datasheet.absMaxRatings', autoFix: false },
  { code: 'DS-PIN-01', domain: 'DATASHEET', severity: 'error', title: '手册关键引脚未连接', basis: 'netlist + pinRules', requiresData: 'datasheet.pinRules', autoFix: false },
  { code: 'SCH-PWR-SRC', domain: 'ERC', severity: 'error', title: '电源轨缺少来源', basis: 'netlist', autoFix: false },
  { code: 'SCH-CAP-01', domain: 'ERC', severity: 'warning', title: '电源轨缺少去耦电容', basis: 'netlist', autoFix: true },
  { code: 'SCH-XTAL-01', domain: 'ERC', severity: 'warning', title: '晶振缺少负载电容', basis: 'netlist', autoFix: false },
  { code: 'PWR-BUCK-CAP', domain: 'ERC', severity: 'warning', title: 'Buck 自举/输入电容缺失', basis: 'netlist', autoFix: false },
  { code: 'CO-SYNC-01', domain: 'CO_DESIGN', severity: 'error', title: '原理图器件在 PCB 缺少封装', basis: 'schematic + pcb', autoFix: false },
  { code: 'CO-NET-02', domain: 'CO_DESIGN', severity: 'error', title: '焊盘网络与原理图不一致', basis: 'schematic + pcb pads', requiresData: 'pcb.footprints[].pads[].net', autoFix: false },
  { code: 'CO-SYNC-03', domain: 'CO_DESIGN', severity: 'warning', title: 'PCB 存在孤立封装', basis: 'schematic + pcb', autoFix: false },
  { code: 'CO-DEC-03', domain: 'CO_DESIGN', severity: 'warning', title: '去耦电容距电源引脚过远', basis: 'geometry', autoFix: true },
  { code: 'SI-ANT-01', domain: 'PCB_SI', severity: 'error', title: '天线/高压净空区被铺铜侵入', basis: 'geometry', autoFix: true },
  { code: 'SI-PWR-02', domain: 'PCB_SI', severity: 'warning', title: 'Buck 开关热环路过大', basis: 'geometry', autoFix: true },
  { code: 'SI-DIFF-03', domain: 'PCB_SI', severity: 'warning', title: '差分对长度偏差超限（默认 0.5mm，高速 Skill 收紧至 0.15mm）', basis: 'geometry', autoFix: false },
  { code: 'DRC-CLR-01', domain: 'DFM', severity: 'error', title: '同层异网走线净间距不足', basis: 'geometry', autoFix: false },
  { code: 'DFM-TRK-01', domain: 'DFM', severity: 'error', title: '线宽低于工艺下限', basis: 'geometry', autoFix: true },
  { code: 'DFM-VIA-02', domain: 'DFM', severity: 'error', title: '过孔孔径/焊环低于工艺下限', basis: 'geometry', autoFix: true },
  { code: 'DFM-SILK-01', domain: 'DFM', severity: 'warning', title: '丝印压焊盘', basis: 'silk + pads', requiresData: 'pcb.silkTexts', autoFix: false },
  { code: 'PCB-COURTYARD-01', domain: 'DFM', severity: 'warning', title: '封装装配间距 < 0.25mm', basis: 'geometry', autoFix: false },
  { code: 'PCB-UNROUTED-01', domain: 'DFM', severity: 'warning', title: '存在未布线的网络', basis: 'schematic + pcb tracks', autoFix: false },
  { code: 'PCB-PWR-WIDTH', domain: 'DFM', severity: 'warning', title: '电源走线宽度不足以承载电流', basis: 'geometry + IPC-2221', autoFix: true },
  { code: 'PCB-COLLIDE-01', domain: 'DFM', severity: 'error', title: '封装物理重叠', basis: 'geometry', autoFix: false },
  { code: 'PCB-EDGE-01', domain: 'DFM', severity: 'error', title: '器件/走线越过板框', basis: 'geometry', autoFix: false },
  { code: 'PCB-POUR-NONE', domain: 'DFM', severity: 'warning', title: '缺少 GND 铺铜', basis: 'geometry', autoFix: true },
  { code: 'PCB-POUR-EDGE', domain: 'DFM', severity: 'warning', title: '铺铜距板边过近', basis: 'geometry', autoFix: false },
  { code: 'PCB-POUR-CLASH', domain: 'DFM', severity: 'error', title: '不同网络铺铜冲突', basis: 'geometry', autoFix: false },
  {
    code: 'EDA-DRC-01',
    domain: 'DFM',
    severity: 'error',
    title: 'EDA 官方 DRC 违规项',
    basis: 'editor DRC engine (pcb_Drc.checkDetailed)',
    autoFix: false,
  },
  { code: 'ERC-BJT-01', domain: 'ERC', severity: 'warning', title: '三极管基极直连 MCU 引脚缺少限流电阻', basis: 'netlist', autoFix: false },
  { code: 'DFM-ACUTE-01', domain: 'DFM', severity: 'warning', title: '走线存在 <75° 锐角拐弯（酸角/阻抗突变）', basis: 'geometry', autoFix: false },
  { code: 'DFM-VIP-01', domain: 'DFM', severity: 'warning', title: '非盘中孔工艺小封装焊盘内直接打过孔（漏锡/立碑）', basis: 'geometry + pads', autoFix: false },
  { code: 'DRC-HV-01', domain: 'DFM', severity: 'error', title: '高压网络爬电距离/电气间隙不足（IEC 60664-1）', basis: 'geometry + netlist', autoFix: false },
  { code: 'DFM-SKILL-01', domain: 'DFM', severity: 'warning', title: '违反激活定制 Skill 工艺与板框/层数约束', basis: 'geometry + custom_skill', autoFix: false },
  { code: 'PWR-TRK-CONSIST-01', domain: 'DFM', severity: 'warning', title: '同一电源网络走线存在显著细颈（线宽不一致）', basis: 'geometry', autoFix: false },
  { code: 'DFM-RIGHT-01', domain: 'DFM', severity: 'warning', title: '走线存在 90° 直角硬折拐弯', basis: 'geometry', autoFix: false },
  { code: 'DFM-DIAG-01', domain: 'DFM', severity: 'warning', title: '存在超过 3mm 的长距离斜线走线', basis: 'geometry', autoFix: false },
  { code: 'DFM-STUB-01', domain: 'DFM', severity: 'warning', title: '存在短于 0.5mm 的碎线段', basis: 'geometry', autoFix: false },
  { code: 'DFM-DEAD-01', domain: 'DFM', severity: 'error', title: '走线端点悬空（死端线头）', basis: 'geometry + pads', autoFix: false },
  { code: 'DFM-TEE-01', domain: 'DFM', severity: 'warning', title: '同层同网走线存在 T 型分叉', basis: 'geometry', autoFix: false },
  { code: 'DFM-CROSS-01', domain: 'DFM', severity: 'warning', title: '走线穿过两脚器件两焊盘中心（器件内部走线）', basis: 'geometry + pads', autoFix: false },
  { code: 'DFM-REDUNDANT-01', domain: 'DFM', severity: 'warning', title: '同层同网存在冗余并行重复走线', basis: 'geometry', autoFix: false },
  { code: 'SI-GUARD-01', domain: 'PCB_SI', severity: 'warning', title: '晶振区域缺少 GND 包地过孔阵列', basis: 'geometry + netlist', autoFix: false },
  { code: 'SI-DIFF-SKEW-01', domain: 'PCB_SI', severity: 'warning', title: '差分对等长偏差超限或跨层不一致（USB/CAN/ETH/MIPI）', basis: 'geometry + netlist', autoFix: false },
  { code: 'SI-4L-STACK-01', domain: 'PCB_SI', severity: 'warning', title: '四层板内电层参考平面缺失或高速线跨分割风险', basis: 'layers + zones + geometry', autoFix: false },
  { code: 'MFG-GATE-01', domain: 'DFM', severity: 'warning', title: '生产交付门禁（Gerber/BOM/PnP 位号与 LCSC 料号一致性）', basis: 'bom + footprints + manufacture deliverables', autoFix: false },
  { code: 'PCB-VIA-LIMIT-01', domain: 'DFM', severity: 'warning', title: '同一信号网络过孔数量超限（> 2 个/网，嘉立创认证规范）', basis: 'geometry + vias', autoFix: false },
  { code: 'SI-NO-VIA-01', domain: 'PCB_SI', severity: 'error', title: '关键高速/通信/时钟网络（USB/UART/晶振）违规换层或打孔', basis: 'geometry + vias + tracks', autoFix: false },
  { code: 'DFM-TRK-PAD-01', domain: 'DFM', severity: 'warning', title: '导线宽度大于所连焊盘宽度（嘉立创工艺扣分项）', basis: 'geometry + pads', autoFix: false },
  { code: 'DFM-SILK-SPEC-01', domain: 'DFM', severity: 'warning', title: '丝印工艺违背（字高 < 45mil / 顶层朝向 > 2 种 / 丝印重叠）', basis: 'silk', requiresData: 'pcb.silkTexts', autoFix: false },
  { code: 'SCH-LAYOUT-OVERFLOW-01', domain: 'ERC', severity: 'warning', title: '原理图器件越出 Bento 分区蓝框或符号互相重叠', basis: 'schematic geometry', requiresData: 'schematic.components[].pinBounds', autoFix: false },
  { code: 'SCH-MPN-CLUTTER-01', domain: 'ERC', severity: 'warning', title: '原理图阻容/接插件暴露冗长 12+ 位厂家料号（未清洗工程值）', basis: 'schematic attributes', requiresData: 'schematic.components[].visibleLabels', autoFix: false },
  { code: 'SCH-GND-ORIENT-01', domain: 'ERC', severity: 'warning', title: '原理图 GND 符号侧向/倒立或过近堆叠碰撞', basis: 'schematic flags', requiresData: 'schematic.netFlags', autoFix: false },
  { code: 'SCH-PIN-WIRE-SHORT-01', domain: 'ERC', severity: 'error', title: '原理图正交导线直穿异网引脚端点（管脚列隐性短接）', basis: 'schematic geometry + netlist', requiresData: 'schematic.components[].pins[].x', autoFix: false },
  { code: 'SCH-TOPOLOGY-STUB-01', domain: 'ERC', severity: 'warning', title: '原理图纯水平陈列+短桩堆砌（缺少 Bento 分区与竖直阻容拓扑）', basis: 'schematic geometry', requiresData: 'schematic.components[].rotation', autoFix: false },
];

export function getRuleCatalog(): RuleCatalogEntry[] {
  return RULE_CATALOG;
}

export function runCoDesignAuditWithReport(
  project: EdaProject,
  snapshotId = 'live-snapshot',
  customSkill?: CustomSkillProfile | null
): AuditReportBundle {
  const findings = runCoDesignAudit(project, customSkill).map((f) => ({
    ...f,
    evidenceRefs: f.evidenceRefs ?? [
      {
        sourceType: 'audit_rule' as const,
        sourceId: f.code,
        label: `规则 ${f.code} (${f.domain})`,
      },
      ...f.affectedDesignators.slice(0, 2).map((d) => ({
        sourceType: 'schematic_net' as const,
        sourceId: d,
        label: `器件 ${d}`,
      })),
    ],
  }));

  const geometryMetrics = evaluateGeometryMetrics(project, findings);

  const coverageSummary: AuditCoverageItem[] = [
    {
      area: '原理图 ERC 与电源极性/冲突校验',
      status: 'covered',
      method: '确定性网表拓扑图检查',
      note: '覆盖单端悬空、EN/NRST、NC 关键引脚、多驱动源冲突、推挽冲突、电源轨短接、I2C 上拉与 USB DP/DM 反接。',
    },
    {
      area: 'Datasheet Vref 分压与极限耐压校核',
      status: project.datasheets.length > 0 ? 'covered' : 'partially_covered',
      method: '公式与 AbsMax 规则绑定',
      note: project.datasheets.length > 0 ? `已挂载 ${project.datasheets.length} 份器件手册参数。` : '尚未绑定 Datasheet，仅执行通用网络校验。',
    },
    {
      area: 'PCB 间距 DRC 与嘉立创 DFM 工艺',
      status: 'covered',
      method: '二维线段几何间距 + 工艺阈值',
      note: '精确计算同层异网络线距、最小线宽与过孔孔径/焊环宽度。',
    },
    {
      area: '去耦距离、Buck 热环路与差分等长',
      status: 'partially_covered',
      method: '几何质心距与走线总长评估',
      note: '提供量化距离与长度偏差指标，不替代三维电磁场提取与回流平面阻抗分析。',
    },
    {
      area: '丝印压焊盘与装配可制造性',
      status: (project.pcb.silkTexts?.length ?? 0) > 0 ? 'covered' : 'not_covered',
      method: '丝印包围盒与焊盘矩形交叠计算',
      note:
        (project.pcb.silkTexts?.length ?? 0) > 0
          ? `已采集 ${project.pcb.silkTexts?.length} 条丝印文字，执行 DFM-SILK-01 检查。`
          : '未采集到丝印数据：请在「CLI 与 MCP」页重新捕获实时工程以启用 DFM-SILK-01。',
    },
    {
      area: '电源环路稳定性、SPICE 瞬态与 EMC/热仿真',
      status: 'not_covered',
      method: '未内置电路仿真引擎',
      note: '嘉立创EDA专业版及当前内核不执行 SPICE 仿真，复杂模拟/电源需在外部 ngspice 或实测中验证。',
    },
    ...(customSkill
      ? [
          {
            area: `定制 Skill 工艺约束 (${customSkill.name})`,
            status: 'covered' as const,
            method: `${customSkill.fabConstraints.boardLayers}层板 · ${customSkill.fabConstraints.minTraceMm}mm/${customSkill.fabConstraints.minSpaceMm}mm`,
            note: `已生效 ${customSkill.customRules.filter((r) => r.enabled).length} 条定制硬件规则与工艺阈值校验。`,
          },
        ]
      : []),
  ];

  const examRubric = evaluateExamRubricScore(project, findings);

  return {
    snapshotId,
    verificationScope: 'rule_based_only',
    disclaimer: '本报告基于确定性规则合规检查与几何指标评估，不替代 SPICE 瞬态/环路仿真、热分析与 EMC 实测验证。',
    coverageSummary,
    geometryMetrics,
    examRubric,
    findings,
  };
}

export function detectRuleConflicts(rules: CustomSkillRule[]): RuleConflict[] {
  const conflicts: RuleConflict[] = [];
  const enabled = rules.filter((r) => r.enabled);
  const extractNumbers = (txt: string) => txt.match(/\d+(?:\.\d+)?\s*(?:mm|mil|kω|k|ω|uf|nf|v|a|oz)/gi) ?? [];

  for (let i = 0; i < enabled.length; i++) {
    for (let j = i + 1; j < enabled.length; j++) {
      const a = enabled[i];
      const b = enabled[j];
      const sameCategory = a.category === b.category;
      const titleOverlap =
        a.title.toLowerCase() === b.title.toLowerCase() ||
        (sameCategory && a.title.length >= 4 && b.title.includes(a.title.slice(0, 4)));

      if (!titleOverlap) continue;

      const aBan = /禁止|严禁|不可|不得/.test(a.ruleText);
      const bAllow = /允许|必须启用|建议保留/.test(b.ruleText);
      const bBan = /禁止|严禁|不可|不得/.test(b.ruleText);
      const aAllow = /允许|必须启用|建议保留/.test(a.ruleText);
      const numsA = extractNumbers(a.ruleText);
      const numsB = extractNumbers(b.ruleText);
      const numA0 = numsA[0];
      const numB0 = numsB[0];
      const numericMismatch = Boolean(numA0 && numB0 && numA0.toLowerCase() !== numB0.toLowerCase());

      if ((aBan && bAllow) || (bBan && aAllow) || numericMismatch || a.severity !== b.severity) {
        conflicts.push({
          ruleAId: a.id,
          ruleBId: b.id,
          title: `${a.title} ↔ ${b.title}`,
          reason: numericMismatch
            ? `数值参数存在差异 (${numA0} vs ${numB0})`
            : (aBan && bAllow) || (bBan && aAllow)
            ? '存在禁止与允许类的相反约束'
            : `同目标规则严重等级不一致 (${a.severity} vs ${b.severity})`,
        });
      }
    }
  }
  return conflicts;
}

export function applyDesignPatch(project: EdaProject, patch: DesignPatchAction): EdaProject {
  const next: EdaProject = structuredClone(project);
  const { changes } = patch;

  if (changes.updateComponentValue) {
    const { designator, newValue, newLcscPart } = changes.updateComponentValue;
    for (const c of next.schematic.components) {
      if (c.designator === designator) {
        c.value = newValue;
        if (newLcscPart) c.lcscPart = newLcscPart;
      }
    }
    for (const f of next.pcb.footprints) {
      if (f.designator === designator) {
        f.name = newValue;
      }
    }
  }

  if (changes.swapPins) {
    const { designator, pinA, pinB } = changes.swapPins;
    const comp = next.schematic.components.find((c) => c.designator === designator);
    if (comp) {
      const pA = comp.pins.find((p) => p.number === pinA);
      const pB = comp.pins.find((p) => p.number === pinB);
      if (pA && pB) {
        const tmp = pA.net;
        pA.net = pB.net;
        pB.net = tmp;
      }
    }
  }

  if (changes.addPullupResistors) {
    const { net, rail, value, designator } = changes.addPullupResistors;
    if (!next.schematic.components.some((c) => c.designator === designator)) {
      const anchor = next.schematic.components.find((c) => c.pins.some((p) => p.net === net));
      const newComp: SchematicComponent = {
        id: `sch-${designator.toLowerCase()}`,
        designator,
        name: 'RES_0603',
        value,
        lcscPart: value === '10k' ? 'C25804' : 'C23162',
        footprint: 'R0603',
        category: 'PASSIVE',
        x: (anchor?.x ?? 300) + 120,
        y: (anchor?.y ?? 200) - 45,
        width: 56,
        height: 26,
        pins: [
          { number: '1', name: '1', type: 'POWER_IN', net: rail },
          { number: '2', name: '2', type: 'IO', net },
        ],
      };
      next.schematic.components.push(newComp);
      next.pcb.footprints.push({
        id: `pcb-${designator.toLowerCase()}`,
        designator,
        name: value,
        package: 'R0603',
        x: Math.max(5, next.board.widthMm - 10),
        y: 12,
        rotation: 0,
        layer: 'TOP',
        width: 1.8,
        height: 1.1,
        pads: [
          { number: '1', net: rail, x: -0.75, y: 0, width: 0.8, height: 0.9, shape: 'rect' },
          { number: '2', net, x: 0.75, y: 0, width: 0.8, height: 0.9, shape: 'rect' },
        ],
      });
    }
  }

  if (changes.addComponent) {
    if (!next.schematic.components.some((c) => c.designator === changes.addComponent!.designator)) {
      next.schematic.components.push(changes.addComponent);
    }
  }

  if (changes.addFootprint) {
    if (!next.pcb.footprints.some((f) => f.designator === changes.addFootprint!.designator)) {
      next.pcb.footprints.push(changes.addFootprint);
    }
  }

  if (changes.moveFootprint) {
    const { designator, newX, newY } = changes.moveFootprint;
    const fp = next.pcb.footprints.find((f) => f.designator === designator);
    if (fp) {
      fp.x = newX;
      fp.y = newY;
    }
  }

  if (changes.updateTrackWidth) {
    const { trackId, net, newWidthMm } = changes.updateTrackWidth;
    for (const t of next.pcb.tracks) {
      if ((trackId && t.id === trackId) || (net && t.net === net)) {
        t.widthMm = newWidthMm;
      }
    }
  }

  if (changes.trimZoneOutsideKeepout) {
    const { zoneId, keepoutDesignator } = changes.trimZoneOutsideKeepout;
    const fp = next.pcb.footprints.find((f) => f.designator === keepoutDesignator);
    const zone = next.pcb.zones.find((z) => z.id === zoneId);
    if (fp && fp.keepoutZones?.length && zone) {
      const ko = fp.keepoutZones[0];
      const koBottom = fp.y + ko.relY + ko.height / 2 + 1.0;
      zone.y = Math.max(zone.y, koBottom);
      zone.height = Math.max(8, next.board.heightMm - 2 - zone.y);
    }
  }

  if (changes.addDecouplingCap) {
    const { targetDesignator, rail, value, designator, pcbX, pcbY } = changes.addDecouplingCap;
    if (!next.schematic.components.some((c) => c.designator === designator)) {
      const anchor = next.schematic.components.find((c) => c.designator === targetDesignator);
      next.schematic.components.push({
        id: `sch-${designator.toLowerCase()}`,
        designator,
        name: 'CAP_0603',
        value,
        lcscPart: 'C14663',
        footprint: 'C0603',
        category: 'PASSIVE',
        x: (anchor?.x ?? 260) + 125,
        y: (anchor?.y ?? 160) + 35,
        width: 58,
        height: 28,
        pins: [
          { number: '1', name: '1', type: 'POWER_IN', net: rail },
          { number: '2', name: '2', type: 'GND', net: 'GND' },
        ],
      });
      next.pcb.footprints.push({
        id: `pcb-${designator.toLowerCase()}`,
        designator,
        name: value,
        package: 'C0603',
        x: pcbX,
        y: pcbY,
        rotation: 0,
        layer: 'TOP',
        width: 1.8,
        height: 1.1,
        pads: [
          { number: '1', net: rail, x: -0.75, y: 0, width: 0.8, height: 0.9, shape: 'rect' },
          { number: '2', net: 'GND', x: 0.75, y: 0, width: 0.8, height: 0.9, shape: 'rect' },
        ],
      });
    }
  }

  if (changes.addTypecCcResistors) {
    const { connectorDesignator, cc1Net, cc2Net } = changes.addTypecCcResistors;
    const conn = next.schematic.components.find((c) => c.designator === connectorDesignator);
    const connFp = next.pcb.footprints.find((f) => f.designator === connectorDesignator);
    const pairs = [
      { des: `R_${connectorDesignator}_CC1`, net: cc1Net, dy: -22, pdy: -2.0 },
      { des: `R_${connectorDesignator}_CC2`, net: cc2Net, dy: 22, pdy: 2.0 },
    ];
    for (const item of pairs) {
      if (!next.schematic.components.some((c) => c.designator === item.des)) {
        next.schematic.components.push({
          id: `sch-${item.des.toLowerCase()}`,
          designator: item.des,
          name: 'RES_0603',
          value: '5.1k',
          lcscPart: 'C25905',
          footprint: 'R0603',
          category: 'PASSIVE',
          x: (conn?.x ?? 120) + 125,
          y: (conn?.y ?? 140) + item.dy,
          width: 58,
          height: 28,
          pins: [
            { number: '1', name: '1', type: 'IO', net: item.net },
            { number: '2', name: '2', type: 'GND', net: 'GND' },
          ],
        });
        next.pcb.footprints.push({
          id: `pcb-${item.des.toLowerCase()}`,
          designator: item.des,
          name: '5.1k',
          package: 'R0603',
          x: Number(((connFp?.x ?? 12) + 6.5).toFixed(1)),
          y: Number(((connFp?.y ?? 16) + item.pdy).toFixed(1)),
          rotation: 0,
          layer: 'TOP',
          width: 1.8,
          height: 1.1,
          pads: [
            { number: '1', net: item.net, x: -0.75, y: 0, width: 0.8, height: 0.9, shape: 'rect' },
            { number: '2', net: 'GND', x: 0.75, y: 0, width: 0.8, height: 0.9, shape: 'rect' },
          ],
        });
      }
    }
  }

  if (changes.addGndCopperPour) {
    const { layer, marginMm } = changes.addGndCopperPour;
    const m = Math.max(0.3, marginMm);
    const hasKeepoutBottom = next.pcb.footprints.some((f) =>
      f.keepoutZones?.some((k) => k.restrictedLayers.includes('ALL') || k.restrictedLayers.includes(layer))
    );
    const yStart = hasKeepoutBottom ? Math.min(next.board.heightMm - 10, 12) : m;
    next.pcb.zones.push({
      id: `zone-gnd-${Date.now()}`,
      net: 'GND',
      layer,
      x: m,
      y: yStart,
      width: Math.max(6, Number((next.board.widthMm - m * 2).toFixed(2))),
      height: Math.max(6, Number((next.board.heightMm - yStart - m).toFixed(2))),
    });
  }

  if (changes.updateViaSize) {
    const { viaId, net, drillMm, outerMm } = changes.updateViaSize;
    for (const v of next.pcb.vias) {
      if ((viaId && v.id === viaId) || (net && v.net === net)) {
        v.drillMm = drillMm;
        v.outerMm = outerMm;
      }
    }
  }

  if (changes.renamePinNet) {
    const { designator, pinNumber, newNet } = changes.renamePinNet;
    const comp = next.schematic.components.find((c) => c.designator === designator);
    const pin = comp?.pins.find((p) => p.number === pinNumber);
    if (pin) pin.net = newNet;
  }

  return next;
}

const finiteOr = (val: unknown, fallback: number, min?: number): number => {
  if (val === null || val === undefined || val === '') return fallback;
  const n = typeof val === 'number' ? val : Number(val);
  const v = Number.isFinite(n) ? n : fallback;
  return min !== undefined ? Math.max(min, v) : v;
};

export function applyDesignDrawing(
  currentProject: EdaProject | null,
  drawing: DesignDrawingAction
): { project: EdaProject; createdNew: boolean } {
  if (drawing.mode === 'new_project' || !currentProject) {
    const newProj: EdaProject = {
      id: `ai-drawn-${Date.now()}`,
      name: drawing.projectName || drawing.label,
      description: drawing.description,
      sourceFormat: 'ai-generated',
      board: {
        widthMm: finiteOr(drawing.board?.widthMm, 60, 10),
        heightMm: finiteOr(drawing.board?.heightMm, 45, 10),
        layers: drawing.board?.layers === 4 ? 4 : 2,
        minTraceMm: 0.127,
        minSpaceMm: 0.127,
        minDrillMm: 0.3,
        shape: drawing.board?.shape,
        outline: drawing.board?.outline,
      },
      schematic: {
        components: drawing.schematicComponents ?? [],
        wires: drawing.schematicWires ?? [],
      },
      pcb: {
        footprints: drawing.pcbFootprints ?? [],
        tracks: drawing.pcbTracks ?? [],
        vias: drawing.pcbVias ?? [],
        zones: drawing.pcbZones ?? [],
        customPads: drawing.pcbCustomPads ?? [],
      },
      datasheets: currentProject?.datasheets ?? [],
    };
    return { project: newProj, createdNew: true };
  }

  const next: EdaProject = structuredClone(currentProject);
  if (drawing.board) {
    next.board.widthMm = finiteOr(drawing.board.widthMm, next.board.widthMm, 10);
    next.board.heightMm = finiteOr(drawing.board.heightMm, next.board.heightMm, 10);
    next.board.layers = drawing.board.layers === 4 ? 4 : 2;
    if (drawing.board.shape) next.board.shape = drawing.board.shape;
    if (drawing.board.outline && drawing.board.outline.length >= 3) next.board.outline = drawing.board.outline;
  }
  for (const c of drawing.schematicComponents ?? []) {
    const idx = next.schematic.components.findIndex((x) => x.designator === c.designator);
    if (idx >= 0) next.schematic.components[idx] = c;
    else next.schematic.components.push(c);
  }
  for (const w of drawing.schematicWires ?? []) {
    if (!next.schematic.wires.some((x) => x.id === w.id)) next.schematic.wires.push(w);
  }
  for (const fp of drawing.pcbFootprints ?? []) {
    const idx = next.pcb.footprints.findIndex((x) => x.designator === fp.designator);
    if (idx >= 0) next.pcb.footprints[idx] = fp;
    else next.pcb.footprints.push(fp);
  }
  for (const trk of drawing.pcbTracks ?? []) {
    if (!next.pcb.tracks.some((x) => x.id === trk.id)) next.pcb.tracks.push(trk);
  }
  for (const via of drawing.pcbVias ?? []) {
    if (!next.pcb.vias.some((x) => x.id === via.id)) next.pcb.vias.push(via);
  }
  for (const z of drawing.pcbZones ?? []) {
    if (!next.pcb.zones.some((x) => x.id === z.id)) next.pcb.zones.push(z);
  }
  if (drawing.pcbCustomPads && drawing.pcbCustomPads.length > 0) {
    next.pcb.customPads = next.pcb.customPads ?? [];
    for (const cp of drawing.pcbCustomPads) {
      const idx = next.pcb.customPads.findIndex((x) => x.padNumber === cp.padNumber);
      if (idx >= 0) next.pcb.customPads[idx] = cp;
      else next.pcb.customPads.push(cp);
    }
  }
  return { project: next, createdNew: false };
}

/**
 * Parses KiCad S-expression (.net), JSON netlist/project, standalone .esch/.epcb, or EasyEDA Pro .epro archives.
 */
export async function parseEasyEdaFile(file: File): Promise<EdaProject> {
  const name = file.name.replace(/\.(epro|json|zip|net|esch|epcb)$/i, '');
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.json')) {
    const raw = JSON.parse(await file.text());
    if (raw.schematic && raw.pcb && raw.board) {
      return { ...raw, id: `imported-${Date.now()}`, sourceFormat: 'json' };
    }
    if (Array.isArray(raw.nets)) {
      const compMap = new Map<string, SchematicComponent>();
      for (const netObj of raw.nets as Array<{ name: string; pins?: string[] }>) {
        for (const pinRef of netObj.pins ?? []) {
          const [des, pinNum = '1'] = pinRef.split('.');
          if (!des) continue;
          if (!compMap.has(des)) {
            const idx = compMap.size;
            compMap.set(des, {
              id: `net-comp-${des}`,
              designator: des,
              name: des,
              value: des,
              footprint: 'SMD',
              category: des.startsWith('U') ? 'MCU' : des.startsWith('J') ? 'CONNECTOR' : 'PASSIVE',
              x: 80 + (idx % 4) * 160,
              y: 80 + Math.floor(idx / 4) * 140,
              width: 120,
              height: 90,
              pins: [],
            });
          }
          compMap.get(des)!.pins.push({
            number: pinNum,
            name: `P${pinNum}`,
            type: 'IO',
            net: netObj.name,
          });
        }
      }
      const comps = Array.from(compMap.values());
      return {
        id: `netlist-${Date.now()}`,
        name: `${name} (网表工程)`,
        description: `从网表 ${file.name} 解析 ${comps.length} 个器件与 ${raw.nets.length} 条网络。`,
        sourceFormat: 'json',
        board: { widthMm: 80, heightMm: 60, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
        schematic: { components: comps, wires: [] },
        pcb: { footprints: [], tracks: [], vias: [], zones: [] },
        datasheets: [],
      };
    }
    throw new Error('JSON 文件缺少 schematic/pcb/board 或 nets 网表结构。');
  }

  if (lower.endsWith('.net')) {
    const text = await file.text();
    const compMap = new Map<string, SchematicComponent>();
    const netMatches = text.matchAll(/\(net\s+\(code\s+"?\d+"?\)\s+\(name\s+"([^"]+)"\)([\s\S]*?)\n\s*\)/g);
    let netCount = 0;
    for (const m of netMatches) {
      netCount++;
      const netName = m[1];
      const body = m[2];
      const nodeMatches = body.matchAll(/\(node\s+\(ref\s+"([^"]+)"\)\s+\(pin\s+"([^"]+)"\)/g);
      for (const nm of nodeMatches) {
        const des = nm[1];
        const pinNum = nm[2];
        if (!compMap.has(des)) {
          const idx = compMap.size;
          compMap.set(des, {
            id: `kicad-comp-${des}`,
            designator: des,
            name: des,
            value: des,
            footprint: 'SMD',
            category: des.startsWith('U') ? 'MCU' : des.startsWith('J') ? 'CONNECTOR' : 'PASSIVE',
            x: 80 + (idx % 4) * 160,
            y: 80 + Math.floor(idx / 4) * 140,
            width: 120,
            height: 90,
            pins: [],
          });
        }
        compMap.get(des)!.pins.push({
          number: pinNum,
          name: `P${pinNum}`,
          type: 'IO',
          net: netName,
        });
      }
    }
    const comps = Array.from(compMap.values());
    if (comps.length === 0) {
      throw new Error('未能从 .net 网表中解析出器件节点，请确认网表为 KiCad S-expression 或 JSON 格式。');
    }
    return {
      id: `net-${Date.now()}`,
      name: `${name} (.net 网表)`,
      description: `从 ${file.name} 解析 ${comps.length} 个器件与 ${netCount} 条网络。`,
      sourceFormat: 'json',
      board: { widthMm: 80, heightMm: 60, layers: 2, minTraceMm: 0.127, minSpaceMm: 0.127, minDrillMm: 0.3 },
      schematic: { components: comps, wires: [] },
      pcb: { footprints: [], tracks: [], vias: [], zones: [] },
      datasheets: [],
    };
  }

  // Parse .epro / .zip archive or standalone .esch / .epcb
  const textEntries: Array<{ fname: string; content: string }> = [];
  if (lower.endsWith('.esch') || lower.endsWith('.epcb')) {
    textEntries.push({ fname: file.name, content: await file.text() });
  } else {
    const buf = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    for (const fname of Object.keys(zip.files)) {
      const fLower = fname.toLowerCase();
      if (
        fLower.endsWith('.json') ||
        fLower.endsWith('.esch') ||
        fLower.endsWith('.esch2') ||
        fLower.endsWith('.epcb') ||
        fLower.endsWith('.epcb2') ||
        fLower.endsWith('.esym') ||
        fLower.endsWith('.efoo')
      ) {
        textEntries.push({ fname, content: await zip.files[fname].async('string') });
      }
    }
  }

  const deviceMetaByUuid = new Map<
    string,
    { designator?: string; name?: string; value?: string; footprint?: string; lcscPart?: string }
  >();
  const symbolPinsMap = new Map<string, SchematicPin[]>();
  const footprintMetaMap = new Map<
    string,
    { widthMm: number; heightMm: number; pads: PcbFootprint['pads'] }
  >();

  let declaredBoardWidth: number | null = null;
  let declaredBoardHeight: number | null = null;

  // Pass 0: Inspect project.json, .esym, and .efoo library entries inside .epro
  for (const { fname, content } of textEntries) {
    const fLower = fname.toLowerCase();
    if (fLower.endsWith('project.json')) {
      try {
        const meta = JSON.parse(content) as Record<string, unknown>;
        const boardObj = meta?.board as Record<string, unknown> | undefined;
        if (boardObj?.width) declaredBoardWidth = finiteOr(boardObj.width, 80, 10);
        if (boardObj?.height) declaredBoardHeight = finiteOr(boardObj.height, 60, 10);

        const collectDeviceEntries = (obj: unknown) => {
          if (!obj || typeof obj !== 'object') return;
          if (Array.isArray(obj)) {
            for (const item of obj) collectDeviceEntries(item);
            return;
          }
          const rec = obj as Record<string, unknown>;
          for (const [k, v] of Object.entries(rec)) {
            if (v && typeof v === 'object' && !Array.isArray(v)) {
              const vo = v as Record<string, unknown>;
              const attrs = (vo.attributes as Record<string, unknown> | undefined) ?? vo;
              const des = attrs.Designator ?? attrs.designator ?? vo.designator;
              const val = attrs.Value ?? attrs.value ?? attrs.Name ?? vo.name ?? vo.title;
              const fp = attrs.Footprint ?? attrs.footprint ?? vo.footprint;
              const lcsc = attrs['Supplier Part'] ?? attrs.lcscPart ?? attrs.LCSC;
              if (des || val || fp || lcsc) {
                deviceMetaByUuid.set(k, {
                  designator: des ? String(des) : undefined,
                  name: val ? String(val) : undefined,
                  value: val ? String(val) : undefined,
                  footprint: fp ? String(fp) : undefined,
                  lcscPart: lcsc ? String(lcsc) : undefined,
                });
              }
            }
          }
        };
        collectDeviceEntries(meta.devices);
        collectDeviceEntries(meta.components);
      } catch {
        // ignore malformed project.json
      }
    }

    if (fLower.endsWith('.esym')) {
      const lines = content.split(/\r?\n/).filter((l) => l.trim().startsWith('['));
      const symAttrs = new Map<string, Record<string, string>>();
      const pinRecs: Array<{ id: string; num?: string; name?: string; type?: string }> = [];
      for (const line of lines) {
        try {
          const arr = JSON.parse(line);
          if (!Array.isArray(arr)) continue;
          if (arr[0] === 'ATTR' && arr[2] && arr[3]) {
            const pid = String(arr[2]);
            const map = symAttrs.get(pid) ?? {};
            map[String(arr[3])] = String(arr[4] ?? '');
            symAttrs.set(pid, map);
          } else if (arr[0] === 'PIN' && arr[1]) {
            pinRecs.push({
              id: String(arr[1]),
              num: arr[3] !== undefined && arr[3] !== null ? String(arr[3]) : undefined,
            });
          }
        } catch {
          // skip
        }
      }
      const pins: SchematicPin[] = pinRecs.map((pr, idx) => {
        const a = symAttrs.get(pr.id) ?? {};
        const pNum = a['Pin Number'] || a['Number'] || pr.num || String(idx + 1);
        const pName = a['Pin Name'] || a['Name'] || `P${pNum}`;
        const rawType = (a['Electrical Type'] || a['Type'] || '').toUpperCase();
        const type: SchematicPin['type'] = rawType.includes('POWER')
          ? 'POWER_IN'
          : rawType.includes('GROUND') || rawType === 'GND'
          ? 'GND'
          : rawType.includes('OUT')
          ? 'OUTPUT'
          : rawType.includes('IN')
          ? 'INPUT'
          : 'IO';
        return { number: pNum, name: pName, type };
      });
      const baseKey = fname.split('/').pop()?.replace(/\.esym$/i, '') ?? fname;
      if (pins.length > 0) {
        symbolPinsMap.set(baseKey, pins);
        symbolPinsMap.set(fname, pins);
      }
    }

    if (fLower.endsWith('.efoo')) {
      const lines = content.split(/\r?\n/).filter((l) => l.trim().startsWith('['));
      const pads: PcbFootprint['pads'] = [];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const line of lines) {
        try {
          const arr = JSON.parse(line);
          if (!Array.isArray(arr)) continue;
          if (arr[0] === 'PAD') {
            const px = finiteOr(arr[5], NaN);
            const py = finiteOr(arr[6], NaN);
            const pw = finiteOr(arr[7], 0.8, 0.2);
            const ph = finiteOr(arr[8], 0.8, 0.2);
            if (Number.isFinite(px) && Number.isFinite(py)) {
              const scale = Math.abs(px) > 50 || Math.abs(py) > 50 || pw > 10 ? 0.0254 : 1;
              const mx = px * scale;
              const my = py * scale;
              const mw = Math.max(0.25, pw * scale);
              const mh = Math.max(0.25, ph * scale);
              pads.push({
                number: String(arr[3] || pads.length + 1),
                x: mx,
                y: my,
                width: mw,
                height: mh,
                shape: 'rect',
              });
              minX = Math.min(minX, mx - mw / 2);
              maxX = Math.max(maxX, mx + mw / 2);
              minY = Math.min(minY, my - mh / 2);
              maxY = Math.max(maxY, my + mh / 2);
            }
          }
        } catch {
          // skip
        }
      }
      const baseKey = fname.split('/').pop()?.replace(/\.efoo$/i, '') ?? fname;
      footprintMetaMap.set(baseKey, {
        widthMm: Number.isFinite(minX) ? Math.max(2, Number((maxX - minX + 0.6).toFixed(2))) : 5,
        heightMm: Number.isFinite(minY) ? Math.max(2, Number((maxY - minY + 0.6).toFixed(2))) : 5,
        pads,
      });
    }
  }

  const rawSchComponents: Array<SchematicComponent & { rawX: number; rawY: number }> = [];
  const rawWires: SchematicWire[] = [];
  const rawPcbFootprints: Array<PcbFootprint & { rawCompId: string; rawX: number; rawY: number }> = [];
  const rawPcbPads: Array<{
    parentId: string;
    number: string;
    net?: string;
    rawX: number;
    rawY: number;
    rawW: number;
    rawH: number;
  }> = [];
  const rawPcbTracks: Array<{ net: string; layer: 'TOP' | 'BOTTOM'; rawWidth: number; pts: Array<{ x: number; y: number }> }> = [];
  const rawOutlinePts: Array<{ x: number; y: number }> = [];
  const rawPcbVias: Array<{ net: string; rawX: number; rawY: number; rawDrill: number; rawOuter: number }> = [];
  const rawPcbZones: Array<{ net: string; layer: 'TOP' | 'BOTTOM'; rawX: number; rawY: number; rawW: number; rawH: number }> = [];
  const usedSchDesignators = new Map<string, number>();
  const usedPcbDesignators = new Map<string, number>();

  const uniqueDesignator = (rawDes: string, counter: Map<string, number>): string => {
    const clean = rawDes.trim() || 'PART';
    const seen = counter.get(clean) ?? 0;
    counter.set(clean, seen + 1);
    return seen === 0 ? clean : `${clean}#${seen + 1}`;
  };

  for (const { fname, content } of textEntries) {
    const fLower = fname.toLowerCase();
    const lines = content.split(/\r?\n/).filter((l) => l.trim().startsWith('[') || l.trim().startsWith('{'));

    if (fLower.endsWith('.esch') || fLower.endsWith('.esch2')) {
      const attrsByParent = new Map<string, Record<string, string>>();
      const parsedRecords: unknown[][] = [];

      // Pass 1: Collect ATTR & structured lines
      for (const line of lines) {
        try {
          const rec = JSON.parse(line);
          if (Array.isArray(rec)) {
            parsedRecords.push(rec);
            if (rec[0] === 'ATTR' && rec[2] && rec[3]) {
              const pid = String(rec[2]);
              const map = attrsByParent.get(pid) ?? {};
              map[String(rec[3])] = String(rec[4] ?? '');
              attrsByParent.set(pid, map);
            }
          }
        } catch {
          // skip
        }
      }

      // Pass 2: Extract Schematic Components & Wires
      for (const arr of parsedRecords) {
        if (arr[0] === 'COMPONENT') {
          const schIdx = rawSchComponents.length + 1;
          const compId = String(arr[1] || `sch-${schIdx}`);
          const rawSymbolRef = String(arr[2] || '').trim();
          const attrs = attrsByParent.get(compId) ?? {};
          const devMeta = deviceMetaByUuid.get(rawSymbolRef);
          const rawBaseDes =
            attrs.Designator ||
            attrs.designator ||
            attrs.Prefix ||
            devMeta?.designator ||
            (rawSymbolRef ? rawSymbolRef.replace(/\.\d+$/, '') : `U${schIdx}`);
          const designator = uniqueDesignator(rawBaseDes, usedSchDesignators);
          const partVal =
            attrs.Value ||
            attrs.value ||
            attrs.Name ||
            devMeta?.value ||
            (rawSymbolRef ? rawSymbolRef.replace(/\.\d+$/, '') : designator);
          const footprint = attrs.Footprint || attrs.Package || devMeta?.footprint || 'SMD';
          const lcscPart = attrs['Supplier Part'] || attrs['LCSC Part'] || attrs.LCSC || devMeta?.lcscPart;
          const symKey = rawSymbolRef.replace(/\.\d+$/, '');
          const pinsFromSym =
            symbolPinsMap.get(rawSymbolRef) ?? symbolPinsMap.get(symKey) ?? [];

          const rx = finiteOr(arr[3], 80 + ((schIdx - 1) % 5) * 140);
          const ry = finiteOr(arr[4], 70 + Math.floor((schIdx - 1) / 5) * 120);
          const upperDes = designator.toUpperCase();
          const category: SchematicComponent['category'] = upperDes.startsWith('U') || upperDes.startsWith('IC')
            ? 'MCU'
            : upperDes.startsWith('J') || upperDes.startsWith('CN') || upperDes.startsWith('P')
            ? 'CONNECTOR'
            : upperDes.startsWith('Y') || upperDes.startsWith('X')
            ? 'CRYSTAL'
            : 'PASSIVE';

          rawSchComponents.push({
            id: `epro-sch-${schIdx}`,
            designator,
            name: String(attrs.Name || partVal || designator),
            value: String(partVal),
            lcscPart: lcscPart ? String(lcscPart) : undefined,
            footprint: String(footprint),
            category,
            x: rx,
            y: ry,
            rawX: rx,
            rawY: ry,
            width: pinsFromSym.length > 3 ? 130 : 84,
            height: Math.max(54, 42 + Math.ceil(pinsFromSym.length / 2) * 20),
            pins: pinsFromSym.map((p) => ({ ...p })),
          });
        } else if (arr[0] === 'WIRE') {
          const wId = String(arr[1] || `wire-${rawWires.length + 1}`);
          const attrs = attrsByParent.get(wId) ?? {};
          const netName = attrs.Net || attrs.Name || (typeof arr[3] === 'string' ? arr[3] : '') || `NET_${rawWires.length + 1}`;
          let pts: Array<{ x: number; y: number }> = [];
          if (Array.isArray(arr[2])) {
            const numArr = arr[2] as unknown[];
            for (let k = 0; k + 1 < numArr.length; k += 2) {
              const px = finiteOr(numArr[k], NaN);
              const py = finiteOr(numArr[k + 1], NaN);
              if (Number.isFinite(px) && Number.isFinite(py)) pts.push({ x: px, y: py });
            }
          } else {
            const x1 = finiteOr(arr[3], NaN);
            const y1 = finiteOr(arr[4], NaN);
            const x2 = finiteOr(arr[5], NaN);
            const y2 = finiteOr(arr[6], NaN);
            if ([x1, y1, x2, y2].every(Number.isFinite)) {
              pts = [
                { x: x1, y: y1 },
                { x: x2, y: y2 },
              ];
            }
          }
          if (pts.length >= 2) {
            rawWires.push({ id: `epro-wire-${rawWires.length + 1}`, net: String(netName), points: pts });
          }
        }
      }
    }

    if (fLower.endsWith('.epcb') || fLower.endsWith('.epcb2')) {
      const attrsByParent = new Map<string, Record<string, string>>();
      const parsedRecords: unknown[][] = [];

      for (const line of lines) {
        try {
          const rec = JSON.parse(line);
          if (Array.isArray(rec)) {
            parsedRecords.push(rec);
            if (rec[0] === 'ATTR' && rec[2] && rec[3]) {
              const pid = String(rec[2]);
              const map = attrsByParent.get(pid) ?? {};
              map[String(rec[3])] = String(rec[4] ?? '');
              attrsByParent.set(pid, map);
            }
          }
        } catch {
          // skip
        }
      }

      for (const arr of parsedRecords) {
        if (arr[0] === 'COMPONENT') {
          const pcbIdx = rawPcbFootprints.length + 1;
          const compId = String(arr[1] || `pcb-${pcbIdx}`);
          const attrs = attrsByParent.get(compId) ?? {};
          const devUuid = typeof arr[2] === 'string' ? arr[2] : '';
          const devMeta = deviceMetaByUuid.get(devUuid);

          // Note: In EasyEDA Pro .epcb, arr[3] is often layer ('1' or '2') and arr[4], arr[5] are X, Y!
          const layerVal = String(arr[3] ?? '1');
          const rawBaseDes =
            attrs.Designator ||
            attrs.designator ||
            devMeta?.designator ||
            attrs.Name ||
            (layerVal !== '1' && layerVal !== '2' && isNaN(Number(layerVal)) ? layerVal : `U${pcbIdx}`);
          const designator = uniqueDesignator(rawBaseDes, usedPcbDesignators);
          const rx = finiteOr(arr[4], finiteOr(arr[5], 12 + ((pcbIdx - 1) % 5) * 14));
          const ry = finiteOr(arr[5], finiteOr(arr[6], 12 + Math.floor((pcbIdx - 1) / 5) * 14));
          const pkg = attrs.Footprint || attrs.Package || devMeta?.footprint || 'SMD';
          const fpMeta = footprintMetaMap.get(pkg);

          rawPcbFootprints.push({
            id: `epro-pcb-${pcbIdx}`,
            rawCompId: compId,
            designator,
            name: String(attrs.Value || attrs.Name || devMeta?.value || designator),
            package: String(pkg),
            x: rx,
            y: ry,
            rawX: rx,
            rawY: ry,
            rotation: finiteOr(arr[6], 0),
            layer: layerVal === '2' ? 'BOTTOM' : 'TOP',
            width: fpMeta?.widthMm ?? 5,
            height: fpMeta?.heightMm ?? 5,
            pads: fpMeta?.pads ? fpMeta.pads.map((p) => ({ ...p })) : [],
          });
        } else if (arr[0] === 'PAD') {
          const padId = String(arr[1] || '');
          const parentId = String(arr[2] || '');
          const attrs = attrsByParent.get(padId) ?? {};
          const px = finiteOr(arr[5], NaN);
          const py = finiteOr(arr[6], NaN);
          if (Number.isFinite(px) && Number.isFinite(py)) {
            rawPcbPads.push({
              parentId,
              number: String(attrs['Pin Number'] || arr[3] || '1'),
              net: attrs.Net || (typeof arr[4] === 'string' && isNaN(Number(arr[4])) ? arr[4] : undefined),
              rawX: px,
              rawY: py,
              rawW: finiteOr(arr[7], 1),
              rawH: finiteOr(arr[8], 1),
            });
          }
        } else if (arr[0] === 'LINE' || arr[0] === 'TRACK') {
          const lineId = String(arr[1] || '');
          const attrs = attrsByParent.get(lineId) ?? {};
          const net = String(attrs.Net || arr[3] || arr[2] || 'NET');
          const layerCode = String(arr[4] ?? arr[3] ?? '1');
          const x1 = finiteOr(arr[6], finiteOr(arr[5], NaN));
          const y1 = finiteOr(arr[7], finiteOr(arr[6], NaN));
          const x2 = finiteOr(arr[8], finiteOr(arr[7], NaN));
          const y2 = finiteOr(arr[9], finiteOr(arr[8], NaN));
          if ([x1, y1, x2, y2].every(Number.isFinite)) {
            if (layerCode === '11' || /outline/i.test(layerCode)) {
              rawOutlinePts.push({ x: x1, y: y1 }, { x: x2, y: y2 });
            } else {
              rawPcbTracks.push({
                net,
                layer: layerCode === '2' ? 'BOTTOM' : 'TOP',
                rawWidth: finiteOr(arr[5], 0.25),
                pts: [
                  { x: x1, y: y1 },
                  { x: x2, y: y2 },
                ],
              });
            }
          }
        } else if (arr[0] === 'VIA') {
          const vx = finiteOr(arr[3], finiteOr(arr[4], NaN));
          const vy = finiteOr(arr[4], finiteOr(arr[5], NaN));
          if (Number.isFinite(vx) && Number.isFinite(vy)) {
            rawPcbVias.push({
              net: String(arr[2] || 'GND'),
              rawX: vx,
              rawY: vy,
              rawDrill: finiteOr(arr[5], 0.3),
              rawOuter: finiteOr(arr[6], 0.6),
            });
          }
        } else if (arr[0] === 'POUR' || arr[0] === 'FILL') {
          const zx = finiteOr(arr[4], NaN);
          const zy = finiteOr(arr[5], NaN);
          const zw = finiteOr(arr[6], NaN);
          const zh = finiteOr(arr[7], NaN);
          if ([zx, zy, zw, zh].every(Number.isFinite)) {
            rawPcbZones.push({
              net: String(arr[2] || 'GND'),
              layer: String(arr[3] || '1') === '2' ? 'BOTTOM' : 'TOP',
              rawX: zx,
              rawY: zy,
              rawW: Math.max(1, Math.abs(zw)),
              rawH: Math.max(1, Math.abs(zh)),
            });
          }
        }
      }
    }
  }

  // Normalize Schematic Coordinates cleanly into 740x430 SVG canvas
  let schMinX = Infinity;
  let schMaxX = -Infinity;
  let schMinY = Infinity;
  let schMaxY = -Infinity;
  for (const c of rawSchComponents) {
    schMinX = Math.min(schMinX, c.rawX);
    schMaxX = Math.max(schMaxX, c.rawX);
    schMinY = Math.min(schMinY, c.rawY);
    schMaxY = Math.max(schMaxY, c.rawY);
  }
  for (const w of rawWires) {
    for (const p of w.points) {
      schMinX = Math.min(schMinX, p.x);
      schMaxX = Math.max(schMaxX, p.x);
      schMinY = Math.min(schMinY, p.y);
      schMaxY = Math.max(schMaxY, p.y);
    }
  }
  const schSpanX = Math.max(1, schMaxX - schMinX);
  const schSpanY = Math.max(1, schMaxY - schMinY);
  const schNeedsNormalize = Number.isFinite(schMinX) && (schMaxX > 700 || schMinX < 0 || schMaxY > 400 || schMinY < 0 || schSpanX > 640);
  const normSchX = (rx: number) =>
    schNeedsNormalize ? Number((45 + ((rx - schMinX) / schSpanX) * 570).toFixed(1)) : rx;
  const normSchY = (ry: number) =>
    schNeedsNormalize ? Number((40 + ((ry - schMinY) / schSpanY) * 320).toFixed(1)) : ry;

  const components: SchematicComponent[] = rawSchComponents.map(({ rawX, rawY, ...rest }) => ({
    ...rest,
    x: normSchX(rawX),
    y: normSchY(rawY),
  }));
  const wires: SchematicWire[] = rawWires.map((w) => ({
    ...w,
    points: w.points.map((p) => ({ x: normSchX(p.x), y: normSchY(p.y) })),
  }));

  // Detect PCB coordinate unit scale (EasyEDA Pro uses mil or 0.01mm natively) and normalize origin to (3, 3) mm
  const allPcbCoords: Array<{ x: number; y: number }> = [
    ...rawOutlinePts,
    ...rawPcbFootprints.map((f) => ({ x: f.rawX, y: f.rawY })),
    ...rawPcbTracks.flatMap((t) => t.pts),
    ...rawPcbVias.map((v) => ({ x: v.rawX, y: v.rawY })),
  ];
  let pcbMinX = Infinity;
  let pcbMaxX = -Infinity;
  let pcbMinY = Infinity;
  let pcbMaxY = -Infinity;
  for (const pt of allPcbCoords) {
    pcbMinX = Math.min(pcbMinX, pt.x);
    pcbMaxX = Math.max(pcbMaxX, pt.x);
    pcbMinY = Math.min(pcbMinY, pt.y);
    pcbMaxY = Math.max(pcbMaxY, pt.y);
  }
  const rawSpan = Math.max(1, pcbMaxX - pcbMinX, pcbMaxY - pcbMinY);
  // Heuristic unit scale: >15000 likely 0.01mil/um -> 0.00254/0.01; >300 likely mil (0.0254mm/unit) or 10mil (0.254mm)
  let pcbScaleToMm = 1;
  if (rawSpan > 15000) pcbScaleToMm = 0.01;
  else if (rawSpan > 500) pcbScaleToMm = 0.0254;
  else if (rawSpan > 280) pcbScaleToMm = 0.254;

  const originX = Number.isFinite(pcbMinX) ? pcbMinX : 0;
  const originY = Number.isFinite(pcbMinY) ? pcbMinY : 0;
  const marginMm = 4;
  const toBoardX = (rx: number) => Number(((rx - originX) * pcbScaleToMm + marginMm).toFixed(2));
  const toBoardY = (ry: number) => Number(((ry - originY) * pcbScaleToMm + marginMm).toFixed(2));

  const fpByRawId = new Map<string, PcbFootprint>();
  const footprints: PcbFootprint[] = rawPcbFootprints.map(({ rawCompId, rawX, rawY, ...rest }) => {
    const fp: PcbFootprint = {
      ...rest,
      x: toBoardX(rawX),
      y: toBoardY(rawY),
    };
    fpByRawId.set(rawCompId, fp);
    return fp;
  });

  // Attach parsed PAD primitives to parent footprints
  for (const pad of rawPcbPads) {
    const parent = fpByRawId.get(pad.parentId);
    if (parent) {
      const px = toBoardX(pad.rawX) - parent.x;
      const py = toBoardY(pad.rawY) - parent.y;
      const pw = Math.max(0.3, Number((pad.rawW * pcbScaleToMm).toFixed(2)));
      const ph = Math.max(0.3, Number((pad.rawH * pcbScaleToMm).toFixed(2)));
      parent.pads.push({
        number: pad.number,
        net: pad.net,
        x: Number(px.toFixed(2)),
        y: Number(py.toFixed(2)),
        width: pw > 12 ? 1.2 : pw,
        height: ph > 12 ? 1.2 : ph,
        shape: 'rect',
      });
    }
  }

  const tracks: PcbTrack[] = rawPcbTracks.map((t, i) => ({
    id: `epro-trk-${i + 1}`,
    net: t.net,
    layer: t.layer,
    widthMm: Math.max(0.127, Math.min(4, Number((t.rawWidth * pcbScaleToMm).toFixed(3)))),
    points: t.pts.map((p) => ({ x: toBoardX(p.x), y: toBoardY(p.y) })),
  }));

  const vias: PcbVia[] = rawPcbVias.map((v, i) => ({
    id: `epro-via-${i + 1}`,
    net: v.net,
    x: toBoardX(v.rawX),
    y: toBoardY(v.rawY),
    drillMm: Math.max(0.2, Math.min(2, Number((v.rawDrill * pcbScaleToMm).toFixed(2)))),
    outerMm: Math.max(0.4, Math.min(4, Number((v.rawOuter * pcbScaleToMm).toFixed(2)))),
  }));

  const zones: PcbZone[] = rawPcbZones.map((z, i) => ({
    id: `epro-zone-${i + 1}`,
    net: z.net,
    layer: z.layer,
    x: toBoardX(z.rawX),
    y: toBoardY(z.rawY),
    width: Math.max(2, Number((z.rawW * pcbScaleToMm).toFixed(2))),
    height: Math.max(2, Number((z.rawH * pcbScaleToMm).toFixed(2))),
  }));

  const computedW = Number.isFinite(pcbMinX)
    ? Math.max(25, Math.min(350, Number(((pcbMaxX - pcbMinX) * pcbScaleToMm + marginMm * 2).toFixed(1))))
    : 80;
  const computedH = Number.isFinite(pcbMinY)
    ? Math.max(20, Math.min(350, Number(((pcbMaxY - pcbMinY) * pcbScaleToMm + marginMm * 2).toFixed(1))))
    : 60;

  const boardWidth = declaredBoardWidth ?? computedW;
  const boardHeight = declaredBoardHeight ?? computedH;

  return {
    id: `epro-${Date.now()}`,
    name: `${name} (导入工程)`,
    description: `已解析 ${file.name}：${components.length} 原理图器件、${wires.length} 原理图连线、${footprints.length} PCB 封装、${tracks.length} 走线、${vias.length} 过孔。`,
    sourceFormat: 'epro',
    board: {
      widthMm: boardWidth,
      heightMm: boardHeight,
      layers: 2,
      minTraceMm: 0.127,
      minSpaceMm: 0.127,
      minDrillMm: 0.3,
    },
    schematic: { components, wires },
    pcb: { footprints, tracks, vias, zones },
    datasheets: [],
  };
}

/**
 * Live capture script (re-exported from `lcedaLiveCapture` for backwards
 * compatibility with the workbench sync button and the skill bundle).
 */
export { LCEDA_CAPTURE_SCRIPT as LCEDA_CLIENT_SYNC_SCRIPT } from './lcedaLiveCapture';
