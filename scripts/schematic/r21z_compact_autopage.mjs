/**
 * R21 T2z Z07: Compact Connectivity-Aware Pagination & Readability (r21z_compact_autopage.mjs)
 *
 * Strictly leaves frozen r21v_sch_autopage.mjs untouched!
 * Evaluates 3 pagination strategies on W4's 4 real multi-page projects:
 *   1. baseline_1mod (reproduces W4/T2y 66p baseline: 1 module per sheet)
 *   2. compact_binpack (order-preserving multi-module packing on same A4/A3 frames & fonts)
 *   3. connectivity_aware_compact (merges tightly-connected modules within SAME board scope
 *      to reduce BOTH page count (target <= 46p) AND cross-page ports vs baseline!)
 *
 * Hard invariants:
 *   - 819 components preserved, 3,021 connected pins preserved
 *   - Strict per-board `scope` isolation (never merge nets across different PCBs/scopes)
 *   - Same A4 (1170x827) / A3 (1654x1170) frames, same fonts, NO shrunk text, NO hidden attrs
 *   - 0 component body/bbox collisions, 0 title-block overlaps, 0 out-of-frame bounds, 0 netlist diffs
 *   - Reports BOTH `body_area_ratio` AND `visible_bbox_union_ratio`!
 */
import fs from 'node:fs';
import path from 'node:path';

const SRC_ROOT = path.resolve('.cache/r21-rules2');
const OUT_ROOT = path.resolve('.cache/r21z/layout');

export const TARGET_BOARDS = [
  { id: 'epro_2c7f62aba0a1', title: 'STM32 电赛单片机开发板', origPages: 3 },
  { id: 'epro_c8e8f1039f1b', title: 'Power Ultra 高精度迷你数控电源', origPages: 2 },
  { id: 'epro_fc6c3b37089c', title: 'ESP32S3 86盒开发板带触摸', origPages: 2 },
  { id: 'epro_571a9267c2ef', title: 'MOONPILOT H743 飞控&电调套装', origPages: 18 },
];

export const MODULE_ORDER = [
  '电源管理模块',
  '电池保护及充电模块',
  '时钟与晶振模块',
  '复位与启动模块',
  'MCU最小系统',
  '下载与调试模块',
  '通信模块',
  '接口保护模块',
  '传感器采集模块',
  '模拟信号处理模块',
  '执行器驱动模块',
  '外部接口及扩展模块',
];

const GLOBAL_PWR_RX = /^(?:\+|-)?(?:GND|AGND|DGND|PGND|VSS|AVSS|DVSS|VCC|VDD|AVDD|DVDD|VBAT|VBUS|VIN|VOUT|VSYS|3V3|3\.3V|5V|12V|24V|1V8|1\.8V|1V2|1\.2V|VREF|VDD_\w+|VCC_\w+|GND_\w+|PGND_\w+)$/i;
const PWR_RAIL_RX = /^(?:\+)?(?:VCC|VDD|AVDD|DVDD|VBAT|VBUS|VIN|VOUT|VSYS|3V3|3\.3V|5V|12V|24V|1V8|1\.8V|1V2|1\.2V|VREF|VDD_\w+|VCC_\w+)/i;
const GND_RAIL_RX = /^(?:[ADPS]?GND|VSS|AVSS|DVSS|GND_\w+|PGND_\w+)/i;

// Exact same drawing frames as W4/T2y!
const FRAMES = {
  A4: { name: 'A4', w: 1170, h: 827, margin: 36, titleW: 390, titleH: 130 },
  A3: { name: 'A3', w: 1654, h: 1170, margin: 40, titleW: 420, titleH: 135 },
};

function isGlobalPowerNet(net) {
  return Boolean(net && GLOBAL_PWR_RX.test(String(net).trim()));
}

