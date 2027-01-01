/**
 * Automatic LCSC component metadata lookup and concise Chinese specification formatter.
 *
 * Tier 1: Official public LCSC product detail API (`wmsc.lcsc.com`) — no login, fast, includes image & PDF.
 * Tier 2: Running local EasyEDA Pro client library (`eda.lib_Device.getByLcscIds`) fallback.
 * Never fabricates specifications when neither source returns a record.
 */
import { searchLcscParts, VERIFIED_LCSC_PARTS } from '../src/lib/lcscLookup.ts';

export interface EnrichedPartMeta {
  lcscPart: string;
  mpn: string;
  category: string;
  name: string;
  value: string;
  description: string;
  package: string;
  manufacturer: string;
  imageUrl?: string;
  datasheetUrl?: string;
  lcscUrl?: string;
  source: 'wmsc_lcsc' | 'live_lceda';
}

const C_CODE_RE = /^C[1-9]\d{0,14}$/;

const CATALOG_ZH_MAP: Array<[RegExp, string]> = [
  [/Aluminum Electrolytic Capacitors?/i, '铝电解电容'],
  [/Tantalum Capacitors?/i, '钽电容'],
  [/Ceramic Capacitors?|MLCC/i, '贴片电容'],
  [/Film Capacitors?/i, '薄膜电容'],
  [/Supercapacitors?|Electric Double Layer/i, '法拉电容'],
  [/Through Hole Resistors?/i, '直插电阻'],
  [/Chip Resistor|Thick Film Resistor|Thin Film Resistor/i, '贴片电阻'],
  [/Resistors?/i, '电阻'],
  [/Shift Registers?/i, '移位寄存器'],
  [/USB.*HUB|HUB.*Controller/i, 'USB HUB 芯片'],
  [/Interface Controllers?/i, '接口芯片'],
  [/LED Indication|Light Emitting Diode|LEDs?/i, '发光二极管 (LED)'],
  [/Tactile Switches?/i, '轻触开关'],
  [/Slide Switches?/i, '拨动开关'],
  [/Toggle Switches?|Rocker Switches?/i, '船型/钮子开关'],
  [/Pushbutton Switches?/i, '按键开关'],
  [/DIP Switches?/i, '拨码开关'],
  [/Headers?,\s*Male Pins?|Pin Headers?/i, '排针'],
  [/Headers?,\s*Female Sockets?|Female Headers?/i, '排母'],
  [/USB Connectors?/i, 'USB 接口'],
  [/Wire To Board|Board To Board|JST|Wafer/i, '连接器/插座'],
  [/Terminal Blocks?/i, '接线端子'],
  [/Power Inductors?|Molded Inductors?/i, '功率电感'],
  [/Inductors?/i, '电感'],
  [/Ferrite Beads?/i, '磁珠'],
  [/Microcontrollers?|MCU/i, '单片机 (MCU)'],
  [/Linear Voltage Regulators?|LDO/i, '稳压芯片 (LDO)'],
  [/DC-?DC|Voltage Regulators?.*Switch/i, '电源芯片 (DC-DC)'],
  [/Battery Management|Chargers?/i, '充电管理芯片'],
  [/MOSFETs?/i, 'MOS 管'],
  [/Bipolar Transistors?|BJTs?|Transistors?/i, '三极管'],
  [/Schottky/i, '肖特基二极管'],
  [/Zener/i, '稳压二极管'],
  [/TVS|ESD Protection/i, 'TVS/ESD 保护管'],
  [/Diodes?/i, '二极管'],
  [/Crystals?|Oscillators?/i, '晶振'],
  [/Operational Amplifiers?|Op-?Amps?/i, '运放芯片'],
  [/Comparators?/i, '电压比较器'],
  [/Logic|Flip Flop|Gates|Buffers|Multiplexers?|Transceivers?/i, '逻辑芯片'],
  [/Sensors?/i, '传感器'],
  [/Relays?/i, '继电器'],
  [/Buzzers?/i, '蜂鸣器'],
  [/Fuses?/i, '保险丝'],
];

