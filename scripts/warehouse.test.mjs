import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { parseBomTextLines, parseLcscQrPayload } from '../src/lib/lcscQrParser.ts';
import { WarehouseStore } from '../server/warehouseStore.ts';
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
