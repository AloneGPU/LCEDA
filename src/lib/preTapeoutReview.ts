import type {
  AuditFinding,
  BoardSelfReviewMetrics,
  CustomSkillProfile,
  EdaProject,
  PreTapeoutAngleId,
  PreTapeoutDimensionStatus,
  PreTapeoutFinding,
  PreTapeoutManualCheckItem,
  PreTapeoutRedlineItem,
  PreTapeoutReviewReport,
} from '../types/eda';
import { evaluateBoardSelfReview, runCoDesignAuditWithReport } from './edaAnalyzer';
import { analyzeCircuitTopology } from './topologyAnalyzer';

export interface LiveInspectionSummary {
  documentId?: string;
  ok: boolean;
  boardName?: string;
  officialDrcCount: number;
  ratTotal: number;
  copperLineCount?: number;
  viaCount?: number;
  pourCount?: number;
  overlapCount?: number;
  edgeMisalignedCount?: number;
  outOfBoardCount: number;
  qualityScore?: number;
  detailedViolations?: Array<{
    errorType: string;
    ruleName?: string;
    message: string;
    obj1?: string;
    obj2?: string;
    position?: { x: number; y: number };
  }>;
}

export interface RunPreTapeoutCrossReviewOptions {
  project: EdaProject | null;
  customSkill?: CustomSkillProfile | null;
  liveInspection?: LiveInspectionSummary | null;
}

const ANGLE_TITLES: Record<PreTapeoutAngleId, string> = {
  electrical_logic: '角度 1 · 原理图电气逻辑与上电安全',
  symbol_footprint_polarity: '角度 2 · 符号-封装-极性-丝印与朝向',
  current_decoupling_return: '角度 3 · 载流-去耦-净空与地回流',
};

function mapFindingAngle(f: AuditFinding): PreTapeoutAngleId {
  if (f.domain === 'ERC' || f.domain === 'DATASHEET') return 'electrical_logic';
  if (
    f.code.includes('SILK') ||
    f.code.includes('FOOTPRINT') ||
    f.code.includes('LCSC') ||
    f.code.includes('BOARD-EDGE')
  ) {
    return 'symbol_footprint_polarity';
  }
  return 'current_decoupling_return';
}

function severityToRisk(sev: AuditFinding['severity']): 'P0' | 'P1' | 'P2' {
  if (sev === 'error') return 'P0';
  if (sev === 'warning') return 'P1';
  return 'P2';
}

