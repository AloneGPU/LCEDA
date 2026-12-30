import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = 'http://127.0.0.1:3102';

test('catalog discovers designs/TideBot/enclosure with full assembly metadata', async () => {
  const resp = await fetch(`${BASE}/api/cad/catalog`);
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.ok, true);
  assert.ok(Array.isArray(data.models));
  const tide = data.models.find((m) => m.sourcePath === 'designs/TideBot/enclosure');
  assert.ok(tide, 'Expected designs/TideBot/enclosure in catalog');
  assert.equal(tide.id, 'ws-TideBot-enclosure');
  assert.equal(tide.source, 'workspace_agent');
  assert.equal(tide.operation, 'agent_assembly');
  assert.deepEqual(tide.size, [59.6, 65.59, 27.4]);
  assert.equal(tide.assembly.hasBase, true);
  assert.equal(tide.assembly.hasLid, true);
  assert.equal(tide.assembly.hasPreview, true);
  assert.equal(tide.assembly.hasStep, true);
  assert.ok(tide.files.includes('base.stl'));
  assert.ok(tide.files.includes('lid.stl'));
  assert.ok(tide.files.includes('spec.json'));
});

test('public tool endpoint enclosure-catalog mirrors cad catalog', async () => {
  const resp = await fetch(`${BASE}/api/v1/tools/enclosure-catalog`);
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.ok, true);
  assert.ok(data.models.some((m) => m.id === 'ws-TideBot-enclosure'));
});

test('binary STL download serves valid base.stl and lid.stl', async () => {
  for (const name of ['base.stl', 'lid.stl', 'preview.stl']) {
    const resp = await fetch(`${BASE}/api/cad/ws-TideBot-enclosure/${name}`);
    assert.equal(resp.status, 200, `${name} should return 200`);
    const ab = await resp.arrayBuffer();
    assert.ok(ab.byteLength > 84, `${name} too small`);
    const view = new DataView(ab);
    const tris = view.getUint32(80, true);
    assert.equal(84 + tris * 50, ab.byteLength, `${name} triangle count mismatch`);
  }
});

test('enclosure-sync rejects path traversal outside allowed dirs', async () => {
  const resp = await fetch(`${BASE}/api/v1/tools/enclosure-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory: '../../Windows/System32' }),
  });
  assert.equal(resp.status, 400);
  const data = await resp.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /安全限制/);
});

test('enclosure-sync broadcasts real-time SSE model_synced event', async () => {
  const controller = new AbortController();
  const sseResp = await fetch(`${BASE}/api/cad/events`, { signal: controller.signal });
  assert.equal(sseResp.status, 200);
  const reader = sseResp.body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  // Wait for initial connected event
  while (!buffer.includes('event: connected')) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  assert.ok(buffer.includes('event: connected'));

  // Trigger external main-agent sync
  const syncResp = await fetch(`${BASE}/api/v1/tools/enclosure-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      directory: 'designs/TideBot/enclosure',
      label: '主 Agent · TideBot 外壳',
    }),
  });
  assert.equal(syncResp.status, 200);
  const syncData = await syncResp.json();
  assert.equal(syncData.ok, true);
  assert.equal(syncData.model.id, 'ws-TideBot-enclosure');
  assert.ok(syncData.urls['base.stl']);

  // Verify SSE received model_synced event
  const deadline = Date.now() + 3000;
  while (!buffer.includes('event: model_synced') && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  controller.abort();
  assert.ok(buffer.includes('event: model_synced'), 'Expected SSE model_synced event');
  assert.ok(buffer.includes('ws-TideBot-enclosure'));
});
