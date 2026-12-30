import type { EdaProject, PcbFootprint, SchematicComponent } from '../types/eda';
import { isPowerRailNet } from './topologyAnalyzer';

export type LogicalNetRole =
  | 'USB_DP'
  | 'USB_DM'
  | 'CRYSTAL_IN'
  | 'CRYSTAL_OUT'
  | 'CRYSTAL_PIN'
  | 'POWER'
  | 'GROUND'
  | 'DIFF_P'
  | 'DIFF_N'
  | 'SIGNAL'
  | 'UNRESOLVED';

export type ResolutionStatus = 'resolved' | 'ambiguous' | 'needs_review';
export type EvidenceSource = 'pin_and_component' | 'footprint_only' | 'name_fallback';

export interface NetPinEvidence {
  designator: string;
  componentName: string;
  componentValue: string;
  footprint: string;
  pinNumber: string;
  pinName: string;
  isUsbComponent: boolean;
  isCrystalComponent: boolean;
}

export interface ResolvedNetRole {
  rawNet: string;
  role: LogicalNetRole;
  pairId?: string;
  evidenceSource: EvidenceSource;
  evidence: NetPinEvidence[];
  reason: string;
  status: ResolutionStatus;
  unresolvedReason?: string;
}

export interface UsbThresholdPolicy {
  protocolSpec: 'USB_2_0_FS';
  workbenchScreeningMm: number;
  legacyLiveRouteLimitMm: number;
  boardConstraintMm?: number;
  activeScreeningLimitMm: number;
  migrationNote: string;
}

export interface ResolvedUsbPair {
  pairId: string;
  netP: string;
  netN: string;
  protocol: 'USB';
  status: ResolutionStatus;
  unresolvedReason?: string;
  evidenceSource: EvidenceSource;
  connectors: string[];
  hosts: string[];
  thresholds: UsbThresholdPolicy;
}

export interface ResolvedCrystalGroup {
  designator: string;
  componentValue: string;
  footprint: string;
  nets: string[];
  status: ResolutionStatus;
  unresolvedReason?: string;
  evidenceSource: EvidenceSource;
}

export interface GeometryUnitAudit {
  distanceUnit: 'mm';
  boardLayers: number | null;
  hasOutline: boolean;
  minTraceMm: number | null;
  minSpaceMm: number | null;
  minDrillMm: number | null;
  rotatedFootprints: number;
  missingFields: string[];
  padLayerMismatches: string[];
}

export interface NetRoleResolution {
  rolesByNet: Map<string, ResolvedNetRole>;
  roles: ResolvedNetRole[];
  usbPairs: ResolvedUsbPair[];
  crystalGroups: ResolvedCrystalGroup[];
  geometryAudit: GeometryUnitAudit;
}

const USB_CONNECTOR_RE = /\b(USB|TYPE[-_ ]?C|MICRO[-_ ]?USB|MINI[-_ ]?USB|USB[-_ ]?C)\b/i;
const USB_HOST_PIN_P_RE = /^(?:USB_?DP\d*|USB_?D\+|UD\+|DP[12]?|D\+|USBDM_P|PA12(?:_USB_DP)?)$/i;
const USB_HOST_PIN_N_RE = /^(?:USB_?D[MN]\d*|USB_?D-|UD-|D[NM][12]?|D-|USBDM|PA11(?:_USB_DM)?)$/i;
const USB_CONNECTOR_PIN_P_RE = /^(?:DP[12]?|D\+|USB_?DP|UD\+)$/i;
const USB_CONNECTOR_PIN_N_RE = /^(?:D[NM][12]?|D-|USB_?D[MN]|UD-)$/i;
const USB_IC_RE = /(?:CH340|CH341|CP210|FT232|PL2303|STM32|ESP32|RP2040|ATMEGA|STC8|STC15|STC89|USB|USBLC6|SRV05|TPD2E)/i;