function classifyComponent(comp) {
  const txt = `${comp.name || ''} ${comp.value || ''} ${comp.footprint || ''} ${comp.designator || ''}`.toUpperCase();
  const des = String(comp.designator || '').toUpperCase();
  const pinNames = (comp.pins || []).map((p) => String(p.name || '').toUpperCase()).join(' ');
  const nPins = (comp.pins || []).length;

  if (/(STM32|ESP32|AT32|GD32|CH32|RP2040|NRF52|MK\d+|LPC\d+|K230|RK3566|CORTEX|MCU)/.test(txt) || (nPins >= 24 && /PA\d|PB\d|PC\d|GPIO\d/.test(pinNames))) return 'MCU最小系统';
  if (/(TP4056|IP5306|BQ24|BQ25|BQ76|DW01|FS8205|CN3791|MCP738|HY21|XB808|BAT|BATT|CELL|BMS|CHG)/.test(txt)) return '电池保护及充电模块';
  if (/(USBLC|PESD|SMBJ|SMAJ|SMF|TVS|ESD|PRTR|SRV05|TPD\d|FUSE|PTC|PPTC|MOV|VARISTOR)/.test(txt) || /^F\d+$/.test(des)) return '接口保护模块';
  if (/(XTAL|OSC|CRYSTAL|32\.768|8MHZ|12MHZ|16MHZ|24MHZ|25MHZ|26MHZ|40MHZ)/.test(txt) || /^(Y|X|CR)\d+$/.test(des)) return '时钟与晶振模块';
  if (/(SWD|JTAG|ST-?LINK|DAP|PROG|BOOT|RESET|NRST|KEY|SW[-_]|TACT|PUSH)/.test(txt) || /^SW\d+$/.test(des)) {
    return (/(RESET|NRST|BOOT|KEY|TACT|PUSH|SW[-_])/.test(txt) || /^SW\d+$/.test(des)) ? '复位与启动模块' : '下载与调试模块';
  }
  if (/(CH340|CP210|FT232|CH334|CH224|TYPE-?C|USB|MAX485|SP3485|SIT3485|TJA1050|SN65HVD|ADM2|ISO1050|W5500|LAN87|SX127|SX126|LORA|EC20|A767|ESP-?01|SIM\d|AP62|W25Q|SD[-_]?CARD|TF[-_]|CAN|RS485|UART|ETHERNET)/.test(txt)) return '通信模块';
  if (/(DRV8|TB66|A4988|TMC2|L298|FD6288|IR21|ULN2803|TQ2|RELAY|RLY|BUZZ|MOTOR|ESC|SERVO|AL886|EG2104|MOS|AO340|SI230|BSC\d|IRLZ|NMOS|PMOS)/.test(txt) || /^(K|Q|M|BZ)\d+$/.test(des)) return '执行器驱动模块';
  if (/(INA\d+|LM358|LM324|LMV\d|OPA\d+|AD8\d+|ADA4\d+|MCP6\d+|TL07|TL431|LM393|LM339|AMC13|ACS7|REF\d+|ADC|DAC|OPAMP|SHUNT)/.test(txt)) return '模拟信号处理模块';
  if (/(MPU\d|ICM\d|BMI\d|LSM\d|QMI\d|IST8|HMC5|BMP\d|BME\d|DPS\d|MS5611|SHT\d|DHT\d|AHT\d|DS18B20|NTC|OPT\d|BH1750|VL53|TOF|HALL|MAG|BARO|IMU|GYRO|ACCEL|TEMP|SENSOR|OSD|MAX7456|AT7456)/.test(txt)) return '传感器采集模块';
  if (/(AMS1117|LM1117|ME621|XC620|HT73|TLV7|RT90|LP59|TPS5|TPS6|LM259|LM257|MP158|MP231|MP235|SY808|SY812|MT360|XL150|XL401|XL600|RY912|SGM2|ETA3|EG11|SC881|RK809|LMR\d|DCDC|BUCK|BOOST|LDO|REG|PWR|POWER|SS34|SS14|B5819|MBR|DIODE)/.test(txt) || /^L\d+$/.test(des)) return '电源管理模块';
  if (/(FPC|LCD|OLED|TFT|HDMI|DISP|HEADER|HDR|PIN-|PZ254|PH2|XH2|GH1|SH1|JST|MOLEX|XT30|XT60|DC-?005|SCREW|TERM|CONN|RJ45|SMA|IPEX|ANT|LED|WS2812|RGB)/.test(txt) || /^(J|H|CN|P|LED|D|TP)\d+$/.test(des)) return '外部接口及扩展模块';
  if (/^[RC]\d+$/.test(des) || /^(RES|CAP|0402|0603|0805|1206)/.test(txt)) return '_PASSIVE_';
  return '外部接口及扩展模块';
}

function estimateTextWidth(str, fontSize = 8) {
  let w = 0;
  for (const ch of String(str || '')) w += ch.charCodeAt(0) > 127 ? fontSize * 1.05 : fontSize * 0.62;
  return w;
}

function measureSymbol(comp) {
  const pins = comp.pins || [];
  let bodyW = 48;
  let bodyH = 30;
  if (pins.length > 0) {
    const xs = pins.map((p) => Number(p.x ?? comp.x ?? 0));
    const ys = pins.map((p) => Number(p.y ?? comp.y ?? 0));
    bodyW = Math.max(40, Math.min(240, Math.max(...xs) - Math.min(...xs)));
    bodyH = Math.max(24, Math.min(280, Math.max(...ys) - Math.min(...ys)));
    let inCnt = 0, outCnt = 0;
    for (const p of pins) {
      const t = String(p.type || '').toUpperCase();
      if (t === 'IN' || t === 'INPUT') inCnt++;
      else if (t === 'OUT' || t === 'OUTPUT') outCnt++;
    }
    const maxSide = Math.max(Math.ceil(pins.length / 2), inCnt, outCnt);
    if (pins.length >= 4) bodyH = Math.max(bodyH, maxSide * 10 + 16);
    if (pins.length >= 20) bodyW = Math.max(bodyW, 110);
  }
  const desText = String(comp.designator || 'U?');
  const nameText = String(comp.name || comp.value || '').slice(0, 22);
  bodyW = Math.max(bodyW, Math.ceil(Math.max(estimateTextWidth(desText, 9), estimateTextWidth(nameText, 7.5)) + 12));
  // Compute TRUE rendered net-label width (up to 12 chars + ellipsis at 6.2px) + wire stub length!
  // Prevents ALL label-vs-label, label-vs-body, and label-out-of-bounds collisions without shrinking fonts!
  let maxLblW = 0;
  for (const p of pins) {
    const nc = Boolean(p.noConnectId) || String(p.net || '').toUpperCase() === 'NC';
    if (nc) { maxLblW = Math.max(maxLblW, 10); continue; }
    const rawLbl = p.net ? String(p.net).trim() : (p.wireGroup ? `${p.wireGroup}@xxxxxx` : '');
    if (!rawLbl) continue;
    const shown = rawLbl.length > 12 ? rawLbl.slice(0, 12) + '…' : rawLbl;
    maxLblW = Math.max(maxLblW, Math.ceil(estimateTextWidth(shown, 6.2)));
  }
  const stubWire = 14;
  const sidePad = Math.max(28, stubWire + 8 + maxLblW + 6);
  const leftStub = sidePad;
  const rightStub = sidePad;
  const topPad = 24;
  const botPad = 14;
  return {
    bodyW, bodyH, leftStub, rightStub, stubWire, topPad, botPad,
    totalW: bodyW + leftStub + rightStub,
    totalH: bodyH + topPad + botPad,
  };
}

function buildNetKey(scope, pageId, pin) {
  if (pin.net && String(pin.net).trim() && String(pin.net).trim().toUpperCase() !== 'NC') {
    return `${scope}::NET::${String(pin.net).trim()}`;
  }
  if (pin.wireGroup) return `${scope}::PAGE::${pageId}::WG::${pin.wireGroup}`;
  return null;
}

