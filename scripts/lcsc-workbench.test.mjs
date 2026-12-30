import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import express from 'express';
import { registerLcsc } from '../server/routes/lcsc.mjs';
import { normalizeBatch, queryMall, parseItems } from '../server/lcscClient.mjs';

test('只接受有效正整数，跨行合并相同 C 码', () => {
  const row = { productCode: 'C10', quantity: 50 };
  assert.deepEqual(parseItems([row, {...row, productCode:'c10'}]), [{...row, quantity:100}]);
  for (const bad of [null, [], [{}], [{...row, quantity:1.2}], [{...row, productCode:'invalid'}]])
    assert.throws(() => parseItems(bad));
});
test('按编号对应乱序结果，缺货与未命中档位不误算金额', () => {
  const product = {productCode:'C1',stockStatus:'充足',minBuyNumber:20,theRatio:10,
    productPriceList:[{ startPurchasedNumber:100, productPrice:0.1 }]};
  const payload = {result:{items:[{productRecord:{...product, productCode:'C2'}},
    {productRecord: product}, {productRecord:{...product,productCode:'C3',stockStatus:'无货'}}],
    missingProductCodes:['C4'],failedProductCodes:['C5']}};
  const items = [1,2,3,4,5].map(n => ({productCode:'C'+n, quantity:n===2 ? 10 : 101}));
  const rows = normalizeBatch({content:[{type:'text',text:JSON.stringify(payload)}]},items);
  assert.equal(rows[0].orderQuantity,110);
  assert.equal(rows[0].subtotal,11);
  assert.equal(rows[1].orderQuantity,20);
  assert.equal(rows[1].subtotal,null);
  assert.equal(rows[2].subtotal,null);
  assert.equal(rows[3].error,'未找到料号');
  assert.equal(rows[4].error,'未取得详情');
});

test('MCP JSON 与 SSE，按十项拆批，远端只接收编号', async () => {
  const calls = [];
  const request = async (url, opts) => {
    const { method,id,params } = JSON.parse(opts.body);
    assert.equal(url,'https://agent.szlcsc.com/mcp');
    if (method === 'initialize') return Response.json({id,result:{protocolVersion:'2025-06-18'}},
      {headers:{'mcp-session-id':'test-session'}});
    assert.equal(opts.headers['Mcp-Session-Id'],'test-session');
    if (method === 'notifications/initialized') return new Response(null,{status:202});
    if (method === 'tools/list') return Response.json({id,result:{tools:[{name:'get_component_details_list'}]}});
    assert.equal(params.name,'get_component_details_list');
    assert.deepEqual(Object.keys(params.arguments),['product_codes']);
    calls.push(params.arguments.product_codes);
    const result = {structuredContent:{items:params.arguments.product_codes.map(productCode => ({productCode, stockStatus:'有货'}))}};
    return new Response('event: message\r\ndata: '+JSON.stringify({id,result})+'\r\n\r\n',
      {headers:{'content-type':'text/event-stream'}});
  };
  const data = await queryMall('test',Array.from({length:11},(_,i)=>({productCode:'C'+(i+1),quantity:20})),request);
  assert.deepEqual(calls.map(c=>c.length),[10,1]);
  assert.equal(data.rows.length,11);
  assert.equal(data.rows.at(-1).stock,'有货');
});

test('OAuth 会话绑定、回调一次性、授权失效及本机断开', async t => {
  const app = express();
  app.use(express.json());
  let challenge, exchanges = 0;
  registerLcsc(app, async (url,opts) => {
    if (url.endsWith('/oauth/register')) return Response.json({client_id:'test-public'});
    if (url.endsWith('/oauth/token')) {
      exchanges++;
      assert.equal(createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),challenge);
      return Response.json({access_token:'test-only',token_type:'Bearer',expires_in:3600});
    }
    return new Response(null,{status:401});
  });
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const base = origin+'/api/lcsc';
  const init = {method:'POST', headers:{origin},redirect:'manual'};
  assert.equal((await fetch(base+'/connect',{...init,headers:{origin:'https://example.org'}})).status,403);
  const login = async () => {
    const start = await fetch(base+'/connect',init);
    assert.equal(start.status,303);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const auth = new URL(start.headers.get('location'));
    assert.equal(auth.origin,'https://passport.jlc.com');
    challenge = auth.searchParams.get('code_challenge');
    const cb = auth.searchParams.get('redirect_uri') + '?code=sample&state=' + auth.searchParams.get('state');
    const options = { headers:{cookie},redirect:'manual' };
    assert.equal((await fetch(cb)).status,400);
    assert.equal((await fetch(cb + 'bad',options)).status,400);
    assert.equal((await fetch(cb,options)).status,303);
    assert.equal((await fetch(cb,options)).status,400);
    assert.equal((await (await fetch(base+'/status',options)).json()).connected,true);
    assert.equal((await (await fetch(base+'/status')).json()).connected,false);
    return cookie;
  };
  let cookie = await login();
  const response = await fetch(base+'/query',{method:'POST',headers:{cookie,origin,'Content-Type':'application/json'},
    body:JSON.stringify({items:[{productCode:'C1',quantity:1}]})});
  assert.equal(response.status,401);
  assert.equal((await (await fetch(base+'/status',{headers:{cookie}})).json()).connected,false);
  cookie = await login();
  assert.equal((await fetch(base+'/disconnect',{...init,headers:{origin,cookie}})).status,200);
  assert.equal((await (await fetch(base+'/status',{headers:{cookie}})).json()).connected,false);
  assert.equal(exchanges,2);
});

