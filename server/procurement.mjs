// Offline reconciliation. Only explicit, per-designator substitutions may change the BOM's SKU.
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const exportRoot = fileURLToPath(new URL('../data/exports/', import.meta.url));
const skuPattern = /^C[1-9]\d*$/;
const refPattern = /^[A-Z][A-Z0-9_.+-]*$/;
function check(condition, message) {
  if (!condition) throw new Error(message);
}

// LCEDA exports tab-delimited UTF-16, including quoted multiline cells in PnP.
function table(text, required) {
  const raw = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = raw.split('\n', 1)[0];
  const separator = header.includes('\t') ? '\t' : header.includes(';') ? ';' : ',';
  const rows = [];
  let cells = [], cell = '', quoted = false;
  for (let i = 0; i <= raw.length; i++) {
    const ch = raw[i] ?? '\n';
    if (ch === '"') {
      if (quoted && raw[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === separator || ch === '\n')) {
      cells.push(cell.trim());
      cell = '';
      if (ch === '\n') {
        if (cells.some(Boolean)) rows.push(cells);
        cells = [];
      }
    } else cell += ch;
  }
  const columns = rows.shift() ?? [];
  check(!quoted && rows.length && required.every(c => columns.includes(c)) &&
    columns.length === new Set(columns).size, '导出文件为空、引号不完整或表头异常，需要 ' + required.join(', '));
  return rows.map((row, i) => {
    check(row.length === columns.length, '导出文件第 ' + (i + 2) + ' 行列数不符');
    return Object.fromEntries(columns.map((c, j) => [c, row[j]]));
  });
}

function isMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function count(value, min = 0) {
  return Number.isSafeInteger(value) && value >= min;
}
export function reconcile(bom, pnp, options) {
  check(isMap(options) && Object.keys(options).every(key =>
    ['exportFolder','boards','spares','inventory','byRef','exclude'].includes(key)), '核算参数包含未知字段');
  const { boards, spares = 0, inventory, byRef = {}, exclude = [] } = options;
  const target = boards + spares;
  check(count(boards, 1) && count(spares) && count(target), '套数须为正整数，备用套数须为非负整数');
  check(isMap(inventory) && isMap(byRef) && Array.isArray(exclude), '请提供库存对象、位号映射对象及排除位号数组');
  for (const [sku, n] of Object.entries(inventory)) {
    check(skuPattern.test(sku) && count(n), '库存需使用大写 C 码和非负整数，错误项 ' + sku);
  }
  const placements = new Map();
  for (const row of table(pnp, ['Designator', 'Footprint'])) {
    const ref = row.Designator.toUpperCase();
    check(refPattern.test(ref) && !placements.has(ref), 'PnP 位号重复或无效 ' + ref);
    placements.set(ref, row);
  }
  const skip = new Set(exclude);
  check(skip.size === exclude.length, '排除位号重复');
  for (const ref of skip) check(placements.has(ref) && !Object.hasOwn(byRef, ref), '排除位号无效或与替代冲突 ' + ref);
  for (const [ref, sku] of Object.entries(byRef)) {
    check(placements.has(ref) && typeof sku === 'string' && skuPattern.test(sku), '指定料号或位号无效 ' + ref);
  }
  const groups = new Map(), unresolved = [], substitutions = [];
  const seen = new Set();
  for (const row of table(bom, ['Quantity','Designator','Footprint','Supplier Part'])) {
    const refs = row.Designator.toUpperCase().split(/[,;\s/]+/);
    check(String(refs.length) === row.Quantity, 'BOM 数量与位号数不符 ' + row.Designator);
    for (const ref of refs) {
      const pad = placements.get(ref);
      check(pad && !seen.has(ref), 'BOM 位号重复或未在 PCB 找到 ' + ref);
      seen.add(ref);
      check(pad.Footprint && pad.Footprint === row.Footprint, '封装缺失或不一致 ' + ref);
      check(!(pad.Value && row.Value && pad.Value !== row.Value), '标称值不一致 ' + ref);
      if (skip.has(ref)) continue;
      const original = row['Supplier Part'].toUpperCase();
      const sku = byRef[ref] ?? original;
      if (!skuPattern.test(sku)) {
        unresolved.push({ ref, original, value: row.Value || row.Comment, footprint: pad.Footprint });
        continue;
      }
      if (sku !== original) substitutions.push({ ref, original, sku });
      if (!groups.has(sku)) groups.set(sku, []);
      groups.get(sku).push(ref);
    }
  }
  check(seen.size === placements.size, 'PCB 额外位号 ' + [...placements.keys()].filter(x => !seen.has(x)).join(','));
  check(seen.size > skip.size, '没有需要核算的位号');
  const lines = [...groups].map(([sku, refs]) => {
    const perBoard = refs.length, stock = inventory[sku] ?? 0;
    const required = perBoard * target;
    return { sku, refs, perBoard, stock, required, buy: Math.max(0, required - stock) };
  });
  const buy = lines.reduce((sum, line) => sum + line.buy, 0);
  const perBoard = seen.size - skip.size;
  check(count(target * perBoard) && count(buy), '总数量超出可精确表示范围');
  const complete = unresolved.length === 0;
  return {
    status: complete ? 'calculated' : 'needs_mapping', boards, spares, target, perBoard,
    totalBuy: complete ? buy : null, lines, substitutions, excluded: exclude, unresolved,
    unusedInventory: Object.keys(inventory).filter(sku => !groups.has(sku)),
    // This is a local preview only. Never call a remote service from this module.
    quoteItems: complete ? lines.filter(l => l.buy > 0).map(l => ({ productCode: l.sku, quantity: l.buy })) : null,
  };
}

export async function planFromExport(options) {
  const folder = options?.exportFolder;
  check(typeof folder === 'string' && folder && !/[\\/:]/.test(folder) &&
    folder !== '.' && folder !== '..', 'exportFolder 必须是 data/exports 下的单个目录名');
  const root = await realpath(exportRoot);
  const dir = await realpath(join(root, folder));
  check(dirname(dir) === root && basename(dir) === folder, '请选择项目导出的原始目录');
  async function read(name) {
    const file = await realpath(join(dir, name));
    check(dirname(file) === dir && basename(file) === name, '请选择同一目录内的原始导出文件');
    const data = await readFile(file);
    const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le'
      : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(data);
  }
  const [bom, pnp] = await Promise.all([read('BOM_Verified.csv'), read('PnP_Verified')]);
  return reconcile(bom, pnp, options);
}
