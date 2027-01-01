/**
 * W4: AI Schematic Auto-Drawing — Functional Partitioning, Auto-Pagination & Clean Layout
 *
 * Pure algorithmic, ZERO hardcoded robot coordinates, ZERO modification of source archives.
 * Strictly preserves per-board `scope` isolation (identical net names across different boards NEVER merge).
 * Never squeezes all circuits onto one canvas; splits oversized modules with explicit cross-page ports.
 *
 * Outputs under .cache/r21v/w4/<boardId>/:
 *   - plan.json (full structured layout, modules, pages, cross-page ports, net mapping, collisions)
 *   - before/<page>.svg
 *   - after/<page>.svg
 *   - index.html (interactive before/after visual comparison)
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT_ROOT = path.resolve('.cache/r21v/w4');
const SRC_ROOT = path.resolve('.cache/r21-rules2');

export const TARGET_BOARDS = [
  { id: 'epro_2c7f62aba0a1', title: 'STM32 电赛单片机开发板' },
  { id: 'epro_c8e8f1039f1b', title: 'Power Ultra 高精度迷你数控电源' },
  { id: 'epro_fc6c3b37089c', title: 'ESP32S3 86盒开发板带触摸' },
  { id: 'epro_571a9267c2ef', title: 'MOONPILOT H743 飞控&电调套装' },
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

// Standard drawing frames (EasyEDA 10-mil / 1-unit = 10 mil, y-down rendering)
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

  // 1. MCU / SoC
  if (/(STM32|ESP32|AT32|GD32|CH32|RP2040|NRF52|MK\d+|LPC\d+|K230|RK3566|CORTEX|MCU)/.test(txt) || (nPins >= 24 && /PA\d|PB\d|PC\d|GPIO\d/.test(pinNames))) {
    return 'MCU最小系统';
  }
  // 2. Battery / Charger / Protection
  if (/(TP4056|IP5306|BQ24|BQ25|BQ76|DW01|FS8205|CN3791|MCP738|HY21|XB808|BAT|BATT|CELL|BMS|CHG)/.test(txt)) {
    return '电池保护及充电模块';
  }
  // 3. Interface Protection (ESD / TVS / Fuse / Varistor)
  if (/(USBLC|PESD|SMBJ|SMAJ|SMF|TVS|ESD|PRTR|SRV05|TPD\d|FUSE|PTC|PPTC|MOV|VARISTOR)/.test(txt) || /^F\d+$/.test(des)) {
    return '接口保护模块';
  }
  // 4. Clock / Crystal
  if (/(XTAL|OSC|CRYSTAL|32\.768|8MHZ|12MHZ|16MHZ|24MHZ|25MHZ|26MHZ|40MHZ)/.test(txt) || /^(Y|X|CR)\d+$/.test(des)) {
    return '时钟与晶振模块';
  }
  // 5. Debug / Download / Reset / Boot
  if (/(SWD|JTAG|ST-?LINK|DAP|PROG|BOOT|RESET|NRST|KEY|SW[-_]|TACT|PUSH)/.test(txt) || /^SW\d+$/.test(des)) {
    if (/(RESET|NRST|BOOT|KEY|TACT|PUSH|SW[-_])/.test(txt) || /^SW\d+$/.test(des)) {
      return '复位与启动模块';
    }
    return '下载与调试模块';
  }
  // 6. Communication (USB, UART, RS485, CAN, WiFi, BLE, ETH, LoRa, SPI Flash)
  if (/(CH340|CP210|FT232|CH334|CH224|TYPE-?C|USB|MAX485|SP3485|SIT3485|TJA1050|SN65HVD|ADM2|ISO1050|W5500|LAN87|SX127|SX126|LORA|EC20|A767|ESP-?01|SIM\d|AP62|W25Q|SD[-_]?CARD|TF[-_]|CAN|RS485|UART|ETHERNET)/.test(txt)) {
    return '通信模块';
  }
  // 7. Actuator / Motor / Relay / Driver / MOSFET stage
  if (/(DRV8|TB66|A4988|TMC2|L298|FD6288|IR21|ULN2803|TQ2|RELAY|RLY|BUZZ|MOTOR|ESC|SERVO|AL886|EG2104|MOS|AO340|SI230|BSC\d|IRLZ|NMOS|PMOS)/.test(txt) || /^(K|Q|M|BZ)\d+$/.test(des)) {
    return '执行器驱动模块';
  }
  // 8. Analog / Op-Amp / Current Sense / ADC
  if (/(INA\d+|LM358|LM324|LMV\d|OPA\d+|AD8\d+|ADA4\d+|MCP6\d+|TL07|TL431|LM393|LM339|AMC13|ACS7|REF\d+|ADC|DAC|OPAMP|SHUNT)/.test(txt)) {
    return '模拟信号处理模块';
  }
  // 9. Sensors
  if (/(MPU\d|ICM\d|BMI\d|LSM\d|QMI\d|IST8|HMC5|BMP\d|BME\d|DPS\d|MS5611|SHT\d|DHT\d|AHT\d|DS18B20|NTC|OPT\d|BH1750|VL53|TOF|HALL|MAG|BARO|IMU|GYRO|ACCEL|TEMP|SENSOR|OSD|MAX7456|AT7456)/.test(txt)) {
    return '传感器采集模块';
  }
  // 10. Power Management (LDO, Buck, Boost, DC-DC, Inductor power, Rectifier)
  if (/(AMS1117|LM1117|ME621|XC620|HT73|TLV7|RT90|LP59|TPS5|TPS6|LM259|LM257|MP158|MP231|MP235|SY808|SY812|MT360|XL150|XL401|XL600|RY912|SGM2|ETA3|EG11|SC881|RK809|LMR\d|DCDC|BUCK|BOOST|LDO|REG|PWR|POWER|SS34|SS14|B5819|MBR|DIODE)/.test(txt) || /^L\d+$/.test(des)) {
    return '电源管理模块';
  }
  // 11. External Connectors / Headers / Displays / LEDs
  if (/(FPC|LCD|OLED|TFT|HDMI|DISP|HEADER|HDR|PIN-|PZ254|PH2|XH2|GH1|SH1|JST|MOLEX|XT30|XT60|DC-?005|SCREW|TERM|CONN|RJ45|SMA|IPEX|ANT|LED|WS2812|RGB)/.test(txt) || /^(J|H|CN|P|LED|D|TP)\d+$/.test(des)) {
    return '外部接口及扩展模块';
  }
  // Passive default (attached later to parent IC module by connectivity)
  if (/^[RC]\d+$/.test(des) || /^(RES|CAP|0402|0603|0805|1206)/.test(txt)) {
    return '_PASSIVE_';
  }
  return '外部接口及扩展模块';
}

function estimateTextWidth(str, fontSize = 8) {
  let w = 0;
  for (const ch of String(str || '')) {
    w += ch.charCodeAt(0) > 127 ? fontSize * 1.05 : fontSize * 0.62;
  }
  return w;
}

/**
 * Compute real symbol bounding box from ACTUAL pin coordinates + designator/name text extents,
 * accounting for existing rotation/mirror state already reflected in extracted pin coordinates.
 */