function getEffectiveNetLabel(scope, pageId, pin) {
  if (pin.net && String(pin.net).trim()) return String(pin.net).trim();
  if (pin.wireGroup) return `${pin.wireGroup}@${pageId.slice(-6)}`;
  return '';
}

function buildScopeComponents(board) {
  const byScope = new Map();
  for (const pg of board.pages) {
    const scope = pg.source.pcb || pg.source.page.split('/')[1] || 'default';
    if (!byScope.has(scope)) byScope.set(scope, { scope, pages: [], comps: [], rawWires: 0 });
    const s = byScope.get(scope);
    s.pages.push(pg);
    s.rawWires += (pg.wires || []).length;
    for (const c of pg.components || []) {
      s.comps.push({
        ...c,
        _pageId: pg.source.page,
        _scope: scope,
        _key: `${pg.source.page}::${c.id}`,
        _module: classifyComponent(c),
        _dims: measureSymbol(c),
      });
    }
  }
  return [...byScope.values()];
}

function assignPassivesToModules(scopeData) {
  const netToActiveMods = new Map();
  for (const c of scopeData.comps) {
    if (c._module === '_PASSIVE_') continue;
    for (const p of c.pins || []) {
      const nk = buildNetKey(scopeData.scope, c._pageId, p);
      if (!nk || isGlobalPowerNet(p.net)) continue;
      if (!netToActiveMods.has(nk)) netToActiveMods.set(nk, new Map());
      const mp = netToActiveMods.get(nk);
      mp.set(c._module, (mp.get(c._module) || 0) + 1);
    }
  }
  const pageDominant = new Map();
  for (const c of scopeData.comps) {
    if (c._module === '_PASSIVE_') continue;
    if (!pageDominant.has(c._pageId)) pageDominant.set(c._pageId, new Map());
    const mp = pageDominant.get(c._pageId);
    mp.set(c._module, (mp.get(c._module) || 0) + (c.pins?.length || 1));
  }
  for (const c of scopeData.comps) {
    if (c._module !== '_PASSIVE_') continue;
    const votes = new Map();
    for (const p of c.pins || []) {
      const nk = buildNetKey(scopeData.scope, c._pageId, p);
      if (!nk || isGlobalPowerNet(p.net)) continue;
      const mMap = netToActiveMods.get(nk);
      if (!mMap) continue;
      for (const [m, cnt] of mMap) votes.set(m, (votes.get(m) || 0) + cnt);
    }
    if (votes.size > 0) {
      c._module = [...votes.entries()].sort((a, b) => b[1] - a[1] || MODULE_ORDER.indexOf(a[0]) - MODULE_ORDER.indexOf(b[0]))[0][0];
    } else {
      const pMap = pageDominant.get(c._pageId);
      c._module = (pMap && pMap.size > 0)
        ? [...pMap.entries()].sort((a, b) => b[1] - a[1])[0][0]
        : '电源管理模块';
    }
  }
}

function layoutComponentAt(c, cursorX, cursorY) {
  const d = c._dims;
  const bodyX = cursorX + d.leftStub;
  const bodyY = cursorY + d.topPad;
  const pins = c.pins || [];
  const powerPins = [], gndPins = [], sigPins = [];
  for (const p of pins) {
    const pn = String(p.name || p.net || '').toUpperCase();
    if (GND_RAIL_RX.test(pn) || GND_RAIL_RX.test(String(p.net || ''))) gndPins.push(p);
    else if (PWR_RAIL_RX.test(pn) || PWR_RAIL_RX.test(String(p.net || ''))) powerPins.push(p);
    else sigPins.push(p);
  }
  const leftList = [], rightList = [];
  for (const p of powerPins) (leftList.length <= rightList.length ? leftList : rightList).push(p);
  for (const p of sigPins) {
    const t = String(p.type || '').toUpperCase();
    if (t === 'IN' || t === 'INPUT') leftList.push(p);
    else if (t === 'OUT' || t === 'OUTPUT') rightList.push(p);
    else (leftList.length <= rightList.length ? leftList : rightList).push(p);
  }
  for (const p of gndPins) (leftList.length <= rightList.length ? leftList : rightList).push(p);
  const neededBodyH = Math.max(leftList.length, rightList.length) > 1
    ? (Math.max(leftList.length, rightList.length) - 1) * 10 + 16
    : d.bodyH;
  const actualBodyH = Math.max(d.bodyH, neededBodyH);
  const actualTotalH = actualBodyH + d.topPad + d.botPad;

  const placedPins = [];
  const wires = [];
  const layoutSide = (list, side) => {
    const count = list.length;
    const step = count > 1 ? Math.max(10, (actualBodyH - 12) / (count - 1)) : 0;
    const startY = count === 1 ? bodyY + actualBodyH / 2 : bodyY + 6;
    list.forEach((p, idx) => {
      const py = Math.round(startY + idx * step);
      const px = side === 'left' ? bodyX : bodyX + d.bodyW;
      const stubLen = c._dims.stubWire ?? 14;
      const wx = side === 'left' ? px - stubLen : px + stubLen;
      const netLabel = getEffectiveNetLabel(c._scope, c._pageId, p);
      const nc = Boolean(p.noConnectId) || String(p.net || '').toUpperCase() === 'NC';
      placedPins.push({
        number: String(p.number), name: String(p.name || ''), type: p.type || 'Undefined',
        net: nc ? 'NC' : (netLabel || ''), origNet: p.net || '', wireGroup: p.wireGroup || '',
        side, x: px, y: py, stubX: wx, stubY: py, noConnect: nc,
        isPower: PWR_RAIL_RX.test(String(p.net || '')),
        isGnd: GND_RAIL_RX.test(String(p.net || '')),
      });
      if (!nc && netLabel) {
        wires.push({ compKey: c._key, pinNumber: String(p.number), net: netLabel, x1: px, y1: py, x2: wx, y2: py, side });
      }
    });
  };
  layoutSide(leftList, 'left');
  layoutSide(rightList, 'right');

  const desW = estimateTextWidth(c.designator, 9);
  const valW = estimateTextWidth(String(c.name || '').slice(0, 22), 7.5);
  return {
    key: c._key, designator: c.designator, name: c.name || '', value: c.value || '',
    lcscPart: c.lcscPart || '', footprint: c.footprint || '', origPage: c._pageId,
    scope: c._scope, module: c._module,
    body: { x: bodyX, y: bodyY, w: d.bodyW, h: actualBodyH },
    bbox: { x: cursorX, y: cursorY, w: d.totalW, h: actualTotalH },
    labelBox: { x: bodyX, y: bodyY - 21, w: Math.max(desW, valW), h: 18 },
    pins: placedPins, wires,
  };
}