const COLOR_ZH_MAP: Array<[RegExp, string]> = [
  [/\bYellow\b/i, '黄光'],
  [/\bRed\b/i, '红光'],
  [/\bGreen\b/i, '绿光'],
  [/\bBlue\b/i, '蓝光'],
  [/\bWhite\b/i, '白光'],
  [/\bOrange\b/i, '橙光'],
  [/\bAmber\b/i, '琥珀光'],
  [/\bEmerald\b/i, '翠绿光'],
  [/\bIce Blue\b/i, '冰蓝光'],
  [/\bRGB\b/i, 'RGB 全彩'],
  [/\bInfrared|IR\b/i, '红外'],
];

function translateCategory(rawCatalog: string, combinedText: string): string {
  const cat = String(rawCatalog || '').trim();
  const combo = `${cat} ${combinedText}`;

  // Specific refinements first
  if (/USB/i.test(combo) && /HUB/i.test(combo)) return 'USB HUB 芯片';
  if (/Ceramic Capacitors?|MLCC/i.test(cat) && /Through\s*Hole/i.test(combinedText)) {
    return '直插陶瓷电容';
  }

  for (const [re, zh] of CATALOG_ZH_MAP) {
    if (re.test(cat)) return zh;
  }
  for (const [re, zh] of CATALOG_ZH_MAP) {
    if (re.test(combinedText)) return zh;
  }
  return cat || '电子元器件';
}

function formatPackage(rawPkg: string): string {
  const s = String(rawPkg || '').trim();
  if (!s) return '';
  if (/^Through\s*Hole\s*,\s*D([\d.]+)xL([\d.]+mm)$/i.test(s)) {
    return s.replace(/^Through\s*Hole\s*,\s*D([\d.]+)xL([\d.]+mm)$/i, '直插 D$1×$2');
  }
  if (/^Through\s*Hole\s*,\s*D=([\d.]+mm)$/i.test(s)) {
    return s.replace(/^Through\s*Hole\s*,\s*D=([\d.]+mm)$/i, '直插 Φ$1');
  }
  if (/^Through\s*Hole\s*,\s*P=([\d.]+mm)$/i.test(s)) {
    return s.replace(/^Through\s*Hole\s*,\s*P=([\d.]+mm)$/i, '直插 P=$1');
  }
  if (/^Through\s*Hole-(\d+P)\s*,\s*([\d.]+x[\d.]+mm)$/i.test(s)) {
    return s.replace(/^Through\s*Hole-(\d+P)\s*,\s*([\d.]+x[\d.]+mm)$/i, '直插-$1 $2').replace(/x/i, '×');
  }
  if (/^Through\s*Hole$/i.test(s)) return '直插';
  return s.replace(/^Through\s*Hole\s*,?\s*/i, '直插 ').trim();
}

function safeHttpUrl(raw: unknown): string | undefined {
  const s = String(raw ?? '').trim();
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

function buildParamMap(list: unknown): Record<string, string> {
  const map: Record<string, string> = {};
  if (!Array.isArray(list)) return map;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { paramNameEn?: unknown; paramName?: unknown; paramValueEn?: unknown; paramValue?: unknown };
    const k = String(rec.paramNameEn ?? rec.paramName ?? '').trim().toLowerCase();
    const v = String(rec.paramValueEn ?? rec.paramValue ?? '').trim();
    if (k && v && v !== '-') map[k] = v;
  }
  return map;
}

function pickParam(params: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const v = params[k.toLowerCase()];
    if (v) return v;
  }
  return '';
}