function measureSymbol(comp) {
  const pins = comp.pins || [];
  let bodyW = 48;
  let bodyH = 30;
  if (pins.length > 0) {
    const xs = pins.map((p) => Number(p.x ?? comp.x ?? 0));
    const ys = pins.map((p) => Number(p.y ?? comp.y ?? 0));
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    bodyW = Math.max(40, Math.min(240, maxX - minX));
    bodyH = Math.max(24, Math.min(280, maxY - minY));
    // Ensure enough height for stacked pins on left/right sides (accounting for asymmetric IN/OUT sides)
    let inCnt = 0, outCnt = 0;
    for (const p of pins) {
      const t = String(p.type || '').toUpperCase();
      if (t === 'IN' || t === 'INPUT') inCnt++;
      else if (t === 'OUT' || t === 'OUTPUT') outCnt++;
    }
    const maxSide = Math.max(Math.ceil(pins.length / 2), inCnt, outCnt);
    if (pins.length >= 4) {
      bodyH = Math.max(bodyH, maxSide * 10 + 16);
    }
    if (pins.length >= 20) {
      bodyW = Math.max(bodyW, 110);
    }
  }
  const desText = String(comp.designator || 'U?');
  const nameText = String(comp.name || comp.value || '').slice(0, 22);
  const labelW = Math.max(estimateTextWidth(desText, 9), estimateTextWidth(nameText, 7.5));
  bodyW = Math.max(bodyW, Math.ceil(labelW + 12));

  // Add horizontal fanout stub margin + net label width for clean no-overlap placement
  const maxNetLen = pins.reduce((m, p) => Math.max(m, String(p.net || '').length), 0);
  const leftStub = pins.length >= 2 ? Math.min(72, Math.max(28, estimateTextWidth('A'.repeat(Math.min(maxNetLen, 10)), 7) + 14)) : 24;
  const rightStub = leftStub;
  const topPad = 20; // designator + value label space above body
  const botPad = 14;
  return {
    bodyW,
    bodyH,
    leftStub,
    rightStub,
    topPad,
    botPad,
    totalW: bodyW + leftStub + rightStub,
    totalH: bodyH + topPad + botPad,
  };
}

