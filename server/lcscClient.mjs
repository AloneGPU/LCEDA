// LCSC's read-only batch tool. Never forward client-supplied RPC names or upstream envelopes.
export const resource = 'https://agent.szlcsc.com/mcp';
const protocol = '2025-06-18';
const batchTool = 'get_component_details_list';
const singleTool = 'get_component_detail';

export class MallError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function parseItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 100) {
    throw new MallError('每次请输入 1 至 100 行料号。', 400);
  }
  const merged = new Map();
  for (const item of items) {
    const code = String(item?.productCode ?? '').trim().toUpperCase();
    const quantity = item?.quantity;
    const total = (merged.get(code) || 0) + quantity;
    if (!/^C[1-9]\d{0,14}$/.test(code) || !Number.isSafeInteger(quantity) || quantity < 1 || total > 999999999) {
      throw new MallError('请检查立创 C 码和正整数数量。', 400);
    }
    merged.set(code, total);
  }
  return Array.from(merged, ([productCode, quantity]) => ({ productCode, quantity }));
}

const num = n => typeof n === 'number' || (typeof n === 'string' && /^\d+(\.\d+)?$/.test(n)) ? Number(n) : NaN;
const positiveInt = n => Number.isSafeInteger(num(n)) && num(n) > 0 ? num(n) : null;
const normCode = v => String(v ?? '').trim().toUpperCase();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function productUrl(value) {
  try {
    const u = new URL(value);
    if (u.origin !== 'https://item.szlcsc.com' || u.username || u.password) return null;
    u.searchParams.set('asst', 'lcsc_agent');
    return u.href;
  } catch { return null; }
}

function unwrapRecord(value) {
  if (!value || typeof value !== 'object') return null;
  const inner = value.productVO ?? value.productVo ?? value.product_vo
    ?? value.productRecord ?? value.product_record
    ?? value.result?.productVO ?? value.result?.productRecord
    ?? value.data?.productVO ?? value.data?.productRecord
    ?? value.detail ?? value.data ?? value.result ?? value;
  if (inner && typeof inner === 'object') {
    return inner.productVO ?? inner.productVo ?? inner.productRecord ?? inner;
  }
  return value;
}

function recordCode(row, outer) {
  return normCode(
    row?.productCode ?? row?.product_code ?? row?.code ?? row?.sku
    ?? outer?.productCode ?? outer?.product_code ?? outer?.code ?? outer?.sku
  );
}

function extractPayloads(result) {
  const out = [];
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    out.push(result.structuredContent);
  }
  for (const part of result?.content || []) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue;
    try {
      const parsed = JSON.parse(part.text);
      if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch { /* Non-JSON instructions are not product data. */ }
  }
  return out;
}

function findBatchBody(payloads) {
  for (const p of payloads) {
    const c = p.result ?? p.data ?? p;
    if (Array.isArray(c)) return { items: c };
    if (c && typeof c === 'object') {
      if (Array.isArray(c.items)) return c;
      if (Array.isArray(c.list)) return { ...c, items: c.list };
      if (Array.isArray(c.records)) return { ...c, items: c.records };
    }
  }
  return null;
}

function extractSingleRecord(result, expectedCode) {
  const payloads = extractPayloads(result);
  for (const p of payloads) {
    const body = p.result ?? p.data ?? p;
    if (!body || typeof body !== 'object') continue;
    const candidate = unwrapRecord(body);
    if (candidate && typeof candidate === 'object') {
      const code = recordCode(candidate, body) || expectedCode;
      const hasProductFields = Boolean(
        candidate.productModel ?? candidate.lightProductModel ?? candidate.product_model ?? candidate.model ?? candidate.productName
        ?? candidate.stockStatus ?? candidate.stock_status ?? candidate.stock
        ?? candidate.validStockNumber ?? candidate.stockNumber ?? candidate.stock_number ?? candidate.localStockNumber
        ?? candidate.productPriceList ?? candidate.product_price_list ?? candidate.priceList ?? candidate.prices
      );
      if (code === expectedCode && hasProductFields) return candidate;
    }
  }
  const shape = payloads[0] ? Object.keys(payloads[0]).slice(0, 12) : [];
  console.warn('[lcscClient] singleTool returned unrecognized shape:', JSON.stringify(shape));
  return null;
}

function pickArgKey(toolDef, candidates, fallback) {
  const props = toolDef?.inputSchema?.properties;
  if (!props || typeof props !== 'object') return fallback;
  const keys = Object.keys(props);
  for (const c of candidates) {
    if (keys.includes(c)) return c;
  }
  return fallback;
}

