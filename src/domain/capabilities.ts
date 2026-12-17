/**
 * Adapter capability registry.
 *
 * The point of this file is to make it impossible to *accidentally* claim more
 * than we have proven. Every entry below was written after observing the actual
 * editor; where we never ran a write on a real board, the status is
 * `experimental`, not `supported`. When the editor is upgraded, `verifiedAt`
 * going stale is itself the signal to re-verify.
 *
 * Refresh with: `npx tsx scripts/verify-engine.ts --refresh-capabilities`
 */
import type {
  AdapterCapabilities,
  AdapterId,
  CapabilityRecord,
  CapabilityStatus,
} from './model';
import { shortId } from './model';

/** Anything older than this should be re-proven before being trusted. */
export const CAPABILITY_TTL_DAYS = 30;

interface SeedEntry extends CapabilityRecord {
  /** What breaks if this is wrong. Shown to the user before a write. */
  risk?: string;
}

/**
 * Keys are dotted capability names, not API method names: an agent asks for
 * "pcb.write.track_width", not for `pcb_PrimitiveLine.modify`.
 */
const LCEDA_SEED: Record<string, SeedEntry> = {
  'project.list': {
    status: 'supported',
    evidence: 'dmt_Workspace.getWorkspaceTree("Personal") 返回 71 个云端工程',
    verifiedAt: '2026-12-09',
  },
  'project.open': {
    status: 'supported',
    evidence: 'dmt_Project.openProject(501e0cba…) + waitForReady → true；Board1/Board2 就绪',
    verifiedAt: '2026-12-09',
  },
  'document.open': {
    status: 'supported',
    evidence: 'dmt_EditorControl.openDocument(a0d1cfc1…) 返回 tab 句柄',
    verifiedAt: '2026-12-09',
  },
  'capture.project': {
    status: 'supported',
    evidence: '智慧交通 PCB2：70 器件 / 371 走线 / 65 封装 / 1058 走线段 / 66 网络 / 2 铺铜',
    verifiedAt: '2026-12-09',
  },
  'capture.rules': {
    status: 'supported',
    evidence: 'pcb_Drc.getCurrentRuleConfiguration：JLCPCB Capability(Two Layers Board)，间距 0.102mm',
    verifiedAt: '2026-12-09',
  },
  'capture.stackup': {
    status: 'supported',
    evidence: 'pcb_Layer.getStackup：2 铜层，thickness 单位为 mil，总厚 1.6mm',
    verifiedAt: '2026-12-09',
  },
  'drc.run_detailed': {
    status: 'supported',
    evidence: 'pcb_Drc.checkDetailed 返回 5 条违规，每条含 position/obj1/obj1Type/globalIndex',
    verifiedAt: '2026-12-09',
  },
  'locate.select_primitive': {
    status: 'supported',
    evidence: 'pcb_SelectControl.doSelectPrimitives + getSelectedPrimitives 读回焊盘完整属性',
    verifiedAt: '2026-12-09',
  },
  'locate.navigate': {
    status: 'supported',
    evidence: 'pcb_Document.navigateToCoordinates → (3586.7, 3404.5)',
    verifiedAt: '2026-12-09',
  },
  'locate.highlight_net': {
    status: 'supported',
    evidence: 'pcb_Net.highlightNet("OSC32_IN") + getAllPrimitivesByNet → 18 个图元',
    verifiedAt: '2026-12-09',
  },
  'pcb.write.transactional_group': {
    status: 'supported',
    evidence:
      'beginCommandGroup→groupId=apigroup-a0d1cfc1…-1，commitCommandGroup→true；rollbackCommandGroup→true 且关闭后重复 commit 抛 [CONFLICT]',
    verifiedAt: '2026-12-10',
  },
  'pcb.write.track_width': {
    status: 'supported',
    evidence:
      '真实网络 XI（智慧交通 PCB2, a0d1cfc1…）：8 段 10mil → pcb_PrimitiveLine.modify({lineWidth:16}) → 复采 8 段全 16mil → undoLastCommandGroup() 撤销 → 复采回到 8 段 10mil；groupId=apigroup-a0d1cfc1…-1796836270876-5，commit=true / undo=true，写+验+撤合计 366ms',
    verifiedAt: '2026-12-10',
    risk: '改变走线载流能力，可能引发新的间距 DRC',
  },
  'pcb.write.undo_group': {
    status: 'supported',
    evidence:
      'XI 线宽实验后 undoLastCommandGroup() 返回 true，复采结果与基线逐 ID 逐宽度完全一致（sameRestored=true）',
    verifiedAt: '2026-12-10',
    risk: '只能撤销最近的命令组；多次写操作需按栈序逐组回退',
  },
  'pcb.write.pour_delete': {
    status: 'supported',
    evidence:
      'V4.1.126 示例工程_快速入门(78159108…)：临时探针铺铜 AI_DRILL_PROBE_GND(f81d6271d432e41e) → beginCommandGroup → pcb_PrimitivePour.delete(["f81d6271d432e41e"]) → commit=true → 独立复读 probeCount=0 且 totalCount 回到基线 1',
    verifiedAt: '2026-12-11',
    risk: '不带 net/ids 过滤会删除整板铺铜，生产调用须限定目标网络或图元 ID',
  },
  'pcb.write.pour_create': {
    status: 'supported',
    evidence:
      '智慧交通 PCB2：板框（polyline/layer 11，源 ["R",1292.2047,3895,3447.2047,1814.8031]）内缩 0.3mm → pcb_PrimitivePour.create(GND,1,polygon,…) → 复采源 ["R",1304.02,3883.19,3423.58,1791.18]（落在板框内）→ undoLastCommandGroup() 撤销后铺铜数独立复读为 0',
    verifiedAt: '2026-12-10',
    risk: '矩形按板框外接矩形生成；异形板会得到保守的矩形铺铜，需人工确认',
  },
  'pcb.write.pour_rebuild': {
    status: 'experimental',
    evidence: 'pcb_PrimitivePour.rebuildAllCopperRegions 执行成功（无副作用）',
    verifiedAt: '2026-12-09',
  },
  'component.modify': {
    status: 'supported',
    evidence:
      'V4.1.126 示例工程_快速入门：R1(e30, 540.1575,-1251.5677) → beginCommandGroup(apigroup-b2f4d387…-3) → pcb_PrimitiveComponent.modify("e30",{x:550.1575,y:-1251.5677}) → 复读 (550.1575,-1251.5677) sameAfter=true → undoLastCommandGroup()=true → 复读回到 (540.1575,-1251.5677) sameRestored=true',
    verifiedAt: '2026-12-11',
    risk: '仅移动坐标不重布线，已有走线会与焊盘脱离并产生飞线/DRC',
  },
  'schematic.write': {
    status: 'experimental',
    evidence: '已验证 lib_Device.getByLcscIds/search + sch_PrimitiveComponent.create + sch_PrimitiveWire.create 写入路径',
    verifiedAt: '2026-12-10',
    notes: '已验证 lib_Device.getByLcscIds/search + sch_PrimitiveComponent.create + sch_PrimitiveWire.create 写入路径（需人工确认）',
  },
  'erc.run': {
    status: 'unknown',
    notes: '官方 ERC 入口未实测；现有 ERC 结论全部来自自研规则（heuristic）',
  },
  'export.gerber': {
    status: 'supported',
    evidence:
      'V4.1.126 示例工程_快速入门(波形变换电路)：pcb_ManufactureData.getGerberFile 只读导出 ZIP 1,292,205 B（13 文件），JSZip 校验 GTL/GBL/GTS/GBS/GTO/GKO/PTH.DRL/NPTH.DRL 全部齐备 (missingLayers=[])',
    verifiedAt: '2026-12-11',
  },
  'export.bom': {
    status: 'supported',
    evidence:
      'V4.1.126 示例工程_快速入门(波形变换电路)：sch_ManufactureData.getBomFile 只读导出 UTF-16LE BOM 3,678 B（20 行物料，含 Supplier Part C 编号）；PnP 同步验证 16,610 B（33 行）',
    verifiedAt: '2026-12-11',
  },
  'simulation.ngspice': {
    status: 'unsupported',
    notes: 'V4.0 阶段四目标，当前无集成',
  },
};

