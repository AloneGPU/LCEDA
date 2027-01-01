/**
 * Shared parser for LCSC / JLCPCB component bag QR codes (PC + Mobile + Server).
 *
 * Supported formats:
 * 1. LCSC classic unquoted pseudo-JSON:
 *    `{pbn:PICK20260101001,on:SO20260101001,pc:C14663,pm:CC0603KRX7R9BB104,qty:100,mc:YAGEO,cc:}`
 * 2. Standard JSON:
 *    `{"pc":"C14663","pm":"CC0603KRX7R9BB104","qty":100,"on":"SO...","pbn":"PICK..."}`
 * 3. Line/semicolon/comma key-value text:
 *    `PC:C14663\nPM:CC0603KRX7R9BB104\nQTY:100`
 * 4. URL / query string containing `pc` / `productCode` / `C\d+` and optional `qty`
 * 5. Shorthand & bare C-code:
 *    `C14663 100`, `C14663,100`, `C14663`
 */

export interface ParsedLcscQr {
  lcscPart: string;
  qty: number | null;
  mpn: string;
  name: string;
  location: string;
  orderNo: string;
  batchNo: string;
  manufacturer: string;
  package: string;
  dedupKey: string | null;
  rawText: string;
  format: 'json' | 'lcsc_pseudo_json' | 'kv_text' | 'url' | 'bare_code';
}

const C_CODE_RE = /^C[1-9]\d{0,14}$/;
const C_CODE_FIND_RE = /\b(C[1-9]\d{1,14})\b/i;

function normCode(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  return C_CODE_RE.test(s) ? s : '';
}

function normQty(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const s = String(raw).trim().replace(/[^\d]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 && n <= 99_999_999 ? n : null;
}

function normStr(raw: unknown, maxLen = 120): string {
  return String(raw ?? '').trim().slice(0, maxLen);
}

function buildResult(
  rawText: string,
  format: ParsedLcscQr['format'],
  fields: {
    lcscPart: string;
    qty: number | null;
    mpn?: string;
    name?: string;
    location?: string;
    orderNo?: string;
    batchNo?: string;
    manufacturer?: string;
    package?: string;
  }
): ParsedLcscQr | null {
  const lcscPart = normCode(fields.lcscPart);
  if (!lcscPart) return null;
  const orderNo = normStr(fields.orderNo, 80);
  const batchNo = normStr(fields.batchNo, 80);
  const qty = fields.qty;
  const dedupKey = orderNo || batchNo ? `${orderNo}|${batchNo}|${lcscPart}|${qty ?? ''}` : null;
  return {
    lcscPart,
    qty,
    mpn: normStr(fields.mpn, 120),
    name: normStr(fields.name, 120),
    location: normStr(fields.location, 48),
    orderNo,
    batchNo,
    manufacturer: normStr(fields.manufacturer, 80),
    package: normStr(fields.package, 64),
    dedupKey,
    rawText,
    format,
  };
}

function extractFromRecord(obj: Record<string, unknown>): {
  lcscPart: string;
  qty: number | null;
  mpn: string;
  name: string;
  location: string;
  orderNo: string;
  batchNo: string;
  manufacturer: string;
  package: string;
} {
  const lower: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    lower[k.trim().toLowerCase()] = v;
  }
  const lcscPart =
    normCode(lower.pc) ||
    normCode(lower.productcode) ||
    normCode(lower.product_code) ||
    normCode(lower.lcsc) ||
    normCode(lower.lcscpart) ||
    normCode(lower.code) ||
    normCode(lower.sku) ||
    '';
  const qty = normQty(lower.qty ?? lower.quantity ?? lower.count ?? lower.num ?? lower.amount);
  const mpn = normStr(lower.pm ?? lower.mpn ?? lower.model ?? lower.productmodel ?? lower.product_model ?? lower.part);
  const name = normStr(lower.name ?? lower.desc ?? lower.description ?? lower.cat ?? lower.category ?? lower.title, 120);
  const location = normStr(lower.loc ?? lower.location ?? lower.bin ?? lower.shelf ?? lower.slot, 48);
  const orderNo = normStr(lower.on ?? lower.orderno ?? lower.order_no ?? lower.order ?? lower.po);
  const batchNo = normStr(lower.pbn ?? lower.batch ?? lower.batchno ?? lower.batch_no ?? lower.lot);
  const manufacturer = normStr(lower.mc ?? lower.manufacturer ?? lower.brand ?? lower.mfr);
  const pkg = normStr(lower.pkg ?? lower.package ?? lower.footprint ?? lower.encapsulation);
  return { lcscPart, qty, mpn, name, location, orderNo, batchNo, manufacturer, package: pkg };
}