function uniqStrings(arr: string[], max = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of arr) {
    const s = String(raw || '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Independent 3-angle pre-tapeout cross-review implementing `aipcb` rules:
 *   "ERC/DRC 0 报错 ≠ 可直接打板"
 * Inspects electrical logic & safe power-on states, symbol/footprint/polarity/edge alignment,
 * and current capacity / decoupling / keepout / return plane, returning risk-ranked findings
 * plus a 5-8 item concrete human final sign-off checklist.
 */
export function runPreTapeoutCrossReview(
  opts: RunPreTapeoutCrossReviewOptions
): PreTapeoutReviewReport {
  const { project, customSkill = null } = opts;
  // Local drafts and unrelated open documents must be reviewed separately.
  const live = opts.liveInspection;
  const liveInspection = live?.ok && live.documentId && (!project || project.capture?.pcbDocumentId === live.documentId)
    && [live.officialDrcCount, live.ratTotal, live.outOfBoardCount].every(n => Number.isSafeInteger(n) && n >= 0) ? live : null;
  const findings: PreTapeoutFinding[] = [];
  const existingKeys = new Set<string>();

  const pushFinding = (f: PreTapeoutFinding) => {
    const key = `${f.angle}::${f.title}`;
    if (existingKeys.has(key)) return;
    existingKeys.add(key);
    findings.push(f);
  };

  let detErrors = 0;
  let detWarnings = 0;
  let auditFindings: AuditFinding[] = [];
  let boardMetrics: BoardSelfReviewMetrics | null = null;

  const comps = project?.schematic.components ?? [];
  const fps = project?.pcb.footprints ?? [];
  const topo = project ? analyzeCircuitTopology(project) : null;

  if (project) {
    const bundle = runCoDesignAuditWithReport(project, 'pre-tapeout', customSkill);
    const { metrics } = evaluateBoardSelfReview(project, customSkill);
    auditFindings = bundle.findings;
    boardMetrics = metrics;
    detErrors = bundle.findings.filter((f) => f.severity === 'error').length;
    detWarnings = bundle.findings.filter((f) => f.severity === 'warning').length;

    for (const af of bundle.findings) {
      pushFinding({
        id: `pt-${af.code}-${findings.length + 1}`,
        angle: mapFindingAngle(af),
        risk: severityToRisk(af.severity),
        title: `[${af.code}] ${af.title}`,
        detail: af.description,
        targets: uniqStrings([...af.affectedDesignators, ...af.affectedNets], 6),
        verifyMethod:
          af.domain === 'ERC' || af.domain === 'DATASHEET'
            ? '对照芯片手册引脚表与原理图网表逐脚核对连接方向与分压/限流值'
            : '在嘉立创EDA PCB 画布中定位对应对象，实测线宽/间距/边界余量',
        fixSuggestion: af.fixSuggestion || '按上述建议修正原理图或 PCB 几何参数后复检。',
      });
    }

    // ---- Angle 1 extras: electrical logic & power-on safe defaults ----
    const usbConns = comps.filter((c) => /type-?c|usb/i.test(`${c.name} ${c.value} ${c.footprint}`));
    if (usbConns.length > 0) {
      const hasCc1 = comps.some((c) => c.pins.some((p) => /(?:^|_)CC1(?:_|$)/i.test(p.net || '')));
      const hasCc2 = comps.some((c) => c.pins.some((p) => /(?:^|_)CC2(?:_|$)/i.test(p.net || '')));
      if (!hasCc1 || !hasCc2) {
        pushFinding({
          id: 'pt-typec-cc-check',
          angle: 'electrical_logic',
          risk: 'P0',
          title: 'Type-C 接口缺少完整 CC1/CC2 5.1kΩ 下拉识别电阻',
          detail: '未检测到 CC1 与 CC2 两条配置通道均挂接 5.1kΩ 到 GND，Type-C 对 Type-C 供电线将无法触发 5V 输出。',
          targets: usbConns.map((c) => c.designator),
          verifyMethod: '确认 Type-C 座子 CC1 与 CC2 各自独立通过一颗 5.1kΩ 电阻接 GND（不可两脚短接共电阻）。',
          fixSuggestion: '为 CC1 和 CC2 分别增补独立 5.1kΩ (0603/0805) 下拉电阻至 GND。',
        });
      }

      const hasEsd = comps.some((c) => /esd|tvs|usblc|srv05|tpd|smbj/i.test(`${c.name} ${c.value}`));
      if (!hasEsd) {
        pushFinding({
          id: 'pt-external-esd',
          angle: 'electrical_logic',
          risk: 'P2',
          title: '外部 USB/供电接口未检出专用 ESD/TVS 防护器件',
          detail: '直接插拔接口缺少 VBUS/D+/D- TVS 防护时，人体静电或热插拔浪涌可能击穿串口桥或 MCU IO。',
          targets: usbConns.map((c) => c.designator),
          verifyMethod: '核对产品是否需要裸板热插拔；量产或经常插拔建议在 USB D+/D-/VBUS 靠近接口处加低容值 ESD/TVS。',
          fixSuggestion: '可在接口紧邻位置追加 USBLC6-2SC6 等低结电容 ESD 保护器件，并串联防反接/PTC。',
        });
      }
    }

    const mcuComps = comps.filter((c) => /stm32|esp32|rp2040|gd32|ch32|nrf|mcu/i.test(`${c.name} ${c.value}`));
    if (mcuComps.length > 0) {
      // Live captures from EasyEDA often lose the symbolic pin name (it comes
      // back as P44/P7), so also recognize the real net name and verify the
      // passive network around it instead of declaring BOOT0/NRST missing.
      const gndNet = /^(GND|AGND|DGND|PGND)$/i;
      const railNet = /^(3V3|3\.3V|VCC|VDD|VBAT|\+3V3)$/i;
      const bootNets = new Set<string>();
      const resetNets = new Set<string>();
      for (const m of mcuComps) {
        for (const p of m.pins) {
          const net = (p.net || '').trim();
          if (!net) continue;
          if (/BOOT/i.test(p.name || '') || /BOOT/i.test(net)) bootNets.add(net);
          if (/NRST|RESET|\bEN\b/i.test(p.name || '') || /NRST|RESET/i.test(net)) resetNets.add(net);
        }
      }
      const otherNetsOf = (c: (typeof comps)[number], net: string) =>
        c.pins.map((p) => (p.net || '').trim()).filter((n) => n && n !== net);
      const bootPulled = [...bootNets].some((net) =>
        comps.some((c) => /^R/i.test(c.designator || '') && c.pins.some((p) => p.net === net) &&
          otherNetsOf(c, net).some((n) => gndNet.test(n))));
      const resetRc = [...resetNets].some((net) => {
        const hasPull = comps.some((c) => /^R/i.test(c.designator || '') && c.pins.some((p) => p.net === net) &&
          otherNetsOf(c, net).some((n) => railNet.test(n)));
        const hasCap = comps.some((c) => /^C/i.test(c.designator || '') && c.pins.some((p) => p.net === net) &&
          otherNetsOf(c, net).some((n) => gndNet.test(n)));
        return hasPull && hasCap;
      });
      const hasBootPull = mcuComps.some((m) =>
        m.pins.some((p) => /BOOT/i.test(p.name) && Boolean(p.net))
      ) || bootPulled;
      const hasResetPin = mcuComps.some((m) =>
        m.pins.some((p) => /NRST|RESET|\bEN\b/i.test(p.name) && Boolean(p.net))
      ) || resetRc;
      if (!hasBootPull) {
        pushFinding({
          id: 'pt-mcu-boot-state',
          angle: 'electrical_logic',
          risk: 'P1',
          title: 'MCU 启动模式引脚（BOOT0）上电默认电平待核验',
          detail: '未检测到明确拉定的 BOOT 启动网络；若上电引脚浮空，芯片可能偶发进入串口 ISP 而不运行主程序。',
          targets: mcuComps.map((c) => c.designator),
          verifyMethod: '确认 BOOT0 通过 10kΩ 电阻可靠下拉至 GND（如支持串口下载则确认跳线/按键开关状态）。',
          fixSuggestion: '为 BOOT0 增加 10kΩ 固定下拉电阻并核对启动模式真值表。',
        });
      }
      if (!hasResetPin) {
        pushFinding({
          id: 'pt-mcu-reset-state',
          angle: 'electrical_logic',
          risk: 'P1',
          title: 'MCU 复位/使能引脚（NRST/EN）上电阻容网络待确认',
          detail: '未检出连接到 NRST/EN 的确定网络，上电复位延迟不足或浮空容易引起死机或难烧录。',
          targets: mcuComps.map((c) => c.designator),
          verifyMethod: '核对 NRST/EN 是否配备上拉电阻与 100nF 对地滤波电容。',
          fixSuggestion: '补充 10kΩ 上拉 + 100nF 下拉 RC 复位网络。',
        });
      }
    }

    // ---- Angle 2 extras: symbol / footprint / polarity / orientation ----
    const unverifiedLcsc = comps.filter((c) => !c.lcscPart || !/^C\d+$/i.test(c.lcscPart.trim()));
    if (unverifiedLcsc.length > 0) {
      pushFinding({
        id: 'pt-missing-lcsc',
        angle: 'symbol_footprint_polarity',
        risk: 'P1',
        title: `${unverifiedLcsc.length} 颗器件缺少标准立创商城料号（LCSC ID）`,
        detail: `未绑定真实 C 编号会导致嘉立创贴片/BOM 匹配错封装或引脚顺序漂移：${unverifiedLcsc
          .slice(0, 6)
          .map((c) => c.designator)
          .join('、')}`,
        targets: unverifiedLcsc.slice(0, 6).map((c) => c.designator),
        verifyMethod: '核对 BOM 表每一行器件的立创料号、焊盘间距与引脚序号（1脚对应关系）。',
        fixSuggestion: '使用立创库检索绑定真实 C 编号，并抽检符号-封装引脚一一映射。',
      });
    }

    if (metrics.footprintCollisions.length > 0) {
      pushFinding({
        id: 'pt-fp-overlap',
        angle: 'symbol_footprint_polarity',
        risk: 'P0',
        title: `检测到 ${metrics.footprintCollisions.length} 组器件封装包围盒碰撞`,
        detail: metrics.footprintCollisions
          .slice(0, 4)
          .map((c) => `${c.a} ↔ ${c.b}(${c.layer})`)
          .join('；'),
        targets: uniqStrings(metrics.footprintCollisions.flatMap((c) => [c.a, c.b]), 6),
        verifyMethod: '在 PCB 视图核对丝印外框/焊盘安全间距及接插件、按键操作空间。',
        fixSuggestion: '调整重叠器件位置或旋转角度，确保焊盘与丝印体框完全分离。',
      });
    }

    if (metrics.boardEdgeViolations.length > 0) {
      pushFinding({
        id: 'pt-board-edge',
        angle: 'symbol_footprint_polarity',
        risk: 'P0',
        title: `有 ${metrics.boardEdgeViolations.length} 个封装/对象靠近或超出板框边缘`,
        detail: metrics.boardEdgeViolations
          .slice(0, 4)
          .map((e) => `${e.target}(边距 ${e.clearanceMm.toFixed(2)}mm)`)
          .join('；'),
        targets: uniqStrings(metrics.boardEdgeViolations.map((e) => e.target), 6),
        verifyMethod: '核对板框切割线（BoardOutline）与焊盘/铜皮边缘距离，非接插件外露焊盘需满足板边安全距。',
        fixSuggestion: '将非板边器件内移至少 0.5mm 以上；Type-C 等接插件核对其开口确实朝板外。',
      });
    }

    // ---- Angle 3 extras: current capacity, decoupling, keepout & return plane ----
    if (metrics.thinPowerTracks.length > 0) {
      pushFinding({
        id: 'pt-thin-power',
        angle: 'current_decoupling_return',
        risk: 'P1',
        title: `${metrics.thinPowerTracks.length} 条电源走线过细（载流余量不足）`,
        detail: metrics.thinPowerTracks
          .slice(0, 5)
          .map((t) => `${t.net}:${t.widthMm}mm`)
          .join('、'),
        targets: uniqStrings(metrics.thinPowerTracks.map((t) => t.net), 6),
        verifyMethod: '核对 VBUS/5V/3V3 主干线宽（建议 ≥ 0.4~0.8mm，大电流 ≥ 1mm）及换层过孔数量（1A 建议 ≥ 2 颗 0.3/0.6mm 过孔）。',
        fixSuggestion: '加粗电源主干走线至 0.5mm+ 或改为电源铺铜并增补换层过孔。',
      });
    }

    if (metrics.powerRailsWithoutDecoupling.length > 0) {
      pushFinding({
        id: 'pt-missing-decoupling',
        angle: 'current_decoupling_return',
        risk: 'P1',
        title: '部分电源域未匹配贴近引脚的高频去耦电容',
        detail: `缺少明确 100nF 去耦关联的电源轨：${metrics.powerRailsWithoutDecoupling.join('、')}`,
        targets: metrics.powerRailsWithoutDecoupling,
        verifyMethod: '确认每组芯片 VDD/VCC 引脚 3~5mm 内至少放置 1 颗 100nF 电容先经过电容焊盘再进芯片引脚。',
        fixSuggestion: '在主控/稳压芯片每组供电引脚紧邻处补足 100nF (0402/0603) 去耦电容。',
      });
    }

    const isRfOrNfc = comps.some((c) => /esp32|nfc|rf|st25dv|nt3h|nrf|lora|ble|wifi/i.test(`${c.name} ${c.value}`));
    if (!metrics.hasGndPour && !isRfOrNfc && comps.length >= 4) {
      pushFinding({
        id: 'pt-no-gnd-pour',
        angle: 'current_decoupling_return',
        risk: 'P1',
        title: '未检测到底层/整板 GND 大面积铺铜参考平面',
        detail: '缺少完整地平面会使高速时钟（晶振/USB/SWD）回流路径变长、EMI 增大且抗干扰下降。',
        targets: ['GND'],
        verifyMethod: '在 PCB 底层确认 GND 铺铜连通完整、无大面积孤岛/死铜，晶振下方避免跨分割缝。',
        fixSuggestion: '在 BottomLayer 创建 GND 铺铜并执行铺铜重建与缝合过孔（射频天线净空区除外）。',
      });
    }
  }

  // ---- Live EasyEDA Pro Desktop State Overlay ----
  if (liveInspection && liveInspection.ok) {
    if (liveInspection.outOfBoardCount > 0) {
      pushFinding({
        id: 'pt-live-oob',
        angle: 'symbol_footprint_polarity',
        risk: 'P0',
        title: `真机客户端检测到 ${liveInspection.outOfBoardCount} 个器件超出板框范围`,
        detail: `画布「${liveInspection.boardName || '当前PCB'}」仍有器件位于板框外侧，直接打板将丢失焊盘或导致飞线未连。`,
        targets: ['BoardOutline'],
        verifyMethod: '切回嘉立创EDA PCB 页缩放到全板视图，核对所有器件均位于紫/黄板框内部。',
        fixSuggestion: '执行「导入变更 / 自动布局校准」或手动将越界封装移入板框内并重新铺铜。',
      });
    }
    if (liveInspection.edgeMisalignedCount && liveInspection.edgeMisalignedCount > 0) {
      pushFinding({
        id: 'pt-live-edge-align',
        angle: 'symbol_footprint_polarity',
        risk: 'P1',
        title: `真机 USB/Type-C 板边接口朝向或贴边余量异常（${liveInspection.edgeMisalignedCount} 处）`,
        detail: 'USB/Type-C 若未贴边且开口未朝板外，焊接后插头会顶撞相邻元件或根本无法插线。',
        targets: ['J1'],
        verifyMethod: '放大检查 Type-C 舌片与定位柱到板边距离（通常与板边平齐或微伸出 0~0.5mm，开口侧朝板外无遮挡）。',
        fixSuggestion: '使用闭环优化自动对齐板边朝向，或手动旋转 Type-C 并紧贴左侧板边放置。',
      });
    }
    if (liveInspection.officialDrcCount > 0) {
      const sampleMsgs = (liveInspection.detailedViolations ?? [])
        .slice(0, 4)
        .map((v) => `[${v.errorType}${v.ruleName ? ':' + v.ruleName : ''}] ${v.message}`)
        .join('；');
      pushFinding({
        id: 'pt-live-drc',
        angle: 'current_decoupling_return',
        risk: 'P0',
        title: `真机官方 DRC 仍有 ${liveInspection.officialDrcCount} 项未清零报错`,
        detail: sampleMsgs || '官方 DRC 检测未通过，存在线距/孔距/铜皮间距或槽孔冲突风险。',
        targets: uniqStrings(
          (liveInspection.detailedViolations ?? []).flatMap((v) => [v.obj1 || '', v.obj2 || '']),
          6
        ),
        verifyMethod: '在嘉立创EDA右侧 DRC 面板逐条双击跳转高亮，区分“真实短路风险”与“接插件异形槽孔官方提示”。',
        fixSuggestion: '优先运行「持续优化至 0 DRC」，对不可自动消去的槽孔/极限间距违规按规则微调焊盘周边走线。',
      });
    }
    if (liveInspection.ratTotal > 0) {
      pushFinding({
        id: 'pt-live-ratlines',
        angle: 'current_decoupling_return',
        risk: 'P0',
        title: `真机 PCB 存在 ${liveInspection.ratTotal} 条未连接飞线（开路风险）`,
        detail: '未清零的飞线意味着电气网络断路，打板后必出现功能失效或悬空噪声。',
        targets: ['Ratlines'],
        verifyMethod: '在嘉立创EDA打开飞线层显示，缩放核对全部网络飞线归零，GND 依赖铺铜时确认铺铜已重建。',
        fixSuggestion: '重新构建 GND 铺铜或补充换层过孔与局部走线，确保飞线数 = 0。',
      });
    }
  }

  // Sort findings P0 -> P1 -> P2
  const riskOrder = { P0: 0, P1: 1, P2: 2 };
  findings.sort((a, b) => riskOrder[a.risk] - riskOrder[b.risk]);

  // Build 3-angle status summary
  const angleIds: PreTapeoutAngleId[] = [
    'electrical_logic',
    'symbol_footprint_polarity',
    'current_decoupling_return',
  ];
  const angles = angleIds.map((aid) => {
    const sub = findings.filter((f) => f.angle === aid);
    const hasP0 = sub.some((f) => f.risk === 'P0');
    const hasP1 = sub.some((f) => f.risk === 'P1');
    const status: PreTapeoutReviewReport['angles'][number]['status'] =
      hasP0 ? 'fail' : hasP1 ? 'warn' : !comps.length || !fps.length ? 'pending' : 'pass';
    const summary =
      status === 'pending' ? '缺少原理图器件或 PCB 封装，待补充工程数据。' : sub.length === 0
        ? '本维度未发现自动检出的风险，仍需结合实物尺寸人工终检。'
        : `检出 ${sub.length} 项重点（P0:${sub.filter((x) => x.risk === 'P0').length} / P1:${sub.filter((x) => x.risk === 'P1').length} / P2:${sub.filter((x) => x.risk === 'P2').length}），首项：${sub[0].title}`;
    return {
      id: aid,
      title: ANGLE_TITLES[aid],
      status,
      summary,
      findingCount: sub.length,
    };
  });

  // Build 5-8 concrete manual sign-off checklist items covering all 5 aipcb final categories
  const powerTargets = uniqStrings(
    [
      ...(topo?.powerRails.map((r) => r.net) ?? []),
      ...comps.filter((c) => /ldo|1117|tps|mp|dcdc|type-?c/i.test(`${c.name} ${c.value}`)).map((c) => c.designator),
    ],
    5
  );
  const keyPinTargets = uniqStrings(
    comps
      .filter((c) => /stm32|esp32|ch340|st25|mcu|uart|usb/i.test(`${c.name} ${c.value}`))
      .map((c) => c.designator),
    5
  );
  const pkgTargets = uniqStrings(
    [
      ...comps.filter((c) => /type-?c|usb|led|sw|y1|crystal|j\d+/i.test(`${c.designator} ${c.name} ${c.value}`)).map((c) => c.designator),
      ...fps.slice(0, 3).map((f) => f.designator),
    ],
    6
  );

  const manualChecklist: PreTapeoutManualCheckItem[] = [
    {
      id: 'chk-power-rating',
      category: '供电与耐压',
      risk: findings.some((f) => f.angle === 'electrical_logic' && f.risk === 'P0') ? 'P0' : 'P1',
      title: '核对所有输入电源、LDO/DC-DC 耐压余量及电容额定电压（建议 ≥ 2× 工作电压）',
      targets: powerTargets.length ? powerTargets : ['VBUS_5V', '3V3', 'GND'],
      howToVerify: '打开原理图逐个核对供电树前后级耐压、MLCC 降额余量，确认无 5V 误接入 3.3V IO 域。',
      checked: false,
    },
    {
      id: 'chk-key-pins',
      category: '关键引脚',
      risk: 'P0',
      title: '核对 BOOT0/NRST/EN 上下拉、UART TXD↔RXD 交叉与 USB CC1/CC2 独立 5.1kΩ 下拉',
      targets: keyPinTargets.length ? keyPinTargets : ['U1', 'U2', 'J1'],
      howToVerify: '按芯片手册引脚真值表逐条勾选：上电默认状态确定、下载/复位可正常工作、通信线未直连同向反接。',
      checked: false,
    },
    {
      id: 'chk-footprint-polarity',
      category: '封装与方向',
      risk: 'P0',
      title: '交叉核对器件 LCSC 料号、1脚方向、LED/二极管极性丝印与 Type-C/排针板边朝向',
      targets: pkgTargets.length ? pkgTargets : ['J1', 'U1', 'D1', 'Y1'],
      howToVerify: '开启 PCB 3D 预览检查 Type-C 开口朝板外、LED 阴极丝印方向正确、晶振 2/4 脚对应封装一致。',
      checked: false,
    },
    {
      id: 'chk-current-via',
      category: '载流与过孔',
      risk: 'P1',
      title: '确认 VBUS/电源主干线宽（≥0.4~0.8mm）、换层多过孔及芯片 100nF 去耦贴近引脚（≤5mm）',
      targets: powerTargets.length ? powerTargets : ['VBUS_5V', '3V3'],
      howToVerify: '在 PCB 中用测量工具实测电源线宽与去耦回流路径，确认每颗去耦电容紧贴 VDD/VSS 引脚且地过孔就近打孔。',
      checked: false,
    },
    {
      id: 'chk-mech-pokayoke',
      category: '结构与防呆',
      risk: liveInspection && liveInspection.outOfBoardCount > 0 ? 'P0' : 'P1',
      title: '确认定位孔/外框尺寸、丝印不压焊盘、接插件防呆与插拔不干涉相邻器件',
      targets: ['BoardOutline', ...(pkgTargets.slice(0, 3) || [])],
      howToVerify: '检查 3D 模型与实物外壳/杜邦线/Type-C 公头包胶尺寸，确认无立碑焊盘不对称、无丝印压露铜焊盘。',
      checked: false,
    },
  ];

  // Add context-specific 6th/7th sign-off items if board has RF/NFC/OSC or live DRC notices
  if (comps.some((c) => /esp32|nfc|rf|st25|nt3h|y1|mhz/i.test(`${c.designator} ${c.name} ${c.value}`))) {
    manualChecklist.push({
      id: 'chk-rf-osc-keepout',
      category: '载流与过孔',
      risk: 'P1',
      title: '核对天线/NFC 线圈净空区无铺铜遮挡，晶振下方地平面连续不跨分割',
      targets: uniqStrings(
        comps
          .filter((c) => /esp32|nfc|st25|nt3h|y\d+|xtal/i.test(`${c.designator} ${c.name} ${c.value}`))
          .map((c) => c.designator),
        4
      ),
      howToVerify: '检查 Top/Bottom 铺铜边界是否与天线/线圈保持足够净空，高速晶振走线尽量短直且包地不穿缝。',
      checked: false,
    });
  }

  if (liveInspection && liveInspection.ok && liveInspection.officialDrcCount > 0) {
    manualChecklist.push({
      id: 'chk-live-drc-slot',
      category: '结构与防呆',
      risk: 'P0',
      title: `逐条确认真机剩余 ${liveInspection.officialDrcCount} 项官方 DRC 提示（区分真实短路与 Type-C 槽孔误报）`,
      targets: uniqStrings(
        (liveInspection.detailedViolations ?? []).flatMap((v) => [v.obj1 || '', v.obj2 || '']),
        4
      ),
      howToVerify: '在嘉立创EDA DRC 面板定位每一处报错坐标，确认仅有金属外壳槽孔自身微距提示且无任何异网络短路风险。',
      checked: false,
    });
  }

  // ---- Five Routing Tidiness Redlines (pcb-revision-release RL-1 ~ RL-5) ----
  const tracks = project?.pcb.tracks ?? [];
  const vias = project?.pcb.vias ?? [];
  const silkTexts = project?.pcb.silkTexts ?? [];
  const isRfOrNfcBoard = comps.some((c) => /esp32|nfc|rf|st25dv|nt3h|nrf|lora|ble|wifi/i.test(`${c.name} ${c.value}`));

  const acuteFindings = auditFindings.filter((f) => f.code === 'DFM-ACUTE-01');
  const fragmentedTracks = tracks.filter((t) => t.points.length >= 10);
  const viasBySignalNet = new Map<string, number>();
  for (const v of vias) {
    const net = (v.net || '').trim();
    if (!net || /^(gnd|vcc|vdd|vbus|3v3|5v|12v)/i.test(net)) continue;
    viasBySignalNet.set(net, (viasBySignalNet.get(net) ?? 0) + 1);
  }
  const multiViaNets = Array.from(viasBySignalNet.entries()).filter(([, cnt]) => cnt >= 4);

  let rl1Status: PreTapeoutRedlineItem['status'] = 'not_verified';
  let rl1Evidence = '本地无走线几何，需在嘉立创EDA真机图面人工核对无依据碎折、绕回与冗余换层。';
  let rl1Targets: string[] = [];
  if (tracks.length > 0) {
    if (acuteFindings.some((f) => f.severity === 'error')) {
      rl1Status = 'fail';
      rl1Evidence = acuteFindings.map((f) => f.title).join('；');
      rl1Targets = uniqStrings(acuteFindings.flatMap((f) => [...f.affectedDesignators, ...f.affectedNets]), 5);
    } else if (acuteFindings.length > 0 || fragmentedTracks.length > 0 || multiViaNets.length > 0) {
      rl1Status = 'warn';
      const parts: string[] = [];
      if (acuteFindings.length > 0) parts.push(`${acuteFindings.length} 处锐角拐弯`);
      if (fragmentedTracks.length > 0) parts.push(`${fragmentedTracks.length} 条折点≥10段候选碎折线`);
      if (multiViaNets.length > 0) parts.push(`单信号多次换层(${multiViaNets.map(([n, c]) => `${n}:${c}孔`).join(',')})`);
      rl1Evidence = `${parts.join('；')}，请结合真实拓扑核查是否确有避让/屏蔽依据。`;
      rl1Targets = uniqStrings([
        ...acuteFindings.flatMap((f) => f.affectedNets),
        ...fragmentedTracks.map((t) => t.net),
        ...multiViaNets.map(([n]) => n),
      ], 5);
    } else {
      rl1Status = 'pass';
      rl1Evidence = `已检 ${tracks.length} 条走线 / ${vias.length} 颗过孔，未检出 <75° 锐角或明显碎折绕回；最终视觉仍需图面复核。`;
    }
  }

  const busFindings = auditFindings.filter((f) => f.code.startsWith('SI-') || f.code === 'DRC-CLR-01');
  let rl2Status: PreTapeoutRedlineItem['status'] = 'not_verified';
  let rl2Evidence = '未检出高速/差分/总线走线数据，需图面核对成组线道与参考面。';
  let rl2Targets: string[] = topo ? uniqStrings(topo.buses.flatMap((b) => b.nets), 5) : [];
  if (tracks.length > 0) {
    if (busFindings.some((f) => f.severity === 'error')) {
      rl2Status = 'fail';
      rl2Evidence = busFindings.map((f) => `[${f.code}] ${f.title}`).join('；');
      rl2Targets = uniqStrings(busFindings.flatMap((f) => f.affectedNets), 5);
    } else if (busFindings.length > 0) {
      rl2Status = 'warn';
      rl2Evidence = busFindings.map((f) => `[${f.code}] ${f.title}`).join('；');
      rl2Targets = uniqStrings(busFindings.flatMap((f) => f.affectedNets), 5);
    } else if (topo && topo.buses.length > 0) {
      rl2Status = 'pass';
      rl2Evidence = `已检测 ${topo.buses.map((b) => b.type).join('、')} 总线，未触发 SI/间距违规（请图面目视确认同组走向整齐）。`;
    } else {
      rl2Status = 'not_verified';
      rl2Evidence = '当前工程未识别出明确高速/I2C/SPI/USB 总线分组，需图面人工核查并行耦合。';
    }
  }

  const weakEntryFindings = auditFindings.filter((f) =>
    ['DFM-VIP-01', 'DFM-TRK-01', 'DFM-VIA-01'].includes(f.code)
  );
  let rl3Status: PreTapeoutRedlineItem['status'] = 'not_verified';
  let rl3Evidence = '本地无完整焊盘/过孔走线拓扑，需核对焊盘交接铜宽与盘中孔风险。';
  let rl3Targets: string[] = [];
  if (tracks.length > 0 || vias.length > 0) {
    if (weakEntryFindings.some((f) => f.severity === 'error') || (liveInspection?.ok && (liveInspection.overlapCount ?? 0) > 0)) {
      rl3Status = 'fail';
      rl3Evidence = [
        ...weakEntryFindings.map((f) => `[${f.code}] ${f.title}`),
        ...(liveInspection?.ok && (liveInspection.overlapCount ?? 0) > 0 ? [`真机存在 ${liveInspection.overlapCount} 处焊盘重叠`] : []),
      ].join('；');
      rl3Targets = uniqStrings(weakEntryFindings.flatMap((f) => [...f.affectedDesignators, ...f.affectedNets]), 5);
    } else if (weakEntryFindings.length > 0) {
      rl3Status = 'warn';
      rl3Evidence = weakEntryFindings.map((f) => `[${f.code}] ${f.title}`).join('；');
      rl3Targets = uniqStrings(weakEntryFindings.flatMap((f) => [...f.affectedDesignators, ...f.affectedNets]), 5);
    } else {
      rl3Status = 'pass';
      rl3Evidence = `走线线宽/过孔孔径/非盘中孔校验通过（${tracks.length} 线 / ${vias.length} 孔）。`;
    }
  }

  const pwrNeckFindings = auditFindings.filter((f) =>
    ['PWR-TRK-CONSIST-01', 'PCB-PWR-WIDTH'].includes(f.code)
  );
  const thinPowerCount = boardMetrics?.thinPowerTracks.length ?? 0;
  let rl4Status: PreTapeoutRedlineItem['status'] = 'not_verified';
  let rl4Evidence = '本地无电源主干铜线数据，需在真机检查大电流路径无细颈与并联过孔数量。';
  let rl4Targets: string[] = [];
  if (tracks.length > 0) {
    if (pwrNeckFindings.some((f) => f.severity === 'error')) {
      rl4Status = 'fail';
      rl4Evidence = pwrNeckFindings.map((f) => `[${f.code}] ${f.title}`).join('；');
      rl4Targets = uniqStrings(pwrNeckFindings.flatMap((f) => f.affectedNets), 5);
    } else if (pwrNeckFindings.length > 0 || thinPowerCount > 0) {
      rl4Status = 'warn';
      rl4Evidence =
        pwrNeckFindings.length > 0
          ? pwrNeckFindings.map((f) => `[${f.code}] ${f.title}`).join('；')
          : `发现 ${thinPowerCount} 条较细电源走线，请核查实际电流压降与主干一致性。`;
      rl4Targets = uniqStrings([
        ...pwrNeckFindings.flatMap((f) => f.affectedNets),
        ...(boardMetrics?.thinPowerTracks.map((t) => t.net) ?? []),
      ], 5);
    } else {
      rl4Status = 'pass';
      rl4Evidence = '未检出电源同层细颈断层或载流线宽告警。';
    }
  }

  const silkFindings = auditFindings.filter((f) => f.code === 'DFM-SILK-01');
  let rl5Status: PreTapeoutRedlineItem['status'] = 'not_verified';
  let rl5Evidence =
    '未采集到丝印图元：禁止用无报错自动判通过！请人工确认每个插座 1 脚/正负极独立标注、多芯片同名网络前缀与丝印不压焊盘。';
  let rl5Targets: string[] = uniqStrings(
    comps.filter((c) => /^(J|CN|P|LED|D)\d+/i.test(c.designator)).map((c) => c.designator),
    5
  );
  if (project && silkTexts.length > 0) {
    if (silkFindings.some((f) => f.severity === 'error')) {
      rl5Status = 'fail';
      rl5Evidence = silkFindings.map((f) => `[${f.code}] ${f.title}`).join('；');
      rl5Targets = uniqStrings(silkFindings.flatMap((f) => f.affectedDesignators), 5);
    } else if (silkFindings.length > 0) {
      rl5Status = 'warn';
      rl5Evidence = silkFindings.map((f) => `[${f.code}] ${f.title}`).join('；');
      rl5Targets = uniqStrings(silkFindings.flatMap((f) => f.affectedDesignators), 5);
    } else {
      rl5Status = 'pass';
      rl5Evidence = `已检 ${silkTexts.length} 条丝印无压焊盘报错（仍请人工确认排针 1 脚与正负极标注无歧义）。`;
    }
  }

  const tidinessRedlines: PreTapeoutRedlineItem[] = [
    { code: 'RL-1', title: '无依据碎折、绕回或冗余换层', status: rl1Status, evidence: rl1Evidence, targets: rl1Targets },
    { code: 'RL-2', title: '总线散乱或不受控耦合', status: rl2Status, evidence: rl2Evidence, targets: rl2Targets },
    { code: 'RL-3', title: '薄弱接入（焊盘交接铜宽 / 盘中孔风险）', status: rl3Status, evidence: rl3Evidence, targets: rl3Targets },
    { code: 'RL-4', title: '无依据的供电窄颈', status: rl4Status, evidence: rl4Evidence, targets: rl4Targets },
    { code: 'RL-5', title: '丝印居中跨座歧义与同名混淆', status: rl5Status, evidence: rl5Evidence, targets: rl5Targets },
  ];

  const failedRedlines = tidinessRedlines.filter((r) => r.status === 'fail');
  if (failedRedlines.length > 0) {
    pushFinding({
      id: 'pt-redline-block',
      angle: 'current_decoupling_return',
      risk: 'P0',
      title: `触犯 ${failedRedlines.length} 条布线工整度红线（即使 DRC=0 亦判定布线不合格）`,
      detail: failedRedlines.map((r) => `${r.code} ${r.title}: ${r.evidence}`).join('；'),
      targets: uniqStrings(failedRedlines.flatMap((r) => r.targets), 6),
      verifyMethod: '逐条修正受影响走线/孔/丝印后再重跑验证，不得仅以“自动布线如此”豁免。',
      fixSuggestion: '消除红线阻塞项并确认最终真实铜形后再发板。',
    });
    findings.sort((a, b) => riskOrder[a.risk] - riskOrder[b.risk]);
  }

  // ---- 6-Dimension Separate Reporting Matrix (pcb-revision-release) ----
  const schP0 = findings.filter((f) => f.angle === 'electrical_logic' && f.risk === 'P0').length;
  const schP1 = findings.filter((f) => f.angle === 'electrical_logic' && f.risk === 'P1').length;
  const hasRoutingFail =
    failedRedlines.length > 0 ||
    findings.some((f) => ['pt-fp-overlap', 'pt-board-edge', 'pt-live-oob'].includes(f.id));
  const hasRoutingPending =
    tracks.length === 0 ||
    tidinessRedlines.some((r) => r.status === 'warn' || r.status === 'not_verified') ||
    Boolean(liveInspection?.ok && (liveInspection.edgeMisalignedCount ?? 0) > 0);
  const hasPourFail =
    auditFindings.some((f) => ['SI-ANT-01', 'DFM-ZONE-01'].includes(f.code) && f.severity === 'error') ||
    (liveInspection?.ok ? liveInspection.ratTotal > 0 : false);
  const hasGndReturn =
    Boolean(boardMetrics?.hasGndPour) ||
    isRfOrNfcBoard ||
    Boolean(liveInspection?.ok && (liveInspection.pourCount ?? 0) > 0);
  const hasElecFail =
    detErrors > 0 ||
    schP0 > 0 ||
    (liveInspection?.ok ? liveInspection.officialDrcCount > 0 || liveInspection.ratTotal > 0 : false);
  const hasMfgFail =
    auditFindings.some((f) => f.domain === 'DFM' && f.severity === 'error') ||
    Boolean(liveInspection?.ok && liveInspection.outOfBoardCount > 0);
  const hasMfgWarn =
    auditFindings.some((f) => f.domain === 'DFM' && f.severity === 'warning') ||
    findings.some((f) => f.id === 'pt-missing-lcsc');

  const dimensionMatrix: PreTapeoutDimensionStatus[] = [
    {
      id: 'schematic_readability',
      label: '1. 原理图可读性与逻辑',
      status: !comps.length ? 'pending' : schP0 > 0 ? 'fail' : schP1 > 0 ? 'pending' : 'pass',
      evidence: !project
        ? '仅连接真机 PCB，未加载本地原理图网表与图纸模型'
        : schP0 > 0
        ? `存在 ${schP0} 项 P0 电气/引脚阻塞问题`
        : schP1 > 0
        ? `无 P0 错误，但有 ${schP1} 项逻辑/默认电平待人工复核`
        : `${comps.length} 器件网表通过（终检请核对图面标注清晰度）`,
    },
    {
      id: 'routing_tidiness',
      label: '2. 布局与布线工整度',
      status: hasRoutingFail ? 'fail' : hasRoutingPending ? 'pending' : 'pass',
      evidence: hasRoutingFail
        ? '触犯红线或存在封装碰撞/越界，判定不通过'
        : hasRoutingPending
        ? `红线存在待核验项（${tidinessRedlines.filter((r) => r.status === 'not_verified').length} 项未采集全几何），需图面复核`
        : `RL-1~RL-5 均未触犯且无封装碰撞`,
    },
    {
      id: 'pour_return_path',
      label: '3. 铺铜、接地与回流',
      status: hasPourFail ? 'fail' : !project || !boardMetrics?.hasGndPour ? 'pending' : 'pass',
      evidence: hasPourFail
        ? '存在天线净空冲突、铺铜异常或未连接飞线'
        : !hasGndReturn
        ? '未检测到连续 GND 参考平面或底层铺铜'
        : isRfOrNfcBoard
        ? 'RF/NFC 板型已按净空区约定保留非铺铜区域'
        : 'GND 铺铜与回流路径检查通过（终检请核晶振下不跨缝）',
    },
    {
      id: 'electrical',
      label: '4. 电气 ERC / DRC 连通',
      status: hasElecFail ? 'fail' : 'pending',
      evidence: !project && !liveInspection?.ok
        ? '未加载本地工程且未连接桌面客户端'
        : hasElecFail
        ? `确定性错误 ${detErrors} · 真机DRC ${liveInspection?.ok ? liveInspection.officialDrcCount : '-'} · 飞线 ${liveInspection?.ok ? liveInspection.ratTotal : '-'}`
        : `官方 ERC 待核验${liveInspection?.ok ? ` · 官方 DRC ${liveInspection.officialDrcCount} / 飞线 ${liveInspection.ratTotal}` : '（真机端未接入，建议同步后复跑真机 DRC）'}`,
    },
    {
      id: 'manufacturing',
      label: '5. 制造与 DFM / BOM 条件',
      status: hasMfgFail ? 'fail' : 'pending',
      evidence: hasMfgFail
        ? '存在 DFM P0 违规或封装越界，暂不可制板'
        : hasMfgWarn
        ? '存在 DFM P1 提醒或 LCSC 料号未齐备；请注意可制板不代表 SMT 贴装已批准'
        : '待核对制造文件、料号与实际板厂工艺',
    },
    {
      id: 'real_board_bringup',
      label: '6. 实板性能与首板验证',
      status: 'pending',
      evidence: '尚未执行实物打板、受控限流上电与示波器/功能实测（电脑验证不可替代实板验证）。',
    },
  ];

  const hasP0 = findings.some((f) => f.risk === 'P0');
  const hasP1 = findings.some((f) => f.risk === 'P1');
  const liveBlocked =
    Boolean(liveInspection && liveInspection.ok && (
      liveInspection.officialDrcCount > 0 ||
      liveInspection.ratTotal > 0 ||
      liveInspection.outOfBoardCount > 0
    ));

  const readinessLevel: PreTapeoutReviewReport['readinessLevel'] =
    hasP0 || liveBlocked || detErrors > 0
      ? 'high_risk_block'
      : !comps.length || !fps.length || !liveInspection?.ok || hasP1 || detWarnings > 0
      ? 'fix_before_tapeout'
      : 'ready_after_manual_check';

  return {
    id: `pretapeout-${Date.now()}`,
    boardName: liveInspection?.boardName || project?.name || '当前设计工程',
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    disclaimer: 'ERC/DRC 0 报错 ≠ 可直接打板；请务必按以下三维交叉核对、工整度五条红线及人工终检清单逐项确认后再导出 Gerber 发板。',
    readinessLevel,
    ercDrcSummary: {
      deterministicErrors: project ? detErrors : null,
      deterministicWarnings: project ? detWarnings : null,
      liveDrcCount: liveInspection?.ok ? liveInspection.officialDrcCount : null,
      liveRatlinesCount: liveInspection?.ok ? liveInspection.ratTotal : null,
      liveOutOfBoardCount: liveInspection?.ok ? liveInspection.outOfBoardCount : null,
    },
    angles,
    findings,
    manualChecklist,
    tidinessRedlines,
    dimensionMatrix,
  };
}
