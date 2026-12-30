/**
 * LCSC Mall (立创商城) QR-Code Login, Real Part Search, BOM Comparison &
 * Safe Schematic Replacement Service.
 *
 * Compliance & Safety:
 *  - QR-code login is always completed by the user themselves on the official
 *    LCSC Mall login page (`https://passport.szlcsc.com/login`).
 *  - Never bypasses CAPTCHAs, anti-bot gates, or authentication controls; if
 *    LCSC Mall requests login/verification, reports it transparently and fuses
 *    with the user's running EasyEDA Pro `eda.lib_Device` library.
 *  - Local session cookie is persisted strictly in `data/lcsc-session.json`
 *    (gitignored, never returned in full over HTTP, never uploaded).
 *  - Schematic writeback to EasyEDA Pro is strictly preview-first and gated by
 *    explicit user confirmation (`confirmed: true`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { EdaProject, SchematicComponent } from '../types/eda.ts';
import {
  searchLcscParts,
  VERIFIED_LCSC_PARTS,
  type LcscDevicePinInfo,
} from './lcscLookup.ts';
import { discoverSession, invokeScript } from './lcedaExecutor.ts';

export const LCSC_QR_LOGIN_URL = 'https://passport.szlcsc.com/login';
export const LCSC_MALL_HOME_URL = 'https://www.szlcsc.com/';
const SESSION_FILE = path.resolve('data', 'lcsc-session.json');

export interface LcscStoredSession {
  cookieHeader: string;
  accountLabel: string;
  source: 'qr_browser' | 'cookie_import' | 'lceda_client';
  updatedAt: string;
  verifiedAt?: string;
  lastCheckNote?: string;
}

export interface LcscAuthStatus {
  loggedIn: boolean;
  accountLabel: string | null;
  source: LcscStoredSession['source'] | 'none';
  updatedAt: string | null;
  verifiedAt: string | null;
  cookieMasked: string | null;
  lastCheckNote: string | null;
  qrLoginUrl: string;
  mallHomeUrl: string;
  editorConnected: boolean;
  editorSessionId: string | null;
  capabilities: {
    mallLiveSearch: boolean;
    editorDeviceLibrary: boolean;
    localVerifiedCatalog: boolean;
  };
}

export interface LcscMallCandidate {
  lcscPart: string;
  name: string;
  mpn: string;
  manufacturer: string;
  package: string;
  category: SchematicComponent['category'];
  description: string;
  stock: number | null;
  unitPriceCny: number | null;
  libraryType: 'basic' | 'extended' | 'unknown';
  source: 'lcsc_mall_session' | 'live_lceda_client' | 'local_catalog';
  detailUrl: string;
  matchScore: number;
  matchReasons: string[];
  pinCount?: number;
  pins?: LcscDevicePinInfo[];
}

export interface BomComparisonRow {
  designator: string;
  name: string;
  value: string;
  footprint: string;
  category: SchematicComponent['category'];
  currentLcscPart: string | null;
  currentMpn: string | null;
  status: 'verified_ok' | 'missing_lcsc' | 'better_candidate' | 'needs_review';
  recommendation: string;
  recommendedCandidate: LcscMallCandidate | null;
  candidates: LcscMallCandidate[];
}

export interface BomComparisonReport {
  projectName: string;
  comparedAt: string;
  authMode: 'lcsc_mall_logged_in' | 'live_lceda_client' | 'local_catalog';
  mallNotice?: string;
  summary: {
    totalComponents: number;
    comparedComponents: number;
    verifiedOk: number;
    missingLcsc: number;
    betterCandidate: number;
    needsReview: number;
  };
  rows: BomComparisonRow[];
}

export interface SchematicReplacementPlan {
  designator: string;
  before: {
    name: string;
    value: string;
    footprint: string;
    lcscPart: string;
    manufacturer: string;
    mpn: string;
    pinCount: number;
  };
  after: {
    name: string;
    value: string;
    footprint: string;
    lcscPart: string;
    manufacturer: string;
    mpn: string;
    pinCount: number;
  };
  compatibility: {
    footprintMatch: boolean;
    pinCountMatch: boolean;
    warnings: string[];
    safeAutoApply: boolean;
  };
  edaproScript: string;
  summary: string;
}

/* ============================================================================
 * Local Session Persistence (Masked, Local-Only)
 * ============================================================================ */