/**
 * Union-Find for non-power local connectivity clustering within a SINGLE board scope.
 */
function buildNetKey(scope, pageId, pin) {
  if (pin.net && String(pin.net).trim() && String(pin.net).trim().toUpperCase() !== 'NC') {
    return `${scope}::NET::${String(pin.net).trim()}`;
  }
  if (pin.wireGroup) {
    return `${scope}::PAGE::${pageId}::WG::${pin.wireGroup}`;
  }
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
    if (!byScope.has(scope)) byScope.set(scope, { scope, pages: [], comps: [], shorts: [], rawWires: 0, unknownProblems: [] });
    const s = byScope.get(scope);
    s.pages.push(pg);
    s.rawWires += (pg.wires || []).length;
    if (pg.problems?.length) s.unknownProblems.push(...pg.problems.map((pr) => ({ page: pg.source.page, ...pr })));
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
    for (const sh of pg.shorts || []) {
      s.shorts.push({ ...sh, _pageId: pg.source.page, _scope: scope });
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
  // Attach passives by voting over non-global signal nets; power-only decoupling caps go to same-page dominant module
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
      for (const [m, cnt] of mMap) {
        votes.set(m, (votes.get(m) || 0) + cnt);
      }
    }
    if (votes.size > 0) {
      c._module = [...votes.entries()].sort((a, b) => b[1] - a[1] || MODULE_ORDER.indexOf(a[0]) - MODULE_ORDER.indexOf(b[0]))[0][0];
    } else {
      // Decoupling cap between VCC and GND -> attach to dominant IC module on its original page, else 电源管理模块
      const pMap = pageDominant.get(c._pageId);
      if (pMap && pMap.size > 0) {
        c._module = [...pMap.entries()].sort((a, b) => b[1] - a[1])[0][0];
      } else {
        c._module = '电源管理模块';
      }
    }
  }
}

