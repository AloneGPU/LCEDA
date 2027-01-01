import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { parseBomTextLines, parseLcscQrPayload } from '../src/lib/lcscQrParser.ts';
import {
  buildLabelQrPayload,
  buildPrintableLabelsHtml,
  DEFAULT_LABEL_OPTIONS,
  encodeCode128B,
  generateQrSvgString,
  renderCode128Svg,
  renderLabelCardSvg,
} from '../src/lib/warehouseLabel.ts';
import { WarehouseStore } from '../server/warehouseStore.ts';
import { formatWmscDetailToMeta } from '../server/warehouseEnricher.ts';
import { isLoopbackAddress, registerWarehouseRoutes } from '../server/routes/warehouse.ts';

test('解析立创物料袋 5 种二维码格式', () => {
  // 1. Classic LCSC unquoted pseudo-JSON
  const r1 = parseLcscQrPayload('{pbn:PICK20261230001,on:SO20261230001,pc:C14663,pm:CC0603KRX7R9BB104,qty:100,mc:YAGEO,cc:}');
  assert.ok(r1);
  assert.equal(r1.format, 'lcsc_pseudo_json');
  assert.equal(r1.lcscPart, 'C14663');
  assert.equal(r1.qty, 100);
  assert.equal(r1.mpn, 'CC0603KRX7R9BB104');
  assert.equal(r1.orderNo, 'SO20261230001');
  assert.equal(r1.batchNo, 'PICK20261230001');
  assert.equal(r1.manufacturer, 'YAGEO');
  assert.ok(r1.dedupKey);

  // 2. Standard JSON
  const r2 = parseLcscQrPayload('{"productCode":"c3235556","model":"LM66200DRLR","quantity":5,"on":"SO999"}');
  assert.ok(r2);
  assert.equal(r2.format, 'json');
  assert.equal(r2.lcscPart, 'C3235556');
  assert.equal(r2.qty, 5);
  assert.equal(r2.mpn, 'LM66200DRLR');

  // 3. Multiline key-value text
  const r3 = parseLcscQrPayload('PC:C78988\nPM:SY8089AAAC\nQTY:10');
  assert.ok(r3);
  assert.equal(r3.lcscPart, 'C78988');
  assert.equal(r3.qty, 10);
  assert.equal(r3.mpn, 'SY8089AAAC');

  // 4. URL query string
  const r4 = parseLcscQrPayload('https://api.szlcsc.com/label?pc=C19274408&qty=3&on=SO1');
  assert.ok(r4);
  assert.equal(r4.format, 'url');
  assert.equal(r4.lcscPart, 'C19274408');
  assert.equal(r4.qty, 3);

  // 5. Shorthand and bare code
  const r5 = parseLcscQrPayload('c23186 20');
  assert.ok(r5);
  assert.equal(r5.lcscPart, 'C23186');
  assert.equal(r5.qty, 20);
  const r6 = parseLcscQrPayload('C31850');
  assert.ok(r6);
  assert.equal(r6.lcscPart, 'C31850');
  assert.equal(r6.qty, null);

  assert.equal(parseLcscQrPayload('not a valid qr'), null);
});

test('解析 BOM CSV 与简洁 C 码清单', () => {
  const csv = 'No.\tQuantity\tComment\tDesignator\tFootprint\tValue\tManufacturer Part\tSupplier Part\n1\t9\t100nF\tC6,C8\tC0603\t100nF\tCC0603KRX7R9BB104\tC14663\n2\t2\t5.1k\tR1,R2\tR0603\t5.1k\t0603WAF5101T5E\tC23186';
  const rows = parseBomTextLines(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].lcscPart, 'C14663');
  assert.equal(rows[0].perBoard, 9);
  assert.equal(rows[1].perBoard, 2);

  const simple = parseBomTextLines('C14663 9\nC14663 1\nC23186 2');
  assert.equal(simple.length, 2);
  assert.equal(simple[0].perBoard, 10);
});