test('兼容下划线与嵌套字段结构', () => {
  const payload = {
    data: {
      list: [{
        detail: {
          product_code: 'c19274408',
          product_model: 'SC7A20HTR',
          encapsulation_model: 'LGA-12',
          min_buy_number: 5,
          the_ratio: 5,
          stock_status: '有货',
          product_price_list: [{ start_purchased_number: 5, end_purchased_number: 49, product_price: 1.95 }],
        },
      }],
    },
  };
  const rows = normalizeBatch({ structuredContent: payload }, [{ productCode: 'C19274408', quantity: 1 }]);
  assert.equal(rows[0].error, undefined);
  assert.equal(rows[0].model, 'SC7A20HTR');
  assert.equal(rows[0].package, 'LGA-12');
  assert.equal(rows[0].orderQuantity, 5);
  assert.equal(rows[0].price, 1.95);
  assert.equal(rows[0].subtotal, 9.75);
});

test('批量接口 failedProductCodes 时自动降级单料补查', async () => {
  const called = [];
  const request = async (_url, opts) => {
    const { method, id, params } = JSON.parse(opts.body);
    if (method === 'initialize') return Response.json({ id, result: { protocolVersion: '2025-06-18' } });
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'tools/list') {
      return Response.json({
        id,
        result: {
          tools: [
            { name: 'get_component_details_list', inputSchema: { properties: { productCodes: { type: 'array' } } } },
            { name: 'get_component_detail', inputSchema: { properties: { productCode: { type: 'string' } } } },
          ],
        },
      });
    }
    called.push({ name: params.name, args: params.arguments });
    if (params.name === 'get_component_details_list') {
      return Response.json({ id, result: { structuredContent: { items: [], failedProductCodes: ['C3235556'] } } });
    }
    return Response.json({
      id,
      result: {
        structuredContent: {
          productCode: 'C3235556',
          productModel: 'LM66200DRLR',
          stockNumber: 1200,
          minBuyNumber: 1,
          theRatio: 1,
          productPriceList: [{ startPurchasedNumber: 1, productPrice: 3.2 }],
        },
      },
    });
  };
  const res = await queryMall('test', [{ productCode: 'C3235556', quantity: 2 }], request);
  assert.deepEqual(called, [
    { name: 'get_component_details_list', args: { productCodes: ['C3235556'] } },
    { name: 'get_component_detail', args: { productCode: 'C3235556' } },
  ]);
  assert.equal(res.rows[0].error, undefined);
  assert.equal(res.rows[0].model, 'LM66200DRLR');
  assert.equal(res.rows[0].stock, '现货 1200');
  assert.equal(res.rows[0].subtotal, 6.4);
});

test('兼容立创真实 productVO 结构（批量与单料包装）', async () => {
  const vo = {
    productId: 20603496,
    productCode: 'C19274408',
    productModel: 'SC7A20HTR',
    encapStandard: 'LGA-12',
    validStockNumber: 117975,
    minPacketNumber: 5,
    theRatio: 5,
    productPriceList: [{ startNumber: 5, endNumber: 49, rmbPrice: 1.95 }],
  };
  const batchRows = normalizeBatch(
    { structuredContent: { items: [{ productVO: vo, isMro: false }] } },
    [{ productCode: 'C19274408', quantity: 1 }]
  );
  assert.equal(batchRows[0].error, undefined);
  assert.equal(batchRows[0].model, 'SC7A20HTR');
  assert.equal(batchRows[0].package, 'LGA-12');
  assert.equal(batchRows[0].stock, '现货 117975');
  assert.equal(batchRows[0].orderQuantity, 5);
  assert.equal(batchRows[0].price, 1.95);
  assert.equal(batchRows[0].subtotal, 9.75);
  assert.equal(batchRows[0].url, 'https://item.szlcsc.com/20603496.html?asst=lcsc_agent');

  const request = async (_url, opts) => {
    const { method, id, params } = JSON.parse(opts.body);
    if (method === 'initialize') return Response.json({ id, result: { protocolVersion: '2025-06-18' } });
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'tools/list') {
      return Response.json({
        id,
        result: {
          tools: [
            { name: 'get_component_details_list', inputSchema: { properties: { product_codes: { type: 'array' } } } },
            { name: 'get_component_detail', inputSchema: { properties: { product_code: { type: 'string' } } } },
          ],
        },
      });
    }
    if (params.name === 'get_component_details_list') {
      return Response.json({ id, result: { structuredContent: { items: [], failedProductCodes: ['C19274408'] } } });
    }
    return Response.json({ id, result: { structuredContent: { code: 200, ok: true, result: { productVO: vo, isMro: false } } } });
  };
  const fallbackRes = await queryMall('test', [{ productCode: 'C19274408', quantity: 5 }], request);
  assert.equal(fallbackRes.rows[0].error, undefined);
  assert.equal(fallbackRes.rows[0].model, 'SC7A20HTR');
  assert.equal(fallbackRes.rows[0].subtotal, 9.75);
});