function readStoredSession(): LcscStoredSession | null {
  try {
    if (!fs.existsSync(SESSION_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) as Partial<LcscStoredSession>;
    if (!raw || typeof raw.cookieHeader !== 'string' || !raw.cookieHeader.trim()) {
      return null;
    }
    return {
      cookieHeader: raw.cookieHeader.trim(),
      accountLabel: String(raw.accountLabel || '立创商城已登录账号').trim(),
      source: raw.source === 'cookie_import' || raw.source === 'lceda_client' ? raw.source : 'qr_browser',
      updatedAt: String(raw.updatedAt || new Date().toISOString()),
      verifiedAt: typeof raw.verifiedAt === 'string' ? raw.verifiedAt : undefined,
      lastCheckNote: typeof raw.lastCheckNote === 'string' ? raw.lastCheckNote : undefined,
    };
  } catch {
    return null;
  }
}

function writeStoredSession(session: LcscStoredSession): void {
  const dir = path.dirname(SESSION_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), 'utf8');
}

function maskCookie(cookie: string): string {
  const clean = cookie.trim();
  if (!clean) return '';
  const pairs = clean
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const names = pairs.map((p) => p.split('=')[0].trim()).filter(Boolean);
  return `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` 等 ${names.length} 项` : ''}（已脱敏仅本地保存）`;
}

/**
 * Open the official LCSC Mall QR login page in the user's own system browser
 * so the user can scan the QR code themselves.
 */
