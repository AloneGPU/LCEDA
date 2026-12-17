import type { EdaProject, SchematicComponent } from '../types/eda';

export type AssemblyChoice = 'keep' | 'omit_candidate' | 'needs_review';

export interface AssemblyDecision {
  choice: AssemblyChoice;
  feature: string;
  noDebug: boolean;
  noAcceptance: boolean;
  signature: string;
  affectedComponents: Array<{ designator: string; signature: string }>;
  updatedAt: string;
}

export interface CircuitInsight {
  component: SchematicComponent;
  summary: string;
  topologyNote: string;
  relatedComponents: SchematicComponent[];
  assemblyTargets: SchematicComponent[];
  assemblyTargetSignatures: Record<string, string>;
  pinFacts: Array<{ pin: string; name: string; net: string }>;
  evidence: string[];
  assemblyHint: string;
  assemblyChoice: AssemblyChoice;
  allowOmitCandidate: boolean;
  confidence: 'high' | 'medium' | 'low';
  signature: string;
}

export interface ComponentModelOpinion {
  model: string;
  interpretation: string;
  error?: string;
  omissionRisks: string[];
  unknowns: string[];
  evidenceRefs: string[];
}

export interface ComponentModelComparison {
  primary: ComponentModelOpinion;
  comparison: ComponentModelOpinion;
  disclaimer: string;
}

const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

const normalize = (value: string) => value.trim().toLocaleLowerCase();
const isGround = (net: string) => /^(?:gnd|agnd|dgnd|ground|vss|vssa)(?:\b|[_-])/i.test(net.trim());
const isSupply = (net: string) => /^(?:vcc|vdd|vbat|vbus|vin|vout|[+-]?\d+(?:\.\d+)?v|\d+v\d+)(?:\b|[_-]|$)/i.test(net.trim());
const isPowerNet = (net: string) => isGround(net) || isSupply(net);
const isLed = (part: SchematicComponent) =>
  /(?:led|发光二极管|指示灯)/i.test(`${part.name} ${part.value}`);
const isResistor = (part: SchematicComponent) =>
  part.category === 'PASSIVE' && /(?:\d\s*[kKmM]?\s*(?:Ω|ohm|r)\b|\bresistor\b|电阻)/i.test(`${part.name} ${part.value}`) ||
  /^r\d+/i.test(part.designator);

function connectedParts(project: EdaProject, component: SchematicComponent): SchematicComponent[] {
  const nets = new Set(component.pins.map((pin) => normalize(pin.net ?? '')).filter(Boolean));
  return project.schematic.components.filter(
    (candidate) => candidate.id !== component.id && candidate.pins.some((pin) => nets.has(normalize(pin.net ?? '')))
  );
}

function componentSignature(project: EdaProject, component: SchematicComponent): string {
  const neighbors = connectedParts(project, component);
  const describe = (part: SchematicComponent) => ({
    id: part.id,
    designator: part.designator,
    name: part.name,
    value: part.value,
    category: part.category,
    footprint: part.footprint,
    lcscPart: part.lcscPart ?? '',
    pins: part.pins.map((pin) => [pin.number, normalize(pin.net ?? '')]).sort(([a], [b]) => String(a).localeCompare(String(b))),
  });
  return JSON.stringify({
    project: project.id,
    component: describe(component),
    neighbors: neighbors.map(describe).sort((a, b) => a.id.localeCompare(b.id)),
  });
}

function detectSeriesIndicator(
  project: EdaProject,
  component: SchematicComponent,
  neighbors: SchematicComponent[]
): { pair: SchematicComponent[]; junction: string } | null {
  const led = isLed(component) ? component : neighbors.find(isLed);
  const resistor = isResistor(component) ? component : neighbors.find(isResistor);
  if (!led || !resistor || led.id === resistor.id) return null;

  const ledNets = new Set(led.pins.map((pin) => normalize(pin.net ?? '')).filter(Boolean));
  const resistorNets = new Set(resistor.pins.map((pin) => normalize(pin.net ?? '')).filter(Boolean));
  const shared = [...ledNets].filter((net) => resistorNets.has(net));
  const junction = shared.find((net) => {
    const connected = project.schematic.components.filter((part) =>
      part.pins.some((pin) => normalize(pin.net ?? '') === net)
    );
    return connected.length === 2 && !isPowerNet(net);
  });
  return junction ? { pair: [resistor, led], junction } : null;
}