test('WarehouseStore 入库、防重复扫、出库、撤销、盘点与缺料核算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-wh-test-'));
  const file = path.join(dir, 'warehouse.json');
  try {
    const store = new WarehouseStore(file);
    const qr = '{pbn:B001,on:SO001,pc:C14663,pm:CC0603KRX7R9BB104,qty:100,mc:YAGEO}';

    // Scan in 100
    const s1 = store.applyScanOrAdjust({ rawQr: qr, action: 'in', source: 'mobile' });
    assert.equal(s1.ok, true);
    assert.equal(s1.item?.quantity, 100);
    assert.equal(s1.item?.mpn, 'CC0603KRX7R9BB104');

    // Duplicate bag warning within 24h
    const dup = store.applyScanOrAdjust({ rawQr: qr, action: 'in', source: 'mobile' });
    assert.equal(dup.ok, false);
    assert.equal(dup.duplicateWarning, true);

    // Force duplicate allowed
    const forced = store.applyScanOrAdjust({ rawQr: qr, action: 'in', source: 'mobile', forceDuplicate: true });
    assert.equal(forced.ok, true);
    assert.equal(forced.item?.quantity, 200);

    // Out 15
    const out = store.applyScanOrAdjust({ lcscPart: 'C14663', action: 'out', quantity: 15, source: 'pc' });
    assert.equal(out.ok, true);
    assert.equal(out.item?.quantity, 185);

    // Undo out 15
    const u = store.undoLog(out.log.id, 'pc');
    assert.equal(u.ok, true);
    assert.equal(u.item?.quantity, 200);

    // Sync BOM and compute shortage for 2 boards + 1 spare (=3)
    const bomRes = store.syncActiveBom({
      projectName: 'TideBot',
      boards: 2,
      spares: 1,
      lines: [
        { lcscPart: 'C14663', designators: 'C6..C22', name: '100nF', value: '100nF', package: 'C0603', perBoard: 9 },
        { lcscPart: 'C3235556', designators: 'U8', name: 'LM66200', value: '', package: 'SOT-583', perBoard: 1 },
      ],
    });
    assert.equal(bomRes.ok, true);
    assert.equal(bomRes.shortage?.totalLines, 2);
    assert.equal(bomRes.shortage?.readyLines, 1);
    assert.equal(bomRes.shortage?.shortageLines, 1);
    const missingRow = bomRes.shortage?.rows.find((r) => r.lcscPart === 'C3235556');
    assert.equal(missingRow?.required, 3);
    assert.equal(missingRow?.inStock, 0);
    assert.equal(missingRow?.toBuy, 3);
    assert.equal(missingRow?.status, 'missing');

    // Persistence check across new instance
    const reloaded = new WarehouseStore(file);
    assert.equal(reloaded.getSnapshot().totalParts, 1);
    assert.equal(reloaded.getSnapshot().items[0].quantity, 200);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('仓库路由本机免密、局域网 token 校验与回环判断', async (t) => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.55'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-wh-http-'));
  const store = new WarehouseStore(path.join(dir, 'warehouse.json'));
  const app = express();
  app.use(express.json());
  registerWarehouseRoutes(app, { store, getPort: () => 3102 });
  const srv = app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${srv.address().port}`;
  const info = await (await fetch(`${base}/api/warehouse/connection-info`)).json();
  assert.equal(info.ok, true);
  assert.equal(info.pairingToken.length, 6);
  assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'));

  const scanRes = await (
    await fetch(`${base}/api/warehouse/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawQr: 'C14663 50', action: 'in', source: 'mobile' }),
    })
  ).json();
  assert.equal(scanRes.ok, true);
  assert.equal(scanRes.item.quantity, 50);

  const verifyOk = await fetch(`${base}/api/warehouse/verify-token?token=${info.pairingToken}`);
  assert.equal(verifyOk.status, 200);
});

test('实拍立创物料袋二维码含逗号型号解析不截断', () => {
  const realBagQr = '{on:SO26121113282,pc:C5613,pm:74HC165D,653,qty:5,mc:,cc:1,pdi:255414390,hp:11}';
  const parsed = parseLcscQrPayload(realBagQr);
  assert.ok(parsed);
  assert.equal(parsed.format, 'lcsc_pseudo_json');
  assert.equal(parsed.lcscPart, 'C5613');
  assert.equal(parsed.mpn, '74HC165D,653');
  assert.equal(parsed.qty, 5);
  assert.equal(parsed.orderNo, 'SO26121113282');
});

