/**
 * Custom printable QR code & Code 128B 1D barcode label generator for the Warehouse module.
 * Zero extra npm dependencies: reuses `qrcode` + pure TypeScript ISO/IEC 15417 Code 128B encoder.
 */
import QRCode from 'qrcode';

export type LabelPresetId = '40x30' | '50x30' | '60x40' | '70x50' | 'a4_3x7';
export type LabelCodeMode = 'both' | 'qr_only' | 'barcode_only';
export type BarcodeSource = 'lcscPart' | 'location' | 'mpn' | 'custom';

export interface WarehouseLabelData {
  id: string;
  lcscPart: string;
  mpn: string;
  name: string;
  package: string;
  quantity: number | string;
  unit: string;
  location: string;
  orderNo: string;
  batchNo: string;
  note: string;
  customQrText?: string;
  customBarcodeText?: string;
  copies: number;
}

export interface LabelPreset {
  id: LabelPresetId;
  label: string;
  desc: string;
  widthMm: number;
  heightMm: number;
  isA4Grid?: boolean;
  cols?: number;
  rows?: number;
}

export interface LabelRenderOptions {
  preset: LabelPresetId;
  codeMode: LabelCodeMode;
  barcodeSource: BarcodeSource;
  showBorder: boolean;
  showQty: boolean;
  showPackage: boolean;
  showLocation: boolean;
  showOrder: boolean;
  showNote: boolean;
  showBarcodeText: boolean;
}

export const LABEL_PRESETS: LabelPreset[] = [
  { id: '40x30', label: '40×30mm', desc: '小号料盒', widthMm: 40, heightMm: 30 },
  { id: '50x30', label: '50×30mm', desc: '推荐通用', widthMm: 50, heightMm: 30 },
  { id: '60x40', label: '60×40mm', desc: '中号袋标', widthMm: 60, heightMm: 40 },
  { id: '70x50', label: '70×50mm', desc: '立创大标', widthMm: 70, heightMm: 50 },
  { id: 'a4_3x7', label: 'A4 拼版 (3×7)', desc: '21格/页裁切', widthMm: 63.5, heightMm: 38.1, isA4Grid: true, cols: 3, rows: 7 },
];

export const DEFAULT_LABEL_OPTIONS: LabelRenderOptions = {
  preset: '50x30',
  codeMode: 'both',
  barcodeSource: 'lcscPart',
  showBorder: true,
  showQty: true,
  showPackage: true,
  showLocation: true,
  showOrder: true,
  showNote: true,
  showBarcodeText: true,
};

export function getLabelPreset(id: LabelPresetId): LabelPreset {
  return LABEL_PRESETS.find((p) => p.id === id) || LABEL_PRESETS[1];
}

// ISO/IEC 15417 Code 128 bar/space width patterns (indices 0..106)
// Indices 0..105 each have 6 digits summing to 11; index 106 (Stop) has 7 digits summing to 13.
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', // 0-9
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', // 10-19
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', // 20-29
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', // 30-39
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', // 40-49
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', // 50-59
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', // 60-69
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', // 70-79
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', // 80-89
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', // 90-99
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112', // 100-106
];

const START_B = 104;
const STOP = 106;

export interface Code128Encoded {
  codes: number[];
  modules: number[];
  encoded: string;
}

export function encodeCode128B(text: string): Code128Encoded | null {
  const sanitized = String(text ?? '')
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code <= 126;
    })
    .join('');

  if (!sanitized) return null;

  const codes: number[] = [START_B];
  let checksum = START_B;
  for (let i = 0; i < sanitized.length; i++) {
    const val = sanitized.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP);

  const modules: number[] = [];
  for (const c of codes) {
    const pat = CODE128_PATTERNS[c];
    for (let i = 0; i < pat.length; i++) {
      const width = Number(pat[i]);
      const isBar = i % 2 === 0 ? 1 : 0;
      for (let w = 0; w < width; w++) modules.push(isBar);
    }
  }

  return { codes, modules, encoded: sanitized };
}