function extractConciseValue(
  category: string,
  rawNameEn: string,
  rawIntroEn: string,
  params: Record<string, string>
): string {
  const text = `${rawNameEn} ${rawIntroEn}`.trim();

  if (category.includes('电容')) {
    const cap = pickParam(params, ['Capacitance']) || text.match(/\b(\d+(?:\.\d+)?\s*(?:pF|nF|uF|µF|mF))\b/i)?.[1] || '';
    const volt = pickParam(params, ['Voltage Rating', 'Voltage - Rated']) || text.match(/\b(\d+(?:\.\d+)?\s*V)\b/i)?.[1] || '';
    const diel = pickParam(params, ['Temperature Coefficient', 'Dielectric']) || text.match(/\b(X7R|X5R|X6S|C0G|NP0|Y5V)\b/i)?.[1] || '';
    const tol = pickParam(params, ['Tolerance']) || text.match(/(±\s*\d+%)/)?.[1] || '';
    return [cap.replace(/\s+/g, ''), volt.replace(/\s+/g, ''), diel || tol].filter(Boolean).join(' ');
  }

  if (category.includes('电阻')) {
    const res = pickParam(params, ['Resistance']) || text.match(/\b(\d+(?:\.\d+)?\s*(?:mΩ|Ω|kΩ|MΩ|ohm))\b/i)?.[1] || '';
    const tol = pickParam(params, ['Tolerance']) || text.match(/(±\s*[\d.]+%)/)?.[1] || '';
    const pwr = pickParam(params, ['Power(Watts)', 'Power Rating', 'Power']) || text.match(/\b(\d+(?:\.\d+)?\s*(?:mW|W))\b/i)?.[1] || '';
    return [res.replace(/\s+/g, ''), tol, pwr.replace(/\s+/g, '')].filter(Boolean).join(' ');
  }

  if (category.includes('LED')) {
    let colorZh = '';
    for (const [re, zh] of COLOR_ZH_MAP) {
      if (re.test(text)) {
        colorZh = zh;
        break;
      }
    }
    const wave = pickParam(params, ['Peak Wavelength', 'Dominant Wavelength']) || text.match(/\b(\d{3,4}\s*nm)\b/i)?.[1] || '';
    const vf = pickParam(params, ['Voltage - Forward(Vf)', 'Forward Voltage']) || text.match(/\b(\d(?:\.\d+)?\s*V)\b/i)?.[1] || '';
    return [colorZh, wave.replace(/\s+/g, ''), vf ? `Vf ${vf.replace(/\s+/g, '')}` : ''].filter(Boolean).join(' ');
  }

  if (category === '轻触开关' || category === '拨动开关' || category.includes('开关')) {
    const circuit = text.match(/\b(SPST|SPDT|DPDT|DPST)\b/i)?.[1]?.toUpperCase() || pickParam(params, ['Circuit']);
    const dim = text.match(/(\d+(?:\.\d+)?\s*mm\s*[x×]\s*\d+(?:\.\d+)?\s*mm)/i)?.[1]?.replace(/\s+/g, '').replace(/x/i, '×')
      || text.match(/(\d+(?:\.\d+)?x\d+(?:\.\d+)?mm)/i)?.[1]?.replace(/x/i, '×')
      || '';
    return [circuit, dim].filter(Boolean).join(' ');
  }

  if (category === '排针' || category === '排母') {
    const pitch = pickParam(params, ['Pitch']) || text.match(/\b(\d+\.\d+\s*mm)\b/i)?.[1] || '';
    const pos = pickParam(params, ['Number of Positions', 'Positions']) || text.match(/\b(\d+)\s*(?:POS|P)\b/i)?.[1] || '';
    const row = /SINGLE ROW/i.test(text) ? '单排' : /DOUBLE ROW|DUAL ROW/i.test(text) ? '双排' : '';
    const posText = pos ? (pos.toUpperCase().endsWith('P') ? pos.toUpperCase() : `${pos}P`) : '';
    return [pitch.replace(/\s+/g, ''), row, posText].filter(Boolean).join(' ');
  }

  if (category === 'USB HUB 芯片') {
    const ports = pickParam(params, ['Number of ports']) || text.match(/(\d)-PORT/i)?.[1] || '';
    const speed = /480Mbps|High Speed/i.test(text) ? 'USB2.0 高速' : 'USB';
    return [speed, ports ? `${ports}口 HUB 控制器` : 'HUB 控制器'].filter(Boolean).join(' ');
  }

  if (category === '移位寄存器') {
    const volt = pickParam(params, ['Voltage - Supply']) || text.match(/\b(\d+V~\d+V)\b/i)?.[1] || '';
    const mode = /Parallel or Serial to Serial/i.test(text)
      ? '并转串/串转串'
      : /Serial to Parallel/i.test(text)
        ? '串转并'
        : '';
    return [volt, mode].filter(Boolean).join(' ');
  }

  if (category.includes('电感')) {
    const ind = pickParam(params, ['Inductance']) || text.match(/\b(\d+(?:\.\d+)?\s*(?:nH|uH|µH|mH))\b/i)?.[1] || '';
    const cur = pickParam(params, ['Current Rating', 'Saturation Current']) || text.match(/\b(\d+(?:\.\d+)?\s*(?:mA|A))\b/i)?.[1] || '';
    return [ind.replace(/\s+/g, ''), cur.replace(/\s+/g, '')].filter(Boolean).join(' ');
  }

  return rawNameEn || rawIntroEn.slice(0, 64);
}