test('自定义标签 QR 负载回扫与 WarehouseStore 写入 name/location 端到端闭环', () => {
  const label = {
    id: 'lbl_1',
    lcscPart: 'C5613',
    mpn: '74HC165D,653',
    name: '移位寄存器',
    package: 'SOIC-16',
    quantity: 5,
    unit: '个',
    location: 'A-03',
    orderNo: 'SO26121113282',
    batchNo: '1211-0038',
    note: '并行或串行至串行移位',
    copies: 1,
  };
  const payload = buildLabelQrPayload(label);
  const parsed = parseLcscQrPayload(payload);
  assert.ok(parsed);
  assert.equal(parsed.lcscPart, 'C5613');
  assert.equal(parsed.mpn, '74HC165D,653');
  assert.equal(parsed.name, '移位寄存器');
  assert.equal(parsed.package, 'SOIC-16');
  assert.equal(parsed.qty, 5);
  assert.equal(parsed.location, 'A-03');
  assert.equal(parsed.orderNo, 'SO26121113282');
  assert.equal(parsed.batchNo, '1211-0038');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-lbl-test-'));
  try {
    const store = new WarehouseStore(path.join(dir, 'warehouse.json'));
    const res = store.applyScanOrAdjust({ rawQr: payload, action: 'in', source: 'mobile' });
    assert.equal(res.ok, true);
    assert.equal(res.item?.lcscPart, 'C5613');
    assert.equal(res.item?.quantity, 5);
    assert.equal(res.item?.name, '移位寄存器');
    assert.equal(res.item?.location, 'A-03');
    assert.equal(res.item?.mpn, '74HC165D,653');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Code 128B 编码校验和、矢量标签 SVG 与打印 HTML 输出完整', async () => {
  const enc = encodeCode128B('C5613');
  assert.ok(enc);
  // Start B = 104, Stop = 106
  assert.equal(enc.codes[0], 104);
  assert.equal(enc.codes[enc.codes.length - 1], 106);
  // Verify Mod-103 checksum independently
  let sum = 104;
  for (let i = 0; i < 'C5613'.length; i++) {
    sum += ('C5613'.charCodeAt(i) - 32) * (i + 1);
  }
  assert.equal(enc.codes[enc.codes.length - 2], sum % 103);
  // Total module width = 11 * (len + 3) + 2 stop extra modules
  assert.equal(enc.modules.length, 11 * ('C5613'.length + 2) + 13);

  const barSvg = renderCode128Svg('C5613');
  assert.ok(barSvg.startsWith('<svg '));
  assert.ok(barSvg.includes('C5613'));

  const label = {
    id: 'lbl_svg',
    lcscPart: 'C5613',
    mpn: '74HC165D,653',
    name: '移位寄存器 & <测试>',
    package: 'SOIC-16',
    quantity: 5,
    unit: '个',
    location: 'A-03',
    orderNo: 'SO26121113282',
    batchNo: '1211-0038',
    note: '测试转义',
    copies: 1,
  };
  const qrSvg = await generateQrSvgString(buildLabelQrPayload(label));
  const cardSvg = renderLabelCardSvg(label, { ...DEFAULT_LABEL_OPTIONS, preset: '70x50' }, qrSvg);
  assert.ok(cardSvg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(cardSvg.includes('C5613'));
  assert.ok(cardSvg.includes('移位寄存器 &amp; &lt;测试&gt;'));
  assert.ok(!cardSvg.includes('移位寄存器 & <测试>'));

  const thermalHtml = buildPrintableLabelsHtml([cardSvg, cardSvg], '50x30');
  assert.ok(thermalHtml.includes('@page { size: 50mm 30mm; margin: 0; }'));
  assert.ok(thermalHtml.includes('class="thermal-page"'));

  const a4Html = buildPrintableLabelsHtml([cardSvg], 'a4_3x7');
  assert.ok(a4Html.includes('@page { size: A4 portrait; margin: 8mm; }'));
  assert.ok(a4Html.includes('class="a4-page"'));
});

test('formatWmscDetailToMeta 准确翻译立创真实器件分类、参数、封装与链接', () => {
  const cap = formatWmscDetailToMeta('C43349', {
    productId: 44340,
    productCode: 'C43349',
    productModel: 'KM227M016E11RR0VH2FP0',
    catalogName: 'Aluminum Electrolytic Capacitors',
    encapStandard: 'Through Hole,D6.3xL11mm',
    brandNameEn: 'Chengx',
    productNameEn: 'CAP ALUM 220uF ±20% 16V TH',
    productImages: ['https://assets.lcsc.com/images/cap.jpg'],
    pdfUrl: 'https://datasheet.lcsc.com/cap.pdf',
    paramVOList: [
      { paramNameEn: 'Capacitance', paramValueEn: '220uF' },
      { paramNameEn: 'Voltage Rating', paramValueEn: '16V' },
      { paramNameEn: 'Tolerance', paramValueEn: '±20%' },
    ],
  });
  assert.ok(cap);
  assert.equal(cap.category, '铝电解电容');
  assert.equal(cap.package, '直插 D6.3×L11mm'.replace('L', ''));
  assert.equal(cap.value, '220uF 16V ±20%');
  assert.equal(cap.imageUrl, 'https://assets.lcsc.com/images/cap.jpg');
  assert.equal(cap.datasheetUrl, 'https://datasheet.lcsc.com/cap.pdf');
  assert.equal(cap.lcscUrl, 'https://item.szlcsc.com/44340.html');

  const hub = formatWmscDetailToMeta('C192893', {
    productModel: 'SL2.1A',
    catalogName: 'Interface Controllers',
    encapStandard: 'SOP-16',
    brandNameEn: 'CoreChips',
    productNameEn: 'USB2.0 High Speed 4-PORT HUB CONTROLLER',
    productIntroEn: '4 480Mbps USB 2.0 SOP-16 Interface Controllers RoHS',
    paramVOList: [{ paramNameEn: 'Number of ports', paramValueEn: '4' }],
  });
  assert.ok(hub);
  assert.equal(hub.category, 'USB HUB 芯片');
  assert.equal(hub.value, 'USB2.0 高速 4口 HUB 控制器');

  const led = formatWmscDetailToMeta('C965814', {
    productModel: 'XL-2012UYC',
    catalogName: 'LED Indication - Discrete',
    encapStandard: '0805',
    brandNameEn: 'XINGLIGHT',
    productNameEn: 'LED YELLOW WATER CLEAR 0805 SMD',
    productIntroEn: 'Yellow 590nm LED Indication - Discrete 2.3V 0805',
    paramVOList: [{ paramNameEn: 'Peak Wavelength', paramValueEn: '590nm' }],
  });
  assert.ok(led);
  assert.equal(led.category, '发光二极管 (LED)');
  assert.ok(led.value.includes('黄光') && led.value.includes('590nm'));

  const sr = formatWmscDetailToMeta('C5613', {
    productModel: '74HC165D,653',
    catalogName: 'Shift Registers',
    encapStandard: 'SO-16',
    brandNameEn: 'Nexperia',
    productIntroEn: '2V~6V 1 25mA Parallel or Serial to Serial SO-16 Shift Registers RoHS',
    paramVOList: [{ paramNameEn: 'Voltage - Supply', paramValueEn: '2V~6V' }],
  });
  assert.ok(sr);
  assert.equal(sr.category, '移位寄存器');
  assert.equal(sr.value, '2V~6V 并转串/串转串');
});

test('applyEnrichment 与 POST /api/warehouse/enrich 保留用户库存且正确补全元数据', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-wh-enrich-'));
  const store = new WarehouseStore(path.join(dir, 'warehouse.json'));
  const app = express();
  app.use(express.json());
  registerWarehouseRoutes(app, {
    store,
    getPort: () => 3102,
    enrichPart: async (code) =>
      code === 'C43349'
        ? {
            lcscPart: 'C43349',
            mpn: 'KM227M016E11RR0VH2FP0',
            category: '铝电解电容',
            name: '铝电解电容 · 220uF 16V',
            value: '220uF 16V ±20%',
            description: '铝电解电容 · 220uF 16V ±20% · 直插 D6.3×11mm',
            package: '直插 D6.3×11mm',
            manufacturer: 'Chengx',
            lcscUrl: 'https://item.szlcsc.com/44340.html',
            source: 'wmsc_lcsc',
          }
        : null,
  });
  const srv = app.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Add item with user quantity, bin location and note
  store.applyScanOrAdjust({
    lcscPart: 'C43349',
    mpn: 'KM227M016E11RR0VH2FP0',
    quantity: 20,
    location: 'B-02',
    notes: '电源滤波',
    action: 'in',
    source: 'pc',
  });
  store.applyScanOrAdjust({
    lcscPart: 'C99999999',
    quantity: 3,
    action: 'in',
    source: 'pc',
  });

  const base = `http://127.0.0.1:${srv.address().port}`;
  const res = await (
    await fetch(`${base}/api/warehouse/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: false }),
    })
  ).json();

  assert.equal(res.ok, true);
  assert.equal(res.totalRequested, 2);
  assert.equal(res.enrichedCount, 1);
  assert.deepEqual(res.failedCodes, ['C99999999']);

  const cap = res.snapshot.items.find((x) => x.lcscPart === 'C43349');
  assert.equal(cap.category, '铝电解电容');
  assert.equal(cap.value, '220uF 16V ±20%');
  assert.equal(cap.package, '直插 D6.3×11mm');
  // User-owned fields must remain untouched
  assert.equal(cap.quantity, 20);
  assert.equal(cap.location, 'B-02');
  assert.equal(cap.notes, '电源滤波');
});
