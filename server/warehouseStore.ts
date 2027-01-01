import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { VERIFIED_LCSC_PARTS } from '../src/lib/lcscLookup.ts';
import { parseBomTextLines, parseLcscQrPayload, type ParsedLcscQr } from '../src/lib/lcscQrParser.ts';
import type { EnrichedPartMeta } from './warehouseEnricher.ts';

export interface WarehouseItem {
  lcscPart: string;
  mpn: string;
  name: string;
  value: string;
  package: string;
  manufacturer: string;
  quantity: number;
  location: string;
  notes: string;
  lastOrderNo: string;
  lastBatchNo: string;
  category?: string;
  description?: string;
  imageUrl?: string;
  datasheetUrl?: string;
  lcscUrl?: string;
  enrichedAt?: string;
  updatedAt: string;
}

export type WarehouseAction = 'in' | 'out' | 'set' | 'undo';

export interface WarehouseLog {
  id: string;
  timestamp: string;
  action: WarehouseAction;
  lcscPart: string;
  delta: number;
  afterQuantity: number;
  source: 'mobile' | 'pc';
  orderNo?: string;
  batchNo?: string;
  dedupKey?: string | null;
  note?: string;
  reverted?: boolean;
}

export interface BomLine {
  lcscPart: string;
  designators: string;
  name: string;
  value: string;
  package: string;
  perBoard: number;
}

export interface ActiveBomState {
  projectName: string;
  boards: number;
  spares: number;
  updatedAt: string;
  lines: BomLine[];
}

export interface ShortageRow {
  lcscPart: string;
  designators: string;
  name: string;
  value: string;
  package: string;
  perBoard: number;
  required: number;
  inStock: number;
  toBuy: number;
  location: string;
  status: 'ok' | 'low' | 'missing';
}

export interface ShortageSummary {
  totalLines: number;
  readyLines: number;
  shortageLines: number;
  totalRequiredQty: number;
  totalToBuyQty: number;
  rows: ShortageRow[];
}

export interface WarehouseDb {
  version: 1;
  pairingToken: string;
  items: Record<string, WarehouseItem>;
  logs: WarehouseLog[];
  activeBom: ActiveBomState | null;
}

const DEFAULT_DATA_FILE = path.resolve('data', 'warehouse-inventory.json');
const MAX_LOGS = 200;
const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;
const C_CODE_RE = /^C[1-9]\d{0,14}$/;

function generateToken(): string {
  // 6 uppercase alphanumeric chars avoiding ambiguous O/0/I/1
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function normCode(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  return C_CODE_RE.test(s) ? s : '';
}

function lookupCatalog(lcscPart: string): Partial<WarehouseItem> {
  const hit = VERIFIED_LCSC_PARTS[lcscPart];
  if (!hit) return {};
  return {
    name: hit.name,
    package: hit.package,
    manufacturer: hit.manufacturer || '',
  };
}

export function isVirtualIface(name: string): boolean {
  return /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Docker|Loopback|Teredo|Bluetooth|VPN|Clash|Tun|Tap/i.test(name);
}

export function getLanIps(): string[] {
  const nets = os.networkInterfaces();
  const physical: string[] = [];
  const other: string[] = [];
  for (const [name, list] of Object.entries(nets)) {
    if (!Array.isArray(list)) continue;
    for (const ni of list) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      if (ni.address.startsWith('169.254.')) continue;
      if (isVirtualIface(name)) other.push(ni.address);
      else physical.push(ni.address);
    }
  }
  const score = (ip: string) => {
    if (ip.startsWith('192.168.')) return 3;
    if (ip.startsWith('10.')) return 2;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 1;
    return 0;
  };
  physical.sort((a, b) => score(b) - score(a));
  return [...physical, ...other];
}

export function getLanUrls(port: number, protocol: 'http' | 'https' = 'http'): { primaryUrl: string; allUrls: string[] } {
  const ips = getLanIps();
  const allUrls = ips.map((ip) => `${protocol}://${ip}:${port}/mobile`);
  return {
    primaryUrl: allUrls[0] || `${protocol}://127.0.0.1:${port}/mobile`,
    allUrls,
  };
}

export class WarehouseStore {
  private readonly filePath: string;
  private db: WarehouseDb;

  constructor(filePath: string = DEFAULT_DATA_FILE) {
    this.filePath = filePath;
    this.db = this.load();
  }