export function formatWmscDetailToMeta(lcscPart: string, d: Record<string, unknown>): EnrichedPartMeta | null {
  const code = String(lcscPart || d.productCode || '').trim().toUpperCase();
  if (!C_CODE_RE.test(code)) return null;

  const mpn = String(d.productModel ?? d.lightProductModel ?? '').trim();
  const rawCatalog = String(d.catalogName ?? d.parentCatalogName ?? '').trim();
  const rawNameEn = String(d.productNameEn ?? '').trim();
  const rawIntroEn = String(d.productIntroEn ?? '').trim();
  const rawPkg = String(d.encapStandard ?? '').trim();
  const manufacturer = String(d.brandNameEn ?? d.brandName ?? '').trim();

  if (!mpn && !rawCatalog && !rawNameEn && !rawIntroEn) return null;

  const params = buildParamMap(d.paramVOList);
  const category = translateCategory(rawCatalog, `${rawNameEn} ${rawIntroEn} ${rawPkg}`);
  const pkg = formatPackage(rawPkg);
  const value = extractConciseValue(category, rawNameEn, rawIntroEn, params);

  const name = value && value.length <= 36 ? `${category} · ${value}` : category;
  const descParts = [category, value || rawNameEn, pkg].filter(Boolean);
  const description = descParts.join(' · ') || rawIntroEn.slice(0, 120) || mpn;

  const imgs = Array.isArray(d.productImages) ? d.productImages : [];
  const imageUrl = safeHttpUrl(imgs[0]);
  const datasheetUrl = safeHttpUrl(d.pdfUrl);
  const prodId = Number(d.productId);
  const lcscUrl =
    Number.isSafeInteger(prodId) && prodId > 0
      ? `https://item.szlcsc.com/${prodId}.html`
      : `https://so.szlcsc.com/global.html?k=${code}`;

  return {
    lcscPart: code,
    mpn,
    category,
    name: name.slice(0, 120),
    value: value.slice(0, 80),
    description: description.slice(0, 200),
    package: pkg.slice(0, 64),
    manufacturer: manufacturer.slice(0, 80),
    imageUrl,
    datasheetUrl,
    lcscUrl,
    source: 'wmsc_lcsc',
  };
}