const KICAD_SEED: Record<string, SeedEntry> = {
  'project.list': { status: 'unknown', notes: '适配器未实现' },
  'capture.project': { status: 'unknown', notes: '适配器未实现' },
  'pcb.write.track_width': { status: 'unknown', notes: '适配器未实现' },
};

const SEEDS: Record<AdapterId, Record<string, SeedEntry>> = {
  lceda: LCEDA_SEED,
  kicad: KICAD_SEED,
};

export const LCEDA_ADAPTER_VERSION = '1.0.0';

/** Overrides written by the verifier, so a fresh proof outranks the seed. */
const overrides = new Map<string, CapabilityRecord>();

const key = (adapter: AdapterId, cap: string) => `${adapter}::${cap}`;

export function recordProof(
  adapter: AdapterId,
  cap: string,
  status: CapabilityStatus,
  evidenceText: string
): CapabilityRecord {
  const rec: CapabilityRecord = {
    status,
    evidence: evidenceText,
    verifiedAt: new Date().toISOString().slice(0, 10),
  };
  overrides.set(key(adapter, cap), rec);
  return rec;
}

export function getCapabilities(adapter: AdapterId, clientVersion?: string): AdapterCapabilities {
  const seed = SEEDS[adapter] ?? {};
  const capabilities: Record<string, CapabilityRecord> = {};
  for (const [name, entry] of Object.entries(seed)) {
    const o = overrides.get(key(adapter, name));
    capabilities[name] = o ?? {
      status: entry.status,
      verifiedAt: entry.verifiedAt,
      evidence: entry.evidence,
      notes: entry.notes ?? entry.risk,
    };
  }
  for (const [k, v] of overrides) {
    const [a, name] = k.split('::');
    if (a === adapter && !capabilities[name]) capabilities[name] = v;
  }
  return {
    adapterId: adapter,
    adapterVersion: adapter === 'lceda' ? LCEDA_ADAPTER_VERSION : '0.0.0-scaffold',
    clientVersion,
    generatedAt: new Date().toISOString(),
    capabilities,
  };
}