const CRYSTAL_DESIGNATOR_RE = /^(?:Y|X|XTAL)\d+$/i;
const CRYSTAL_PART_RE = /\b(CRYSTAL|XTAL|RESONATOR|OSC|32\.768K|11\.0592M|12MHZ|8MHZ|16MHZ|24MHZ|25MHZ|26MHZ|40MHZ|HC-?49|3225|5032|2520|2016)\b/i;
const NON_CRYSTAL_PART_RE = /\b(HEADER|CONN|CONNECTOR|TESTPOINT|RES|CAP|IND|LED|DIODE|SWITCH|BUTTON|KEY|USB|TYPE-?C)\b/i;
const CRYSTAL_PIN_IN_RE = /^(?:XTAL1|OSC_?IN|OSC32_?IN|XIN|XI|CLKI|OSCI|X1)$/i;
const CRYSTAL_PIN_OUT_RE = /^(?:XTAL2|OSC_?OUT|OSC32_?OUT|XOUT|XO|CLKO|OSCO|X2)$/i;

const GROUND_NET_RE = /^(?:GND|AGND|DGND|PGND|VSS|GND_?REF|SHIELD_?GND)$/i;
const POWER_NET_RE = /^(?:VBUS|USB_?5V|5V|3V3|3\.3V|VCC|VDD|VBAT|VIN|1V8|2V5|12V|24V)(?:_|$)/i;
const NON_DIFF_POWER_OR_POLARITY_RE = /^(?:BAT|VBAT|VIN|VOUT|VCC|VDD|VBUS|5V|3V3|12V|24V|LED|MOTOR|SPK|MIC|B|PV|SOLAR|CHG|CELL)\d*[+-]$/i;

export const DEFAULT_USB_THRESHOLDS: UsbThresholdPolicy = {
  protocolSpec: 'USB_2_0_FS',
  workbenchScreeningMm: 1.2,
  legacyLiveRouteLimitMm: 2.0,
  activeScreeningLimitMm: 1.2,
  migrationNote:
    '区分协议/历史/工作台三层口径：livePcbRouting 旧全网长度上限 2.0 mm 仅作兼容迁移参考；advancedPcbFeatures 与 boardCorrection 本地分支初筛口径 1.2 mm，不代表正式阻抗或时序认证。',
};

function isUsbComponent(comp?: SchematicComponent, fp?: PcbFootprint): boolean {
  const text = `${comp?.designator ?? ''} ${comp?.name ?? ''} ${comp?.value ?? ''} ${comp?.footprint ?? ''} ${fp?.name ?? ''} ${fp?.package ?? ''}`;
  if (/^USB\d*$/i.test((comp?.designator ?? fp?.designator ?? '').trim())) return true;
  return USB_CONNECTOR_RE.test(text);
}

function isUsbCapableIc(comp?: SchematicComponent, fp?: PcbFootprint): boolean {
  const text = `${comp?.name ?? ''} ${comp?.value ?? ''} ${comp?.footprint ?? ''} ${fp?.name ?? ''} ${fp?.package ?? ''}`;
  return USB_IC_RE.test(text);
}

function isCrystalComponent(comp?: SchematicComponent, fp?: PcbFootprint): boolean {
  const des = (comp?.designator ?? fp?.designator ?? '').trim();
  const text = `${comp?.name ?? ''} ${comp?.value ?? ''} ${comp?.footprint ?? ''} ${fp?.name ?? ''} ${fp?.package ?? ''}`;
  if (NON_CRYSTAL_PART_RE.test(text) && !CRYSTAL_PART_RE.test(text)) return false;
  if (CRYSTAL_PART_RE.test(text)) return true;
  if (CRYSTAL_DESIGNATOR_RE.test(des)) {
    const pinCount = comp?.pins?.length ?? fp?.pads?.length ?? 0;
    return pinCount >= 2 && pinCount <= 4;
  }
  return false;
}

function isGroundPinName(pinName: string): boolean {
  return /^(?:GND|VSS|SHIELD|SHELL|CASE|EP|NC)$/i.test(pinName.trim());
}

