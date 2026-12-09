import JSZip from 'jszip';
import {
  AuditCoverageItem,
  AuditFinding,
  AuditReportBundle,
  BoardSelfReviewMetrics,
  CustomSkillRule,
  DesignDrawingAction,
  DesignPatchAction,
  EdaProject,
  EvidenceRef,
  GeometryMetrics,
  PcbFootprint,
  PcbTrack,
  PcbVia,
  PcbZone,
  RuleConflict,
  SchematicComponent,
  SchematicPin,
  SchematicWire,
} from '../types/eda';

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

function isPowerRailName(net?: string): boolean {
  if (!net) return false;
  const u = net.toUpperCase();
  return (
    u === '3V3' ||
    u === '5V' ||
    u === '1V8' ||
    u === '12V' ||
    u === '24V' ||
    u.startsWith('VCC') ||
    u.startsWith('VDD') ||
    u.startsWith('VBUS') ||
    u.startsWith('VIN') ||
    u.includes('3.3V')
  );
}

/**
 * Topology-driven Industrial Co-Design Audit Engine:
 * Zero hardcoded designators — dynamically discovers ICs, Buck/LDO regulators,
 * decoupling capacitors, differential pairs, keepouts, and DFM rules.
 */
export function runCoDesignAudit(project: EdaProject): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const components = project.schematic.components;
  const footprints = project.pcb.footprints;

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
              cliScript: `easyeda-pro exec "const r = await eda.sch_PrimitiveComponent.create({ lcscPart: 'C25804', designator: 'R_${target.comp.designator}_EN', value: '10k' }); await eda.sch_Netlist.connect('${net}', '3V3', r.uuid);"`,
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
                cliScript: `easyeda-pro exec "await eda.sch_PrimitiveComponent.modifyByDesignator('${rBotCand.comp.designator}', { value: '${idealRbotK}k' });"`,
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

  // 3. Dynamic I2C Pull-Up Check (matches any net containing SDA or SCL)
  for (const [netName, peers] of netPins.entries()) {
    const upper = netName.toUpperCase();
    if (!(upper.includes('SDA') || upper.includes('SCL')) || peers.length < 2) continue;
    const hasPullup = peers.some(
      (p) =>
        p.comp.category === 'PASSIVE' &&
        p.comp.pins.some((pin) => isPowerRailName(pin.net))
    );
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
          cliScript: `easyeda-pro exec "await eda.sch_PrimitiveComponent.create({ lcscPart: 'C23162', designator: '${resDes}', value: '4.7k' });"`,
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
            cliScript: `easyeda-pro exec "await eda.sch_Netlist.swapPinNets('${mcu.designator}', '${dpPin.number}', '${dnPin.number}');"`,
          },
        });
      }
    }
  }

  // 5. Schematic <-> PCB Consistency & Pad-to-Pin Netlist Verification
  for (const comp of components) {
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
        cliPatchScript: `easyeda-pro exec "await eda.pcb_Document.importChangesFromSchematic();"`,
      });
    } else if (fp.pads.length > 0 && comp.pins.length > 0) {
      for (const pad of fp.pads) {
        const schPin = comp.pins.find((p) => p.number === pad.number);
        if (schPin?.net && pad.net && schPin.net !== pad.net) {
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
            cliPatchScript: `easyeda-pro exec "await eda.pcb_Document.importChangesFromSchematic();"`,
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
        const layerBlocked = ko.restrictedLayers.includes('ALL') || ko.restrictedLayers.includes(zone.layer);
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
              cliScript: `easyeda-pro exec "await eda.pcb_PrimitivePour.addKeepoutForComponent('${fp.designator}', { marginMm: 1.5, layers: ['TOP', 'BOTTOM'] }); await eda.pcb_PrimitivePour.rebuildAll();"`,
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
            cliScript: `easyeda-pro exec "await eda.pcb_PrimitiveComponent.moveTo('${indFp.designator}', { x: ${(pwrFp.x + 4.5).toFixed(1)}, y: ${pwrFp.y.toFixed(1)} }); await eda.pcb_PrimitiveTrack.setWidthByNet('${swPin.net}', 0.8);"`,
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
      if (nearestCapFp && minDist > Math.max(icFp.width, icFp.height) * 0.75 + 4) {
        const targetX = Number(Math.max(3, icFp.x - icFp.width / 2 - 2.2).toFixed(1));
        const targetY = Number(icFp.y.toFixed(1));
        findings.push({
          id: `pcb-decouple-${nearestCapFp.designator}-${icFp.designator}`,
          code: 'CO-DEC-03',
          domain: 'CO_DESIGN',
          severity: 'warning',
          title: `去耦电容 ${nearestCapFp.designator} 距离 ${icFp.designator} (${rail}) 过远 (${minDist.toFixed(1)}mm)`,
          description: `芯片 ${icFp.designator} 的电源引脚 ${rail} 最近去耦电容 ${nearestCapFp.designator} 中心距达 ${minDist.toFixed(1)}mm，过长引线电感会削弱高频瞬态退耦能力。`,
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
            cliScript: `easyeda-pro exec "await eda.pcb_PrimitiveComponent.moveTo('${nearestCapFp.designator}', { x: ${targetX}, y: ${targetY} });"`,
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
      if (skew > 0.5) {
        findings.push({
          id: `si-diff-${pairKey}`,
          code: 'SI-DIFF-03',
          domain: 'PCB_SI',
          severity: skew > 1.5 ? 'warning' : 'info',
          title: `差分对 ${net}/${mate} 存在长度偏差 (ΔL = ${skew.toFixed(2)}mm)`,
          description: `${net} 总长 ${lenA.toFixed(2)}mm，${mate} 总长 ${lenB.toFixed(2)}mm。建议高速差分线控制等长误差 < 0.5mm。`,
          affectedDesignators: [],
          affectedNets: [net, mate],
          location: { view: 'pcb', x: trackByNet.get(net)?.[0]?.points[0]?.x, y: trackByNet.get(net)?.[0]?.points[0]?.y },
          fixSuggestion: `使用蛇形等长绕线 (Meander Tuning) 消除耦合失配。`,
          cliPatchScript: `easyeda-pro exec "await eda.pcb_Routing.tuneDiffPair(['${net}', '${mate}'], { maxSkewMm: 0.25 });"`,
        });
      }
    }
  }

  // 10. Geometric Segment-to-Segment PCB Clearance DRC
  const tracks = project.pcb.tracks;
  for (let i = 0; i < tracks.length; i++) {
    for (let j = i + 1; j < tracks.length; j++) {
      const tA = tracks[i];
      const tB = tracks[j];
      if (tA.layer !== tB.layer || tA.net === tB.net) continue;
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
      if (minClearance < project.board.minSpaceMm) {
        findings.push({
          id: `drc-clr-${tA.id}-${tB.id}`,
          code: 'DRC-CLR-01',
          domain: 'DFM',
          severity: 'error',
          title: `走线安全间距违例: ${tA.net} 与 ${tB.net} 净间距 ${Math.max(0, minClearance).toFixed(3)}mm < ${project.board.minSpaceMm}mm`,
          description: `${tA.layer} 层上的 ${tA.net} 与 ${tB.net} 走线边缘间距低于板厂最小线距 ${project.board.minSpaceMm}mm，存在短路或蚀刻桥连风险。`,
          affectedDesignators: [],
          affectedNets: [tA.net, tB.net],
          location: { view: 'pcb', x: tA.points[0]?.x, y: tA.points[0]?.y },
          fixSuggestion: `拉大 ${tA.net} 与 ${tB.net} 间距至 >= ${project.board.minSpaceMm}mm，或将其中一条移至底层走线。`,
          cliPatchScript: `easyeda-pro exec "await eda.pcb_Drc.checkClearance(['${tA.net}', '${tB.net}']);"`,
        });
      }
    }
  }

  // 11. JLCPCB DFM Trace Width & Via Drill Checks
  for (const trk of project.pcb.tracks) {
    if (trk.widthMm < project.board.minTraceMm) {
      findings.push({
        id: `dfm-trk-${trk.id}`,
        code: 'DFM-TRK-01',
        domain: 'DFM',
        severity: 'error',
        title: `走线 ${trk.net} 线宽 ${trk.widthMm}mm 低于工艺下限 (${project.board.minTraceMm}mm)`,
        description: `网络 ${trk.net} 的走线宽度仅 ${trk.widthMm}mm，在标准板厂制程中良率下降且可能导致过流发热。`,
        affectedDesignators: [],
        affectedNets: [trk.net],
        location: { view: 'pcb', x: trk.points[0]?.x, y: trk.points[0]?.y },
        fixSuggestion: `将 ${trk.net} 走线线宽提升至 >= 0.15mm (6mil)。`,
        patchAction: {
          id: `patch-widen-${trk.id}`,
          label: `加宽 ${trk.net} 走线至 0.15mm`,
          target: 'pcb',
          description: `更新 ${trk.id} 线宽为 0.15mm 满足 DFM`,
          changes: {
            updateTrackWidth: { trackId: trk.id, net: trk.net, newWidthMm: 0.15 },
          },
          cliScript: `easyeda-pro exec "await eda.pcb_PrimitiveTrack.setWidthByNet('${trk.net}', 0.15);"`,
        },
      });
    }
  }

  for (const via of project.pcb.vias) {
    if (via.drillMm < project.board.minDrillMm || via.outerMm - via.drillMm < 0.2) {
      findings.push({
        id: `dfm-via-${via.id}`,
        code: 'DFM-VIA-02',
        domain: 'DFM',
        severity: 'warning',
        title: `过孔 ${via.id} (${via.net}) 孔径 ${via.drillMm}mm / 外径 ${via.outerMm}mm 低于工艺标准`,
        description: `标准免费打样推荐过孔内径 >= ${project.board.minDrillMm}mm、焊环 >= 0.1mm。当前过孔 (${via.x}mm, ${via.y}mm) 可能触发额外加价或破孔。`,
        affectedDesignators: [],
        affectedNets: [via.net],
        location: { view: 'pcb', x: via.x, y: via.y },
        fixSuggestion: `将过孔修改为内径 0.3mm / 外径 0.6mm。`,
        cliPatchScript: `easyeda-pro exec "await eda.pcb_PrimitiveVia.modify('${via.id}', { holeDiameter: 0.3, diameter: 0.6 });"`,
      });
    }
  }

  // 12. Self-Drawn Board Schematic Usability Checks (Power Source, Decoupling, Crystal Load Caps)
  for (const [net, pins] of netPins.entries()) {
    if (!isPowerRailName(net)) continue;
    const hasPowerIn = pins.some((p) => p.pinType === 'POWER_IN');
    const hasSupply = pins.some(
      (p) => p.pinType === 'POWER_OUT' || p.comp.category === 'CONNECTOR' || p.comp.category === 'POWER'
    );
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
      findings.push({
        id: `sch-cap-${net}`,
        code: 'SCH-CAP-01',
        domain: 'ERC',
        severity: 'warning',
        title: `电源轨 ${net} 缺少去耦/储能电容`,
        description: `电源网络 ${net} 上未检出任何对地旁路电容 (C*)，上电瞬间及数字电路开关切换时可能引起电压跌落、MCU 复位或严重纹波。`,
        affectedDesignators: Array.from(new Set(pins.map((p) => p.comp.designator))),
        affectedNets: [net],
        location: { view: 'schematic', x: pins[0].comp.x, y: pins[0].comp.y },
        fixSuggestion: `在 ${net} 与 GND 之间至少就近放置 100nF (0402/0603) 高频去耦电容，并配合 4.7uF~10uF 储能电容。`,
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

  // 13. Self-Drawn PCB Layout: Unrouted Nets, Power Trace Ampacity, Footprint Collisions, Edge Clearances, Copper Pour Rationality
  const pcbDesSet = new Set(footprints.map((f) => f.designator));
  const routedNetSet = new Set(tracks.map((t) => t.net));
  const hasGndPour = project.pcb.zones.some((z) => ['GND', 'PGND', 'AGND'].includes(z.net.toUpperCase()));

  if (footprints.length >= 2) {
    for (const [net, pins] of netPins.entries()) {
      const uniquePcbComps = new Set(pins.map((p) => p.comp.designator).filter((d) => pcbDesSet.has(d)));
      if (uniquePcbComps.size < 2) continue;
      const isGnd = ['GND', 'PGND', 'AGND'].includes(net.toUpperCase());
      if (isGnd && hasGndPour) continue;
      if (!routedNetSet.has(net)) {
        findings.push({
          id: `pcb-unrouted-${net}`,
          code: 'PCB-UNROUTED-01',
          domain: 'CO_DESIGN',
          severity: 'error',
          title: `PCB 未布线飞线网络: ${net} (连接 ${uniquePcbComps.size} 个器件)`,
          description: `原理图网络 ${net} 连接了 ${Array.from(uniquePcbComps).join(', ')}，但在 PCB 上未检出任何对应铜皮走线${isGnd ? '或 GND 铺铜' : ''}，打样将导致开路。`,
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

  for (const trk of tracks) {
    const nu = trk.net.toUpperCase();
    const isPowerOrSw = isPowerRailName(trk.net) || nu === 'GND' || nu === 'PGND' || nu.includes('SW') || nu.includes('LX');
    if (isPowerOrSw && trk.widthMm >= project.board.minTraceMm && trk.widthMm < 0.35) {
      findings.push({
        id: `pcb-pwr-width-${trk.id}`,
        code: 'PCB-PWR-WIDTH',
        domain: 'PCB_SI',
        severity: 'warning',
        title: `电源/大电流走线 ${trk.net} 偏细 (${trk.widthMm}mm < 0.35mm)`,
        description: `电源或开关节点网络 ${trk.net} 线宽仅 ${trk.widthMm}mm，压降与温升风险偏高，建议至少 >= 0.4mm~0.8mm。`,
        affectedDesignators: [],
        affectedNets: [trk.net],
        location: { view: 'pcb', x: trk.points[0]?.x, y: trk.points[0]?.y },
        fixSuggestion: `将 ${trk.net} 主干走线加宽至 >= 0.5mm (约 20mil)，大电流路径优先铺铜连接。`,
        patchAction: {
          id: `patch-pwr-width-${trk.id}`,
          label: `加宽电源线 ${trk.net} 至 0.5mm`,
          target: 'pcb',
          description: `将 ${trk.net} 走线线宽提升至 0.5mm 降低压降与温升`,
          changes: {
            updateTrackWidth: { trackId: trk.id, net: trk.net, newWidthMm: 0.5 },
          },
          cliScript: `easyeda-pro exec "await eda.pcb_PrimitiveTrack.setWidthByNet('${trk.net}', 0.5);"`,
        },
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
      fixSuggestion: `建议在底层 (BOTTOM) 整板铺设 GND 铜皮并内缩板边 0.3~0.5mm，配合多个接地过孔缝合。`,
    });
  }

  const zones = project.pcb.zones;
  for (let i = 0; i < zones.length; i++) {
    const za = zones[i];
    const zEdge = Math.min(za.x, za.y, bw - (za.x + za.width), bh - (za.y + za.height));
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
      if (za.layer !== zb.layer || za.net === zb.net) continue;
      const ox = Math.min(za.x + za.width, zb.x + zb.width) - Math.max(za.x, zb.x);
      const oy = Math.min(za.y + za.height, zb.y + zb.height) - Math.max(za.y, zb.y);
      if (ox > 0 && oy > 0) {
        findings.push({
          id: `pcb-pour-clash-${za.id}-${zb.id}`,
          code: 'PCB-POUR-CLASH',
          domain: 'DFM',
          severity: 'error',
          title: `同层异网络铺铜重叠冲突: ${za.net} 与 ${zb.net} (${za.layer})`,
          description: `${za.layer} 层上网络 ${za.net} 与 ${zb.net} 的铺铜区域存在几何重叠 (${ox.toFixed(1)}×${oy.toFixed(1)}mm)，将引发直接短路或铺铜优先级错乱。`,
          affectedDesignators: [],
          affectedNets: [za.net, zb.net],
          location: { view: 'pcb', x: Math.max(za.x, zb.x), y: Math.max(za.y, zb.y) },
          fixSuggestion: `拆分同层不同网络铺铜边界并保持 >= 0.25mm 铜皮间距，或将不同电源铺铜分配到不同铜层。`,
        });
      }
    }
  }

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
    const swPin = pwrComp.pins.find((p) => p.name.toUpperCase() === 'SW' || p.name.toUpperCase() === 'LX');
    if (!swPin?.net) continue;
    const indPeer = (netPins.get(swPin.net) ?? []).find(
      (c) => c.id !== pwrComp.id && (c.designator.startsWith('L') || c.name.toUpperCase().includes('IND'))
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
  for (const ic of components.filter((c) => c.category === 'MCU' || c.category === 'SENSOR')) {
    const icFp = footprints.find((f) => f.designator === ic.designator);
    if (!icFp) continue;
    for (const pwrPin of ic.pins.filter((p) => p.type === 'POWER_IN' && isPowerRailName(p.net))) {
      const caps = (netPins.get(pwrPin.net!) ?? []).filter(
        (c) => c.category === 'PASSIVE' && c.designator.startsWith('C') && c.pins.some((p) => p.net === 'GND')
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

  const tracks = project.pcb.tracks;
  let minTrackClearanceMm: number | null = null;
  for (let i = 0; i < tracks.length; i++) {
    for (let j = i + 1; j < tracks.length; j++) {
      const tA = tracks[i];
      const tB = tracks[j];
      if (tA.layer !== tB.layer || tA.net === tB.net) continue;
      for (let sa = 1; sa < tA.points.length; sa++) {
        for (let sb = 1; sb < tB.points.length; sb++) {
          const centerDist = segmentToSegmentDist(tA.points[sa - 1], tA.points[sa], tB.points[sb - 1], tB.points[sb]);
          const clr = Math.max(0, centerDist - (tA.widthMm + tB.widthMm) / 2);
          minTrackClearanceMm = minTrackClearanceMm === null ? Number(clr.toFixed(3)) : Math.min(minTrackClearanceMm, Number(clr.toFixed(3)));
        }
      }
    }
  }

  const trackByNet = new Map<string, PcbTrack[]>();
  for (const trk of tracks) {
    const arr = trackByNet.get(trk.net) ?? [];
    arr.push(trk);
    trackByNet.set(trk.net, arr);
  }
  let diffPairMaxSkewMm: number | null = null;
  for (const net of trackByNet.keys()) {
    const u = net.toUpperCase();
    const mate = u.endsWith('_DP')
      ? net.slice(0, -3) + '_DM'
      : u.endsWith('_P')
      ? net.slice(0, -2) + '_N'
      : u === 'CAN_H'
      ? 'CAN_L'
      : null;
    if (mate && trackByNet.has(mate)) {
      const lenA = (trackByNet.get(net) ?? []).reduce((s, t) => s + computeTrackLengthMm(t), 0);
      const lenB = (trackByNet.get(mate) ?? []).reduce((s, t) => s + computeTrackLengthMm(t), 0);
      const skew = Number(Math.abs(lenA - lenB).toFixed(2));
      diffPairMaxSkewMm = diffPairMaxSkewMm === null ? skew : Math.max(diffPairMaxSkewMm, skew);
    }
  }

  const errPenalty = findings.filter((f) => f.severity === 'error').length * 14;
  const warnPenalty = (findings.filter((f) => f.severity === 'warning').length + buckFindings.length + decFindings.length + diffFindings.length) * 4;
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

export function evaluateBoardSelfReview(project: EdaProject): {
  metrics: BoardSelfReviewMetrics;
  findings: AuditFinding[];
} {
  const findings = runCoDesignAudit(project);
  const geom = evaluateGeometryMetrics(project, findings);

  const unroutedNets = findings
    .filter((f) => f.code === 'PCB-UNROUTED-01')
    .flatMap((f) => f.affectedNets);
  const thinPowerTracks = project.pcb.tracks
    .filter((trk) => {
      const nu = trk.net.toUpperCase();
      return (
        (isPowerRailName(trk.net) || nu === 'GND' || nu === 'PGND' || nu.includes('SW') || nu.includes('LX')) &&
        trk.widthMm < 0.35
      );
    })
    .map((t) => ({ net: t.net, widthMm: t.widthMm }));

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
  const clearanceScore = Math.max(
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
    },
    findings,
  };
}

export function runCoDesignAuditWithReport(project: EdaProject, snapshotId = 'live-snapshot'): AuditReportBundle {
  const findings = runCoDesignAudit(project).map((f) => ({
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
      note: '覆盖单端悬空、EN/NRST、多驱动源冲突、I2C 上拉与 USB DP/DM 反接。',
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
      area: '电源环路稳定性、SPICE 瞬态与 EMC/热仿真',
      status: 'not_covered',
      method: '未内置电路仿真引擎',
      note: '嘉立创EDA专业版及当前内核不执行 SPICE 仿真，复杂模拟/电源需在外部 ngspice 或实测中验证。',
    },
  ];

  return {
    snapshotId,
    verificationScope: 'rule_based_only',
    disclaimer: '本报告基于确定性规则合规检查与几何指标评估，不替代 SPICE 瞬态/环路仿真、热分析与 EMC 实测验证。',
    coverageSummary,
    geometryMetrics,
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
 * Generates the official EasyEDA Pro CLI script to read the live project from a running desktop client.
 * Safely supports both getState_*() SDK methods and direct primitive properties.
 */
export const LCEDA_CLIENT_SYNC_SCRIPT = `
const pick = (obj, fn, prop, fb) => {
  try {
    if (typeof obj?.[fn] === 'function') {
      const v = obj[fn]();
      if (v !== undefined && v !== null) return v;
    }
  } catch {}
  return obj?.[prop] !== undefined && obj?.[prop] !== null ? obj[prop] : fb;
};
const extractPts = (obj) => {
  const line = pick(obj, 'getState_Line', 'line', null);
  if (Array.isArray(line)) {
    const pts = [];
    for (let i = 0; i + 1 < line.length; i += 2) {
      const x = Number(line[i]), y = Number(line[i + 1]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
    }
    if (pts.length >= 2) return pts;
  }
  const sx = Number(pick(obj, 'getState_StartX', 'startX', NaN));
  const sy = Number(pick(obj, 'getState_StartY', 'startY', NaN));
  const ex = Number(pick(obj, 'getState_EndX', 'endX', NaN));
  const ey = Number(pick(obj, 'getState_EndY', 'endY', NaN));
  if ([sx, sy, ex, ey].every(Number.isFinite)) return [{ x: sx, y: sy }, { x: ex, y: ey }];
  return [];
};
const schComps = await eda.sch_PrimitiveComponent.getAll().catch(() => []);
const schWires = await (eda.sch_PrimitiveWire?.getAll?.() ?? Promise.resolve([])).catch(() => []);
const pcbComps = await eda.pcb_PrimitiveComponent.getAll().catch(() => []);
const pcbTracks = await eda.pcb_PrimitiveTrack.getAll().catch(() => []);
const pcbVias = await eda.pcb_PrimitiveVia.getAll().catch(() => []);
const rawSch = schComps.map((c, idx) => ({
  c,
  rx: Number(pick(c, 'getState_X', 'x', 60 + (idx % 4) * 165)) || 60 + (idx % 4) * 165,
  ry: Number(pick(c, 'getState_Y', 'y', 60 + Math.floor(idx / 4) * 130)) || 60 + Math.floor(idx / 4) * 130
}));
const rawSchWires = schWires.map((w, idx) => ({ w, idx, pts: extractPts(w) })).filter(w => w.pts.length >= 2);
const sxs = [...rawSch.map(s => s.rx), ...rawSchWires.flatMap(w => w.pts.map(p => p.x))];
const sys = [...rawSch.map(s => s.ry), ...rawSchWires.flatMap(w => w.pts.map(p => p.y))];
const sMinX = sxs.length ? Math.min(...sxs) : 0, sSpanX = Math.max(1, (sxs.length ? Math.max(...sxs) : 640) - sMinX);
const sMinY = sys.length ? Math.min(...sys) : 0, sSpanY = Math.max(1, (sys.length ? Math.max(...sys) : 360) - sMinY);
const toSchX = v => Number((45 + ((v - sMinX) / sSpanX) * 570).toFixed(1));
const toSchY = v => Number((40 + ((v - sMinY) / sSpanY) * 320).toFixed(1));
const rawPcb = pcbComps.map((f, idx) => ({
  id: String(pick(f, 'getState_PrimitiveId', 'uuid', 'pcb-' + idx)),
  designator: String(pick(f, 'getState_Designator', 'designator', 'U' + (idx + 1))),
  name: String(pick(f, 'getState_Name', 'value', '')),
  package: String(pick(f, 'getState_FootprintName', 'footprint', 'SMD')),
  rx: Number(pick(f, 'getState_X', 'x', 10 + idx * 8)) || 0,
  ry: Number(pick(f, 'getState_Y', 'y', 15)) || 0,
  rotation: Number(pick(f, 'getState_Rotation', 'rotation', 0)) || 0,
  layer: pick(f, 'getState_Layer', 'layer', 1) === 2 ? 'BOTTOM' : 'TOP'
}));
const rawTracksPts = pcbTracks.map(t => ({ t, pts: extractPts(t) }));
const xs = [...rawPcb.map(p => p.rx), ...rawTracksPts.flatMap(t => t.pts.map(p => p.x))];
const ys = [...rawPcb.map(p => p.ry), ...rawTracksPts.flatMap(t => t.pts.map(p => p.y))];
const minX = xs.length ? Math.min(...xs) : 0, maxX = xs.length ? Math.max(...xs) : 80;
const minY = ys.length ? Math.min(...ys) : 0, maxY = ys.length ? Math.max(...ys) : 60;
const span = Math.max(1, maxX - minX, maxY - minY);
const toMm = span > 15000 ? 0.01 : span > 500 ? 0.0254 : span > 280 ? 0.254 : 1;
const toX = v => Number(((v - minX) * toMm + 5).toFixed(2));
const toY = v => Number(((v - minY) * toMm + 5).toFixed(2));
return {
  projectName: (await eda.sys_Project?.getCurrentProjectInfo?.().catch(() => null))?.name || 'LCEDA Live Project',
  board: {
    widthMm: Math.max(30, Number(((maxX - minX) * toMm + 12).toFixed(1))),
    heightMm: Math.max(25, Number(((maxY - minY) * toMm + 12).toFixed(1)))
  },
  schematicComponents: rawSch.map(({ c, rx, ry }, idx) => {
    const des = String(pick(c, 'getState_Designator', 'designator', 'U' + (idx + 1)));
    const pinsRaw = pick(c, 'getState_Pins', 'pins', []);
    return {
      id: String(pick(c, 'getState_PrimitiveId', 'uuid', 'sch-' + idx)),
      designator: des,
      name: String(pick(c, 'getState_Name', 'name', des)),
      value: String(pick(c, 'getState_Value', 'value', '')),
      lcscPart: String(pick(c, 'getState_SupplierId', 'lcscPart', '')),
      footprint: String(pick(c, 'getState_FootprintName', 'footprint', 'SMD')),
      category: des.startsWith('U') ? 'MCU' : des.startsWith('J') ? 'CONNECTOR' : 'PASSIVE',
      x: toSchX(rx),
      y: toSchY(ry),
      width: 110,
      height: 74,
      pins: Array.isArray(pinsRaw) ? pinsRaw.map((p, pi) => ({
        number: String(pick(p, 'getState_PinNumber', 'number', pi + 1)),
        name: String(pick(p, 'getState_PinName', 'name', 'P' + (pi + 1))),
        type: String(pick(p, 'getState_ElectricalType', 'type', 'IO')),
        net: pick(p, 'getState_Net', 'net', undefined)
      })) : []
    };
  }),
  schematicWires: rawSchWires.map((w) => ({
    id: 'live-w-' + w.idx,
    net: String(pick(w.w, 'getState_Net', 'net', 'NET')),
    points: w.pts.map(p => ({ x: toSchX(p.x), y: toSchY(p.y) }))
  })),
  pcbFootprints: rawPcb.map(f => ({
    id: f.id, designator: f.designator, name: f.name, package: f.package,
    x: toX(f.rx), y: toY(f.ry), rotation: f.rotation, layer: f.layer,
    width: 5, height: 5, pads: []
  })),
  pcbTracks: rawTracksPts.filter(t => t.pts.length >= 2).map((item, idx) => ({
    id: String(pick(item.t, 'getState_PrimitiveId', 'uuid', 'trk-' + idx)),
    net: String(pick(item.t, 'getState_Net', 'net', 'NET')),
    layer: pick(item.t, 'getState_Layer', 'layer', 1) === 2 ? 'BOTTOM' : 'TOP',
    widthMm: Math.max(0.127, Math.min(4, Number(pick(item.t, 'getState_Width', 'widthMm', 0.25)) * toMm)),
    points: item.pts.map(p => ({ x: toX(p.x), y: toY(p.y) }))
  })),
  pcbVias: pcbVias.map((v, idx) => ({
    id: String(pick(v, 'getState_PrimitiveId', 'uuid', 'via-' + idx)),
    net: String(pick(v, 'getState_Net', 'net', 'GND')),
    x: toX(Number(pick(v, 'getState_X', 'x', 0)) || 0),
    y: toY(Number(pick(v, 'getState_Y', 'y', 0)) || 0),
    drillMm: 0.3,
    outerMm: 0.6
  }))
};
`.trim();