export function circuitInsightForComponent(
  project: EdaProject,
  designator: string,
  savedDecision?: AssemblyDecision
): CircuitInsight | null {
  const component = project.schematic.components.find((part) => part.designator === designator);
  if (!component) return null;

  const neighbors = connectedParts(project, component);
  const pinFacts = component.pins
    .filter((pin) => Boolean(pin.net?.trim()))
    .map((pin) => ({ pin: pin.number, name: pin.name, net: pin.net! }));
  const signature = componentSignature(project, component);
  const series = detectSeriesIndicator(project, component, neighbors);
  const relatedComponents = series
    ? series.pair.filter((part) => part.id !== component.id)
    : neighbors.slice(0, 8);
  const assemblyTargets = series ? series.pair : [component];

  let summary = '当前工程记录了该器件的引脚和网络。可以依据下方连接关系核对用途，现有数据不足以自动判断其完整功能。';
  let topologyNote = neighbors.length
    ? `有 ${neighbors.length} 个其他器件与它共享至少一个网络。`
    : '工程数据中没有找到与该器件相连的其他器件。';
  let assemblyHint = '建议先确认整机功能和调试需求，再决定是否装配。';
  let confidence: CircuitInsight['confidence'] = pinFacts.length > 0 ? 'medium' : 'low';

  if (series) {
    const resistor = series.pair.find(isResistor)!;
    const led = series.pair.find(isLed)!;
    const outerNets = [...new Set(series.pair.flatMap((part) =>
      part.pins.map((pin) => pin.net ?? '').filter((net) => net && normalize(net) !== series.junction)
    ))];
    summary = `${resistor.designator} 与 ${led.designator} 通过内部网络 ${series.junction} 相连，符合电阻与 LED 串联支路的连接特征。`;
    topologyNote = `已从工程网表找到两器件的共用网络；支路两端涉及 ${outerNets.join('、') || '未命名网络'}。这是拓扑识别结果，不代表已核实 LED 极性、驱动能力或电流。`;
    assemblyHint = '如果产品不需要这项指示功能，且调试和生产验收也不依赖它，可将这组器件标记为省装候选。省装应保留为 BOM/装配方案决策，不会改动原理图。';
    confidence = 'high';
  } else if (component.category === 'POWER') {
    summary = '器件类别标记为电源类。下方列出它实际连接的引脚网络，器件功能仍需结合完整型号和数据手册确认。';
  } else if (component.category === 'MCU') {
    summary = '器件类别标记为微控制器。下方连接表可用于查看电源、接口和信号引脚当前接入的网络。';
  } else if (component.category === 'CONNECTOR') {
    summary = '器件类别标记为连接器。查看各引脚对应网络以确认外部接口用途，网名本身不能证明外接设备兼容性。';
  }

  const evidence = [component, ...relatedComponents].flatMap((part) =>
    part.pins
      .filter((pin) => Boolean(pin.net?.trim()))
      .slice(0, part.id === component.id ? 12 : 6)
      .map((pin) => `${part.designator}.${pin.number} (${pin.name}) → ${pin.net}`)
  ).slice(0, 20);
  if (component.lcscPart) evidence.unshift(`立创商城编号 ${component.lcscPart}（来自工程器件属性）`);
  const datasheet = project.datasheets.find((sheet) => sheet.id === component.datasheetId);
  if (datasheet) evidence.push(`已关联数据手册：${datasheet.partNumber} · ${datasheet.manufacturer}`);

  const decision = savedDecision?.signature === signature ? savedDecision : undefined;

  return {
    component,
    summary,
    topologyNote,
    relatedComponents,
    assemblyTargets,
    assemblyTargetSignatures: Object.fromEntries(assemblyTargets.map((part) => [part.designator, componentSignature(project, part)])),
    pinFacts,
    evidence,
    assemblyHint,
    assemblyChoice: decision?.choice ?? 'needs_review',
    allowOmitCandidate: Boolean(series),
    confidence,
    signature,
  };
}

/** Produce a review CSV from the current project snapshot and matching saved decisions. */
export function buildAssemblyDecisionCsv(
  project: EdaProject,
  decisions: Record<string, AssemblyDecision>
): string {
  const rows = [[
    'Designator', 'Value', 'LCSC Part', 'Footprint', 'Assembly Status', 'Feature', 'No Debug Need', 'No Acceptance Need', 'Decision Updated At',
  ]];
  for (const component of project.schematic.components) {
    const key = `${project.id}::${component.designator}`;
    const insight = circuitInsightForComponent(project, component.designator, decisions[key]);
    const saved = decisions[key];
    const current = Object.values(decisions).find((decision) =>
      decision.affectedComponents?.some((target) =>
        target.designator === component.designator && target.signature === componentSignature(project, component)
      )
    ) ?? (saved && insight?.signature === saved.signature ? saved : undefined);
    const confirmedOmit = insight?.allowOmitCandidate && current?.choice === 'omit_candidate' &&
      current.noDebug && current.noAcceptance && current.feature.trim();
    rows.push([
      component.designator,
      component.value || component.name,
      component.lcscPart || '',
      component.footprint,
      confirmedOmit ? 'DNP candidate' : current ? current.choice === 'keep' ? 'Keep' : 'Review' : 'Unreviewed',
      current?.feature || '',
      current?.noDebug ? 'Yes' : 'No',
      current?.noAcceptance ? 'Yes' : 'No',
      current?.updatedAt || '',
    ]);
  }
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