  private load(): WarehouseDb {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<WarehouseDb>;
        if (raw && typeof raw === 'object') {
          return {
            version: 1,
            pairingToken:
              typeof raw.pairingToken === 'string' && raw.pairingToken.trim().length >= 4
                ? raw.pairingToken.trim().toUpperCase()
                : generateToken(),
            items: raw.items && typeof raw.items === 'object' ? raw.items : {},
            logs: Array.isArray(raw.logs) ? raw.logs.slice(0, MAX_LOGS) : [],
            activeBom: raw.activeBom && Array.isArray(raw.activeBom.lines) ? raw.activeBom : null,
          };
        }
      }
    } catch {
      // Fallback to clean empty warehouse DB if file is corrupted
    }
    const fresh: WarehouseDb = {
      version: 1,
      pairingToken: generateToken(),
      items: {},
      logs: [],
      activeBom: null,
    };
    this.persist(fresh);
    return fresh;
  }

  private persist(next: WarehouseDb = this.db): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  getPairingToken(): string {
    return this.db.pairingToken;
  }

  verifyToken(token: string | undefined | null): boolean {
    if (!token) return false;
    const expected = this.db.pairingToken;
    const actual = String(token).trim().toUpperCase();
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
  }

  rotateToken(): string {
    this.db.pairingToken = generateToken();
    this.persist();
    return this.db.pairingToken;
  }

  computeShortage(): ShortageSummary | null {
    const bom = this.db.activeBom;
    if (!bom || !bom.lines.length) return null;
    const multiplier = Math.max(1, (bom.boards || 1) + Math.max(0, bom.spares || 0));
    let readyLines = 0;
    let totalRequiredQty = 0;
    let totalToBuyQty = 0;
    const rows: ShortageRow[] = bom.lines.map((line) => {
      const code = line.lcscPart.toUpperCase();
      const inv = this.db.items[code];
      const inStock = inv ? inv.quantity : 0;
      const required = Math.max(1, Math.round(line.perBoard * multiplier));
      const toBuy = Math.max(0, required - inStock);
      totalRequiredQty += required;
      totalToBuyQty += toBuy;
      let status: ShortageRow['status'] = 'ok';
      if (toBuy === 0) readyLines++;
      else if (inStock > 0) status = 'low';
      else status = 'missing';
      return {
        lcscPart: code,
        designators: line.designators,
        name: line.name || inv?.mpn || inv?.name || code,
        value: line.value || inv?.value || '',
        package: line.package || inv?.package || '',
        perBoard: line.perBoard,
        required,
        inStock,
        toBuy,
        location: inv?.location || '',
        status,
      };
    });
    // Sort missing & low stock first for quick scanning on mobile/PC
    const rank = { missing: 0, low: 1, ok: 2 };
    rows.sort((a, b) => rank[a.status] - rank[b.status] || a.lcscPart.localeCompare(b.lcscPart));
    return {
      totalLines: rows.length,
      readyLines,
      shortageLines: rows.length - readyLines,
      totalRequiredQty,
      totalToBuyQty,
      rows,
    };
  }

  getSnapshot() {
    const items = Object.values(this.db.items).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const totalParts = items.length;
    const totalUnits = items.reduce((s, it) => s + Math.max(0, it.quantity), 0);
    return {
      totalParts,
      totalUnits,
      items,
      logs: this.db.logs.slice(0, 80),
      activeBom: this.db.activeBom,
      shortage: this.computeShortage(),
      updatedAt: new Date().toISOString(),
    };
  }

  applyScanOrAdjust(input: {
    rawQr?: string;
    lcscPart?: string;
    action?: 'in' | 'out' | 'set';
    quantity?: number;
    mpn?: string;
    name?: string;
    value?: string;
    package?: string;
    manufacturer?: string;
    location?: string;
    notes?: string;
    orderNo?: string;
    batchNo?: string;
    source?: 'mobile' | 'pc';
    forceDuplicate?: boolean;
  }): {
    ok: boolean;
    duplicateWarning?: boolean;
    error?: string;
    parsed?: ParsedLcscQr | null;
    item?: WarehouseItem;
    log?: WarehouseLog;
  } {
    const parsed = input.rawQr ? parseLcscQrPayload(input.rawQr) : null;
    if (input.rawQr && !parsed && !input.lcscPart) {
      return { ok: false, error: '未能从二维码文本中识别立创 C 码' };
    }

    const code = normCode(input.lcscPart || parsed?.lcscPart);
    if (!code) {
      return { ok: false, error: '无效的立创编号（需为 C 开头编号，如 C14663）' };
    }

    const action: 'in' | 'out' | 'set' =
      input.action === 'out' || input.action === 'set' ? input.action : 'in';
    const rawQty =
      typeof input.quantity === 'number' && Number.isFinite(input.quantity)
        ? Math.round(input.quantity)
        : parsed?.qty ?? (action === 'set' ? 0 : 1);

    if (action === 'set') {
      if (rawQty < 0 || rawQty > 99_999_999) return { ok: false, error: '盘点数量须为 0 以上整数' };
    } else if (rawQty < 1 || rawQty > 99_999_999) {
      return { ok: false, error: '数量须为正整数' };
    }

    const dedupKey = parsed?.dedupKey ?? null;
    const existing = this.db.items[code] ?? null;

    if (dedupKey && action === 'in' && !input.forceDuplicate) {
      const cutoff = Date.now() - DEDUP_WINDOW_MS;
      const dup = this.db.logs.find(
        (l) => !l.reverted && l.action === 'in' && l.dedupKey === dedupKey && new Date(l.timestamp).getTime() >= cutoff
      );
      if (dup) {
        return {
          ok: false,
          duplicateWarning: true,
          error: `24 小时内已入库过同一包装袋（${code} / ${parsed?.orderNo || parsed?.batchNo}，${new Date(dup.timestamp).toLocaleTimeString()}）`,
          parsed,
          item: existing ?? undefined,
        };
      }
    }

    const bomHit = this.db.activeBom?.lines.find((l) => l.lcscPart.toUpperCase() === code);
    const catHit = lookupCatalog(code);
    const now = new Date().toISOString();
    const prevQty = existing?.quantity ?? 0;

    let nextQty = prevQty;
    let delta = 0;
    if (action === 'in') {
      nextQty = prevQty + rawQty;
      delta = rawQty;
    } else if (action === 'out') {
      nextQty = Math.max(0, prevQty - rawQty);
      delta = nextQty - prevQty;
    } else {
      nextQty = rawQty;
      delta = rawQty - prevQty;
    }

    const item: WarehouseItem = {
      lcscPart: code,
      mpn: String(input.mpn || parsed?.mpn || existing?.mpn || bomHit?.name || catHit.name || '').trim().slice(0, 120),
      name: String(input.name || parsed?.name || existing?.name || bomHit?.name || catHit.name || parsed?.mpn || code).trim().slice(0, 120),
      value: String(input.value || existing?.value || bomHit?.value || '').trim().slice(0, 80),
      package: String(input.package || parsed?.package || existing?.package || bomHit?.package || catHit.package || '').trim().slice(0, 64),
      manufacturer: String(input.manufacturer || parsed?.manufacturer || existing?.manufacturer || catHit.manufacturer || '').trim().slice(0, 80),
      quantity: nextQty,
      location: input.location !== undefined ? String(input.location).trim().slice(0, 48) : (parsed?.location || existing?.location || ''),
      notes: input.notes !== undefined ? String(input.notes).trim().slice(0, 200) : (existing?.notes || ''),
      lastOrderNo: String(input.orderNo || parsed?.orderNo || existing?.lastOrderNo || '').trim().slice(0, 80),
      lastBatchNo: String(input.batchNo || parsed?.batchNo || existing?.lastBatchNo || '').trim().slice(0, 80),
      updatedAt: now,
    };

    const log: WarehouseLog = {
      id: `wl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      timestamp: now,
      action,
      lcscPart: code,
      delta,
      afterQuantity: nextQty,
      source: input.source === 'mobile' ? 'mobile' : 'pc',
      orderNo: parsed?.orderNo || input.orderNo || undefined,
      batchNo: parsed?.batchNo || input.batchNo || undefined,
      dedupKey,
      note: input.notes ? String(input.notes).trim().slice(0, 120) : undefined,
    };

    this.db.items[code] = item;
    this.db.logs = [log, ...this.db.logs].slice(0, MAX_LOGS);
    this.persist();
    return { ok: true, parsed, item, log };
  }

  undoLog(logId: string, source: 'mobile' | 'pc' = 'pc'): { ok: boolean; error?: string; item?: WarehouseItem; log?: WarehouseLog } {
    const target = this.db.logs.find((l) => l.id === logId);
    if (!target) return { ok: false, error: '未找到该条流水记录' };
    if (target.reverted || target.action === 'undo') return { ok: false, error: '该条记录已撤销或不可再撤销' };

    const existing = this.db.items[target.lcscPart];
    if (!existing) return { ok: false, error: '对应物料已删除' };

    const now = new Date().toISOString();
    const revertDelta = -target.delta;
    const nextQty = Math.max(0, existing.quantity + revertDelta);
    existing.quantity = nextQty;
    existing.updatedAt = now;
    target.reverted = true;

    const undoEntry: WarehouseLog = {
      id: `wl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      timestamp: now,
      action: 'undo',
      lcscPart: target.lcscPart,
      delta: nextQty - (existing.quantity - revertDelta),
      afterQuantity: nextQty,
      source,
      note: `撤销 ${target.action === 'in' ? '入库' : target.action === 'out' ? '出库' : '盘点'} (${target.delta >= 0 ? '+' : ''}${target.delta})`,
    };
    this.db.logs = [undoEntry, ...this.db.logs].slice(0, MAX_LOGS);
    this.persist();
    return { ok: true, item: existing, log: undoEntry };
  }

  updateItemMeta(
    rawCode: string,
    patch: {
      mpn?: string;
      name?: string;
      value?: string;
      package?: string;
      manufacturer?: string;
      location?: string;
      notes?: string;
      quantity?: number;
    },
    source: 'mobile' | 'pc' = 'pc'
  ): { ok: boolean; error?: string; item?: WarehouseItem } {
    const code = normCode(rawCode);
    if (!code) return { ok: false, error: '无效立创编号' };
    const existing = this.db.items[code];
    if (!existing) return { ok: false, error: '仓库中无此物料' };

    const now = new Date().toISOString();
    if (patch.mpn !== undefined) existing.mpn = String(patch.mpn).trim().slice(0, 120);
    if (patch.name !== undefined) existing.name = String(patch.name).trim().slice(0, 120);
    if (patch.value !== undefined) existing.value = String(patch.value).trim().slice(0, 80);
    if (patch.package !== undefined) existing.package = String(patch.package).trim().slice(0, 64);
    if (patch.manufacturer !== undefined) existing.manufacturer = String(patch.manufacturer).trim().slice(0, 80);
    if (patch.location !== undefined) existing.location = String(patch.location).trim().slice(0, 48);
    if (patch.notes !== undefined) existing.notes = String(patch.notes).trim().slice(0, 200);
    if (typeof patch.quantity === 'number' && Number.isFinite(patch.quantity) && patch.quantity >= 0) {
      const targetQty = Math.round(patch.quantity);
      const delta = targetQty - existing.quantity;
      if (delta !== 0) {
        existing.quantity = targetQty;
        this.db.logs = [
          {
            id: `wl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            timestamp: now,
            action: 'set' as const,
            lcscPart: code,
            delta,
            afterQuantity: targetQty,
            source,
            note: '手动编辑库存',
          },
          ...this.db.logs,
        ].slice(0, MAX_LOGS);
      }
    }
    existing.updatedAt = now;
    this.persist();
    return { ok: true, item: existing };
  }

  getItemsNeedingEnrichment(force = false): string[] {
    return Object.values(this.db.items)
      .filter((it) => force || !it.category || !it.enrichedAt)
      .map((it) => it.lcscPart);
  }

  applyEnrichment(rawCode: string, meta: EnrichedPartMeta): WarehouseItem | null {
    const code = normCode(rawCode);
    if (!code) return null;
    const existing = this.db.items[code];
    if (!existing) return null;

    // Update technical metadata without overwriting user's quantity, location, notes, or order/batch history
    if (meta.category) existing.category = meta.category.slice(0, 64);
    if (meta.name) existing.name = meta.name.slice(0, 120);
    if (meta.value) existing.value = meta.value.slice(0, 80);
    if (meta.description) existing.description = meta.description.slice(0, 200);
    if (meta.package) existing.package = meta.package.slice(0, 64);
    if (meta.manufacturer) existing.manufacturer = meta.manufacturer.slice(0, 80);
    if (meta.mpn && (!existing.mpn || existing.mpn === existing.lcscPart || meta.source === 'wmsc_lcsc')) {
      existing.mpn = meta.mpn.slice(0, 120);
    }
    if (meta.imageUrl) existing.imageUrl = meta.imageUrl;
    if (meta.datasheetUrl) existing.datasheetUrl = meta.datasheetUrl;
    if (meta.lcscUrl) existing.lcscUrl = meta.lcscUrl;
    existing.enrichedAt = new Date().toISOString();
    existing.updatedAt = existing.enrichedAt;
    this.persist();
    return existing;
  }

  deleteItem(rawCode: string): { ok: boolean; error?: string } {
    const code = normCode(rawCode);
    if (!code || !this.db.items[code]) return { ok: false, error: '仓库中无此物料' };
    delete this.db.items[code];
    this.persist();
    return { ok: true };
  }

  syncActiveBom(payload: {
    projectName?: string;
    boards?: number;
    spares?: number;
    lines?: BomLine[];
    bomText?: string;
  }): { ok: boolean; error?: string; activeBom?: ActiveBomState; shortage?: ShortageSummary | null } {
    let lines: BomLine[] = [];
    if (typeof payload.bomText === 'string' && payload.bomText.trim()) {
      lines = parseBomTextLines(payload.bomText);
    } else if (Array.isArray(payload.lines)) {
      const merged = new Map<string, BomLine>();
      for (const l of payload.lines) {
        const code = normCode(l.lcscPart);
        if (!code) continue;
        const perBoard = Number.isFinite(l.perBoard) && l.perBoard > 0 ? Math.round(l.perBoard) : 1;
        const prev = merged.get(code);
        if (prev) {
          prev.perBoard += perBoard;
          prev.designators = [prev.designators, l.designators].filter(Boolean).join(',');
        } else {
          merged.set(code, {
            lcscPart: code,
            designators: String(l.designators || '').slice(0, 120),
            name: String(l.name || '').slice(0, 120),
            value: String(l.value || '').slice(0, 80),
            package: String(l.package || '').slice(0, 64),
            perBoard,
          });
        }
      }
      lines = [...merged.values()];
    }
    if (!lines.length) {
      return { ok: false, error: '未解析到包含有效立创 C 码的 BOM 行' };
    }
    const boards = Number.isFinite(payload.boards) && (payload.boards as number) >= 1 ? Math.round(payload.boards as number) : 1;
    const spares = Number.isFinite(payload.spares) && (payload.spares as number) >= 0 ? Math.round(payload.spares as number) : 0;
    this.db.activeBom = {
      projectName: String(payload.projectName || '当前工程 BOM').trim().slice(0, 80),
      boards,
      spares,
      updatedAt: new Date().toISOString(),
      lines,
    };
    this.persist();
    return { ok: true, activeBom: this.db.activeBom, shortage: this.computeShortage() };
  }

  importItems(payload: {
    mode?: 'add' | 'replace';
    items?: Array<Partial<WarehouseItem>>;
    text?: string;
  }): { ok: boolean; importedCount: number; error?: string } {
    const mode = payload.mode === 'replace' ? 'replace' : 'add';
    let entries: Array<{ lcscPart: string; quantity: number; mpn?: string; name?: string; package?: string; location?: string; notes?: string }> = [];
    if (Array.isArray(payload.items)) {
      entries = payload.items
        .map((it) => ({
          lcscPart: normCode(it.lcscPart),
          quantity: Number.isFinite(it.quantity) ? Math.max(0, Math.round(it.quantity as number)) : 0,
          mpn: it.mpn,
          name: it.name,
          package: it.package,
          location: it.location,
          notes: it.notes,
        }))
        .filter((it) => Boolean(it.lcscPart));
    } else if (typeof payload.text === 'string' && payload.text.trim()) {
      entries = parseBomTextLines(payload.text).map((l) => ({
        lcscPart: l.lcscPart,
        quantity: l.perBoard,
        name: l.name,
        package: l.package,
      }));
    }
    if (!entries.length) return { ok: false, importedCount: 0, error: '未解析到可导入的物料记录' };
    if (mode === 'replace') this.db.items = {};
    for (const e of entries) {
      this.applyScanOrAdjust({
        lcscPart: e.lcscPart,
        action: mode === 'replace' ? 'set' : 'in',
        quantity: e.quantity,
        mpn: e.mpn,
        name: e.name,
        package: e.package,
        location: e.location,
        notes: e.notes || '批量导入',
        source: 'pc',
        forceDuplicate: true,
      });
    }
    return { ok: true, importedCount: entries.length };
  }
}