function packComponentsOnPage(comps, frame, moduleTitle, pageNum, totalPages, scopeShort) {
  const usableLeft = frame.margin + 12;
  const usableRight = frame.w - frame.margin - 12;
  const usableTop = frame.margin + 42; // leave header/module title band
  const usableBot = frame.h - frame.margin - 14;
  const keepoutLeft = frame.w - frame.margin - frame.titleW;
  const keepoutTop = frame.h - frame.margin - frame.titleH;

  const placed = [];
  const remaining = [];
  let cursorX = usableLeft;
  let cursorY = usableTop;
  let rowMaxH = 0;

  // Signal-flow ordering inside module: connectors/inputs left -> main ICs center -> passives/decoupling neatly aligned
  const rank = (c) => {
    const n = (c.pins || []).length;
    if (n >= 24) return 0; // main IC anchor first
    if (n >= 8) return 1;
    if (n >= 3) return 2;
    return 3; // passives grouped neatly
  };
  const sorted = [...comps].sort((a, b) => rank(a) - rank(b) || (b.pins?.length || 0) - (a.pins?.length || 0) || String(a.designator).localeCompare(String(b.designator)));

  const gapX = 20;
  const gapY = 18;

  for (const c of sorted) {
    const d = c._dims;
    let maxRight = usableRight;
    // Avoid bottom-right title-block keepout zone
    if (cursorY + d.totalH > keepoutTop) {
      maxRight = Math.min(maxRight, keepoutLeft - 14);
    }
    if (cursorX + d.totalW > maxRight) {
      // Wrap to next row
      cursorX = usableLeft;
      cursorY += rowMaxH + gapY;
      rowMaxH = 0;
      maxRight = cursorY + d.totalH > keepoutTop ? keepoutLeft - 14 : usableRight;
    }
    if (cursorY + d.totalH > usableBot || cursorX + d.totalW > maxRight) {
      remaining.push(c);
      continue;
    }
    const bodyX = cursorX + d.leftStub;
    const bodyY = cursorY + d.topPad;

    // Assign pins cleanly: power pins top bias, GND bottom bias, remaining left/right sorted by name
    const pins = c.pins || [];
    const powerPins = [], gndPins = [], sigPins = [];
    for (const p of pins) {
      const pn = String(p.name || p.net || '').toUpperCase();
      if (GND_RAIL_RX.test(pn) || GND_RAIL_RX.test(String(p.net || ''))) gndPins.push(p);
      else if (PWR_RAIL_RX.test(pn) || PWR_RAIL_RX.test(String(p.net || ''))) powerPins.push(p);
      else sigPins.push(p);
    }
    // Keep left-to-right signal flow: inputs on left, outputs on right, balance overflow so pins never exceed bodyH
    const leftList = [];
    const rightList = [];
    for (const p of powerPins) (leftList.length <= rightList.length ? leftList : rightList).push(p);
    for (const p of sigPins) {
      const t = String(p.type || '').toUpperCase();
      if (t === 'IN' || t === 'INPUT') leftList.push(p);
      else if (t === 'OUT' || t === 'OUTPUT') rightList.push(p);
      else (leftList.length <= rightList.length ? leftList : rightList).push(p);
    }
    for (const p of gndPins) (leftList.length <= rightList.length ? leftList : rightList).push(p);
    // Guarantee actual bodyH strictly encloses every placed pin on both sides (10-unit pitch minimum)
    const neededBodyH = Math.max(leftList.length, rightList.length) > 1
      ? (Math.max(leftList.length, rightList.length) - 1) * 10 + 16
      : d.bodyH;
    const actualBodyH = Math.max(d.bodyH, neededBodyH);
    const actualTotalH = actualBodyH + d.topPad + d.botPad;
    if (cursorY + actualTotalH > usableBot || (cursorY + actualTotalH > keepoutTop && cursorX + d.totalW > keepoutLeft - 14)) {
      remaining.push(c);
      continue;
    }

    const placedPins = [];
    const wires = [];
    const layoutSide = (list, side) => {
      const count = list.length;
      const step = count > 1 ? Math.max(10, (actualBodyH - 12) / (count - 1)) : 0;
      const startY = count === 1 ? bodyY + actualBodyH / 2 : bodyY + 6;
      list.forEach((p, idx) => {
        const py = Math.round(startY + idx * step);
        const px = side === 'left' ? bodyX : bodyX + d.bodyW;
        // Never allow wire stub to exceed allocated horizontal stub gutter (prevents hitting neighbor body)
        const stubLen = side === 'left' ? Math.max(12, Math.min(d.leftStub - 8, d.leftStub - 2)) : Math.max(12, Math.min(d.rightStub - 8, d.rightStub - 2));
        const wx = side === 'left' ? px - stubLen : px + stubLen;
        const netLabel = getEffectiveNetLabel(c._scope, c._pageId, p);
        const nc = Boolean(p.noConnectId) || String(p.net || '').toUpperCase() === 'NC';
        placedPins.push({
          number: String(p.number),
          name: String(p.name || ''),
          type: p.type || 'Undefined',
          net: nc ? 'NC' : (netLabel || ''),
          origNet: p.net || '',
          wireGroup: p.wireGroup || '',
          side,
          x: px,
          y: py,
          stubX: wx,
          stubY: py,
          noConnect: nc,
          isPower: PWR_RAIL_RX.test(String(p.net || '')),
          isGnd: GND_RAIL_RX.test(String(p.net || '')),
        });
        if (!nc && netLabel) {
          wires.push({
            compKey: c._key,
            pinNumber: String(p.number),
            net: netLabel,
            x1: px, y1: py, x2: wx, y2: py,
            side,
          });
        }
      });
    };
    layoutSide(leftList, 'left');
    layoutSide(rightList, 'right');

    // Text label bounding box (above symbol body)
    const desW = estimateTextWidth(c.designator, 9);
    const valW = estimateTextWidth(String(c.name || '').slice(0, 22), 7.5);
    const labelBox = {
      x: bodyX,
      y: bodyY - 17,
      w: Math.max(desW, valW),
      h: 15,
    };

    placed.push({
      key: c._key,
      designator: c.designator,
      name: c.name || '',
      value: c.value || '',
      lcscPart: c.lcscPart || '',
      footprint: c.footprint || '',
      origPage: c._pageId,
      scope: c._scope,
      module: c._module,
      rotation: c.rotation || 0,
      mirror: Boolean(c.mirror),
      body: { x: bodyX, y: bodyY, w: d.bodyW, h: actualBodyH },
      bbox: { x: cursorX, y: cursorY, w: d.totalW, h: actualTotalH },
      labelBox,
      pins: placedPins,
      wires,
    });

    cursorX += d.totalW + gapX;
    rowMaxH = Math.max(rowMaxH, actualTotalH);
  }

  return {
    pageMeta: {
      pageNumber: pageNum,
      totalPages,
      frame: frame.name,
      frameW: frame.w,
      frameH: frame.h,
      margin: frame.margin,
      titleBlock: { x: frame.w - frame.margin - frame.titleW, y: frame.h - frame.margin - frame.titleH, w: frame.titleW, h: frame.titleH },
      moduleTitle,
      scopeShort,
      moduleBox: { x: usableLeft - 6, y: usableTop - 24, w: usableRight - usableLeft + 12, h: usableBot - usableTop + 30 },
    },
    components: placed,
    remaining,
  };
}

function escapeXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderBeforeSvg(page) {
  const comps = page.components || [];
  let minX = 0, minY = 0, maxX = 1170, maxY = 827;
  for (const c of comps) {
    minX = Math.min(minX, (c.x || 0) - 40);
    minY = Math.min(minY, (c.y || 0) - 40);
    maxX = Math.max(maxX, (c.x || 0) + 60);
    maxY = Math.max(maxY, (c.y || 0) + 60);
    for (const p of c.pins || []) {
      minX = Math.min(minX, (p.x || 0) - 20);
      minY = Math.min(minY, (p.y || 0) - 20);
      maxX = Math.max(maxX, (p.x || 0) + 20);
      maxY = Math.max(maxY, (p.y || 0) + 20);
    }
  }
  const w = Math.max(400, maxX - minX);
  const h = Math.max(300, maxY - minY);
  const items = [];
  items.push(`<rect x="${minX}" y="${minY}" width="${w}" height="${h}" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>`);
  for (const wr of page.wires || []) {
    const pts = wr.points || [];
    for (let i = 1; i < pts.length; i++) {
      items.push(`<line x1="${pts[i - 1].x}" y1="${pts[i - 1].y}" x2="${pts[i].x}" y2="${pts[i].y}" stroke="#16a34a" stroke-width="1"/>`);
    }
  }
  for (const c of comps) {
    const ps = c.pins || [];
    const xs = ps.length ? ps.map((p) => p.x) : [c.x || 0];
    const ys = ps.length ? ps.map((p) => p.y) : [c.y || 0];
    const bx = Math.min(...xs) - 4, by = Math.min(...ys) - 4;
    const bw = Math.max(12, Math.max(...xs) - bx + 4), bh = Math.max(12, Math.max(...ys) - by + 4);
    items.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="#fffbeb" fill-opacity="0.8" stroke="#b45309" stroke-width="1"/>`);
    items.push(`<text x="${bx}" y="${by - 2}" font-size="8" font-family="monospace" fill="#1e293b">${escapeXml(c.designator)}</text>`);
  }
  const title = `BEFORE: ${page.source.page} (${comps.length} comps, ${(page.wires || []).length} wires)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${w} ${h}" width="100%" height="auto"><title>${escapeXml(title)}</title>${items.join('')}</svg>`;
}

function renderAfterSvg(pg, boardTitle) {
  const m = pg.pageMeta;
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${m.frameW}" height="${m.frameH}" fill="#ffffff"/>`);
  parts.push(`<rect x="${m.margin}" y="${m.margin}" width="${m.frameW - 2 * m.margin}" height="${m.frameH - 2 * m.margin}" fill="none" stroke="#1e293b" stroke-width="2"/>`);
  // Header strip
  parts.push(`<text x="${m.margin + 12}" y="${m.margin + 20}" font-size="14" font-weight="700" font-family="sans-serif" fill="#0f172a">${escapeXml(m.moduleTitle)}</text>`);
  parts.push(`<text x="${m.frameW - m.margin - 12}" y="${m.margin + 19}" text-anchor="end" font-size="10" font-family="monospace" fill="#475569">${escapeXml(`Scope:${m.scopeShort} | Sheet ${m.pageNumber}/${m.totalPages} (${m.frame})`)}</text>`);
  // Module outline
  const mb = m.moduleBox;
  parts.push(`<rect x="${mb.x}" y="${mb.y}" width="${mb.w}" height="${mb.h}" fill="#f8fafc" fill-opacity="0.45" stroke="#cbd5e1" stroke-dasharray="6,4" stroke-width="1"/>`);
  // Title block keepout
  const tb = m.titleBlock;
  parts.push(`<rect x="${tb.x}" y="${tb.y}" width="${tb.w}" height="${tb.h}" fill="#f1f5f9" stroke="#334155" stroke-width="1.5"/>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 28}" font-size="12" font-weight="700" font-family="sans-serif" fill="#0f172a">${escapeXml(boardTitle)}</text>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 52}" font-size="10" font-family="sans-serif" fill="#334155">${escapeXml('模块: ' + m.moduleTitle)}</text>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 74}" font-size="9" font-family="monospace" fill="#475569">${escapeXml(`图幅: ${m.frame} | 页码: ${m.pageNumber} / ${m.totalPages}`)}</text>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 94}" font-size="9" font-family="monospace" fill="#64748b">${escapeXml('W4 离线自动分页草案 (未写入客户端)')}</text>`);
  parts.push(`<text x="${tb.x + 12}" y="${tb.y + 112}" font-size="8" font-family="monospace" fill="#64748b">${escapeXml(`作用域隔离: ${m.scopeShort} | 器件: ${pg.components.length}`)}</text>`);

  // Components, pins, stubs, net labels
  for (const c of pg.components) {
    const b = c.body;
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="2" fill="#fffef5" stroke="#7c2d12" stroke-width="1.2"/>`);
    parts.push(`<text x="${b.x}" y="${b.y - 9}" font-size="9" font-weight="700" font-family="monospace" fill="#0f172a">${escapeXml(c.designator)}</text>`);
    parts.push(`<text x="${b.x}" y="${b.y - 1.5}" font-size="7" font-family="sans-serif" fill="#475569">${escapeXml(String(c.name || '').slice(0, 22))}</text>`);
    for (const w of c.wires) {
      parts.push(`<line x1="${w.x1}" y1="${w.y1}" x2="${w.x2}" y2="${w.y2}" stroke="#15803d" stroke-width="1.1"/>`);
    }
    for (const p of c.pins) {
      const col = p.isGnd ? '#334155' : (p.isPower ? '#dc2626' : '#15803d');
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="1.5" fill="${p.noConnect ? '#94a3b8' : col}"/>`);
      if (p.noConnect) {
        parts.push(`<text x="${p.side === 'left' ? p.x - 4 : p.x + 4}" y="${p.y + 3}" text-anchor="${p.side === 'left' ? 'end' : 'start'}" font-size="7" fill="#dc2626">×</text>`);
      } else if (p.net) {
        const lbl = p.net.length > 12 ? p.net.slice(0, 12) + '…' : p.net;
        const tx = p.side === 'left' ? p.stubX - 2 : p.stubX + 2;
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

export function runAutoPageForBoard(target) {
  const srcPath = path.join(SRC_ROOT, `${target.id}.json`);
  const board = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
  const outDir = path.join(OUT_ROOT, target.id);
  fs.mkdirSync(path.join(outDir, 'before'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'after'), { recursive: true });

  // Export before SVGs
  const beforeFiles = [];
  board.pages.forEach((pg, i) => {
    const fn = `page_${String(i + 1).padStart(2, '0')}.svg`;
    fs.writeFileSync(path.join(outDir, 'before', fn), renderBeforeSvg(pg));
    beforeFiles.push({ file: fn, pageId: pg.source.page, comps: (pg.components || []).length, wires: (pg.wires || []).length });
  });

  // Scope-isolated module partitioning
  const scopes = buildScopeComponents(board);
  const generatedPages = [];
  const moduleSummary = [];
  const rawProblems = [];

  for (const sc of scopes) {
    assignPassivesToModules(sc);
    rawProblems.push(...sc.unknownProblems);
    const scopeShort = sc.scope.slice(0, 8);
    const byMod = new Map();
    for (const c of sc.comps) {
      if (!byMod.has(c._module)) byMod.set(c._module, []);
      byMod.get(c._module).push(c);
    }
    const orderedMods = [...byMod.entries()].sort((a, b) => MODULE_ORDER.indexOf(a[0]) - MODULE_ORDER.indexOf(b[0]));
    for (const [modName, comps] of orderedMods) {
      // Choose A3 automatically for dense IC/module sheets, otherwise A4
      const totalArea = comps.reduce((s, c) => s + c._dims.totalW * c._dims.totalH, 0);
      const frame = totalArea > 480000 || comps.length > 26 || comps.some((c) => c._dims.totalH > 500) ? FRAMES.A3 : FRAMES.A4;
      let queue = comps;
      const chunks = [];
      let safety = 0;
      while (queue.length > 0 && safety < 20) {
        safety++;
        const packed = packComponentsOnPage(queue, frame, modName, 0, 0, scopeShort);
        if (packed.components.length === 0) {
          // Force-place single oversized component on A3
          const oversized = queue[0];
          const fb = packComponentsOnPage([oversized], FRAMES.A3, modName, 0, 0, scopeShort);
          if (fb.components.length === 0) {
            throw new Error(`Component ${oversized.designator} exceeds A3 bounds in ${target.id}`);
          }
          chunks.push(fb);
          queue = queue.slice(1);
        } else {
          chunks.push(packed);
          queue = packed.remaining;
        }
      }
      chunks.forEach((ch, idx) => {
        ch.pageMeta.moduleTitle = chunks.length > 1 ? `${modName} (${idx + 1}/${chunks.length})` : modName;
        ch.pageMeta.splitFromOversized = chunks.length > 1;
        generatedPages.push(ch);
      });
      moduleSummary.push({
        scope: sc.scope,
        scopeShort,
        module: modName,
        components: comps.length,
        pages: chunks.length,
        frame: frame.name,
      });
    }
  }

  // Number pages globally
  const totalPages = generatedPages.length;
  generatedPages.forEach((pg, i) => {
    pg.pageMeta.pageNumber = i + 1;
    pg.pageMeta.totalPages = totalPages;
  });

  // Compute cross-page ports strictly WITHIN EACH BOARD SCOPE (never merge identical net names across scopes!)
  const netPages = new Map();
  for (const pg of generatedPages) {
    for (const c of pg.components) {
      for (const p of c.pins) {
        if (p.noConnect || !p.net) continue;
        const k = `${c.scope}::${p.net}`;
        if (!netPages.has(k)) netPages.set(k, { scope: c.scope, net: p.net, pages: new Set(), dirs: new Set(), endpoints: [] });
        const rec = netPages.get(k);
        rec.pages.add(pg.pageMeta.pageNumber);
        rec.dirs.add(p.isPower || p.isGnd ? 'POWER' : (p.type === 'IN' ? 'INPUT' : (p.type === 'OUT' ? 'OUTPUT' : 'BIDIR')));
        rec.endpoints.push(`${c.designator}.${p.number}`);
      }
    }
  }
  const crossPagePorts = [...netPages.values()]
    .filter((x) => x.pages.size > 1)
    .map((x) => ({
      scope: x.scope,
      scopeShort: x.scope.slice(0, 8),
      net: x.net,
      pages: [...x.pages].sort((a, b) => a - b),
      direction: x.dirs.has('POWER') ? 'POWER' : (x.dirs.has('INPUT') && x.dirs.has('OUTPUT') ? 'BIDIR' : (x.dirs.has('OUTPUT') ? 'OUTPUT' : (x.dirs.has('INPUT') ? 'INPUT' : 'BIDIR'))),
      endpointCount: x.endpoints.length,
    }))
    .sort((a, b) => a.scope.localeCompare(b.scope) || a.net.localeCompare(b.net));

  // Write after SVGs
  const afterFiles = [];
  for (const pg of generatedPages) {
    const fn = `sheet_${String(pg.pageMeta.pageNumber).padStart(2, '0')}.svg`;
    fs.writeFileSync(path.join(outDir, 'after', fn), renderAfterSvg(pg, target.title));
    afterFiles.push({
      file: fn,
      pageNumber: pg.pageMeta.pageNumber,
      moduleTitle: pg.pageMeta.moduleTitle,
      frame: pg.pageMeta.frame,
      scopeShort: pg.pageMeta.scopeShort,
      components: pg.components.length,
      splitFromOversized: pg.pageMeta.splitFromOversized,
    });
  }

  // Write interactive comparison index.html
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>W4 原理图自动分页对比 - ${escapeXml(target.title)}</title>
<style>body{font-family:system-ui,sans-serif;margin:20px;background:#f8fafc;color:#0f172a}h1{font-size:20px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.card{background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:10px;margin-bottom:14px}img{width:100%;height:auto;border:1px solid #e2e8f0}small{color:#64748b}</style></head>
<body><h1>${escapeXml(target.title)} (${escapeXml(target.id)})</h1>
<p>原页数: ${board.pages.length} → 智能分页后: ${totalPages} 页 · 作用域数: ${scopes.length} · 跨页端口: ${crossPagePorts.length}</p>
<h2>调整后自动分页（SVG）</h2><div class="grid">${afterFiles.map((f) => `<div class="card"><b>P${f.pageNumber}: ${escapeXml(f.moduleTitle)}</b> <small>(${f.frame}, ${f.components}件, scope:${f.scopeShort})</small><img src="after/${f.file}" loading="lazy"></div>`).join('')}</div>
<h2>调整前原始图纸（SVG）</h2><div class="grid">${beforeFiles.map((f, idx) => `<div class="card"><b>原页 ${idx + 1}: ${escapeXml(f.pageId)}</b> <small>(${f.comps}件, ${f.wires}线)</small><img src="before/${f.file}" loading="lazy"></div>`).join('')}</div></body></html>`;
  fs.writeFileSync(path.join(outDir, 'index.html'), html);

  const plan = {
    boardId: target.id,
    title: target.title,
    sourcePages: board.pages.length,
    outputPages: totalPages,
    scopes: scopes.map((s) => ({ scope: s.scope, scopeShort: s.scope.slice(0, 8), components: s.comps.length, rawWires: s.rawWires })),
    moduleSummary,
    crossPagePorts,
    rawProblems,
    beforeFiles,
    afterFiles,
    pages: generatedPages,
  };
  fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2));
  console.log(`W4 AUTOPAGE ${target.id}: ${board.pages.length}p -> ${totalPages}p, scopes=${scopes.length}, mods=${moduleSummary.length}, crossPorts=${crossPagePorts.length}, rawProblems=${rawProblems.length}`);
  return plan;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('r21v_sch_autopage.mjs')) {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  for (const t of TARGET_BOARDS) {
    runAutoPageForBoard(t);
  }
}
