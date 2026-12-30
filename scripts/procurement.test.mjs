// Run with node --import tsx --test scripts/procurement.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import express from 'express';
import { reconcile, planFromExport } from '../server/procurement.mjs';

const bom = 'Quantity,Designator,Footprint,Supplier Part,Value\n1,LED1,TH,C100,red\n2,"LED2,LED3",TH,C200,red\n1,C1,0603,,100nF\n';
const pnp = 'Designator\tFootprint\tValue\tComment\nLED1\tTH\tred\t"line\n2"\nLED2\tTH\tred\t\nLED3\tTH\tred\t\nC1\t0603\t100nF\t\n';
const input = { boards: 45, spares: 5, inventory: { C100: 100, C300: 60 },
  byRef: { LED2: 'C100', LED3: 'C100', C1: 'C300' } };

test('合并同料后再扣库存，富余不能跨料抵扣', () => {
  const result = reconcile(bom, pnp, input);
  assert.deepEqual(result.quoteItems, [{ productCode: 'C100', quantity: 50 }]);
  assert.equal(result.perBoard, 4);
  assert.equal(result.totalBuy, 50);
  assert.equal(reconcile(bom, pnp, { ...input, spares: 0 }).totalBuy, 35);
  assert.equal(reconcile(bom, pnp, { ...input, boards: 1 }).totalBuy, 0);
});
test('未选型的器件不产生可询价清单，明确排除后可重新计算', () => {
  const pending = reconcile(bom, pnp, { ...input, byRef: {} });
  assert.equal(pending.status, 'needs_mapping');
  assert.equal(pending.totalBuy, null);
  assert.equal(pending.quoteItems, null);
  assert.equal(pending.unresolved[0].ref, 'C1');
  assert.deepEqual(reconcile(bom, pnp, { ...input, byRef: {}, exclude: ['C1'] }).quoteItems,
    [{ productCode: 'C200', quantity: 100 }]);
});
test('拒绝位号、数量、封装、库存和替代错误', async () => {
  for (const options of [{ boards: 0 }, { boards: 1.2 }, { spares: -1 }, { exclude: ['C1'] },
    { inventory: { C100: -1 } }, { byRef: { R99: 'C100' } }, { inventory: { c100: 1 } }, { spare: 5 }])
    assert.throws(() => reconcile(bom, pnp, { ...input, ...options }));
  assert.throws(() => reconcile(bom.replace('2,"', '3,"'), pnp, input), /数量/);
  assert.throws(() => reconcile(bom.replace('LED3', 'LED2'), pnp, input), /重复/);
  assert.throws(() => reconcile(bom, pnp.replace('LED1', 'LED3'), input), /重复/);
  assert.throws(() => reconcile(bom, pnp.replace('0603', '0805'), input), /封装/);
  assert.throws(() => reconcile(bom, pnp + 'R1\tTH\t1k\t\n', input), /额外/);
  await assert.rejects(planFromExport({ ...input, exportFolder: '../' }), /目录名/);
});
test('真实 stdio 初始化、发现、工具参数错误', () => {
  const messages = ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'].map((method, i) =>
    JSON.stringify({ jsonrpc: '2.0', id: i === 1 ? undefined : i, method,
      params: i === 3 ? { name: 'lceda_plan_restock', arguments: {} } : {} }));
  const child = spawnSync(process.execPath, ['scripts/collect-procurement.mjs', '--stdio'],
    { encoding: 'utf8', input: messages.join('\n') + '\n' });
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, 3);
  assert.equal(replies[0].result.serverInfo.name, 'lceda-procurement');
  assert.equal(replies[1].result.tools[0].name, 'lceda_plan_restock');
  assert.equal(replies[2].result.isError, true);
});

test('隔离 HTTP 任务历史、导出失败状态和审查证据', async t => {
  const cwd = process.cwd();
  const temp = await mkdtemp(join(tmpdir(), 'lceda-job-test-'));
  const dir = join(temp, 'data', 'engine');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'jobs.json'), JSON.stringify({ jobs: [
    { id: 'existing', status: 'completed', createdAt: '2025-01-01', logs: [] },
  ] }));
  process.chdir(temp);
  t.after(() => process.chdir(cwd));
  const { registerJobsAndExportRoutes } = await import('../server/routes/jobsAndExport.ts');
  const app = express();
  app.use(express.json());
  registerJobsAndExportRoutes(app, {
    executeSyncProjectJob: async () => ({ ok: true }),
    exportManufacture: async ({ types }) => ({
      ok: !types.includes('pnp'), artifacts: types.map(kind => ({ kind, ok: true })),
      bomCheck: { ok: true }, pnpCheck: { ok: true },
      mfgGate: { ok: !types.includes('pnp'), issues: types.includes('pnp') ? ['位号不匹配'] : [] },
    }),
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, body) => fetch(base + url, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const enqueue = async types => {
    const job = await (await post('/api/jobs/export-manufacture', { types })).json();
    for (let i = 0; i < 100; i++) {
      const poll = await (await fetch(base + job.pollUrl)).json();
      if (['completed', 'failed'].includes(poll.job.status)) return poll.job;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('job timed out');
  };
  const failed = await enqueue(['bom', 'pnp']);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /位号不匹配/);
  assert.equal((await fetch(base + '/api/jobs/existing')).status, 200);
  const ok = await enqueue(['bom']);
  assert.equal(ok.status, 'completed');
  assert.match(ok.result.mfgGate.summary, /未检查 Gerber/);
  assert.equal((await post('/api/export/manufacture', { types: ['gerber'] })).status, 500);
  assert.equal((await post('/api/jobs/export-manufacture', { types: [] })).status, 400);
  assert.equal((await post('/api/v1/tools/plan-restock', { exportFolder:'..' })).status, 400);
  const review = await (await post('/api/review/pre-tapeout', { includeLiveBoard: false })).json();
  assert.equal(review.liveStatus, 'skipped');
  assert.equal(review.verified, false);
});