export function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildCode128BarsPath(modules: number[], x0: number, y0: number, barHeight: number, modW: number): string {
  let d = '';
  let i = 0;
  while (i < modules.length) {
    if (modules[i] === 1) {
      let j = i + 1;
      while (j < modules.length && modules[j] === 1) j++;
      const x = x0 + i * modW;
      const w = (j - i) * modW;
      d += `M${x.toFixed(3)},${y0.toFixed(3)}h${w.toFixed(3)}v${barHeight.toFixed(3)}h-${w.toFixed(3)}z`;
      i = j;
    } else {
      i++;
    }
  }
  return d;
}

export function renderCode128Svg(
  text: string,
  opts?: {
    height?: number;
    moduleWidth?: number;
    quietModules?: number;
    showText?: boolean;
    fontSize?: number;
  }
): string {
  const enc = encodeCode128B(text);
  if (!enc) return '';

  const barHeight = opts?.height ?? 44;
  const modW = opts?.moduleWidth ?? 1.5;
  const quiet = opts?.quietModules ?? 10;
  const showText = opts?.showText ?? true;
  const fontSize = opts?.fontSize ?? 11;
  const textPad = showText ? fontSize + 4 : 0;

  const totalWidth = (enc.modules.length + quiet * 2) * modW;
  const totalHeight = barHeight + textPad + 4;
  const pathD = buildCode128BarsPath(enc.modules, quiet * modW, 2, barHeight, modW);

  const labelEl = showText
    ? `<text x="${(totalWidth / 2).toFixed(2)}" y="${(barHeight + fontSize + 2).toFixed(2)}" text-anchor="middle" font-family="ui-monospace, Consolas, Menlo, monospace" font-size="${fontSize}" fill="#000">${escapeXml(enc.encoded)}</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth.toFixed(2)} ${totalHeight.toFixed(2)}" width="${totalWidth.toFixed(2)}" height="${totalHeight.toFixed(2)}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${pathD}" fill="#000"/>${labelEl}</svg>`;
}

export function buildLabelQrPayload(label: WarehouseLabelData): string {
  const custom = String(label.customQrText ?? '').trim();
  if (custom) return custom;

  const payload: Record<string, string | number> = {};
  const pc = String(label.lcscPart ?? '').trim().toUpperCase();
  const pm = String(label.mpn ?? '').trim();
  const name = String(label.name ?? '').trim();
  const pkg = String(label.package ?? '').trim();
  const loc = String(label.location ?? '').trim();
  const on = String(label.orderNo ?? '').trim();
  const pbn = String(label.batchNo ?? '').trim();
  const rawQty = String(label.quantity ?? '').trim();
  const qtyNum = /^\d+$/.test(rawQty) ? Number(rawQty) : NaN;

  if (pc) payload.pc = pc;
  if (pm) payload.pm = pm;
  if (name) payload.name = name;
  if (pkg) payload.pkg = pkg;
  if (Number.isSafeInteger(qtyNum) && qtyNum > 0) payload.qty = qtyNum;
  if (loc) payload.loc = loc;
  if (on) payload.on = on;
  if (pbn) payload.pbn = pbn;

  return Object.keys(payload).length > 0 ? JSON.stringify(payload) : (label.note?.trim() || 'LABEL');
}

export function resolveBarcodeText(label: WarehouseLabelData, source: BarcodeSource): string {
  const candidates: Record<BarcodeSource, string> = {
    lcscPart: String(label.lcscPart || '').trim().toUpperCase(),
    location: String(label.location || '').trim(),
    mpn: String(label.mpn || '').trim(),
    custom: String(label.customBarcodeText || '').trim(),
  };
  const primary = candidates[source];
  if (primary && encodeCode128B(primary)) return primary;

  for (const fallback of [label.lcscPart, label.location, label.mpn, label.orderNo, label.batchNo]) {
    const s = String(fallback || '').trim();
    if (s && encodeCode128B(s)) return s;
  }
  return '';
}