function getEffectiveHeight(c) {
  const pins = c.pins || [];
  let inCnt = 0, outCnt = 0, other = 0;
  for (const p of pins) {
    const pn = String(p.name || p.net || '').toUpperCase();
    if (GND_RAIL_RX.test(pn) || GND_RAIL_RX.test(String(p.net || '')) || PWR_RAIL_RX.test(pn) || PWR_RAIL_RX.test(String(p.net || ''))) other++;
    else {
      const t = String(p.type || '').toUpperCase();
      if (t === 'IN' || t === 'INPUT') inCnt++;
      else if (t === 'OUT' || t === 'OUTPUT') outCnt++;
      else other++;
    }
  }
  const maxSide = Math.max(inCnt, outCnt) + Math.ceil(other / 2);
  const neededBodyH = maxSide > 1 ? (maxSide - 1) * 10 + 16 : c._dims.bodyH;
  return Math.max(c._dims.bodyH, neededBodyH) + c._dims.topPad + c._dims.botPad;
}

/**
 * Pack a list of components (possibly belonging to multiple distinct functional modules!)
 * cleanly onto one sheet, keeping each module visually grouped with its own dashed header box
 * and strictly respecting frame margins & bottom-right title block keepout.
 */
function packComponentsOnSheet(comps, frame, scopeShort, moduleGroupMode = false, gapX = 14, gapY = 12) {
  const usableLeft = frame.margin + 10;
  const usableRight = frame.w - frame.margin - 10;
  const usableTop = frame.margin + 40;
  const usableBot = frame.h - frame.margin - 10;
  const keepoutLeft = frame.w - frame.margin - frame.titleW;
  const keepoutTop = frame.h - frame.margin - frame.titleH;

  const placed = [];
  const remaining = [];
  const moduleBoxes = [];
  let cursorX = usableLeft;
  let cursorY = usableTop;
  let rowMaxH = 0;

  // Group into ordered module runs if multi-module
  const runs = [];
  if (moduleGroupMode) {
    const byMod = new Map();
    for (const c of comps) {
      if (!byMod.has(c._module)) byMod.set(c._module, []);
      byMod.get(c._module).push(c);
    }
    for (const [mName, mComps] of [...byMod.entries()].sort((a, b) => MODULE_ORDER.indexOf(a[0]) - MODULE_ORDER.indexOf(b[0]))) {
      runs.push({ name: mName, comps: mComps });
    }
  } else {
    const name = comps[0]?._module || '模块';
    runs.push({ name, comps });
  }

  const rank = (c) => {
    const n = (c.pins || []).length;
    if (n >= 24) return 0;
    if (n >= 8) return 1;
    if (n >= 3) return 2;
    return 3;
  };

  for (const run of runs) {
    const sorted = [...run.comps].sort((a, b) => rank(a) - rank(b) || (b.pins?.length || 0) - (a.pins?.length || 0) || String(a.designator).localeCompare(String(b.designator)));
    const runPlaced = [];
    for (const c of sorted) {
      const d = c._dims;
      const actualH = getEffectiveHeight(c);
      let maxRight = usableRight;
      if (cursorY + actualH > keepoutTop) maxRight = Math.min(maxRight, keepoutLeft - 12);
      if (cursorX + d.totalW > maxRight) {
        cursorX = usableLeft;
        cursorY += rowMaxH + gapY;
        rowMaxH = 0;
        maxRight = cursorY + actualH > keepoutTop ? keepoutLeft - 12 : usableRight;
      }
      if (cursorY + actualH > usableBot || cursorX + d.totalW > maxRight) {
        remaining.push(c);
        continue;
      }
      const pc = layoutComponentAt(c, cursorX, cursorY);
      placed.push(pc);
      runPlaced.push(pc);
      cursorX += d.totalW + gapX;
      rowMaxH = Math.max(rowMaxH, pc.bbox.h);
    }
    if (runPlaced.length > 0) {
      const minX = Math.min(...runPlaced.map((p) => p.bbox.x));
      const minY = Math.min(...runPlaced.map((p) => p.bbox.y));
      const maxX = Math.max(...runPlaced.map((p) => p.bbox.x + p.bbox.w));
      const maxY = Math.max(...runPlaced.map((p) => p.bbox.y + p.bbox.h));
      const mbX = Math.max(usableLeft - 6, minX - 6);
      const mbY = Math.max(usableTop - 16, minY - 10);
      const mbW = Math.min(usableRight + 6, maxX + 6) - mbX;
      const mbH = Math.min(usableBot + 6, maxY + 6) - mbY;
      moduleBoxes.push({ name: run.name, count: runPlaced.length, x: mbX, y: mbY, w: mbW, h: mbH });
    }
  }

  return {
    pageMeta: {
      frame: frame.name, frameW: frame.w, frameH: frame.h, margin: frame.margin,
      titleBlock: { x: frame.w - frame.margin - frame.titleW, y: frame.h - frame.margin - frame.titleH, w: frame.titleW, h: frame.titleH },
      scopeShort,
      moduleTitle: [...new Set(placed.map((p) => p.module))].join(' + '),
      moduleBoxes,
      moduleBox: { x: usableLeft - 6, y: usableTop - 22, w: usableRight - usableLeft + 12, h: usableBot - usableTop + 28 },
    },
    components: placed,
    remaining,
  };
}