function auditProjectGeometry(project: EdaProject): GeometryUnitAudit {
  const missingFields: string[] = [];
  const padLayerMismatches: string[] = [];
  const board = project.board;
  if (!Number.isFinite(board?.layers) || (board?.layers ?? 0) <= 0) missingFields.push('board.layers');
  if (!board?.outline?.length) missingFields.push('board.outline');
  if (!Number.isFinite(board?.minTraceMm) || (board?.minTraceMm ?? 0) <= 0) missingFields.push('board.minTraceMm');
  if (!Number.isFinite(board?.minSpaceMm) || (board?.minSpaceMm ?? 0) <= 0) missingFields.push('board.minSpaceMm');
  if (!Number.isFinite(board?.minDrillMm) || (board?.minDrillMm ?? 0) <= 0) missingFields.push('board.minDrillMm');

  let rotatedFootprints = 0;
  for (const fp of project.pcb?.footprints ?? []) {
    if ((fp.rotation ?? 0) % 360 !== 0) rotatedFootprints++;
    for (const pad of fp.pads ?? []) {
      if (!Number.isFinite(pad.x) || !Number.isFinite(pad.y) || !(pad.width > 0) || !(pad.height > 0)) {
        missingFields.push(`pad:${fp.designator}.${pad.number}`);
      }
      if (!pad.throughHole && pad.layer && fp.layer && pad.layer !== fp.layer) {
        padLayerMismatches.push(`${fp.designator}.${pad.number}(pad=${pad.layer},fp=${fp.layer})`);
      }
    }
  }

  return {
    distanceUnit: 'mm',
    boardLayers: Number.isFinite(board?.layers) && board.layers > 0 ? board.layers : null,
    hasOutline: Boolean(board?.outline?.length),
    minTraceMm: Number.isFinite(board?.minTraceMm) && board.minTraceMm > 0 ? board.minTraceMm : null,
    minSpaceMm: Number.isFinite(board?.minSpaceMm) && board.minSpaceMm > 0 ? board.minSpaceMm : null,
    minDrillMm: Number.isFinite(board?.minDrillMm) && board.minDrillMm > 0 ? board.minDrillMm : null,
    rotatedFootprints,
    missingFields: [...new Set(missingFields)].slice(0, 30),
    padLayerMismatches: padLayerMismatches.slice(0, 30),
  };
}

/**
 * Unified net role & critical interface recognition across routing, review, and correction.
 * Original net names are NEVER modified. Pin/component connectivity always takes priority over net names.
 */