export async function generateQrSvgString(payload: string): Promise<string> {
  const text = String(payload || 'LABEL');
  return QRCode.toString(text, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
}

function extractSvgInner(svg: string): { size: number; inner: string } {
  const trimmed = String(svg || '').trim();
  const vbMatch = trimmed.match(/viewBox=["']\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*["']/i);
  const size = vbMatch ? Math.max(Number(vbMatch[3]) || 1, Number(vbMatch[4]) || 1) : 100;
  const openEnd = trimmed.indexOf('>');
  const closeStart = trimmed.lastIndexOf('</svg>');
  const inner = openEnd >= 0 && closeStart > openEnd ? trimmed.slice(openEnd + 1, closeStart) : '';
  return { size, inner };
}

function approxCharWidth(ch: string): number {
  return ch.charCodeAt(0) > 127 ? 1.0 : 0.56;
}

function truncateToWidth(text: string, maxUnits: number): string {
  const s = String(text ?? '').trim();
  if (!s) return '';
  let acc = 0;
  let out = '';
  for (const ch of s) {
    const w = approxCharWidth(ch);
    if (acc + w > maxUnits) return `${out.slice(0, Math.max(1, out.length - 1))}…`;
    acc += w;
    out += ch;
  }
  return out;
}

function wrapTextToLines(text: string, maxUnits: number, maxLines: number): string[] {
  const s = String(text ?? '').trim();
  if (!s) return [];
  const lines: string[] = [];
  let cur = '';
  let acc = 0;
  for (const ch of s) {
    if (ch === '\n') {
      lines.push(cur);
      cur = '';
      acc = 0;
      if (lines.length >= maxLines) break;
      continue;
    }
    const w = approxCharWidth(ch);
    if (acc + w > maxUnits && cur.length > 0) {
      if (lines.length + 1 >= maxLines) {
        lines.push(`${cur.slice(0, Math.max(1, cur.length - 1))}…`);
        return lines;
      }
      lines.push(cur);
      cur = ch;
      acc = w;
    } else {
      cur += ch;
      acc += w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

const FONT_SANS = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif';
const FONT_MONO = 'ui-monospace, Consolas, "Cascadia Mono", Menlo, monospace';

export function renderLabelCardSvg(
  label: WarehouseLabelData,
  options: LabelRenderOptions,
  qrSvg: string
): string {
  const preset = getLabelPreset(options.preset);
  // 10 SVG units = 1 mm for crisp integer-friendly geometry and high-res PNG scaling
  const scale = 10;
  const W = Math.round(preset.widthMm * scale);
  const H = Math.round(preset.heightMm * scale);
  const compact = preset.heightMm <= 32;
  const pad = compact ? 16 : 20;
  const innerW = W - pad * 2;
  const innerH = H - pad * 2;

  const qtyText = String(label.quantity ?? '').trim();
  const unitText = String(label.unit ?? '个').trim();
  const lcscText = String(label.lcscPart ?? '').trim().toUpperCase();
  const mpnText = String(label.mpn ?? '').trim();
  const nameText = String(label.name ?? '').trim();
  const pkgText = String(label.package ?? '').trim();
  const locText = String(label.location ?? '').trim();
  const orderText = String(label.orderNo ?? '').trim();
  const batchText = String(label.batchNo ?? '').trim();
  const noteText = String(label.note ?? '').trim();

  const headerH = compact ? 52 : 64;
  const footerH = options.codeMode === 'qr_only'
    ? (options.showOrder && (orderText || batchText) ? (compact ? 42 : 52) : 6)
    : options.codeMode === 'barcode_only'
      ? Math.round(innerH * 0.44)
      : (compact ? 78 : 102);

  const midTop = pad + headerH + 6;
  const midBottom = H - pad - footerH - 6;
  const midH = Math.max(40, midBottom - midTop);

  // Header left: Location badge (or fallback to LCSC / name)
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${preset.widthMm}mm" height="${preset.heightMm}mm" data-label-preset="${preset.id}">`
  );
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);

  if (options.showBorder) {
    parts.push(
      `<rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="8" ry="8" fill="none" stroke="#111111" stroke-width="2.5"/>`
    );
  }

  // Top Header Row
  const locFontSize = compact ? 22 : 28;
  const qtyFontSize = compact ? 20 : 25;
  const catFontSize = compact ? 14 : 18;
  let leftHeaderX = pad;
  if (options.showLocation && locText) {
    const shownLoc = truncateToWidth(locText, compact ? 9 : 11);
    parts.push(
      `<text x="${leftHeaderX}" y="${pad + locFontSize + 1}" font-family="${FONT_MONO}" font-size="${locFontSize}" font-weight="700" fill="#000">${escapeXml(shownLoc)}</text>`
    );
    leftHeaderX += shownLoc.length * (locFontSize * 0.62) + 10;
  }
  if (options.showPackage && pkgText) {
    const shownPkg = truncateToWidth(pkgText, 12);
    const pillW = Math.max(36, Math.round(shownPkg.length * (compact ? 8.2 : 9.8) + 14));
    const pillH = compact ? 21 : 25;
    const pillY = pad + (locFontSize - pillH) + 3;
    const pillX = options.showLocation && locText ? Math.min(leftHeaderX, W - pad - 150) : pad;
    parts.push(
      `<rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${pillW}" height="${pillH}" rx="4" fill="#111111"/>`
    );
    parts.push(
      `<text x="${(pillX + pillW / 2).toFixed(1)}" y="${(pillY + pillH - 6).toFixed(1)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="${compact ? 12 : 14}" font-weight="700" fill="#fff">${escapeXml(shownPkg)}</text>`
    );
  }

  // Header Right: QTY + Category/Name
  if (options.showQty && qtyText) {
    parts.push(
      `<text x="${W - pad}" y="${pad + qtyFontSize}" text-anchor="end" font-family="${FONT_SANS}" font-size="${qtyFontSize}" font-weight="800" fill="#000">${escapeXml(`QTY: ${qtyText}${unitText}`)}</text>`
    );
  }
  if (nameText) {
    const shownCat = truncateToWidth(nameText, compact ? 11 : 14);
    parts.push(
      `<text x="${W - pad}" y="${pad + headerH - 4}" text-anchor="end" font-family="${FONT_SANS}" font-size="${catFontSize}" font-weight="600" fill="#222">${escapeXml(shownCat)}</text>`
    );
  }

  // Subtle divider under header
  parts.push(
    `<line x1="${pad}" y1="${pad + headerH + 2}" x2="${W - pad}" y2="${pad + headerH + 2}" stroke="#111111" stroke-width="1.5"/>`
  );

  // Middle Section: Text on left + QR Code on right (unless barcode_only)
  const hasQr = options.codeMode !== 'barcode_only';
  const qrSize = hasQr
    ? Math.min(midH, Math.round(innerW * (options.codeMode === 'qr_only' ? 0.44 : 0.37)))
    : 0;
  const qrX = W - pad - qrSize;
  const qrY = midTop + Math.max(0, Math.round((midH - qrSize) / 2));
  const textMaxW = hasQr ? innerW - qrSize - 14 : innerW;

  const lcscFontSize = compact ? 27 : 34;
  const mpnFontSize = compact ? 17 : 21;
  const noteFontSize = compact ? 13 : 16;

  let textY = midTop + lcscFontSize;
  if (lcscText) {
    const units = textMaxW / lcscFontSize;
    parts.push(
      `<text x="${pad}" y="${textY.toFixed(1)}" font-family="${FONT_MONO}" font-size="${lcscFontSize}" font-weight="800" fill="#000">${escapeXml(truncateToWidth(lcscText, units))}</text>`
    );
    textY += compact ? 22 : 28;
  } else {
    textY = midTop + mpnFontSize + 4;
  }

  if (mpnText) {
    const units = textMaxW / mpnFontSize;
    const mpnLines = wrapTextToLines(mpnText, units, 2);
    for (const line of mpnLines) {
      if (textY > midBottom + 2) break;
      parts.push(
        `<text x="${pad}" y="${textY.toFixed(1)}" font-family="${FONT_MONO}" font-size="${mpnFontSize}" font-weight="700" fill="#111">${escapeXml(line)}</text>`
      );
      textY += compact ? 19 : 24;
    }
  }

  if (options.showNote && noteText && textY <= midBottom + 2) {
    const units = textMaxW / noteFontSize;
    const maxNoteLines = Math.max(1, Math.floor((midBottom - textY + noteFontSize) / (compact ? 16 : 20)));
    const noteLines = wrapTextToLines(noteText, units, Math.min(3, maxNoteLines));
    for (const line of noteLines) {
      if (textY > midBottom + 2) break;
      parts.push(
        `<text x="${pad}" y="${textY.toFixed(1)}" font-family="${FONT_SANS}" font-size="${noteFontSize}" fill="#333">${escapeXml(line)}</text>`
      );
      textY += compact ? 16 : 20;
    }
  }

  // Embed QR vector
  if (hasQr && qrSvg) {
    const { size: qrVb, inner: qrInner } = extractSvgInner(qrSvg);
    if (qrInner && qrVb > 0) {
      const s = qrSize / qrVb;
      parts.push(
        `<g transform="translate(${qrX.toFixed(2)},${qrY.toFixed(2)}) scale(${s.toFixed(5)})">${qrInner}</g>`
      );
    }
  }

  // Bottom Footer Section: Code 128B barcode + right-aligned order/batch info
  const hasBarcode = options.codeMode !== 'qr_only';
  const barcodeText = hasBarcode ? resolveBarcodeText(label, options.barcodeSource) : '';
  const hasOrderInfo = options.showOrder && Boolean(orderText || batchText);

  if (hasBarcode && barcodeText) {
    const enc = encodeCode128B(barcodeText);
    if (enc) {
      const quiet = 8;
      const totalMods = enc.modules.length + quiet * 2;
      const fullWidthMode = options.codeMode === 'barcode_only' || !hasOrderInfo;
      const barAreaW = fullWidthMode ? innerW : Math.round(innerW * 0.56);
      const textBandH = options.showBarcodeText ? (compact ? 24 : 30) : 0;
      const barTop = H - pad - footerH + 4;
      const barH = Math.max(28, footerH - textBandH - 10);
      const modW = Math.min(fullWidthMode ? 3.2 : 2.3, barAreaW / totalMods);
      const drawnW = totalMods * modW;
      const barX0 = fullWidthMode ? pad + (innerW - drawnW) / 2 : pad;

      const d = buildCode128BarsPath(enc.modules, barX0 + quiet * modW, barTop, barH, modW);
      parts.push(`<rect x="${barX0.toFixed(1)}" y="${(barTop - 2).toFixed(1)}" width="${drawnW.toFixed(1)}" height="${(barH + 4).toFixed(1)}" fill="#fff"/>`);
      parts.push(`<path d="${d}" fill="#000" shape-rendering="crispEdges"/>`);
      if (options.showBarcodeText) {
        const fs = compact ? 15 : 19;
        parts.push(
          `<text x="${(barX0 + drawnW / 2).toFixed(1)}" y="${(barTop + barH + fs + 2).toFixed(1)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="${fs}" font-weight="700" fill="#000">${escapeXml(enc.encoded)}</text>`
        );
      }
    }
  }

  if (hasOrderInfo && options.codeMode !== 'barcode_only') {
    const orderFs = compact ? 13 : 17;
    const lines: string[] = [];
    if (orderText) lines.push(truncateToWidth(orderText, compact ? 15 : 19));
    if (batchText) lines.push(truncateToWidth(batchText, compact ? 15 : 19));
    const lineStep = compact ? 16 : 21;
    let y = H - pad - 4 - (lines.length - 1) * lineStep;
    for (const line of lines) {
      parts.push(
        `<text x="${W - pad}" y="${y.toFixed(1)}" text-anchor="end" font-family="${FONT_MONO}" font-size="${orderFs}" font-weight="600" fill="#111">${escapeXml(line)}</text>`
      );
      y += lineStep;
    }
  } else if (hasOrderInfo && options.codeMode === 'barcode_only') {
    // Place subtle order/batch line top-right above barcode
    const meta = [orderText, batchText].filter(Boolean).join(' · ');
    if (meta) {
      parts.push(
        `<text x="${W - pad}" y="${(midBottom - 2).toFixed(1)}" text-anchor="end" font-family="${FONT_MONO}" font-size="${compact ? 12 : 14}" fill="#444">${escapeXml(truncateToWidth(meta, 26))}</text>`
      );
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

export function buildPrintableLabelsHtml(svgs: string[], presetId: LabelPresetId): string {
  const preset = getLabelPreset(presetId);
  const safeSvgs = svgs.length ? svgs : ['<div style="padding:12mm;color:#666;font-size:12px;">暂无可打印标签</div>'];

  const isA4 = Boolean(preset.isA4Grid);
  const pageRule = isA4
    ? '@page { size: A4 portrait; margin: 8mm; }'
    : `@page { size: ${preset.widthMm}mm ${preset.heightMm}mm; margin: 0; }`;

  let bodyContent = '';
  if (isA4) {
    const perPage = (preset.cols || 3) * (preset.rows || 7);
    const pages: string[] = [];
    for (let i = 0; i < safeSvgs.length; i += perPage) {
      const slice = safeSvgs.slice(i, i + perPage);
      const cells = slice.map((s) => `<div class="cell">${s}</div>`).join('');
      pages.push(`<section class="a4-page">${cells}</section>`);
    }
    bodyContent = pages.join('');
  } else {
    bodyContent = safeSvgs
      .map((s, idx) => `<section class="thermal-page${idx === safeSvgs.length - 1 ? ' last' : ''}">${s}</section>`)
      .join('');
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>打印物料标签 · ${escapeXml(preset.label)} (${safeSvgs.length} 张)</title>
<style>
  ${pageRule}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #f1f5f9; font-family: ${FONT_SANS}; }
  .toolbar {
    position: sticky; top: 0; z-index: 10;
    background: #0f172a; color: #fff; padding: 10px 16px;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    font-size: 13px;
  }
  .toolbar button {
    background: #10b981; color: #052e16; border: none; border-radius: 6px;
    padding: 6px 14px; font-weight: 700; cursor: pointer;
  }
  .thermal-page {
    width: ${preset.widthMm}mm; height: ${preset.heightMm}mm;
    background: #fff; margin: 12px auto; overflow: hidden;
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.12);
    page-break-after: always; break-after: page;
  }
  .thermal-page.last { page-break-after: auto; break-after: auto; }
  .thermal-page svg { width: 100%; height: 100%; display: block; }
  .a4-page {
    width: 194mm; margin: 12px auto; padding: 2mm;
    background: #fff; box-shadow: 0 2px 12px rgba(15, 23, 42, 0.12);
    display: grid; grid-template-columns: repeat(3, 63.5mm); grid-auto-rows: 38.1mm; gap: 1.5mm;
    page-break-after: always; break-after: page;
  }
  .a4-page:last-of-type { page-break-after: auto; break-after: auto; }
  .cell {
    width: 63.5mm; height: 38.1mm; border: 0.25mm dashed #cbd5e1; overflow: hidden;
  }
  .cell svg { width: 100%; height: 100%; display: block; }
  @media print {
    html, body { background: #fff !important; }
    .no-print { display: none !important; }
    .thermal-page, .a4-page { margin: 0 !important; box-shadow: none !important; }
    .a4-page { width: auto; padding: 0; }
    .cell { border-color: #e2e8f0; }
  }
</style>
</head>
<body>
  <div class="toolbar no-print">
    <span>物料标签打印预览 · 规格 ${escapeXml(preset.label)} · 共 ${safeSvgs.length} 张</span>
    <button onclick="window.print()">立即打印</button>
  </div>
  ${bodyContent}
  <script>
    window.addEventListener('load', function () {
      setTimeout(function () {
        try { window.print(); } catch (e) {}
      }, 180);
    });
  </script>
</body>
</html>`;
}