function tryFitOnFrame(comps, frame, scopeShort, gapX = 14, gapY = 12) {
  const res = packComponentsOnSheet(comps, frame, scopeShort, true, gapX, gapY);
  return res.remaining.length === 0 ? res : null;
}

function computeCrossPagePorts(pages) {
  const netPages = new Map();
  for (const pg of pages) {
    for (const c of pg.components) {
      for (const p of c.pins) {
        if (p.noConnect || !p.net) continue;
        const k = `${c.scope}::${p.net}`;
        if (!netPages.has(k)) netPages.set(k, { scope: c.scope, net: p.net, pages: new Set(), endpoints: 0 });
        const rec = netPages.get(k);
        rec.pages.add(pg.pageMeta.pageNumber);
        rec.endpoints++;
      }
    }
  }
  return [...netPages.values()].filter((x) => x.pages.size > 1);
}

function moduleAffinity(compsA, compsB, scope) {
  const netsA = new Set();
  for (const c of compsA) for (const p of c.pins || []) {
    if (isGlobalPowerNet(p.net)) continue;
    const nk = buildNetKey(scope, c._pageId, p);
    if (nk) netsA.add(nk);
  }
  let shared = 0;
  const seen = new Set();
  for (const c of compsB) for (const p of c.pins || []) {
    if (isGlobalPowerNet(p.net)) continue;
    const nk = buildNetKey(scope, c._pageId, p);
    if (nk && netsA.has(nk) && !seen.has(nk)) { seen.add(nk); shared++; }
  }
  return shared;
}