export function resolveProjectNetRoles(
  project: EdaProject,
  options?: { boardUsbMaxSkewMm?: number }
): NetRoleResolution {
  const schByDes = new Map<string, SchematicComponent>();
  for (const c of project.schematic?.components ?? []) {
    if (c.designator) schByDes.set(c.designator.trim(), c);
  }
  const fpByDes = new Map<string, PcbFootprint>();
  for (const fp of project.pcb?.footprints ?? []) {
    if (fp.designator) fpByDes.set(fp.designator.trim(), fp);
  }

  const allNets = new Set<string>();
  const evidenceByNet = new Map<string, NetPinEvidence[]>();
  const addEvidence = (rawNet: string, ev: NetPinEvidence) => {
    const net = rawNet.trim();
    if (!net || /^NC(?:_|$)/i.test(net)) return;
    allNets.add(net);
    const list = evidenceByNet.get(net) ?? [];
    if (!list.some((x) => x.designator === ev.designator && x.pinNumber === ev.pinNumber)) {
      list.push(ev);
      evidenceByNet.set(net, list);
    }
  };

  for (const c of project.schematic?.components ?? []) {
    const fp = fpByDes.get(c.designator.trim());
    const usbComp = isUsbComponent(c, fp);
    const xtalComp = isCrystalComponent(c, fp);
    for (const pin of c.pins ?? []) {
      if (!pin.net) continue;
      addEvidence(pin.net, {
        designator: c.designator,
        componentName: c.name ?? '',
        componentValue: c.value ?? '',
        footprint: c.footprint ?? fp?.package ?? '',
        pinNumber: String(pin.number ?? ''),
        pinName: String(pin.name ?? ''),
        isUsbComponent: usbComp,
        isCrystalComponent: xtalComp,
      });
    }
  }

  for (const fp of project.pcb?.footprints ?? []) {
    const c = schByDes.get(fp.designator.trim());
    const usbComp = isUsbComponent(c, fp);
    const xtalComp = isCrystalComponent(c, fp);
    for (const pad of fp.pads ?? []) {
      if (!pad.net) continue;
      const schPin = c?.pins?.find((p) => String(p.number) === String(pad.number) && p.net === pad.net);
      addEvidence(pad.net, {
        designator: fp.designator,
        componentName: c?.name ?? fp.name ?? '',
        componentValue: c?.value ?? '',
        footprint: c?.footprint ?? fp.package ?? '',
        pinNumber: String(pad.number ?? ''),
        pinName: String(schPin?.name ?? ''),
        isUsbComponent: usbComp,
        isCrystalComponent: xtalComp,
      });
    }
  }

  for (const t of project.pcb?.tracks ?? []) {
    if (t.net?.trim()) allNets.add(t.net.trim());
  }

  const rolesByNet = new Map<string, ResolvedNetRole>();
  const crystalGroups: ResolvedCrystalGroup[] = [];
  const crystalNets = new Map<string, { designator: string; role: 'CRYSTAL_IN' | 'CRYSTAL_OUT' | 'CRYSTAL_PIN'; source: EvidenceSource }>();

  // 1. Resolve crystal groups strictly from actual crystal components first
  const allDesignators = new Set<string>([...schByDes.keys(), ...fpByDes.keys()]);
  for (const des of allDesignators) {
    const comp = schByDes.get(des);
    const fp = fpByDes.get(des);
    if (!isCrystalComponent(comp, fp)) continue;
    const netMap = new Map<string, string[]>();
    for (const pin of comp?.pins ?? []) {
      const net = pin.net?.trim();
      if (!net || GROUND_NET_RE.test(net) || POWER_NET_RE.test(net) || isGroundPinName(pin.name ?? '')) continue;
      netMap.set(net, [...(netMap.get(net) ?? []), pin.name ?? pin.number]);
    }
    if (netMap.size === 0) {
      for (const pad of fp?.pads ?? []) {
        const net = pad.net?.trim();
        if (!net || GROUND_NET_RE.test(net) || POWER_NET_RE.test(net)) continue;
        netMap.set(net, [...(netMap.get(net) ?? []), pad.number]);
      }
    }
    const nets = [...netMap.keys()];
    const hasSchematic = Boolean(comp?.pins?.length);
    const status: ResolutionStatus = nets.length === 2 ? 'resolved' : 'needs_review';
    crystalGroups.push({
      designator: des,
      componentValue: comp?.value ?? fp?.name ?? '',
      footprint: comp?.footprint ?? fp?.package ?? '',
      nets,
      status,
      ...(status !== 'resolved'
        ? { unresolvedReason: `晶振 ${des} 非地信号网络数为 ${nets.length}（预期 2），需人工复核引脚定义` }
        : {}),
      evidenceSource: hasSchematic ? 'pin_and_component' : 'footprint_only',
    });
    for (const net of nets) {
      const evs = evidenceByNet.get(net) ?? [];
      const isIn = evs.some((e) => !e.isCrystalComponent && CRYSTAL_PIN_IN_RE.test(e.pinName)) || CRYSTAL_PIN_IN_RE.test(net);
      const isOut = evs.some((e) => !e.isCrystalComponent && CRYSTAL_PIN_OUT_RE.test(e.pinName)) || CRYSTAL_PIN_OUT_RE.test(net);
      const role = isIn && !isOut ? 'CRYSTAL_IN' : isOut && !isIn ? 'CRYSTAL_OUT' : 'CRYSTAL_PIN';
      crystalNets.set(net, { designator: des, role, source: hasSchematic ? 'pin_and_component' : 'footprint_only' });
    }
  }

  // 2. Resolve USB D+/D- strictly from USB connectors/IC pins first, then conservative name fallback
  const usbPByEvidence = new Set<string>();
  const usbNByEvidence = new Set<string>();
  for (const [net, evs] of evidenceByNet) {
    if (GROUND_NET_RE.test(net) || POWER_NET_RE.test(net) || NON_DIFF_POWER_OR_POLARITY_RE.test(net)) continue;
    const hasUsbConnP = evs.some((e) => e.isUsbComponent && USB_CONNECTOR_PIN_P_RE.test(e.pinName));
    const hasUsbConnN = evs.some((e) => e.isUsbComponent && USB_CONNECTOR_PIN_N_RE.test(e.pinName));
    const hasUsbIcP = evs.some((e) => isUsbCapableIc(schByDes.get(e.designator), fpByDes.get(e.designator)) && USB_HOST_PIN_P_RE.test(e.pinName));
    const hasUsbIcN = evs.some((e) => isUsbCapableIc(schByDes.get(e.designator), fpByDes.get(e.designator)) && USB_HOST_PIN_N_RE.test(e.pinName));
    if ((hasUsbConnP || hasUsbIcP) && !(hasUsbConnN || hasUsbIcN)) usbPByEvidence.add(net);
    if ((hasUsbConnN || hasUsbIcN) && !(hasUsbConnP || hasUsbIcP)) usbNByEvidence.add(net);
  }

  const usbPairs: ResolvedUsbPair[] = [];
  const usedUsbNets = new Set<string>();
  const thresholds: UsbThresholdPolicy = {
    ...DEFAULT_USB_THRESHOLDS,
    ...(Number.isFinite(options?.boardUsbMaxSkewMm) && (options?.boardUsbMaxSkewMm ?? 0) > 0
      ? {
          boardConstraintMm: options!.boardUsbMaxSkewMm,
          activeScreeningLimitMm: options!.boardUsbMaxSkewMm!,
        }
      : {}),
  };

  const pairUsb = (netP: string, netN: string, source: EvidenceSource) => {
    if (usedUsbNets.has(netP) || usedUsbNets.has(netN)) return;
    usedUsbNets.add(netP);
    usedUsbNets.add(netN);
    const evP = evidenceByNet.get(netP) ?? [];
    const evN = evidenceByNet.get(netN) ?? [];
    const connectors = [...new Set([...evP, ...evN].filter((e) => e.isUsbComponent).map((e) => e.designator))];
    const hosts = [
      ...new Set(
        [...evP, ...evN]
          .filter((e) => !e.isUsbComponent && isUsbCapableIc(schByDes.get(e.designator), fpByDes.get(e.designator)))
          .map((e) => e.designator)
      ),
    ];
    const hasVias = (project.pcb?.vias ?? []).some((v) => v.net === netP || v.net === netN);
    const layers = new Set((project.pcb?.tracks ?? []).filter((t) => t.net === netP || t.net === netN).map((t) => t.layer));
    const unresolvedReasons: string[] = [];
    if (connectors.length > 1) unresolvedReasons.push(`检测到多个 USB 接口（${connectors.join(', ')}），需人工确认分组`);
    if (hasVias) unresolvedReasons.push('USB 差分网络存在过孔，需复核换层与回流路径');
    if (layers.size > 1) unresolvedReasons.push(`USB 差分网络跨层（${[...layers].join('/')}），暂不自动等长提交`);
    if (source === 'name_fallback') unresolvedReasons.push('仅由网名回退识别，缺少原理图引脚证据');
    const pairId = connectors.length === 1 && hosts.length === 1
      ? `usb:${hosts[0]}->${connectors[0]}`
      : `usb:${netP}/${netN}`;
    usbPairs.push({
      pairId,
      netP,
      netN,
      protocol: 'USB',
      status: unresolvedReasons.length > 0 ? 'needs_review' : 'resolved',
      ...(unresolvedReasons.length > 0 ? { unresolvedReason: unresolvedReasons.join('；') } : {}),
      evidenceSource: source,
      connectors,
      hosts,
      thresholds,
    });
  };

  // Pair pin-evidenced USB nets by shared USB connector or host component
  for (const pNet of usbPByEvidence) {
    const pRefs = new Set((evidenceByNet.get(pNet) ?? []).map((e) => e.designator));
    let bestN: string | undefined;
    let bestShared = 0;
    for (const nNet of usbNByEvidence) {
      if (usedUsbNets.has(nNet)) continue;
      const shared = (evidenceByNet.get(nNet) ?? []).filter((e) => pRefs.has(e.designator)).length;
      if (shared > bestShared) {
        bestShared = shared;
        bestN = nNet;
      }
    }
    if (bestN && bestShared > 0) {
      pairUsb(pNet, bestN, 'pin_and_component');
    }
  }

  // Secondary name fallback ONLY for unambiguous USB naming pairs (never BAT+/BAT-, LED+/LED-)
  const byUpper = new Map([...allNets].map((n) => [n.toUpperCase(), n]));
  for (const net of allNets) {
    if (usedUsbNets.has(net)) continue;
    const u = net.toUpperCase();
    const candidates: Array<[string, string]> = [];
    if (/^(?:USB\d*_)?DP\d*$/.test(u)) candidates.push([u, u.replace(/DP(\d*)$/, 'DM$1')], [u, u.replace(/DP(\d*)$/, 'DN$1')]);
    if (/^USB\d*_D\+$/.test(u)) candidates.push([u, u.replace(/\+$/, '-')]);
    if (/^UD\+$/.test(u)) candidates.push([u, 'UD-']);
    for (const [pk, nk] of candidates) {
      const pNet = byUpper.get(pk);
      const nNet = byUpper.get(nk);
      if (pNet && nNet && !usedUsbNets.has(pNet) && !usedUsbNets.has(nNet)) {
        pairUsb(pNet, nNet, 'name_fallback');
        break;
      }
    }
  }

  // 3. Populate per-net role map
  for (const rawNet of allNets) {
    const ev = evidenceByNet.get(rawNet) ?? [];
    const usbPair = usbPairs.find((p) => p.netP === rawNet || p.netN === rawNet);
    if (usbPair) {
      rolesByNet.set(rawNet, {
        rawNet,
        role: usbPair.netP === rawNet ? 'USB_DP' : 'USB_DM',
        pairId: usbPair.pairId,
        evidenceSource: usbPair.evidenceSource,
        evidence: ev,
        reason: usbPair.evidenceSource === 'pin_and_component'
          ? `由器件与引脚连接识别为 USB 差分对（${usbPair.pairId}）`
          : `由网名规则识别为 USB 差分对（${usbPair.pairId}），待核对引脚`,
        status: usbPair.status,
        unresolvedReason: usbPair.unresolvedReason,
      });
      continue;
    }

    const xtal = crystalNets.get(rawNet);
    if (xtal) {
      rolesByNet.set(rawNet, {
        rawNet,
        role: xtal.role,
        pairId: `xtal:${xtal.designator}`,
        evidenceSource: xtal.source,
        evidence: ev,
        reason: `连接至晶振器件 ${xtal.designator}`,
        status: 'resolved',
      });
      continue;
    }

    if (GROUND_NET_RE.test(rawNet)) {
      rolesByNet.set(rawNet, {
        rawNet,
        role: 'GROUND',
        evidenceSource: ev.length > 0 ? 'pin_and_component' : 'name_fallback',
        evidence: ev,
        reason: '参考地网络',
        status: 'resolved',
      });
      continue;
    }

    if (POWER_NET_RE.test(rawNet) || isPowerRailNet(rawNet)) {
      rolesByNet.set(rawNet, {
        rawNet,
        role: 'POWER',
        evidenceSource: ev.length > 0 ? 'pin_and_component' : 'name_fallback',
        evidence: ev,
        reason: '电源轨网络',
        status: 'resolved',
      });
      continue;
    }

    // Explicit guard: nets named X1/X2 without crystal component evidence remain SIGNAL (never misclassified as crystal)
    rolesByNet.set(rawNet, {
      rawNet,
      role: 'SIGNAL',
      evidenceSource: ev.length > 0 ? 'pin_and_component' : 'name_fallback',
      evidence: ev,
      reason: '普通信号网络',
      status: 'resolved',
    });
  }

  return {
    rolesByNet,
    roles: [...rolesByNet.values()],
    usbPairs,
    crystalGroups,
    geometryAudit: auditProjectGeometry(project),
  };
}

export function isResolvedUsbNet(net: string, resolution?: NetRoleResolution): boolean {
  if (resolution) {
    const r = resolution.rolesByNet.get(net.trim());
    return r?.role === 'USB_DP' || r?.role === 'USB_DM';
  }
  return /^(?:USB\d*_(?:DP|DM|DN|D[+-])|UD[+-])$/i.test(net.trim());
}

export function isResolvedCrystalNet(net: string, resolution?: NetRoleResolution): boolean {
  if (resolution) {
    const r = resolution.rolesByNet.get(net.trim());
    return r?.role === 'CRYSTAL_IN' || r?.role === 'CRYSTAL_OUT' || r?.role === 'CRYSTAL_PIN';
  }
  return /^(?:OSC(?:32)?_?(?:IN|OUT)|XTAL_?(?:IN|OUT))$/i.test(net.trim());
}
