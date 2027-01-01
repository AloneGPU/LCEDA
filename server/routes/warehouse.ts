import type express from 'express';
import QRCode from 'qrcode';
import { getLanUrls, WarehouseStore, type WarehouseLog } from '../warehouseStore.ts';
import { fetchLcscPartMeta, type EnrichedPartMeta } from '../warehouseEnricher.ts';

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

interface SseClient {
  id: number;
  kind: 'pc' | 'mobile';
  res: express.Response;
}

export function registerWarehouseRoutes(
  app: express.Express,
  options?: {
    store?: WarehouseStore;
    getPort?: () => number;
    getHttpsPort?: () => number | null;
    enrichPart?: (code: string) => Promise<EnrichedPartMeta | null>;
  }
): { store: WarehouseStore } {
  const store = options?.store ?? new WarehouseStore();
  const enrichPart = options?.enrichPart ?? fetchLcscPartMeta;
  const inflightEnrich = new Set<string>();
  const clients = new Set<SseClient>();
  let nextClientId = 1;

  const enrichSingle = async (code: string): Promise<boolean> => {
    const key = code.trim().toUpperCase();
    if (!key || inflightEnrich.has(key)) return false;
    inflightEnrich.add(key);
    try {
      const timeoutGuard = new Promise<null>((resolve) => {
        const t = setTimeout(() => resolve(null), 12_000);
        t.unref?.();
      });
      const meta = await Promise.race([enrichPart(key), timeoutGuard]);
      if (!meta) return false;
      const updated = store.applyEnrichment(key, meta);
      if (updated) {
        broadcast({ type: 'item_enrich', lcscPart: key, source: 'system' });
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      inflightEnrich.delete(key);
    }
  };

  const clientCounts = () => {
    let pc = 0;
    let mobile = 0;
    for (const c of clients) {
      if (c.kind === 'mobile') mobile++;
      else pc++;
    }
    return { pc, mobile };
  };

  const broadcast = (lastEvent?: { type: string; log?: WarehouseLog; lcscPart?: string; source?: string }) => {
    const payload = JSON.stringify({
      snapshot: store.getSnapshot(),
      online: clientCounts(),
      lastEvent: lastEvent ?? null,
    });
    for (const c of clients) {
      try {
        c.res.write(`event: warehouse_update\ndata: ${payload}\n\n`);
      } catch {
        clients.delete(c);
      }
    }
  };

  // Heartbeat to keep LAN mobile SSE connections alive
  const hb = setInterval(() => {
    for (const c of clients) {
      try {
        c.res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        clients.delete(c);
      }
    }
  }, 25_000);
  hb.unref();

  const extractToken = (req: express.Request): string => {
    const h = req.get('x-warehouse-token');
    if (h) return h;
    const q = req.query.token;
    return typeof q === 'string' ? q : '';
  };

  const requireAuth = (req: express.Request, res: express.Response): boolean => {
    if (isLoopbackAddress(req.socket.remoteAddress)) return true;
    const token = extractToken(req);
    if (store.verifyToken(token)) return true;
    res.status(401).json({ ok: false, error: '配对码无效或已重置，请重新扫描 PC 端二维码配对。' });
    return false;
  };

  const requireLocalOnly = (req: express.Request, res: express.Response): boolean => {
    if (isLoopbackAddress(req.socket.remoteAddress)) return true;
    res.status(403).json({ ok: false, error: '该操作仅限 PC 本机执行。' });
    return false;
  };

  const buildConnPayload = async (req: express.Request, token: string) => {
    const port = options?.getPort ? options.getPort() : (req.socket.localPort || Number(process.env.PORT || 3102));
    const httpsPort = options?.getHttpsPort ? options.getHttpsPort() : null;
    const httpUrls = getLanUrls(port, 'http');
    const activeUrls = httpsPort ? getLanUrls(httpsPort, 'https') : httpUrls;
    const pairUrl = `${activeUrls.primaryUrl}?token=${encodeURIComponent(token)}`;
    const httpPairUrl = `${httpUrls.primaryUrl}?token=${encodeURIComponent(token)}`;
    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(pairUrl, { margin: 1, width: 220 });
    } catch {
      qrDataUrl = '';
    }
    return {
      ok: true,
      port,
      httpsPort,
      httpsEnabled: Boolean(httpsPort),
      pairingToken: token,
      primaryUrl: activeUrls.primaryUrl,
      pairUrl,
      httpPairUrl,
      allUrls: activeUrls.allUrls.map((u) => `${u}?token=${encodeURIComponent(token)}`),
      qrDataUrl,
      online: clientCounts(),
    };
  };

  app.get('/api/warehouse/https-info', (_req, res) => {
    const httpsPort = options?.getHttpsPort ? options.getHttpsPort() : null;
    res.json({ ok: true, httpsPort, httpsEnabled: Boolean(httpsPort) });
  });

  app.get('/api/warehouse/connection-info', async (req, res) => {
    if (!requireLocalOnly(req, res)) return;
    res.json(await buildConnPayload(req, store.getPairingToken()));
  });

  app.post('/api/warehouse/rotate-token', async (req, res) => {
    if (!requireLocalOnly(req, res)) return;
    const token = store.rotateToken();
    // Kick existing mobile SSE clients so they must re-pair
    for (const c of clients) {
      if (c.kind === 'mobile') {
        try {
          c.res.write(`event: auth_reset\ndata: {}\n\n`);
          c.res.end();
        } catch {
          // ignore
        }
        clients.delete(c);
      }
    }
    broadcast({ type: 'token_rotated', source: 'pc' });
    res.json(await buildConnPayload(req, token));
  });

  app.get('/api/warehouse/verify-token', (req, res) => {
    if (isLoopbackAddress(req.socket.remoteAddress)) {
      return res.json({ ok: true, connected: true, local: true });
    }
    const ok = store.verifyToken(extractToken(req));
    res.status(ok ? 200 : 401).json({ ok, connected: ok, local: false });
  });

  app.get('/api/warehouse/snapshot', (req, res) => {
    if (!requireAuth(req, res)) return;
    res.json({ ok: true, snapshot: store.getSnapshot(), online: clientCounts() });
  });

  app.get('/api/warehouse/events', (req, res) => {
    if (!requireAuth(req, res)) return;
    const kind: 'pc' | 'mobile' = req.query.client === 'mobile' ? 'mobile' : 'pc';
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const client: SseClient = { id: nextClientId++, kind, res };
    clients.add(client);
    res.write(
      `event: warehouse_update\ndata: ${JSON.stringify({
        snapshot: store.getSnapshot(),
        online: clientCounts(),
        lastEvent: null,
      })}\n\n`
    );
    broadcast({ type: 'presence' });

    req.on('close', () => {
      clients.delete(client);
      broadcast({ type: 'presence' });
    });
  });

  app.post('/api/warehouse/scan', (req, res) => {
    if (!requireAuth(req, res)) return;
    const body = (req.body || {}) as Record<string, unknown>;
    const source: 'mobile' | 'pc' =
      body.source === 'mobile' || !isLoopbackAddress(req.socket.remoteAddress) ? 'mobile' : 'pc';
    const result = store.applyScanOrAdjust({
      rawQr: typeof body.rawQr === 'string' ? body.rawQr : undefined,
      lcscPart: typeof body.lcscPart === 'string' ? body.lcscPart : undefined,
      action: body.action === 'out' || body.action === 'set' ? body.action : 'in',
      quantity: typeof body.quantity === 'number' ? body.quantity : undefined,
      mpn: typeof body.mpn === 'string' ? body.mpn : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
      value: typeof body.value === 'string' ? body.value : undefined,
      package: typeof body.package === 'string' ? body.package : undefined,
      manufacturer: typeof body.manufacturer === 'string' ? body.manufacturer : undefined,
      location: typeof body.location === 'string' ? body.location : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      orderNo: typeof body.orderNo === 'string' ? body.orderNo : undefined,
      batchNo: typeof body.batchNo === 'string' ? body.batchNo : undefined,
      source,
      forceDuplicate: Boolean(body.forceDuplicate),
    });
    if (result.ok) {
      broadcast({ type: 'scan', log: result.log, lcscPart: result.item?.lcscPart, source });
      // Non-blocking background enrichment so scanning stays instant while filling Chinese device names/specs
      if (result.item && (!result.item.category || !result.item.enrichedAt)) {
        void enrichSingle(result.item.lcscPart);
      }
      return res.json({ ...result, snapshot: store.getSnapshot(), online: clientCounts() });
    }
    res.status(result.duplicateWarning ? 409 : 400).json(result);
  });

  app.patch('/api/warehouse/items/:code', (req, res) => {
    if (!requireAuth(req, res)) return;
    const body = (req.body || {}) as Record<string, unknown>;
    const source: 'mobile' | 'pc' = !isLoopbackAddress(req.socket.remoteAddress) ? 'mobile' : 'pc';
    const result = store.updateItemMeta(
      req.params.code,
      {
        mpn: typeof body.mpn === 'string' ? body.mpn : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
        value: typeof body.value === 'string' ? body.value : undefined,
        package: typeof body.package === 'string' ? body.package : undefined,
        manufacturer: typeof body.manufacturer === 'string' ? body.manufacturer : undefined,
        location: typeof body.location === 'string' ? body.location : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        quantity: typeof body.quantity === 'number' ? body.quantity : undefined,
      },
      source
    );
    if (result.ok) {
      broadcast({ type: 'item_update', lcscPart: result.item?.lcscPart, source });
      return res.json({ ...result, snapshot: store.getSnapshot(), online: clientCounts() });
    }
    res.status(400).json(result);
  });

  app.delete('/api/warehouse/items/:code', (req, res) => {
    if (!requireLocalOnly(req, res)) return;
    const result = store.deleteItem(req.params.code);
    if (result.ok) {
      broadcast({ type: 'item_delete', lcscPart: req.params.code.toUpperCase(), source: 'pc' });
      return res.json({ ...result, snapshot: store.getSnapshot(), online: clientCounts() });
    }
    res.status(404).json(result);
  });

  app.post('/api/warehouse/undo/:logId', (req, res) => {
    if (!requireAuth(req, res)) return;
    const source: 'mobile' | 'pc' = !isLoopbackAddress(req.socket.remoteAddress) ? 'mobile' : 'pc';
    const result = store.undoLog(req.params.logId, source);
    if (result.ok) {
      broadcast({ type: 'undo', log: result.log, lcscPart: result.item?.lcscPart, source });
      return res.json({ ...result, snapshot: store.getSnapshot(), online: clientCounts() });
    }
    res.status(400).json(result);
  });

  app.post('/api/warehouse/bom-sync', (req, res) => {
    if (!requireLocalOnly(req, res)) return;
    const result = store.syncActiveBom(req.body || {});
    if (result.ok) {
      broadcast({ type: 'bom_sync', source: 'pc' });
      return res.json({ ...result, snapshot: store.getSnapshot(), online: clientCounts() });
    }
    res.status(400).json(result);
  });

  app.post('/api/warehouse/enrich', async (req, res) => {
    if (!requireLocalOnly(req, res)) return;
    const body = (req.body || {}) as { codes?: unknown; force?: unknown };
    const force = Boolean(body.force);
    const requestedCodes = Array.isArray(body.codes) && body.codes.length > 0
      ? Array.from(new Set(body.codes.map((c) => String(c ?? '').trim().toUpperCase()).filter((c) => /^C[1-9]\d{0,14}$/.test(c))))
      : store.getItemsNeedingEnrichment(force);

    const enrichedCodes: string[] = [];
    const failedCodes: string[] = [];
    const concurrency = 4;
    let cursor = 0;

    const worker = async () => {
      while (cursor < requestedCodes.length) {
        const idx = cursor++;
        const code = requestedCodes[idx];
        const ok = await enrichSingle(code);
        if (ok) enrichedCodes.push(code);
        else failedCodes.push(code);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, requestedCodes.length) }, () => worker())
    );

    res.json({
      ok: true,
      totalRequested: requestedCodes.length,
      enrichedCount: enrichedCodes.length,
      enrichedCodes,
      failedCodes,
      snapshot: store.getSnapshot(),
      online: clientCounts(),
    });
  });

  app.post('/api/warehouse/import', (req, res) => {
    if (!requireLocalOnly(req, res)) return;
    const result = store.importItems(req.body || {});
    if (result.ok) {
      broadcast({ type: 'import', source: 'pc' });
      return res.json({ ...result, snapshot: store.getSnapshot(), online: clientCounts() });
    }
    res.status(400).json(result);
  });

  return { store };
}