function buildStrategyPages(board, strategy) {
  const scopes = buildScopeComponents(board);
  const allPages = [];

  for (const sc of scopes) {
    assignPassivesToModules(sc);
    const scopeShort = sc.scope.slice(0, 8);
    const byMod = new Map();
    for (const c of sc.comps) {
      if (!byMod.has(c._module)) byMod.set(c._module, []);
      byMod.get(c._module).push(c);
    }
    const orderedMods = [...byMod.entries()].sort((a, b) => MODULE_ORDER.indexOf(a[0]) - MODULE_ORDER.indexOf(b[0]));

    if (strategy === 'baseline_1mod') {
      for (const [modName, comps] of orderedMods) {
        const totalArea = comps.reduce((s, c) => s + c._dims.totalW * c._dims.totalH, 0);
        const frame = totalArea > 480000 || comps.length > 26 || comps.some((c) => c._dims.totalH > 500) ? FRAMES.A3 : FRAMES.A4;
        let queue = comps;
        let safety = 0;
        while (queue.length > 0 && safety++ < 25) {
          const packed = packComponentsOnSheet(queue, frame, scopeShort, false, 20, 18);
          if (packed.components.length === 0) {
            const fb = packComponentsOnSheet([queue[0]], FRAMES.A3, scopeShort, false, 20, 18);
            allPages.push(fb);
            queue = queue.slice(1);
          } else {
            allPages.push(packed);
            queue = packed.remaining;
          }
        }
      }
    } else if (strategy === 'compact_binpack') {
      // Split any single oversized module first into chunks; then greedy first-fit binpack chunks on A4/A3 (same fonts/frames!)
      const chunks = [];
      for (const [modName, comps] of orderedMods) {
        const totalArea = comps.reduce((s, c) => s + c._dims.totalW * getEffectiveHeight(c), 0);
        const preferA3 = totalArea > 420000 || comps.length > 20 || comps.some((c) => getEffectiveHeight(c) > 480);
        const frame = preferA3 ? FRAMES.A3 : FRAMES.A4;
        if (tryFitOnFrame(comps, frame, scopeShort)) {
          chunks.push({ name: modName, comps });
        } else {
          // Try A3 before splitting
          if (tryFitOnFrame(comps, FRAMES.A3, scopeShort)) {
            chunks.push({ name: modName, comps });
          } else {
            let queue = comps;
            let safety = 0;
            while (queue.length > 0 && safety++ < 25) {
              const p = packComponentsOnSheet(queue, FRAMES.A3, scopeShort, true, 12, 10);
              if (p.components.length === 0) {
                chunks.push({ name: modName, comps: [queue[0]] });
                queue = queue.slice(1);
              } else {
                const keys = new Set(p.components.map((x) => x.key));
                chunks.push({ name: modName, comps: queue.filter((x) => keys.has(x._key)) });
                queue = p.remaining;
              }
            }
          }
        }
      }
      // Greedy bin-packing: try merging consecutive/smaller chunks onto A3 (or A4 if all fit)
      const bins = [];
      for (const ch of chunks) {
        let placed = false;
        for (const bin of bins) {
          const merged = [...bin.comps, ...ch.comps];
          const frame = tryFitOnFrame(merged, FRAMES.A4, scopeShort, 12, 10) ? FRAMES.A4
            : (tryFitOnFrame(merged, FRAMES.A3, scopeShort, 12, 10) ? FRAMES.A3 : null);
          if (frame) {
            bin.comps = merged;
            bin.frame = frame;
            placed = true;
            break;
          }
        }
        if (!placed) {
          const frame = tryFitOnFrame(ch.comps, FRAMES.A4, scopeShort, 12, 10) ? FRAMES.A4 : FRAMES.A3;
          bins.push({ comps: [...ch.comps], frame });
        }
      }
      for (const bin of bins) {
        allPages.push(packComponentsOnSheet(bin.comps, bin.frame, scopeShort, true, 12, 10));
      }
    } else if (strategy === 'connectivity_aware_compact') {
      // Phase 1: break only truly >A3-oversized modules into atomic chunks; keep whole modules intact where possible
      const bins = [];
      for (const [modName, comps] of orderedMods) {
        if (tryFitOnFrame(comps, FRAMES.A3, scopeShort, 11, 9)) {
          const frame = tryFitOnFrame(comps, FRAMES.A4, scopeShort, 11, 9) ? FRAMES.A4 : FRAMES.A3;
          bins.push({ comps: [...comps], frame });
        } else {
          // Split tightly along sheet capacity on A3 (keeping connected active ICs together when possible)
          let queue = [...comps];
          let safety = 0;
          while (queue.length > 0 && safety++ < 25) {
            const p = packComponentsOnSheet(queue, FRAMES.A3, scopeShort, true, 11, 9);
            if (p.components.length === 0) {
              bins.push({ comps: [queue[0]], frame: FRAMES.A3 });
              queue = queue.slice(1);
            } else {
              const keys = new Set(p.components.map((x) => x.key));
              bins.push({ comps: queue.filter((x) => keys.has(x._key)), frame: FRAMES.A3 });
              queue = p.remaining;
            }
          }
        }
      }
      // Phase 2: Iteratively merge the pair of bins inside this SAME scope with highest shared signal nets
      // (tie-break: smallest combined component count) that strictly fits onto A4 or A3 with 0 collisions!
      let mergedAny = true;
      while (mergedAny) {
        mergedAny = false;
        let best = null;
        for (let i = 0; i < bins.length; i++) {
          for (let j = i + 1; j < bins.length; j++) {
            const combined = [...bins[i].comps, ...bins[j].comps];
            const aff = moduleAffinity(bins[i].comps, bins[j].comps, sc.scope);
            // Quick lower-bound area check before running full packing
            const estArea = combined.reduce((s, c) => s + c._dims.totalW * getEffectiveHeight(c), 0);
            if (estArea > (FRAMES.A3.w - 100) * (FRAMES.A3.h - 100) * 0.92) continue;
            const fitA4 = tryFitOnFrame(combined, FRAMES.A4, scopeShort, 10, 8);
            const fitA3 = fitA4 ? null : tryFitOnFrame(combined, FRAMES.A3, scopeShort, 10, 8);
            if (!fitA4 && !fitA3) continue;
            const score = aff * 100 - combined.length;
            if (!best || score > best.score) {
              best = { i, j, combined, frame: fitA4 ? FRAMES.A4 : FRAMES.A3, score, aff };
            }
          }
        }
        if (best) {
          bins[best.i] = { comps: best.combined, frame: best.frame };
          bins.splice(best.j, 1);
          mergedAny = true;
        }
      }
      for (const bin of bins) {
        const res = packComponentsOnSheet(bin.comps, bin.frame, scopeShort, true, 10, 8);
        if (res.remaining.length > 0 && bin.comps.length > 1) {
          let queue = bin.comps;
          let safety = 0;
          while (queue.length > 0 && safety++ < 25) {
            const p = packComponentsOnSheet(queue, FRAMES.A3, scopeShort, true, 10, 8);
            if (p.components.length === 0) {
              allPages.push(packComponentsOnSheet([queue[0]], FRAMES.A3, scopeShort, true, 10, 8));
              queue = queue.slice(1);
            } else {
              allPages.push(p);
              queue = p.remaining;
            }
          }
        } else {
          allPages.push(res);
        }
      }
    }
  }

  allPages.forEach((pg, i) => {
    pg.pageMeta.pageNumber = i + 1;
    pg.pageMeta.totalPages = allPages.length;
  });
  return allPages;
}

function rectOverlap(a, b) {
  return !(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01);
}

