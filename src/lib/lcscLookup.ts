/**
 * Real-time LCSC / 嘉立创EDA library device lookup.
 *
 * Queries the running EasyEDA Pro client via `eda.lib_Device.getByLcscIds` /
 * `eda.lib_Device.search` when a live session is available, and falls back to
 * (or merges with) a curated verified catalog of commonly stocked LCSC parts.
 */
import { discoverSession, invokeScript } from './lcedaExecutor.ts';
import type { PartVerificationItem, SchematicComponent } from '../types/eda.ts';

export interface LcscDevicePinInfo {
  number: string;
  name: string;
  type?: string;
}

export interface LcscDeviceResult {
  lcscPart: string;
  name: string;
  package: string;
  manufacturer?: string;
  description?: string;
  libraryUuid?: string;
  uuid?: string;
  pins?: LcscDevicePinInfo[];
  source: 'live_lceda' | 'verified_catalog';
  verified: boolean;
}

export const VERIFIED_LCSC_PARTS: Record<string, Omit<LcscDeviceResult, 'source' | 'verified'>> = {
  C84256: {
    lcscPart: 'C84256',
    name: 'LED0805-RD (红色发光二极管 0805)',
    package: 'LED0805',
    manufacturer: 'Hubei KENTO Elec',
    description: '0805 红色 SMD LED, Vf≈1.9-2.1V, If=20mA',
    pins: [
      { number: '1', name: 'K', type: 'PASSIVE' },
      { number: '2', name: 'A', type: 'PASSIVE' },
    ],
  },
  C2286: {
    lcscPart: 'C2286',
    name: 'LED0603-RD (红色发光二极管 0603)',
    package: 'LED0603',
    manufacturer: 'Hubei KENTO Elec',
    description: '0603 红色 SMD LED, Vf≈2.0V',
    pins: [
      { number: '1', name: 'K', type: 'PASSIVE' },
      { number: '2', name: 'A', type: 'PASSIVE' },
    ],
  },
  C2297: {
    lcscPart: 'C2297',
    name: 'LED0805-BL (蓝色发光二极管 0805)',
    package: 'LED0805',
    description: '0805 蓝色 SMD LED, Vf≈3.0V',
    pins: [
      { number: '1', name: 'K', type: 'PASSIVE' },
      { number: '2', name: 'A', type: 'PASSIVE' },
    ],
  },
  C72043: {
    lcscPart: 'C72043',
    name: 'LED0805-GR (绿色发光二极管 0805)',
    package: 'LED0805',
    description: '0805 绿色 SMD LED, Vf≈2.1V',
    pins: [
      { number: '1', name: 'K', type: 'PASSIVE' },
      { number: '2', name: 'A', type: 'PASSIVE' },
    ],
  },
  C17557: {
    lcscPart: 'C17557',
    name: '0805W8F2200T5E (220Ω 0805 电阻)',
    package: 'R0805',
    manufacturer: 'UNI-ROYAL',
    description: '0805 贴片电阻 220Ω ±1% 1/8W',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C17513: {
    lcscPart: 'C17513',
    name: '0805W8F1001T5E (1kΩ 0805 电阻)',
    package: 'R0805',
    manufacturer: 'UNI-ROYAL',
    description: '0805 贴片电阻 1kΩ ±1% 1/8W',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C17414: {
    lcscPart: 'C17414',
    name: '0805W8F1002T5E (10kΩ 0805 电阻)',
    package: 'R0805',
    manufacturer: 'UNI-ROYAL',
    description: '0805 贴片电阻 10kΩ ±1% 1/8W',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C17713: {
    lcscPart: 'C17713',
    name: '0805W8F5101T5E (5.1kΩ 0805 电阻)',
    package: 'R0805',
    manufacturer: 'UNI-ROYAL',
    description: '0805 贴片电阻 5.1kΩ ±1% (USB Type-C CC 下拉)',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C25879: {
    lcscPart: 'C25879',
    name: '0603WAF5101T5E (5.1kΩ 0603 电阻)',
    package: 'R0603',
    manufacturer: 'UNI-ROYAL',
    description: '0603 贴片电阻 5.1kΩ ±1%',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C49678: {
    lcscPart: 'C49678',
    name: 'CL21B104KBCNNNC (100nF 0805 电容)',
    package: 'C0805',
    manufacturer: 'Samsung',
    description: '0805 贴片电容 100nF 50V X7R',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C14663: {
    lcscPart: 'C14663',
    name: 'CC0603KRX7R9BB104 (100nF 0603 电容)',
    package: 'C0603',
    manufacturer: 'YAGEO',
    description: '0603 贴片电容 100nF 50V X7R',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C15849: {
    lcscPart: 'C15849',
    name: 'CL21A106KAYNNNE (10uF 0805 电容)',
    package: 'C0805',
    manufacturer: 'Samsung',
    description: '0805 贴片电容 10uF 25V X5R',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C17526: {
    lcscPart: 'C17526',
    name: 'CL21C270JBANNNC (27pF 0805 谐振电容)',
    package: 'C0805',
    manufacturer: 'Samsung',
    description: '0805 27pF 50V C0G/NP0 (13.56MHz NFC 谐振优选)',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C5221719: {
    lcscPart: 'C5221719',
    name: 'ST25DV04K-IER8S3',
    package: 'TSSOP-8',
    manufacturer: 'STMicroelectronics',
    description: '13.56MHz ISO15693 NFC/RFID Tag IC with Energy Harvesting (V_EH)',
    pins: [
      { number: '1', name: 'V_EH', type: 'POWER_OUT' },
      { number: '2', name: 'AC0', type: 'ANALOG' },
      { number: '3', name: 'AC1', type: 'ANALOG' },
      { number: '4', name: 'VSS', type: 'GND' },
      { number: '5', name: 'SDA', type: 'IO' },
      { number: '6', name: 'SCL', type: 'INPUT' },
      { number: '7', name: 'GPO', type: 'OUTPUT' },
      { number: '8', name: 'VCC', type: 'POWER_IN' },
    ],
  },
  C3304276: {
    lcscPart: 'C3304276',
    name: 'ST25DV04K-IER6S3',
    package: 'SO-8',
    manufacturer: 'STMicroelectronics',
    description: '13.56MHz NFC Tag IC with Energy Harvesting, SO-8 150mil',
    pins: [
      { number: '1', name: 'V_EH', type: 'POWER_OUT' },
      { number: '2', name: 'AC0', type: 'ANALOG' },
      { number: '3', name: 'AC1', type: 'ANALOG' },
      { number: '4', name: 'VSS', type: 'GND' },
      { number: '5', name: 'SDA', type: 'IO' },
      { number: '6', name: 'SCL', type: 'INPUT' },
      { number: '7', name: 'GPO', type: 'OUTPUT' },
      { number: '8', name: 'VCC', type: 'POWER_IN' },
    ],
  },
  C2654859: {
    lcscPart: 'C2654859',
    name: 'NT3H2111W0FHK',
    package: 'SO-8',
    manufacturer: 'NXP',
    description: 'NTAG I2C plus 1K NFC Forum Type 2 Tag + Energy Harvesting VOUT',
    pins: [
      { number: '1', name: 'LA', type: 'ANALOG' },
      { number: '2', name: 'VSS', type: 'GND' },
      { number: '3', name: 'SCL', type: 'INPUT' },
      { number: '4', name: 'FD', type: 'OUTPUT' },
      { number: '5', name: 'SDA', type: 'IO' },
      { number: '6', name: 'VCC', type: 'POWER_IN' },
      { number: '7', name: 'VOUT', type: 'POWER_OUT' },
      { number: '8', name: 'LB', type: 'ANALOG' },
    ],
  },
  C6186: {
    lcscPart: 'C6186',
    name: 'AMS1117-3.3',
    package: 'SOT-223',
    manufacturer: 'Advanced Monolithic Systems',
    description: '1A 3.3V LDO 线性稳压器 (压差 ~1.1V)',
    pins: [
      { number: '1', name: 'GND', type: 'GND' },
      { number: '2', name: 'VOUT', type: 'POWER_OUT' },
      { number: '3', name: 'VIN', type: 'POWER_IN' },
      { number: '4', name: 'TAB', type: 'POWER_OUT' },
    ],
  },
  C1644: {
    lcscPart: 'C1644',
    name: 'CL10C160JB8NNNC (16pF 0603 电容)',
    package: 'C0603',
    manufacturer: 'Samsung',
    description: '0603 贴片电容 16pF 50V C0G/NP0 (晶振负载电容)',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C1653: {
    lcscPart: 'C1653',
    name: 'CL10C220JB8NNNC (22pF 0603 电容)',
    package: 'C0603',
    manufacturer: 'Samsung',
    description: '0603 贴片电容 22pF 50V C0G/NP0 (晶振负载电容)',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C115962: {
    lcscPart: 'C115962',
    name: 'X32258MSB4SI (8MHz 3225 贴片晶振)',
    package: 'CRYSTAL-SMD_3225',
    manufacturer: 'Yangxing Tech',
    description: '8MHz SMD-3225 4P 贴片无源晶振 ±10ppm',
    pins: [
      { number: '1', name: 'X1', type: 'PASSIVE' },
      { number: '2', name: 'GND', type: 'GND' },
      { number: '3', name: 'X2', type: 'PASSIVE' },
      { number: '4', name: 'GND', type: 'GND' },
    ],
  },
  C318884: {
    lcscPart: 'C318884',
    name: 'TS-1187A-B-A-B (贴片轻触开关)',
    package: 'SW-SMD_4P',
    manufacturer: 'XKB',
    description: '5.1x5.1mm 贴片轻触复位按键',
    pins: [
      { number: '1', name: '1', type: 'PASSIVE' },
      { number: '2', name: '2', type: 'PASSIVE' },
    ],
  },
  C8734: {
    lcscPart: 'C8734',
    name: 'STM32F103C8T6',
    package: 'LQFP-48',
    manufacturer: 'STMicroelectronics',
    description: 'ARM Cortex-M3 72MHz 64KB Flash MCU',
  },
  C84681: {
    lcscPart: 'C84681',
    name: 'CH340C',
    package: 'SOP-16',
    manufacturer: 'WCH',
    description: 'USB 转串口芯片 (内置晶振)',
    pins: [
      { number: '1', name: 'GND', type: 'GND' },
      { number: '2', name: 'TXD', type: 'OUTPUT' },
      { number: '3', name: 'RXD', type: 'INPUT' },
      { number: '4', name: 'V3', type: 'POWER_OUT' },
      { number: '5', name: 'UD+', type: 'IO' },
      { number: '6', name: 'UD-', type: 'IO' },
      { number: '13', name: 'DTR#', type: 'OUTPUT' },
      { number: '14', name: 'RTS#', type: 'OUTPUT' },
      { number: '16', name: 'VCC', type: 'POWER_IN' },
    ],
  },
  C14267: {
    lcscPart: 'C14267',
    name: 'CH340C',
    package: 'SOP-16',
    manufacturer: 'WCH',
    description: 'USB 转串口芯片 (内置晶振)',
    pins: [
      { number: '1', name: 'GND', type: 'GND' },
      { number: '2', name: 'TXD', type: 'OUTPUT' },
      { number: '3', name: 'RXD', type: 'INPUT' },
      { number: '4', name: 'V3', type: 'POWER_OUT' },
      { number: '5', name: 'UD+', type: 'IO' },
      { number: '6', name: 'UD-', type: 'IO' },
      { number: '13', name: 'DTR#', type: 'OUTPUT' },
      { number: '14', name: 'RTS#', type: 'OUTPUT' },
      { number: '16', name: 'VCC', type: 'POWER_IN' },
    ],
  },
  C2765186: {
    lcscPart: 'C2765186',
    name: 'TYPE-C-31-M-12 (16P USB-C 母座)',
    package: 'USB-TYPE-C-16P',
    manufacturer: 'Korean Hroparts Elec',
    description: '16Pin Type-C SMD 贴片母座 (支持 CC1/CC2 5.1k 识别)',
  },
  C5156618: {
    lcscPart: 'C5156618',
    name: '2.54-1*20 (1x20P 2.54mm 直插排针)',
    package: 'HDR-TH_20P-P2.54-V-M',
    manufacturer: 'LCSC Verified',
    description: '2.54mm 间距单排 20Pin 垂直直插公排针 (GPIO 引出用)',
  },
  C5360903: {
    lcscPart: 'C5360903',
    name: 'PZ2.54-1*16 (1x16P 2.54mm 直插排针)',
    package: 'HDR-TH_16P-P2.54-V-M',
    manufacturer: 'LCSC Verified',
    description: '2.54mm 间距单排 16Pin 垂直直插公排针 (GPIO 引出用)',
  },
  C5116483: {
    lcscPart: 'C5116483',
    name: '2.54-1*4 (1x4P 2.54mm 直插排针)',
    package: 'HDR-TH_4P-P2.54-V-M-1',
    manufacturer: 'LCSC Verified',
    description: '2.54mm 间距单排 4Pin 垂直直插排针 (SWD 调试/电源接口)',
  },
  C5116482: {
    lcscPart: 'C5116482',
    name: '2.54-1*3 (1x3P 2.54mm 直插排针)',
    package: 'HDR-TH_3P-P2.54-V-M-1',
    manufacturer: 'LCSC Verified',
    description: '2.54mm 间距单排 3Pin 垂直直插排针 (BOOT0 跳线选择)',
  },
  C501205: {
    lcscPart: 'C501205',
    name: 'ESP32-S3-WROOM-1-N8R2',
    package: 'ESP32-S3-WROOM-1',
    manufacturer: 'Espressif',
    description: 'Wi-Fi + BLE 5.0 MCU 模组 (8MB Flash / 2MB PSRAM)',
  },
  C8338: {
    lcscPart: 'C8338',
    name: 'STM32F103C8T6',
    package: 'LQFP-48',
    manufacturer: 'STMicroelectronics',
    description: 'ARM Cortex-M3 72MHz 64KB Flash MCU',
  },
  C2761795: {
    lcscPart: 'C2761795',
    name: 'WS2812B-B/T',
    package: 'LED-SMD-5050',
    manufacturer: 'Worldsemi',
    description: '5050 单线级联智能 RGB LED',
    pins: [
      { number: '1', name: 'VDD', type: 'POWER_IN' },
      { number: '2', name: 'DOUT', type: 'OUTPUT' },
      { number: '3', name: 'VSS', type: 'GND' },
      { number: '4', name: 'DIN', type: 'INPUT' },
    ],
  },
};

export function buildLiveLcscSearchScript(opts: {
  keyword?: string;
  lcscIds?: string[];
  limit?: number;
}): string {
  const payload = JSON.stringify({
    keyword: String(opts.keyword || '').trim(),
    lcscIds: (opts.lcscIds || []).map((id) => String(id).trim().toUpperCase()).filter(Boolean),
    limit: Math.min(20, Math.max(1, Number(opts.limit) || 8)),
  });
  return `return (async () => {
const req = ${payload};
const __safe = async (fn, fb) => { try { return await fn(); } catch { return fb; } };
const libUuid = await __safe(() => eda.lib_LibrariesList.getSystemLibraryUuid(), undefined);
const hits = [];
const seen = new Set();
const normalizeHit = (d, hintCode) => {
  if (!d || typeof d !== 'object') return null;
  const lcscPart = String(d.supplierId || d.lcscId || d.supplierPart || d.partNumber || hintCode || '').trim().toUpperCase();
  const uuid = d.uuid ? String(d.uuid) : undefined;
  const dedupeKey = lcscPart || uuid || String(d.name || '');
  if (!dedupeKey || seen.has(dedupeKey)) return null;
  seen.add(dedupeKey);
  const rawPins = Array.isArray(d.pins) ? d.pins : [];
  const rawFp = d.footprintName || (d.footprint && typeof d.footprint === 'object' ? (d.footprint.name || d.footprint.title || d.footprint.footprintName) : d.footprint) || d.package || '';
  const rawMfg = d.manufacturer && typeof d.manufacturer === 'object' ? (d.manufacturer.name || d.manufacturer.title) : d.manufacturer;
  return {
    lcscPart: lcscPart || 'N/A',
    name: String(d.name || d.title || d.displayName || d.deviceName || 'Unknown'),
    package: String(rawFp || ''),
    manufacturer: rawMfg ? String(rawMfg) : undefined,
    description: d.description ? String(d.description).slice(0, 180) : undefined,
    libraryUuid: d.libraryUuid ? String(d.libraryUuid) : libUuid,
    uuid,
    pins: rawPins.length
      ? rawPins.map((p) => ({
          number: String(p.number || p.pinNumber || ''),
          name: String(p.name || p.pinName || ''),
          type: p.type ? String(p.type) : undefined,
        }))
      : undefined,
  };
};

if (req.lcscIds.length && eda.lib_Device && typeof eda.lib_Device.getByLcscIds === 'function') {
  const res = await __safe(() => eda.lib_Device.getByLcscIds(req.lcscIds, undefined, true), []);
  const arrRes = Array.isArray(res) ? res : [];
  for (let i = 0; i < arrRes.length; i++) {
    const norm = normalizeHit(arrRes[i], req.lcscIds[i]);
    if (norm) hits.push(norm);
  }
}

if (req.keyword && eda.lib_Device && typeof eda.lib_Device.search === 'function') {
  const res = await __safe(() => eda.lib_Device.search(req.keyword, undefined, undefined, undefined, req.limit, 1), []);
  const list = Array.isArray(res) ? res : (res && Array.isArray(res.list) ? res.list : []);
  for (const item of list.slice(0, req.limit)) {
    const norm = normalizeHit(item, '');
    if (norm) hits.push(norm);
  }
}

return { ok: true, count: hits.length, hits: hits.slice(0, req.limit) };
})();`;
}

export async function searchLcscParts(opts: {
  query?: string;
  lcscIds?: string[];
  limit?: number;
  sessionId?: string;
}): Promise<{
  ok: boolean;
  source: 'live_lceda' | 'verified_catalog' | 'hybrid';
  query: string;
  results: LcscDeviceResult[];
  notes: string[];
}> {
  const limit = Math.min(20, Math.max(1, Number(opts.limit) || 8));
  const rawQuery = String(opts.query || '').trim();
  const explicitIds = (opts.lcscIds || []).map((x) => String(x).trim().toUpperCase()).filter(Boolean);
  const inlineCodeMatch = rawQuery.match(/\bC\d{4,10}\b/gi) || [];
  const lcscIds = Array.from(new Set([...explicitIds, ...inlineCodeMatch.map((x) => x.toUpperCase())]));

  const notes: string[] = [];
  const liveResults: LcscDeviceResult[] = [];

  try {
    const sessionId = opts.sessionId || (await discoverSession());
    if (sessionId) {
      const script = buildLiveLcscSearchScript({
        keyword: rawQuery,
        lcscIds,
        limit,
      });
      const out = await invokeScript(script, { sessionId, timeoutMs: 12_000, mutating: false });
      const val = out.value as { hits?: Array<Record<string, unknown>> } | null | undefined;
      const hits = Array.isArray(val?.hits) ? val.hits : [];
      for (const h of hits) {
        const lcscKey = String(h.lcscPart || '').toUpperCase();
        const localMeta = VERIFIED_LCSC_PARTS[lcscKey];
        const rawPins = Array.isArray(h.pins)
          ? (h.pins as Array<{ number?: unknown; name?: unknown; type?: unknown }>).map((p) => ({
              number: String(p.number ?? ''),
              name: String(p.name ?? ''),
              type: p.type ? String(p.type) : undefined,
            }))
          : undefined;
        liveResults.push({
          lcscPart: lcscKey || 'N/A',
          name: String(h.name || localMeta?.name || 'Unknown'),
          package: String(h.package || localMeta?.package || ''),
          manufacturer: h.manufacturer ? String(h.manufacturer) : localMeta?.manufacturer,
          description: h.description ? String(h.description) : localMeta?.description,
          libraryUuid: h.libraryUuid ? String(h.libraryUuid) : undefined,
          uuid: h.uuid ? String(h.uuid) : undefined,
          pins: rawPins && rawPins.length ? rawPins : localMeta?.pins,
          source: 'live_lceda',
          verified: true,
        });
      }
      if (!liveResults.length) {
        notes.push('本地嘉立创 EDA 元件库未返回实时匹配项，已补充已校验常用基础库目录。');
      }
    } else {
      notes.push('当前未检测到运行的嘉立创 EDA Pro 客户端会话，返回本地已校验 LCSC 常用器件库结果。');
    }
  } catch (err) {
    notes.push(`实时搜索异常 (${err instanceof Error ? err.message : String(err)})，已回退到本地已校验器件库。`);
  }

  const catalogMatches: LcscDeviceResult[] = [];
  const seenKeys = new Set(liveResults.map((r) => `${r.lcscPart}:${r.name}`.toUpperCase()));
  const qLower = rawQuery.toLowerCase();

  for (const id of lcscIds) {
    const entry = VERIFIED_LCSC_PARTS[id];
    if (entry) {
      const k = `${entry.lcscPart}:${entry.name}`.toUpperCase();
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        catalogMatches.push({ ...entry, source: 'verified_catalog', verified: true });
      }
    }
  }

  if (qLower) {
    const tokens = qLower.split(/\s+/).filter(Boolean);
    for (const entry of Object.values(VERIFIED_LCSC_PARTS)) {
      const hay = `${entry.lcscPart} ${entry.name} ${entry.package} ${entry.description || ''} ${entry.manufacturer || ''}`.toLowerCase();
      if (tokens.every((tok) => hay.includes(tok))) {
        const k = `${entry.lcscPart}:${entry.name}`.toUpperCase();
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          catalogMatches.push({ ...entry, source: 'verified_catalog', verified: true });
        }
      }
    }
  } else if (!lcscIds.length && !liveResults.length) {
    for (const entry of Object.values(VERIFIED_LCSC_PARTS).slice(0, limit)) {
      catalogMatches.push({ ...entry, source: 'verified_catalog', verified: true });
    }
  }

  const wantsCap = /电容|capacitor|\b(?:pf|nf|uf)\b/i.test(rawQuery);
  const wantsRes = /电阻|resistor|\b(?:\d+(?:\.\d+)?[km]?[ωr]|ohm)\b/i.test(rawQuery);
  const nonPassivePkgRx = /^(?:CONN|HDR|USB|SW-|KEY|LED|LQFP|SOP|TSSOP|QFN|BGA|SOT)/i;
  const filteredLiveResults = liveResults.filter((item) => {
    const pkg = (item.package || '').toUpperCase();
    const nm = `${item.name} ${item.description || ''}`;
    if (wantsCap && (nonPassivePkgRx.test(pkg) || /排针|插座|connector|header|switch|开关/i.test(nm))) {
      return false;
    }
    if (wantsRes && (nonPassivePkgRx.test(pkg) || /排针|插座|connector|header|switch|开关/i.test(nm))) {
      return false;
    }
    return true;
  });

  const combined = (
    (wantsCap || wantsRes) && catalogMatches.length > 0
      ? [...catalogMatches, ...filteredLiveResults]
      : [...filteredLiveResults, ...catalogMatches]
  ).slice(0, limit);
  const source: 'live_lceda' | 'verified_catalog' | 'hybrid' =
    filteredLiveResults.length > 0 && catalogMatches.length > 0
      ? 'hybrid'
      : filteredLiveResults.length > 0
      ? 'live_lceda'
      : 'verified_catalog';

  return {
    ok: true,
    source,
    query: rawQuery || lcscIds.join(','),
    results: combined,
    notes,
  };
}

interface StockMatcherRule {
  test: (text: string, fp: string) => boolean;
  lcscPart: string;
}

const STOCK_MATCHER_RULES: StockMatcherRule[] = [
  { test: (t) => /st25dv04/i.test(t) && /tssop/i.test(t), lcscPart: 'C5221719' },
  { test: (t) => /st25dv04/i.test(t), lcscPart: 'C3304276' },
  { test: (t) => /nt3h2111/i.test(t), lcscPart: 'C2654859' },
  { test: (t) => /ams1117.*3\.?3/i.test(t), lcscPart: 'C6186' },
  { test: (t) => /ch340c/i.test(t), lcscPart: 'C14267' },
  { test: (t) => /esp32-?s3/i.test(t), lcscPart: 'C501205' },
  { test: (t) => /stm32f103c8/i.test(t), lcscPart: 'C8338' },
  { test: (t) => /ws2812b/i.test(t), lcscPart: 'C2761795' },
  { test: (t, fp) => /type-?c|usb-?c/i.test(t) || /type-?c-16/i.test(fp), lcscPart: 'C2765186' },
  { test: (t, fp) => /0603/.test(fp + t) && /(led|发光).*(红|red)|led0603-?rd/i.test(t), lcscPart: 'C2286' },
  { test: (t, fp) => /(led|发光).*(蓝|blue)|led0805-?bl/i.test(t) && !/0603/.test(fp), lcscPart: 'C2297' },
  { test: (t, fp) => /(led|发光).*(绿|green)|led0805-?gr/i.test(t) && !/0603/.test(fp), lcscPart: 'C72043' },
  { test: (t, fp) => /(led|发光)/i.test(t) || /led/i.test(fp), lcscPart: 'C84256' },
  { test: (t, fp) => /0603/.test(fp + t) && /5\.1\s*k|5k1/i.test(t), lcscPart: 'C25879' },
  { test: (t) => /5\.1\s*k|5k1/i.test(t), lcscPart: 'C17713' },
  { test: (t) => /\b220\s*(r|ω|ohm)?\b/i.test(t), lcscPart: 'C17557' },
  { test: (t) => /\b1\s*k\b|\b1000\s*(r|ω|ohm)?\b/i.test(t), lcscPart: 'C17513' },
  { test: (t) => /\b10\s*k\b/i.test(t), lcscPart: 'C17414' },
  { test: (t, fp) => /0603/.test(fp + t) && /100\s*nf|0\.1\s*uf/i.test(t), lcscPart: 'C14663' },
  { test: (t) => /100\s*nf|0\.1\s*uf/i.test(t), lcscPart: 'C49678' },
  { test: (t) => /10\s*uf/i.test(t), lcscPart: 'C15849' },
  { test: (t) => /27\s*pf/i.test(t), lcscPart: 'C17526' },
];

/**
 * Deterministic LCSC part verification & auto-enrichment gate.
 * Verifies supplied LCSC IDs against the verified stock catalog, enriches common
 * passives/ICs when omitted, and flags unverified parts for live library check.
 */
export function verifyAndEnrichDesignParts(components: SchematicComponent[]): {
  components: SchematicComponent[];
  report: PartVerificationItem[];
} {
  const report: PartVerificationItem[] = [];
  const nextComponents = components.map((c) => {
    const rawCode = String(c.lcscPart || '').trim().toUpperCase();
    if (rawCode && VERIFIED_LCSC_PARTS[rawCode]) {
      const stock = VERIFIED_LCSC_PARTS[rawCode];
      const genericFp = !c.footprint || /^(UNKNOWN|SMD|CUSTOM)$/i.test(c.footprint.trim());
      report.push({
        designator: c.designator,
        requestedPart: rawCode,
        verifiedLcscPart: rawCode,
        status: 'verified',
      });
      return {
        ...c,
        lcscPart: rawCode,
        footprint: genericFp ? stock.package : c.footprint,
      };
    }
    if (!rawCode) {
      const hay = `${c.designator} ${c.name} ${c.value}`;
      const fp = String(c.footprint || '');
      const hitRule = STOCK_MATCHER_RULES.find((r) => r.test(hay, fp));
      if (hitRule) {
        const stock = VERIFIED_LCSC_PARTS[hitRule.lcscPart];
        const genericFp = !c.footprint || /^(UNKNOWN|SMD|CUSTOM)$/i.test(c.footprint.trim());
        report.push({
          designator: c.designator,
          verifiedLcscPart: stock.lcscPart,
          status: 'enriched',
          note: `已自动补全立创基础库编号 ${stock.lcscPart} (${stock.package})`,
        });
        return {
          ...c,
          lcscPart: stock.lcscPart,
          footprint: genericFp ? stock.package : c.footprint,
        };
      }
    }
    report.push({
      designator: c.designator,
      requestedPart: rawCode || undefined,
      status: 'unverified',
      note: rawCode
        ? `编号 ${rawCode} 不在本地已验证基础库目录，建议调用 search_lcsc_device 实时核验`
        : `未指定 LCSC 编号，建议调用 search_lcsc_device 确认料号与引脚`,
    });
    return c;
  });

  return { components: nextComponents, report };
}