function quote(item, row) {
  const min = positiveInt(row.minBuyNumber ?? row.min_buy_number ?? row.minPacketNumber ?? row.minOrderQty);
  const multiple = positiveInt(row.theRatio ?? row.the_ratio ?? row.split ?? row.multiple);
  const minimum = min || multiple ? Math.max(min || 1, multiple || 1) : null;
  const quantity = Math.ceil(Math.max(item.quantity, minimum || 1) / (multiple || 1)) * (multiple || 1);
  const rawPrices = row.productPriceList ?? row.product_price_list ?? row.priceList ?? row.prices;
  const tiers = (Array.isArray(rawPrices) ? rawPrices : [])
    .filter(t => {
      const p = num(t?.productPrice ?? t?.product_price ?? t?.rmbPrice ?? t?.currencyPrice ?? t?.price);
      return p > 0 && Number.isFinite(p);
    })
    .map(t => ({
      start: positiveInt(t.startPurchasedNumber ?? t.start_purchased_number ?? t.startNumber ?? t.ladder),
      end: positiveInt(t.endPurchasedNumber ?? t.end_purchased_number ?? t.endNumber),
      price: num(t.productPrice ?? t.product_price ?? t.rmbPrice ?? t.currencyPrice ?? t.price),
    }))
    .sort((a, b) => (b.start ?? 0) - (a.start ?? 0));
  if (!tiers.length) {
    const scalarPrice = num(row.productPrice ?? row.minPrice ?? row.price);
    if (scalarPrice > 0 && Number.isFinite(scalarPrice)) {
      tiers.push({ start: minimum || 1, end: null, price: scalarPrice });
    }
  }
  const applicable = tiers.find(t => t.start && quantity >= t.start && (!t.end || quantity <= t.end));
  const tier = applicable ?? tiers[0];
  let stock = typeof (row.stockStatus ?? row.stock_status ?? row.stock) === 'string'
    ? String(row.stockStatus ?? row.stock_status ?? row.stock).trim().slice(0, 24)
    : '';
  if (!stock) {
    const sn = num(row.validStockNumber ?? row.stockNumber ?? row.stock_number ?? row.localStockNumber ?? row.stock);
    if (Number.isFinite(sn) && sn >= 0) {
      stock = sn === 0 ? '无货' : `现货 ${Math.floor(sn)}`;
    }
  }
  const model = row.productModel ?? row.lightProductModel ?? row.product_model ?? row.model ?? row.productName ?? '';
  const pkg = row.encapsulationModel ?? row.encapStandard ?? row.productStandard ?? row.encapsulation_model ?? row.package ?? '';
  const urlVal = row.productUrl ?? row.product_url ?? row.url;
  const prodId = positiveInt(row.productId);
  const url = productUrl(urlVal) ?? (prodId ? `https://item.szlcsc.com/${prodId}.html?asst=lcsc_agent` : null);
  const price = tier?.price ?? null;
  if (price === null && !stock) {
    console.warn('[lcscClient] matched record missing price & stock, keys:', JSON.stringify(Object.keys(row).slice(0, 20)));
  }
  return {
    ...item,
    model: String(model).slice(0, 120),
    package: String(pkg).slice(0, 100),
    url,
    minimum,
    multiple,
    orderQuantity: quantity,
    stock: stock || null,
    price,
    tierStart: tier?.start ?? null,
    tierEnd: tier?.end ?? null,
    subtotal: applicable && stock !== '无货' ? Math.round((quantity * applicable.price + Number.EPSILON) * 100) / 100 : null,
  };
}