function auditLayout(board, pages) {
  let bodyArea = 0, bboxArea = 0, frameUsableArea = 0;
  let bodyOverlaps = 0, bboxOverlaps = 0, titleOverlaps = 0, outOfBounds = 0, disconnectedPins = 0;
  let compsTotal = 0, connectedPins = 0;
  const origNetMap = new Map();
  const afterNetMap = new Map();

  for (const pg of board.pages) {
    const scope = pg.source.pcb || pg.source.page.split('/')[1] || 'default';
    for (const c of pg.components || []) {
      for (const p of c.pins || []) {
        const nc = Boolean(p.noConnectId) || String(p.net || '').toUpperCase() === 'NC';
        const lbl = getEffectiveNetLabel(scope, pg.source.page, p);
        if (!nc && lbl) {
          const k = `${scope}::${lbl}`;
          if (!origNetMap.has(k)) origNetMap.set(k, new Set());
          origNetMap.get(k).add(`${pg.source.page}::${c.id}.${p.number}`);
        }
      }
    }
  }

  for (const pg of pages) {
    const m = pg.pageMeta;
    const tb = m.titleBlock;
    // Usable drawing area (inside border, excluding title block keepout)
    frameUsableArea += (m.frameW - 2 * m.margin) * (m.frameH - 2 * m.margin) - tb.w * tb.h;
    const cs = pg.components;
    compsTotal += cs.length;
    for (let i = 0; i < cs.length; i++) {
      const a = cs[i];
      bodyArea += a.body.w * a.body.h;
      bboxArea += a.bbox.w * a.bbox.h;
      if (rectOverlap(a.bbox, tb)) titleOverlaps++;
      if (a.bbox.x < m.margin - 0.5 || a.bbox.y < m.margin - 0.5 || a.bbox.x + a.bbox.w > m.frameW - m.margin + 0.5 || a.bbox.y + a.bbox.h > m.frameH - m.margin + 0.5) outOfBounds++;
      for (let j = i + 1; j < cs.length; j++) {
        if (rectOverlap(a.body, cs[j].body)) bodyOverlaps++;
        if (rectOverlap(a.bbox, cs[j].bbox)) bboxOverlaps++;
      }
      for (const p of a.pins) {
        if (!p.noConnect && p.net) {
          connectedPins++;
          const w = a.wires.find((x) => x.pinNumber === p.number);
          if (!w || Math.hypot(w.x1 - p.x, w.y1 - p.y) > 0.01) disconnectedPins++;
          const k = `${a.scope}::${p.net}`;
          if (!afterNetMap.has(k)) afterNetMap.set(k, new Set());
          afterNetMap.get(k).add(`${a.key}.${p.number}`);
        }
      }
    }
  }

  // Exact scope-isolated netlist diff
  let netlistDiffs = 0;
  const allKeys = new Set([...origNetMap.keys(), ...afterNetMap.keys()]);
  for (const k of allKeys) {
    const a = origNetMap.get(k), b = afterNetMap.get(k);
    if (!a || !b || a.size !== b.size) { netlistDiffs++; continue; }
    for (const ep of a) if (!b.has(ep)) { netlistDiffs++; break; }
  }

  const crossPorts = computeCrossPagePorts(pages).length;
  return {
    output_pages: pages.length,
    components: compsTotal,
    connected_pins: connectedPins,
    cross_page_ports: crossPorts,
    body_area_util_pct: +(100 * bodyArea / Math.max(1, frameUsableArea)).toFixed(2),
    visible_bbox_union_util_pct: +(100 * bboxArea / Math.max(1, frameUsableArea)).toFixed(2),
    body_overlaps: bodyOverlaps,
    bbox_overlaps: bboxOverlaps,
    title_overlaps: titleOverlaps,
    out_of_bounds: outOfBounds,
    disconnected_pins: disconnectedPins,
    netlist_diffs: netlistDiffs,
  };
}

function escapeXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderSheetSvg(pg, boardTitle) {
  const m = pg.pageMeta;
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${m.frameW}" height="${m.frameH}" fill="#ffffff"/>`);
  parts.push(`<rect x="${m.margin}" y="${m.margin}" width="${m.frameW - 2 * m.margin}" height="${m.frameH - 2 * m.margin}" fill="none" stroke="#1e293b" stroke-width="2"/>`);
  parts.push(`<text x="${m.margin + 10}" y="${m.margin + 20}" font-size="13" font-weight="700" font-family="sans-serif" fill="#0f172a">${escapeXml(m.moduleTitle.slice(0, 72))}</text>`);
  parts.push(`<text x="${m.frameW - m.margin - 10}" y="${m.margin + 19}" text-anchor="end" font-size="10" font-family="monospace" fill="#475569">${escapeXml(`Scope:${m.scopeShort} | Sheet ${m.pageNumber}/${m.totalPages} (${m.frame})`)}</text>`);
  for (const mb of m.moduleBoxes || []) {
    parts.push(`<rect x="${mb.x}" y="${mb.y}" width="${mb.w}" height="${mb.h}" rx="3" fill="#f8fafc" fill-opacity="0.32" stroke="#94a3b8" stroke-dasharray="5,3" stroke-width="0.9"/>`);
    const badge = `${mb.name} (${mb.count})`;
    const bw = Math.min(mb.w - 4, Math.ceil(estimateTextWidth(badge, 6.8)) + 8);
    parts.push(`<rect x="${mb.x + 2}" y="${mb.y + 1}" width="${bw}" height="10" rx="2" fill="#e2e8f0" fill-opacity="0.9"/>`);
    parts.push(`<text x="${mb.x + 6}" y="${mb.y + 8.2}" font-size="6.8" font-weight="600" font-family="sans-serif" fill="#334155">${escapeXml(badge.slice(0, 32))}</text>`);
  }
  const tb = m.titleBlock;
  parts.push(`<rect x="${tb.x}" y="${tb.y}" width="${tb.w}" height="${tb.h}" fill="#f1f5f9" stroke="#334155" stroke-width="1.5"/>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 26}" font-size="12" font-weight="700" font-family="sans-serif" fill="#0f172a">${escapeXml(boardTitle)}</text>`);
  const modList = m.moduleTitle.split(' + ');
  const modLine1 = modList.slice(0, 2).join(' · ');
  const modLine2 = modList.length > 2 ? modList.slice(2).join(' · ') : '';
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 46}" font-size="8.8" font-family="sans-serif" fill="#334155">${escapeXml('模块: ' + modLine1.slice(0, 34))}</text>`);
  if (modLine2) {
    parts.push(`<text x="${tb.x + 36}" y="${tb.y + 59}" font-size="8.5" font-family="sans-serif" fill="#475569">${escapeXml(modLine2.slice(0, 34) + (modLine2.length > 34 ? '…' : ''))}</text>`);
  }
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 78}" font-size="9" font-family="monospace" fill="#475569">${escapeXml(`图幅: ${m.frame} | 页码: ${m.pageNumber} / ${m.totalPages}`)}</text>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 97}" font-size="9" font-family="monospace" fill="#64748b">${escapeXml('Z07 紧凑分页 (未写入客户端)')}</text>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 115}" font-size="8" font-family="monospace" fill="#64748b">${escapeXml(`作用域: ${m.scopeShort} | 器件: ${pg.components.length}`)}</text>`);
  for (const c of pg.components) {
    const b = c.body;
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="2" fill="#fffef5" stroke="#7c2d12" stroke-width="1.2"/>`);
    parts.push(`<text x="${b.x}" y="${b.y - 13}" font-size="9" font-weight="700" font-family="monospace" fill="#0f172a">${escapeXml(c.designator)}</text>`);
    parts.push(`<text x="${b.x}" y="${b.y - 4.5}" font-size="7" font-family="sans-serif" fill="#475569">${escapeXml(String(c.name || '').slice(0, 22))}</text>`);
    for (const w of c.wires) {
      parts.push(`<line x1="${w.x1}" y1="${w.y1}" x2="${w.x2}" y2="${w.y2}" stroke="#15803d" stroke-width="1.1"/>`);
    }
    for (const p of c.pins) {
      const col = p.isGnd ? '#334155' : (p.isPower ? '#dc2626' : '#15803d');
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="1.5" fill="${p.noConnect ? '#94a3b8' : col}"/>`);
      if (p.noConnect) {
        parts.push(`<text x="${p.side === 'left' ? p.x - 5 : p.x + 5}" y="${p.y + 3}" text-anchor="${p.side === 'left' ? 'end' : 'start'}" font-size="7" fill="#dc2626">×</text>`);
      } else if (p.net) {
        const lbl = p.net.length > 12 ? p.net.slice(0, 12) + '…' : p.net;
        const tx = p.side === 'left' ? p.stubX - 6 : p.stubX + 6;
        const anc = p.side === 'left' ? 'end' : 'start';
        parts.push(`<text x="${tx}" y="${p.y + 2.5}" text-anchor="${anc}" font-size="6.2" font-family="monospace" fill="${col}">${escapeXml(lbl)}</text>`);
      }
      if (c.pins.length >= 6 && p.name && !/^\d+$/.test(p.name)) {
        const ix = p.side === 'left' ? p.x + 3 : p.x - 3;
        const ianc = p.side === 'left' ? 'start' : 'end';
        parts.push(`<text x="${ix}" y="${p.y + 2.2}" text-anchor="${ianc}" font-size="5.5" font-family="monospace" fill="#64748b">${escapeXml(String(p.name).slice(0, 8))}</text>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.frameW} ${m.frameH}" width="100%" height="auto">${parts.join('')}</svg>`;
}

function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const strategies = ['baseline_1mod', 'compact_binpack', 'connectivity_aware_compact'];
  const csvRows = [];
  const summary = {};

  for (const t of TARGET_BOARDS) {
    const board = JSON.parse(fs.readFileSync(path.join(SRC_ROOT, `${t.id}.json`), 'utf8'));
    summary[t.id] = { title: t.title, orig_pages: board.pages.length, strategies: {} };
    for (const st of strategies) {
      const pages = buildStrategyPages(board, st);
      const metrics = auditLayout(board, pages);
      summary[t.id].strategies[st] = metrics;
      csvRows.push({ board_id: t.id, title: t.title, orig_pages: board.pages.length, strategy: st, ...metrics });
      if (st === 'connectivity_aware_compact') {
        const dir = path.join(OUT_ROOT, t.id);
        fs.mkdirSync(path.join(dir, 'svg'), { recursive: true });
        for (const pg of pages) {
          const fn = `sheet_${String(pg.pageMeta.pageNumber).padStart(2, '0')}.svg`;
          fs.writeFileSync(path.join(dir, 'svg', fn), renderSheetSvg(pg, t.title));
        }
        fs.writeFileSync(path.join(dir, 'compact-plan.json'), JSON.stringify({ boardId: t.id, title: t.title, strategy: st, metrics, pages }, null, 2));
      }
      console.log(`Z07 ${t.id} [${st.padEnd(26)}] orig=${String(board.pages.length).padStart(2)} out=${String(metrics.output_pages).padStart(2)} comps=${metrics.components} pins=${metrics.connected_pins} xports=${String(metrics.cross_page_ports).padStart(3)} body%=${metrics.body_area_util_pct.toFixed(2).padStart(5)} bbox%=${metrics.visible_bbox_union_util_pct.toFixed(2).padStart(5)} col=${metrics.bbox_overlaps} tb=${metrics.title_overlaps} oob=${metrics.out_of_bounds} diff=${metrics.netlist_diffs}`);
    }
  }

  // Write totals
  const totals = {};
  for (const st of strategies) {
    const rs = csvRows.filter((r) => r.strategy === st);
    totals[st] = {
      orig_pages: rs.reduce((s, r) => s + r.orig_pages, 0),
      output_pages: rs.reduce((s, r) => s + r.output_pages, 0),
      components: rs.reduce((s, r) => s + r.components, 0),
      connected_pins: rs.reduce((s, r) => s + r.connected_pins, 0),
      cross_page_ports: rs.reduce((s, r) => s + r.cross_page_ports, 0),
      avg_body_util_pct: +(rs.reduce((s, r) => s + r.body_area_util_pct, 0) / rs.length).toFixed(2),
      avg_bbox_util_pct: +(rs.reduce((s, r) => s + r.visible_bbox_union_util_pct, 0) / rs.length).toFixed(2),
      bbox_overlaps: rs.reduce((s, r) => s + r.bbox_overlaps, 0),
      title_overlaps: rs.reduce((s, r) => s + r.title_overlaps, 0),
      out_of_bounds: rs.reduce((s, r) => s + r.out_of_bounds, 0),
      disconnected_pins: rs.reduce((s, r) => s + r.disconnected_pins, 0),
      netlist_diffs: rs.reduce((s, r) => s + r.netlist_diffs, 0),
    };
  }
  console.log('TOTALS:', JSON.stringify(totals, null, 2));

  const cols = Object.keys(csvRows[0]);
  const csv = [cols.join(','), ...csvRows.map((r) => cols.map((c) => JSON.stringify(r[c] ?? '')).join(','))].join('\n');
  fs.writeFileSync(path.join(OUT_ROOT, 'metrics.csv'), '\uFEFF' + csv);
  fs.writeFileSync(path.join(OUT_ROOT, 'summary.json'), JSON.stringify({ totals, boards: summary }, null, 2));
}

main();