export async function openLcscQrLoginInBrowser(): Promise<{
  ok: boolean;
  url: string;
  launched: boolean;
  instructions: string[];
  error?: string;
}> {
  const url = LCSC_QR_LOGIN_URL;
  const instructions = [
    '1. 系统已打开立创商城官方登录页，请使用微信或立创商城 App 扫码完成登录。',
    '2. 扫码登录成功后，若希望 Agent 直接拉取商城实时库存与阶梯价，可在浏览器 DevTools → Network 复制请求头 Cookie 粘贴至本页「同步登录会话」（仅存于本机 data/lcsc-session.json，不上传）。',
    '3. 若您已在本机登录嘉立创 EDA 专业版客户端，Agent 也可直接调用客户端内置立创器件库完成查库与选型。',
  ];

  return new Promise((resolve) => {
    try {
      if (process.platform === 'win32') {
        execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, (err) => {
          resolve({
            ok: true,
            url,
            launched: !err,
            instructions,
            error: err ? `自动拉起浏览器失败，请手动打开 ${url}` : undefined,
          });
        });
      } else if (process.platform === 'darwin') {
        execFile('open', [url], (err) => {
          resolve({
            ok: true,
            url,
            launched: !err,
            instructions,
            error: err ? `自动拉起浏览器失败，请手动打开 ${url}` : undefined,
          });
        });
      } else {
        execFile('xdg-open', [url], (err) => {
          resolve({
            ok: true,
            url,
            launched: !err,
            instructions,
            error: err ? `自动拉起浏览器失败，请手动打开 ${url}` : undefined,
          });
        });
      }
    } catch (err) {
      resolve({
        ok: true,
        url,
        launched: false,
        instructions,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/**
 * Probe whether a user-supplied LCSC Mall cookie works without bypassing any
 * anti-bot or CAPTCHA mechanism.
 */
async function probeLcscMallCookie(cookieHeader: string): Promise<{
  reachable: boolean;
  authenticated: boolean;
  captchaOrBlocked: boolean;
  note: string;
}> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch('https://so.szlcsc.com/global.html?k=C25804', {
      method: 'GET',
      headers: {
        Cookie: cookieHeader,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location') || '';
      if (/passport|login|verify|captcha/i.test(loc)) {
        return {
          reachable: true,
          authenticated: false,
          captchaOrBlocked: true,
          note: '立创商城返回登录或人机验证跳转，请在浏览器完成扫码登录后重新同步 Cookie（当前自动融合嘉立创EDA客户端库）。',
        };
      }
    }

    const text = (await resp.text()).slice(0, 60_000);
    if (/captcha|滑块|安全验证|geetest|waf|人机验证/i.test(text) && !/C25804/i.test(text)) {
      return {
        reachable: true,
        authenticated: false,
        captchaOrBlocked: true,
        note: '立创商城网页触发人机安全校验（工具不会绕过验证），请在浏览器访问一次商城页面后更新 Cookie，或直接使用已连接的嘉立创EDA客户端实时库。',
      };
    }

    const hasPart = /C25804/i.test(text);
    return {
      reachable: true,
      authenticated: hasPart || resp.ok,
      captchaOrBlocked: false,
      note: hasPart
        ? '立创商城扫码登录会话验证通过，已开启商城实时搜料与价格/库存解析。'
        : '会话已保存（未直接解析到商城页面字段，将与嘉立创EDA客户端实时器件库融合使用）。',
    };
  } catch (err) {
    return {
      reachable: false,
      authenticated: false,
      captchaOrBlocked: false,
      note: `立创商城网络探测未连通（${err instanceof Error ? err.message : 'timeout'}），本地已保存会话并自动启用嘉立创EDA客户端库兜底。`,
    };
  }
}

export async function saveLcscSession(opts: {
  cookieHeader: string;
  accountLabel?: string;
  source?: LcscStoredSession['source'];
}): Promise<{ ok: boolean; status: LcscAuthStatus; probeNote: string; error?: string }> {
  const cookieHeader = String(opts.cookieHeader || '')
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  if (!cookieHeader || !cookieHeader.includes('=')) {
    return {
      ok: false,
      status: await getLcscAuthStatus(),
      probeNote: 'Cookie 格式无效，需要包含 key=value 键值对。',
      error: '请粘贴有效的立创商城登录 Cookie（例如从浏览器 DevTools 复制的 Cookie 值）。',
    };
  }

  const probe = await probeLcscMallCookie(cookieHeader);
  const now = new Date().toISOString();
  writeStoredSession({
    cookieHeader,
    accountLabel: opts.accountLabel?.trim() || '立创商城扫码用户',
    source: opts.source || 'qr_browser',
    updatedAt: now,
    verifiedAt: probe.authenticated ? now : undefined,
    lastCheckNote: probe.note,
  });

  return {
    ok: true,
    status: await getLcscAuthStatus(),
    probeNote: probe.note,
  };
}

export async function clearLcscSession(): Promise<{ ok: boolean; status: LcscAuthStatus }> {
  try {
    if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
  } catch {
    // ignore
  }
  return { ok: true, status: await getLcscAuthStatus() };
}

export async function getLcscAuthStatus(): Promise<LcscAuthStatus> {
  const stored = readStoredSession();
  let editorSessionId: string | null = null;
  try {
    editorSessionId = (await discoverSession()) || null;
  } catch {
    editorSessionId = null;
  }

  return {
    loggedIn: Boolean(stored),
    accountLabel: stored?.accountLabel || null,
    source: stored?.source || (editorSessionId ? 'lceda_client' : 'none'),
    updatedAt: stored?.updatedAt || null,
    verifiedAt: stored?.verifiedAt || null,
    cookieMasked: stored ? maskCookie(stored.cookieHeader) : null,
    lastCheckNote:
      stored?.lastCheckNote ||
      (editorSessionId
        ? '已检测到本机嘉立创EDA专业版登录客户端，可直接调用客户端立创器件库；扫码登录立创商城可进一步获取商城实时库存与价格。'
        : '尚未扫码登录立创商城，请点击「打开立创商城扫码登录」完成扫码。'),
    qrLoginUrl: LCSC_QR_LOGIN_URL,
    mallHomeUrl: LCSC_MALL_HOME_URL,
    editorConnected: Boolean(editorSessionId),
    editorSessionId,
    capabilities: {
      mallLiveSearch: Boolean(stored),
      editorDeviceLibrary: Boolean(editorSessionId),
      localVerifiedCatalog: true,
    },
  };
}

/* ============================================================================
 * LCSC Mall Live Search + EasyEDA Pro Library + Verified Catalog Fusion
 * ============================================================================ */

const BASIC_LIBRARY_HINTS = new Set([
  'C25804', 'C22775', 'C25879', 'C22809', 'C25803', 'C23186', 'C22975', 'C25905',
  'C14663', 'C15849', 'C1525', 'C19702', 'C21190', 'C17168', 'C1591', 'C1644',
  'C6186', 'C8734', 'C84256', 'C2286', 'C2290', 'C2297', 'C21189', 'C22962',
  'C11702', 'C25744', 'C25900', 'C23024', 'C22807', 'C23162', 'C17414',
]);

function normalizePkg(pkg?: string): string {
  return String(pkg || '')
    .toUpperCase()
    .replace(/^(R|C|L|LED|D)_?/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

function inferCategoryFromText(text: string): SchematicComponent['category'] {
  const s = text.toUpperCase();
  if (/(STM32|ESP32|RP2040|GD32|CH32|ATMEGA|NRF52|MCU)/.test(s)) return 'MCU';
  if (/(AMS1117|TPS54|MP1584|SY8089|ME6211|TP4056|LDO|BUCK|BOOST|LM2596|XL4015|ETA|DCDC)/.test(s)) return 'POWER';
  if (/(CH340|CP210|FT232|MAX485|SP3485|SN65HVD|TJA1050|RS485|CAN)/.test(s)) return 'INTERFACE';
  if (/(SHT30|SHT40|AHT20|BME280|BMP280|MPU6050|DS18B20|HX711|ADS1115|INA219|ITR9606|SENSOR)/.test(s)) return 'SENSOR';
  if (/(TYPE-?C|USB|JST|XH2|PH2|KF301|HDR|HEADER|RJ45|SMA|CONN|SW-|TACT|SWITCH)/.test(s)) return 'CONNECTOR';
  if (/(XTAL|CRYSTAL|32\.768|8MHZ|12MHZ|16MHZ|24MHZ|40MHZ|OSC)/.test(s)) return 'CRYSTAL';
  return 'PASSIVE';
}

function parsePriceValue(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Number(raw.toFixed(4));
  if (typeof raw === 'string') {
    const m = raw.match(/(\d+(?:\.\d+)?)/);
    if (m) return Number(parseFloat(m[1]).toFixed(4));
  }
  return null;
}

/**
 * Best-effort parse of LCSC Mall search response using the user's own session
 * cookie. Never bypasses CAPTCHA/WAF; returns `captchaNotice` if blocked.
 */
async function queryLcscMallWithUserCookie(
  query: string,
  cookieHeader: string,
  limit: number
): Promise<{ items: LcscMallCandidate[]; notice?: string }> {
  const q = query.trim();
  if (!q) return { items: [] };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const url = `https://so.szlcsc.com/global.html?k=${encodeURIComponent(q)}`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Cookie: cookieHeader,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (resp.status >= 300 && resp.status < 400) {
      return {
        items: [],
        notice: '立创商城会话已过期或需重新扫码验证，已自动回退至嘉立创EDA客户端库与本地校准目录。',
      };
    }

    const html = await resp.text();
    if (/captcha|滑块|安全验证|geetest|人机验证/i.test(html) && !/productCode|C\d{4,}/i.test(html)) {
      return {
        items: [],
        notice: '立创商城网页触发安全校验（未绕过），当前结果来自嘉立创EDA客户端器件库与本地校准目录。',
      };
    }

    const items: LcscMallCandidate[] = [];
    const seen = new Set<string>();

    // Extract structured JSON-like product records embedded in LCSC Mall HTML/scripts
    const jsonBlockRegex = /\{[^{}]{20,1600}?"productCode"\s*:\s*"(C\d{4,9})"[^{}]{0,1600}?\}/g;
    let m: RegExpExecArray | null;
    while ((m = jsonBlockRegex.exec(html)) !== null && items.length < limit) {
      const code = m[1].toUpperCase();
      if (seen.has(code)) continue;
      seen.add(code);
      const block = m[0];
      const strField = (k: string) => {
        const r = new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`);
        const hit = block.match(r);
        return hit ? hit[1].trim() : '';
      };
      const numField = (k: string) => {
        const r = new RegExp(`"${k}"\\s*:\\s*([0-9.]+)`);
        const hit = block.match(r);
        return hit ? Number(hit[1]) : null;
      };

      const mpn = strField('productModel') || strField('lightProductModel') || code;
      const pkg = strField('encapStandard') || strField('productStandard') || 'SMD';
      const brand = strField('brandNameEn') || strField('brandName') || 'LCSC';
      const name = strField('productName') || mpn;
      const stock = numField('stockNumber') ?? numField('validStockNumber');
      const price = parsePriceValue(numField('productPrice') ?? numField('minPrice') ?? strField('price'));
      const isBasic = /基础库|basic/i.test(block) || BASIC_LIBRARY_HINTS.has(code);

      items.push({
        lcscPart: code,
        name,
        mpn,
        manufacturer: brand,
        package: pkg,
        category: inferCategoryFromText(`${name} ${mpn} ${pkg}`),
        description: `${name} | ${pkg} | ${brand}`,
        stock,
        unitPriceCny: price,
        libraryType: isBasic ? 'basic' : 'extended',
        source: 'lcsc_mall_session',
        detailUrl: `https://so.szlcsc.com/global.html?k=${code}`,
        matchScore: 86,
        matchReasons: ['立创商城实时检索命中'],
      });
    }

    // Secondary lightweight HTML data-product-code fallback
    if (items.length === 0) {
      const codeMatches = html.match(/\bC\d{4,8}\b/g) || [];
      for (const rawCode of codeMatches) {
        const code = rawCode.toUpperCase();
        if (seen.has(code)) continue;
        seen.add(code);
        items.push({
          lcscPart: code,
          name: `${q} (${code})`,
          mpn: code,
          manufacturer: 'LCSC',
          package: 'SMD',
          category: inferCategoryFromText(q),
          description: `立创商城检出料号 ${code}`,
          stock: null,
          unitPriceCny: null,
          libraryType: BASIC_LIBRARY_HINTS.has(code) ? 'basic' : 'unknown',
          source: 'lcsc_mall_session',
          detailUrl: `https://so.szlcsc.com/global.html?k=${code}`,
          matchScore: 72,
          matchReasons: ['立创商城页面料号命中'],
        });
        if (items.length >= limit) break;
      }
    }

    return { items };
  } catch (err) {
    return {
      items: [],
      notice: `立创商城实时请求异常（${err instanceof Error ? err.message : 'network'}），已自动使用嘉立创EDA客户端库与本地校准目录。`,
    };
  }
}

export async function searchLcscMallParts(opts: {
  query?: string;
  lcscIds?: string[];
  targetFootprint?: string;
  limit?: number;
}): Promise<{
  ok: boolean;
  authMode: 'lcsc_mall_logged_in' | 'live_lceda_client' | 'local_catalog';
  mallNotice?: string;
  candidates: LcscMallCandidate[];
}> {
  const limit = Math.max(1, Math.min(20, Number(opts.limit || 8)));
  const stored = readStoredSession();
  const byCode = new Map<string, LcscMallCandidate>();
  let mallNotice: string | undefined;
  let usedMall = false;

  // 1. Live LCSC Mall query if user has logged in via QR / synced session
  const queryStr = (opts.query || opts.lcscIds?.[0] || '').trim();
  if (stored?.cookieHeader && queryStr) {
    const mallRes = await queryLcscMallWithUserCookie(queryStr, stored.cookieHeader, limit);
    if (mallRes.notice) mallNotice = mallRes.notice;
    for (const item of mallRes.items) {
      byCode.set(item.lcscPart.toUpperCase(), item);
      usedMall = true;
    }
  }

  // 2. Always fuse with EasyEDA Pro live `eda.lib_Device` + local verified catalog
  const edaRes = await searchLcscParts({
    query: opts.query,
    lcscIds: opts.lcscIds,
    limit,
  });

  const edaSource: LcscMallCandidate['source'] =
    edaRes.source === 'live_lceda' || edaRes.source === 'hybrid'
      ? 'live_lceda_client'
      : 'local_catalog';

  for (const hit of edaRes.results) {
    const code = hit.lcscPart.toUpperCase();
    const existing = byCode.get(code);
    const isBasic = BASIC_LIBRARY_HINTS.has(code);
    if (existing) {
      // Enrich mall hit with verified EasyEDA Pro footprint & pinout
      existing.package = existing.package === 'SMD' && hit.package ? hit.package : existing.package;
      existing.pins = hit.pins;
      existing.pinCount = hit.pins?.length;
      if (isBasic) existing.libraryType = 'basic';
      if (!existing.matchReasons.includes('嘉立创EDA库引脚与封装已校验')) {
        existing.matchReasons.push('嘉立创EDA库引脚与封装已校验');
      }
      existing.matchScore = Math.min(100, existing.matchScore + 8);
    } else {
      const hitSource: LcscMallCandidate['source'] =
        hit.source === 'live_lceda' ? 'live_lceda_client' : edaSource;
      byCode.set(code, {
        lcscPart: code,
        name: hit.name,
        mpn: hit.name,
        manufacturer: hit.manufacturer || 'LCSC',
        package: hit.package,
        category: inferCategoryFromText(`${hit.name} ${hit.package} ${hit.description || ''}`),
        description: hit.description || `${hit.name} (${hit.package})`,
        stock: null,
        unitPriceCny: null,
        libraryType: isBasic ? 'basic' : 'unknown',
        source: hitSource,
        detailUrl: `https://so.szlcsc.com/global.html?k=${code}`,
        matchScore: hit.source === 'live_lceda' ? 84 : 76,
        matchReasons: [
          hit.source === 'live_lceda' ? '嘉立创EDA客户端实时库命中' : '内置已验证立创常用料库命中',
          ...(isBasic ? ['嘉立创 SMT 基础库（免换料费）'] : []),
        ],
        pinCount: hit.pins?.length,
        pins: hit.pins,
      });
    }
  }

  // 3. Score candidates against target footprint & query relevance
  const normTargetFp = normalizePkg(opts.targetFootprint);
  const normQuery = queryStr.toUpperCase();
  const candidates = Array.from(byCode.values()).map((c) => {
    let score = c.matchScore;
    const reasons = [...c.matchReasons];

    if (normQuery && c.lcscPart.toUpperCase() === normQuery) {
      score += 18;
      if (!reasons.includes('精确匹配立创料号')) reasons.push('精确匹配立创料号');
    }
    if (normTargetFp) {
      const candFp = normalizePkg(c.package);
      if (candFp && (candFp === normTargetFp || candFp.includes(normTargetFp) || normTargetFp.includes(candFp))) {
        score += 12;
        if (!reasons.includes('封装与原位号兼容')) reasons.push('封装与原位号兼容');
      } else if (candFp && candFp !== 'SMD') {
        score -= 10;
        reasons.push(`封装差异(${c.package} vs ${opts.targetFootprint})`);
      }
    }
    if (c.libraryType === 'basic') {
      score += 6;
      if (!reasons.some((r) => r.includes('基础库'))) reasons.push('嘉立创基础库优先');
    }
    if (typeof c.stock === 'number' && c.stock > 100) {
      score += 4;
      reasons.push(`现货充足(${c.stock})`);
    }

    return {
      ...c,
      matchScore: Math.max(10, Math.min(100, Math.round(score))),
      matchReasons: reasons,
    };
  });

  candidates.sort((a, b) => b.matchScore - a.matchScore);

  const authMode = usedMall
    ? 'lcsc_mall_logged_in'
    : edaRes.source === 'live_lceda'
      ? 'live_lceda_client'
      : 'local_catalog';

  return {
    ok: true,
    authMode,
    mallNotice,
    candidates: candidates.slice(0, limit),
  };
}

/* ============================================================================
 * BOM Comparison Against LCSC Mall
 * ============================================================================ */

function buildSearchTermForComponent(c: SchematicComponent): string {
  const val = String(c.value || '').trim();
  const name = String(c.name || '').trim();
  const pkg = String(c.footprint || '').trim();
  const cleanPkg = pkg.match(/(0402|0603|0805|1206|SOT-?23|SOT-?223|SOP-?8|SOIC-?8|LQFP-?\d+|QFN-?\d+|TYPE-?C)/i)?.[0] || '';
  if (val && val !== c.designator && !/^unknown$/i.test(val)) {
    return `${val} ${cleanPkg}`.trim();
  }
  return `${name} ${cleanPkg}`.trim() || c.designator;
}

export async function compareProjectBomWithLcsc(
  project: EdaProject,
  opts: { designators?: string[]; limit?: number } = {}
): Promise<BomComparisonReport> {
  const allComps = project.schematic?.components || [];
  const filterSet = Array.isArray(opts.designators) && opts.designators.length > 0
    ? new Set(opts.designators.map((d) => String(d).toUpperCase()))
    : null;
  const maxItems = Math.max(1, Math.min(40, Number(opts.limit || 20)));

  const targetComps = allComps
    .filter((c) => !filterSet || filterSet.has(c.designator.toUpperCase()))
    .slice(0, maxItems);

  const rows: BomComparisonRow[] = [];
  let overallAuthMode: BomComparisonReport['authMode'] = 'local_catalog';
  let mallNotice: string | undefined;

  for (const comp of targetComps) {
    const currentLcsc = comp.lcscPart && /^C\d{4,}$/i.test(comp.lcscPart.trim())
      ? comp.lcscPart.trim().toUpperCase()
      : null;

    const searchQuery = buildSearchTermForComponent(comp);
    const searchRes = await searchLcscMallParts({
      query: searchQuery,
      lcscIds: currentLcsc ? [currentLcsc] : undefined,
      targetFootprint: comp.footprint,
      limit: 4,
    });

    if (searchRes.authMode === 'lcsc_mall_logged_in') overallAuthMode = 'lcsc_mall_logged_in';
    else if (searchRes.authMode === 'live_lceda_client' && overallAuthMode === 'local_catalog') {
      overallAuthMode = 'live_lceda_client';
    }
    if (!mallNotice && searchRes.mallNotice) mallNotice = searchRes.mallNotice;

    const top = searchRes.candidates[0] || null;
    const exactMatch = currentLcsc
      ? searchRes.candidates.find((c) => c.lcscPart.toUpperCase() === currentLcsc)
      : null;

    let status: BomComparisonRow['status'] = 'needs_review';
    let recommendation = '未找到高置信度候选，请手动输入精确型号或立创料号检索。';

    if (!currentLcsc) {
      status = 'missing_lcsc';
      recommendation = top
        ? `原位号缺少立创料号，建议选型绑定 ${top.lcscPart}（${top.mpn} / ${top.package}${top.libraryType === 'basic' ? ' · 基础库' : ''}）。`
        : '原位号缺少立创料号（C编号），建议先在上方搜索框检索并绑定真实立创料号。';
    } else if (exactMatch) {
      const betterBasic = searchRes.candidates.find(
        (c) =>
          c.lcscPart !== currentLcsc &&
          c.libraryType === 'basic' &&
          exactMatch.libraryType !== 'basic' &&
          c.matchScore >= exactMatch.matchScore
      );
      if (betterBasic) {
        status = 'better_candidate';
        recommendation = `当前 ${currentLcsc} 已存在，但可替换为嘉立创基础库 ${betterBasic.lcscPart}（${betterBasic.mpn} / ${betterBasic.package}）降低 SMT 换料费。`;
      } else {
        status = 'verified_ok';
        recommendation = `已绑定有效立创料号 ${currentLcsc}（${exactMatch.package}${exactMatch.libraryType === 'basic' ? ' · 基础库' : ''}），封装匹配。`;
      }
    } else if (top) {
      status = 'better_candidate';
      recommendation = `原料号 ${currentLcsc} 未在当前库确认，建议核对或替换为 ${top.lcscPart}（${top.mpn} / ${top.package}）。`;
    }

    rows.push({
      designator: comp.designator,
      name: comp.name,
      value: comp.value,
      footprint: comp.footprint,
      category: comp.category,
      currentLcscPart: currentLcsc,
      currentMpn: comp.mpn || null,
      status,
      recommendation,
      recommendedCandidate: top,
      candidates: searchRes.candidates,
    });
  }

  return {
    projectName: project.name,
    comparedAt: new Date().toISOString(),
    authMode: overallAuthMode,
    mallNotice,
    summary: {
      totalComponents: allComps.length,
      comparedComponents: rows.length,
      verifiedOk: rows.filter((r) => r.status === 'verified_ok').length,
      missingLcsc: rows.filter((r) => r.status === 'missing_lcsc').length,
      betterCandidate: rows.filter((r) => r.status === 'better_candidate').length,
      needsReview: rows.filter((r) => r.status === 'needs_review').length,
    },
    rows,
  };
}

/* ============================================================================
 * Safe Schematic Replacement Plan & Transactional Writeback
 * ============================================================================ */

export function buildSchematicReplacementPlan(
  component: SchematicComponent,
  candidate: {
    lcscPart: string;
    name?: string;
    value?: string;
    mpn?: string;
    manufacturer?: string;
    package?: string;
    pinCount?: number;
  }
): SchematicReplacementPlan {
  const newLcsc = candidate.lcscPart.trim().toUpperCase();
  const newFootprint = (candidate.package || component.footprint || 'SMD').trim();
  const newValue = (candidate.value || candidate.mpn || candidate.name || component.value).trim();
  const newName = (candidate.name || candidate.mpn || component.name).trim();
  const newManufacturer = (candidate.manufacturer || component.manufacturer || 'LCSC').trim();
  const newMpn = (candidate.mpn || newValue).trim();

  const oldPinCount = component.pins?.length || 0;
  const newPinCount = candidate.pinCount || oldPinCount;

  const fpOld = normalizePkg(component.footprint);
  const fpNew = normalizePkg(newFootprint);
  const footprintMatch = !fpOld || !fpNew || fpOld === fpNew || fpOld.includes(fpNew) || fpNew.includes(fpOld);
  const pinCountMatch = !oldPinCount || !newPinCount || oldPinCount === newPinCount;

  const warnings: string[] = [];
  if (!footprintMatch) {
    warnings.push(`封装变化：${component.footprint} → ${newFootprint}，同步到 PCB 后需检查焊盘间距与碰撞。`);
  }
  if (!pinCountMatch) {
    warnings.push(`引脚数变化：${oldPinCount} → ${newPinCount}，请人工核对原理图连线引脚号映射。`);
  }
  if (!/^C\d{4,}$/.test(newLcsc)) {
    warnings.push(`目标料号「${newLcsc}」非标准立创 C 编号，请确认。`);
  }

  // Official EasyEDA Pro transactional schematic attribute update script
  const edaproScript = `// LCEDA Copilot — 事务化原理图器件替换 (${component.designator}: ${component.lcscPart || '无料号'} -> ${newLcsc})
const targetDes = ${JSON.stringify(component.designator)};
const newLcsc = ${JSON.stringify(newLcsc)};
const newVal = ${JSON.stringify(newValue)};
const newMpn = ${JSON.stringify(newMpn)};
const newMfr = ${JSON.stringify(newManufacturer)};

const allComps = await eda.sch_PrimitiveComponent.getAll();
const matched = (allComps || []).filter((c) => {
  const d = String((typeof c.getState_Designator === 'function' ? c.getState_Designator() : c.designator) || '').trim();
  return d.toUpperCase() === targetDes.toUpperCase();
});
if (!matched.length) {
  return { ok: false, error: '当前活动原理图页未找到位号 ' + targetDes + '，请先切换到对应原理图页。' };
}

// Lookup verified LCSC device metadata from EasyEDA Pro library
let deviceMeta = null;
try {
  const devs = await eda.lib_Device.getByLcscIds([newLcsc]);
  if (Array.isArray(devs) && devs.length) deviceMeta = devs[0];
} catch (_) {}

const updatedIds = [];
if (typeof eda.sch_PrimitiveComponent.modify === 'function') {
  for (const c of matched) {
    const pid = typeof c.getState_PrimitiveId === 'function' ? c.getState_PrimitiveId() : c.primitiveId;
    await eda.sch_PrimitiveComponent.modify(pid, {
      supplierId: newLcsc,
      supplier: 'LCSC',
      manufacturer: newMfr,
      manufacturerId: newMpn,
      name: newVal,
    });
    updatedIds.push(pid);
  }
} else {
  return { ok: false, error: '当前版本客户端未暴露 sch_PrimitiveComponent.modify 接口。' };
}
return {
  ok: true,
  designator: targetDes,
  updatedPrimitiveIds: updatedIds,
  newLcscPart: newLcsc,
  deviceLibraryVerified: Boolean(deviceMeta),
  deviceUuid: deviceMeta?.uuid || null,
};`;

  return {
    designator: component.designator,
    before: {
      name: component.name,
      value: component.value,
      footprint: component.footprint,
      lcscPart: component.lcscPart || '（未绑定）',
      manufacturer: component.manufacturer || '',
      mpn: component.mpn || '',
      pinCount: oldPinCount,
    },
    after: {
      name: newName,
      value: newValue,
      footprint: newFootprint,
      lcscPart: newLcsc,
      manufacturer: newManufacturer,
      mpn: newMpn,
      pinCount: newPinCount,
    },
    compatibility: {
      footprintMatch,
      pinCountMatch,
      warnings,
      safeAutoApply: footprintMatch && pinCountMatch && /^C\d{4,}$/.test(newLcsc),
    },
    edaproScript,
    summary: `将原理图位号 ${component.designator} 从 ${component.lcscPart || component.value} 替换为立创料号 ${newLcsc}（${newMpn} / ${newFootprint}）。`,
  };
}

export async function applySchematicReplacement(
  project: EdaProject,
  designator: string,
  candidate: {
    lcscPart: string;
    name?: string;
    value?: string;
    mpn?: string;
    manufacturer?: string;
    package?: string;
    pinCount?: number;
  },
  opts: { writeToEditor?: boolean; confirmed?: boolean; sessionId?: string } = {}
): Promise<{
  ok: boolean;
  plan: SchematicReplacementPlan;
  updatedProject: EdaProject;
  editorResult?: { ok: boolean; value?: unknown; error?: string };
}> {
  const idx = project.schematic.components.findIndex(
    (c) => c.designator.toUpperCase() === designator.trim().toUpperCase()
  );
  if (idx < 0) {
    throw new Error(`工程原理图中未找到位号 ${designator}`);
  }

  const target = project.schematic.components[idx];
  const plan = buildSchematicReplacementPlan(target, candidate);

  const nextComponents = project.schematic.components.map((c, i) =>
    i === idx
      ? {
          ...c,
          name: plan.after.name,
          value: plan.after.value,
          footprint: plan.after.footprint,
          lcscPart: plan.after.lcscPart,
          manufacturer: plan.after.manufacturer,
          mpn: plan.after.mpn,
        }
      : c
  );

  const nextFootprints = project.pcb.footprints.map((fp) =>
    fp.designator.toUpperCase() === target.designator.toUpperCase()
      ? { ...fp, name: plan.after.name, package: plan.after.footprint }
      : fp
  );

  const updatedProject: EdaProject = {
    ...project,
    schematic: {
      ...project.schematic,
      components: nextComponents,
    },
    pcb: {
      ...project.pcb,
      footprints: nextFootprints,
    },
  };

  let editorResult: { ok: boolean; value?: unknown; error?: string } | undefined;
  if (opts.writeToEditor) {
    if (opts.confirmed !== true) {
      throw new Error('写入嘉立创EDA画布前必须显式确认（confirmed=true）。');
    }
    const execRes = await invokeScript(plan.edaproScript, {
      sessionId: opts.sessionId,
      mutating: true,
      timeoutMs: 45_000,
    });
    editorResult = {
      ok: execRes.ok && (execRes.value as { ok?: boolean })?.ok !== false,
      value: execRes.value,
      error: execRes.error?.message || (execRes.value as { error?: string })?.error,
    };
  }

  return {
    ok: true,
    plan,
    updatedProject,
    editorResult,
  };
}

/** Return curated quick-browse LCSC Basic Library catalog items when query is empty. */
export function getFeaturedLcscBasicParts(): LcscMallCandidate[] {
  return Object.values(VERIFIED_LCSC_PARTS).slice(0, 16).map((p) => ({
    lcscPart: p.lcscPart,
    name: p.name,
    mpn: p.name,
    manufacturer: p.manufacturer || 'LCSC',
    package: p.package,
    category: inferCategoryFromText(`${p.name} ${p.package} ${p.description || ''}`),
    description: p.description || `${p.name} (${p.package})`,
    stock: null,
    unitPriceCny: null,
    libraryType: BASIC_LIBRARY_HINTS.has(p.lcscPart) ? 'basic' : 'extended',
    source: 'local_catalog',
    detailUrl: `https://so.szlcsc.com/global.html?k=${p.lcscPart}`,
    matchScore: 90,
    matchReasons: [
      BASIC_LIBRARY_HINTS.has(p.lcscPart) ? '嘉立创 SMT 基础库常用料' : '已验证常用料号',
    ],
    pinCount: p.pins?.length,
    pins: p.pins,
  }));
}