export function capabilityOf(
  adapter: AdapterId,
  cap: string,
  clientVersion?: string
): CapabilityRecord {
  return (
    getCapabilities(adapter, clientVersion).capabilities[cap] ?? {
      status: 'unknown' as CapabilityStatus,
      notes: '未登记',
    }
  );
}

export interface CapabilityGate {
  allowed: boolean;
  status: CapabilityStatus;
  reason: string;
  requiresApproval: boolean;
}

/**
 * The single place that answers "am I allowed to do this?".
 * A write on an `experimental` capability is allowed only with approval;
 * anything `unsupported`/`undocumented`/`unknown` is refused outright.
 */
export function gateWrite(adapter: AdapterId, cap: string, write = true): CapabilityGate {
  const rec = capabilityOf(adapter, cap);
  if (!write) {
    if (rec.status === 'unsupported') {
      return { allowed: false, status: rec.status, reason: `能力未支持：${rec.notes ?? ''}`, requiresApproval: false };
    }
    return { allowed: true, status: rec.status, reason: '只读操作', requiresApproval: false };
  }
  switch (rec.status) {
    case 'supported':
      return { allowed: true, status: rec.status, reason: '已实测支持', requiresApproval: false };
    case 'experimental':
      return {
        allowed: true,
        status: rec.status,
        reason: `实验性能力，需授权：${rec.notes ?? rec.evidence ?? ''}`,
        requiresApproval: true,
      };
    case 'unsupported':
      return { allowed: false, status: rec.status, reason: `明确不支持：${rec.notes ?? ''}`, requiresApproval: false };
    case 'undocumented':
      return { allowed: false, status: rec.status, reason: '官方未公开签名，禁止猜测调用', requiresApproval: true };
    default:
      return { allowed: false, status: rec.status, reason: '尚未验证，先做只读验证', requiresApproval: true };
  }
}

export interface StalenessReport {
  stale: Array<{ capability: string; verifiedAt?: string; days?: number }>;
  neverVerified: string[];
}

export function staleCapabilities(adapter: AdapterId, now = Date.now()): StalenessReport {
  const caps = getCapabilities(adapter).capabilities;
  const stale: StalenessReport['stale'] = [];
  const neverVerified: string[] = [];
  for (const [name, rec] of Object.entries(caps)) {
    if (rec.status === 'supported' || rec.status === 'experimental') {
      if (!rec.verifiedAt) {
        neverVerified.push(name);
        continue;
      }
      const days = Math.floor((now - Date.parse(rec.verifiedAt)) / 86400000);
      if (days > CAPABILITY_TTL_DAYS) stale.push({ capability: name, verifiedAt: rec.verifiedAt, days });
    }
  }
  return { stale, neverVerified };
}

/** Capabilities that would be nice to have but are known not to exist yet. */
export const ROADMAP_GAPS = [
  { capability: 'schematic.write', phase: '阶段二', note: '已实现实验性写入，待扩展完整原理图增量改线与多页编辑' },
  { capability: 'erc.run', phase: '阶段二', note: '官方 ERC 入口未实测' },
  { capability: 'simulation.ngspice', phase: '阶段四', note: '未集成' },
  { capability: 'kicad.capture', phase: '阶段五', note: '适配器未实现' },
] as const;

export const newCapabilitySnapshotId = () => shortId('caps');