function parsePseudoJsonPairs(inner: string): Record<string, string> {
  const map: Record<string, string> = {};
  const cleaned = inner.trim().replace(/^[,;]+|[,;]+$/g, '');
  if (!cleaned) return map;
  // Split only before a key:value or key=value boundary so unquoted commas inside MPNs (e.g. pm:74HC165D,653) stay intact
  const parts = cleaned.split(/[,;\r\n]+(?=\s*["']?[a-zA-Z_][a-zA-Z0-9_]*["']?\s*[:=])/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    const eqIdx = trimmed.indexOf('=');
    let sep = -1;
    if (colonIdx > 0 && (eqIdx < 0 || colonIdx < eqIdx)) sep = colonIdx;
    else if (eqIdx > 0) sep = eqIdx;
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim().replace(/^["']|["']$/g, '');
    const val = trimmed.slice(sep + 1).trim().replace(/^["']|["']$/g, '');
    if (key) map[key] = val;
  }
  return map;
}

export function parseLcscQrPayload(raw: string): ParsedLcscQr | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  // 1. Standard JSON object
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const res = buildResult(text, 'json', extractFromRecord(parsed as Record<string, unknown>));
        if (res) return res;
      }
    } catch {
      // Fall through to LCSC classic unquoted pseudo-JSON
    }

    // 2. LCSC classic unquoted pseudo-JSON: {pbn:...,on:...,pc:C14663,pm:...,qty:100,mc:...,cc:}
    const inner = text.slice(1, -1);
    const kv = parsePseudoJsonPairs(inner);
    const res = buildResult(text, 'lcsc_pseudo_json', extractFromRecord(kv));
    if (res) return res;
  }

  // 3. URL / query string
  if (/^https?:\/\//i.test(text) || text.includes('?') || text.includes('&pc=') || text.includes('productCode=')) {
    try {
      const u = new URL(/^https?:\/\//i.test(text) ? text : `https://example.local/${text.replace(/^\/+/, '')}`);
      const obj: Record<string, string> = {};
      u.searchParams.forEach((v, k) => {
        obj[k] = v;
      });
      const extracted = extractFromRecord(obj);
      if (!extracted.lcscPart) {
        const m = text.match(C_CODE_FIND_RE);
        if (m) extracted.lcscPart = m[1].toUpperCase();
      }
      const res = buildResult(text, 'url', extracted);
      if (res) return res;
    } catch {
      // Fall through
    }
  }

  // 4. Multi-line / delimited key-value text (e.g. `PC:C14663\nPM:...\nQTY:100`)
  if (/[:=]/.test(text)) {
    const kv = parsePseudoJsonPairs(text);
    const extracted = extractFromRecord(kv);
    if (extracted.lcscPart) {
      const res = buildResult(text, 'kv_text', extracted);
      if (res) return res;
    }
  }

  // 5. Shorthand `C14663 100` / `C14663,100` / bare `C14663`
  const shortMatch = text.match(/^(C[1-9]\d{0,14})(?:[\s,;x×*]+(\d+))?$/i);
  if (shortMatch) {
    return buildResult(text, 'bare_code', {
      lcscPart: shortMatch[1].toUpperCase(),
      qty: shortMatch[2] ? normQty(shortMatch[2]) : null,
    });
  }

  // Last resort: extract embedded C-code if unique-looking in text
  const anyCode = text.match(C_CODE_FIND_RE);
  if (anyCode) {
    const qtyMatch = text.match(/(?:qty|quantity|数量)\s*[:=：]?\s*(\d+)/i);
    return buildResult(text, 'kv_text', {
      lcscPart: anyCode[1].toUpperCase(),
      qty: qtyMatch ? normQty(qtyMatch[1]) : null,
    });
  }

  return null;
}

/**
 * Parse a BOM text snippet (tab/comma CSV like robot-BOM.csv or `C14663 9` lines).
 */
export function parseBomTextLines(text: string): Array<{
  lcscPart: string;
  perBoard: number;
  designators: string;
  name: string;
  value: string;
  package: string;
}> {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];

  const header = lines[0];
  const isCsv = header.includes('\t') || header.includes(',');
  const sep = header.includes('\t') ? '\t' : ',';

  // Detect table header containing Supplier Part / LCSC / 编号
  if (isCsv && /supplier\s*part|lcsc|立创编号|productcode/i.test(header)) {
    const cols = header.split(sep).map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
    const idxCode = cols.findIndex((c) => /supplier\s*part|lcsc|立创编号|productcode/.test(c));
    const idxQty = cols.findIndex((c) => /^quantity$|^qty$|数量/.test(c));
    const idxDes = cols.findIndex((c) => /designator|位号/.test(c));
    const idxComment = cols.findIndex((c) => /comment|manufacturer\s*part|型号|name/.test(c));
    const idxVal = cols.findIndex((c) => /^value$|参数|规格|容值|阻值/.test(c));
    const idxPkg = cols.findIndex((c) => /footprint|package|封装/.test(c));

    const merged = new Map<string, { lcscPart: string; perBoard: number; designators: string; name: string; value: string; package: string }>();
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
      const code = normCode(idxCode >= 0 ? parts[idxCode] : '');
      if (!code) continue;
      const qty = normQty(idxQty >= 0 ? parts[idxQty] : '1') ?? 1;
      const des = idxDes >= 0 ? parts[idxDes] || '' : '';
      const name = idxComment >= 0 ? parts[idxComment] || '' : '';
      const value = idxVal >= 0 ? parts[idxVal] || '' : '';
      const pkg = idxPkg >= 0 ? parts[idxPkg] || '' : '';
      const prev = merged.get(code);
      if (prev) {
        prev.perBoard += qty;
        prev.designators = [prev.designators, des].filter(Boolean).join(',');
      } else {
        merged.set(code, { lcscPart: code, perBoard: qty, designators: des, name, value, package: pkg });
      }
    }
    return [...merged.values()];
  }

  // Simple `C14663 9` lines
  const merged = new Map<string, { lcscPart: string; perBoard: number; designators: string; name: string; value: string; package: string }>();
  for (const line of lines) {
    const m = line.match(/(C[1-9]\d{0,14})(?:[\s,;:\t]+(\d+))?/i);
    if (!m) continue;
    const code = m[1].toUpperCase();
    const qty = m[2] ? normQty(m[2]) ?? 1 : 1;
    const prev = merged.get(code);
    if (prev) prev.perBoard += qty;
    else merged.set(code, { lcscPart: code, perBoard: qty, designators: '', name: '', value: '', package: '' });
  }
  return [...merged.values()];
}