const metaCache = new Map<string, { meta: EnrichedPartMeta; at: number }>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export async function fetchLcscPartMeta(
  rawCode: string,
  opts?: { fetchFn?: typeof fetch; tryEditorFallback?: boolean }
): Promise<EnrichedPartMeta | null> {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!C_CODE_RE.test(code)) return null;

  const cached = metaCache.get(code);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.meta;
  }

  const doFetch = opts?.fetchFn ?? fetch;

  // Tier 1: Official public LCSC product detail endpoint (no login required, includes image + PDF)
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const fetchTask = (async () => {
        const resp = await doFetch(
          `https://wmsc.lcsc.com/ftps/wm/product/detail?productCode=${encodeURIComponent(code)}`,
          {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              Accept: 'application/json',
              Connection: 'close',
            },
            signal: controller.signal,
          }
        );
        if (!resp.ok) return { ok: false as const, status: resp.status, json: null };
        const text = await resp.text();
        return { ok: true as const, status: resp.status, json: JSON.parse(text) as { code?: number; result?: Record<string, unknown> | null } };
      })();
      const guard = new Promise<never>((_, reject) => {
        const t = setTimeout(() => {
          controller.abort();
          reject(new Error('wmsc timeout'));
        }, 8000);
        t.unref?.();
      });
      const out = await Promise.race([fetchTask, guard]);
      if (out.ok) {
        if (out.json?.result && typeof out.json.result === 'object') {
          const meta = formatWmscDetailToMeta(code, out.json.result);
          if (meta) {
            metaCache.set(code, { meta, at: Date.now() });
            return meta;
          }
        }
        // Valid 200 response with null result means LCSC global endpoint truly does not carry this code
        break;
      }
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  // Tier 2: Verified local catalog hit (0ms)
  const localHit = VERIFIED_LCSC_PARTS[code];
  if (localHit) {
    const category = translateCategory('', `${localHit.name} ${localHit.description || ''} ${localHit.package}`);
    const pkg = formatPackage(localHit.package);
    const meta: EnrichedPartMeta = {
      lcscPart: code,
      mpn: localHit.name.split(' (')[0].trim(),
      category,
      name: localHit.name,
      value: localHit.description || '',
      description: [category, localHit.description || localHit.name, pkg].filter(Boolean).join(' · ').slice(0, 200),
      package: pkg.slice(0, 64),
      manufacturer: (localHit.manufacturer || '').slice(0, 80),
      lcscUrl: `https://so.szlcsc.com/global.html?k=${code}`,
      source: 'live_lceda',
    };
    metaCache.set(code, { meta, at: Date.now() });
    return meta;
  }

  // Tier 3: Running EasyEDA Pro client library fallback (strictly opt-in & time-bounded so it never blocks batches)
  if (opts?.tryEditorFallback === true) {
    try {
      const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
      const edaPromise = searchLcscParts({ lcscIds: [code], limit: 1 }).catch(() => null);
      const edaRes = await Promise.race([edaPromise, timeoutPromise]);
      const liveHit = edaRes?.results.find(
        (r) => r.source === 'live_lceda' && r.lcscPart.toUpperCase() === code
      );
      if (liveHit) {
        const rawDesc = liveHit.description || liveHit.name || '';
        const category = translateCategory('', `${liveHit.name} ${rawDesc} ${liveHit.package}`);
        const pkg = formatPackage(liveHit.package);
        const value = rawDesc && rawDesc !== liveHit.name ? rawDesc.slice(0, 64) : '';
        const meta: EnrichedPartMeta = {
          lcscPart: code,
          mpn: liveHit.name || code,
          category,
          name: value ? `${category} · ${value.slice(0, 32)}` : `${category} · ${liveHit.name}`,
          value: value || liveHit.name,
          description: [category, value || liveHit.name, pkg].filter(Boolean).join(' · ').slice(0, 200),
          package: pkg.slice(0, 64),
          manufacturer: (liveHit.manufacturer || '').slice(0, 80),
          lcscUrl: `https://so.szlcsc.com/global.html?k=${code}`,
          source: 'live_lceda',
        };
        metaCache.set(code, { meta, at: Date.now() });
        return meta;
      }
    } catch {
      // ignore fallback error
    }
  }

  return null;
}