export function normalizeBatch(result, requested) {
  const payloads = extractPayloads(result);
  const body = findBatchBody(payloads);
  if (!body) {
    const keys = payloads[0] ? Object.keys(payloads[0]).slice(0, 12) : [];
    console.warn('[lcscClient] batchTool unrecognized payload keys:', JSON.stringify(keys));
    throw new MallError('商城未返回可识别的商品列表，请稍后重试。');
  }
  const records = new Map();
  const itemErrors = new Map();
  for (const value of body.items) {
    const row = unwrapRecord(value);
    const code = recordCode(row, value);
    if (value && typeof value === 'object' && (value.error || value.message)) {
      if (code) itemErrors.set(code, String(value.error ?? value.message).slice(0, 80));
    }
    if (row && code && typeof row === 'object') {
      records.set(code, row);
    }
  }
  const missingSet = new Set(
    (Array.isArray(body.missingProductCodes) ? body.missingProductCodes
      : Array.isArray(body.missing_product_codes) ? body.missing_product_codes : []).map(normCode)
  );
  const failedSet = new Set(
    (Array.isArray(body.failedProductCodes) ? body.failedProductCodes
      : Array.isArray(body.failed_product_codes) ? body.failed_product_codes : []).map(normCode)
  );
  let shapeNote = '';
  if (records.size === 0 && body.items.length > 0) {
    const bodyKeys = Object.keys(body).slice(0, 12);
    const first = body.items[0];
    const firstKeys = first && typeof first === 'object' ? Object.keys(first).slice(0, 12) : [typeof first];
    console.warn('[lcscClient] batchTool items matched 0 codes:', JSON.stringify({ bodyKeys, firstKeys }));
    shapeNote = `（返回键: ${firstKeys.slice(0, 4).join(',')}）`;
  }
  const bodyMsg = typeof body.message === 'string' && body.message.trim() ? body.message.trim().slice(0, 60) : '';

  return requested.map(item => {
    const code = normCode(item.productCode);
    const row = records.get(code);
    if (row) return quote(item, row);
    if (missingSet.has(code)) return { ...item, error: '未找到料号' };
    if (failedSet.has(code)) return { ...item, error: '未取得详情' };
    if (itemErrors.has(code)) return { ...item, error: itemErrors.get(code) };
    if (bodyMsg) return { ...item, error: bodyMsg };
    if (shapeNote) return { ...item, error: `未取得详情${shapeNote}` };
    return { ...item, error: '未取得详情' };
  });
}

async function rpcMessage(response, id) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return response.json();
  let buffer = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop();
    for (const event of events) {
      const data = event.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5).trimStart()).join('\n');
      if (!data) continue;
      const message = JSON.parse(data);
      if (message.id === id) return message;
    }
  }
  throw new MallError('商城返回流已中断，请重新查询。');
}

export async function queryMall(token, items, request = fetch) {
  let session, counter = 0, version = protocol;
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : ++counter;
    const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token };
    if (session) headers['Mcp-Session-Id'] = session;
    if (method !== 'initialize') headers['MCP-Protocol-Version'] = version;
    const res = await request(resource, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
      headers, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    if (res.status === 401) throw new MallError('商城授权已失效，请重新连接。', 401);
    if (res.status === 429) throw new MallError('商城查询过于频繁，请稍后重试。', 429);
    if (!res.ok) throw new MallError('商城暂时无法响应（HTTP ' + res.status + '）。');
    if (notify) { await res.body?.cancel(); return; }
    if (method === 'initialize') session = res.headers.get('mcp-session-id');
    const msg = await rpcMessage(res, id);
    if (msg.id !== id || msg.error || !msg.result || msg.result.isError) {
      throw new MallError('商城未完成 ' + method + '，请检查授权范围或稍后重试。');
    }
    return msg.result;
  }
  const init = await rpc('initialize', { protocolVersion: protocol, capabilities: {},
    clientInfo: { name: 'lceda-codesign-workbench', version: '1.0.0' }, skill_version: '1.1.12' });
  version = init.protocolVersion || version;
  await rpc('notifications/initialized', {}, true);
  const tools = await rpc('tools/list', {});
  const batchDef = tools.tools?.find(t => t.name === batchTool);
  const singleDef = tools.tools?.find(t => t.name === singleTool);
  if (!batchDef) throw new MallError('当前商城授权未提供批量商品详情查询。');

  const batchArgKey = pickArgKey(batchDef, ['product_codes', 'productCodes', 'codes', 'skus'], 'product_codes');
  const singleArgKey = pickArgKey(singleDef, ['product_code', 'productCode', 'code', 'sku'], 'product_code');

  const rows = [];
  for (let i = 0; i < items.length; i += 10) {
    if (i > 0) await sleep(150);
    const batch = items.slice(i, i + 10);
    const result = await rpc('tools/call', {
      name: batchTool,
      arguments: { [batchArgKey]: batch.map(r => r.productCode) },
    });
    rows.push(...normalizeBatch(result, batch));
  }

  // Fallback: retry rows with '未取得详情' via single-item tool when available
  if (singleDef) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row?.error || !row.error.startsWith('未取得详情')) continue;
      try {
        const sRes = await rpc('tools/call', {
          name: singleTool,
          arguments: { [singleArgKey]: row.productCode },
        });
        const rec = extractSingleRecord(sRes, normCode(row.productCode));
        if (rec) {
          rows[i] = quote({ productCode: row.productCode, quantity: row.quantity }, rec);
        }
      } catch (err) {
        if (err instanceof MallError && err.status === 401) throw err;
        console.warn('[lcscClient] singleTool fallback failed for', row.productCode, err?.message || err);
      }
    }
  }

  return { queriedAt: new Date().toISOString(), rows };
}
