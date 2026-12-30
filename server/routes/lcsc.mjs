import { randomBytes, createHash } from 'node:crypto';
import { MallError, parseItems, queryMall, resource } from '../lcscClient.mjs';

const issuer = 'https://passport.jlc.com';
const prefix = '/api/lcsc';
const random = () => randomBytes(32).toString('base64url');
const minute = 60000;

export function registerLcsc(app, request = fetch) {
  const sessions = new Map();
  const clients = new Map();
  const timer = setInterval(() => {
    for (const [key, session] of sessions) if (session.expires <= Date.now()) sessions.delete(key);
  }, minute);
  timer.unref();

  function clientFor(redirect) {
    if (!clients.has(redirect)) {
      const registration = request(issuer + '/oauth/register', {
        method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_name: 'LCEDA Co-Design Workbench',
          redirect_uris: [redirect], response_types: ['code'], grant_types: ['authorization_code'],
          scope: 'mcp:invoke', token_endpoint_auth_method: 'none' }),
      }).then(async r => {
        if (!r.ok) throw new MallError('嘉立创客户端注册失败（HTTP ' + r.status + '）。');
        const client = await r.json();
        if (!client.client_id) throw new MallError('嘉立创未返回客户端标识。');
        return client.client_id;
      }).catch(error => { clients.delete(redirect); throw error; });
      clients.set(redirect, registration);
    }
    return clients.get(redirect);
  }

  app.use(prefix, (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'" });
    const port = req.socket.localPort;
    const host = req.get('host');
    const origin = 'http://' + host;
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
        (req.method === 'POST' && req.get('origin') !== origin)) {
      return res.status(403).json({ error: '请通过本机工作台连接商城。' });
    }
    const cookie = 'lcsc_' + port;
    const sid = req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
    const session = sessions.get(sid);
    if (session && session.expires <= Date.now()) sessions.delete(sid);
    res.locals.mall = { sid, cookie, origin, session: sessions.get(sid) };
    next();
  });

  const route = handler => async (req, res) => {
    try { await handler(req, res, res.locals.mall); }
    catch (error) {
      const known = error instanceof MallError;
      res.status(known ? error.status : 502).json({ error: known ? error.message : '连接商城失败，请检查网络后重试。' });
    }
  };
  app.get(prefix + '/status', route(async (_req, res, { session }) => {
    res.json({ connected: Boolean(session?.token), pending: Boolean(session?.state || session?.exchanging),
      error: session?.error ?? null });
  }));

  app.post(prefix + '/connect', route(async (_req, res, { sid, cookie, origin }) => {
    const redirect = origin + prefix + '/callback';
    const client = await clientFor(redirect);
    const key = random(), verifier = random(), state = random();
    sessions.delete(sid);
    sessions.set(key, { client, redirect, state, verifier, expires: Date.now() + 15 * minute });
    res.cookie(cookie, key, { httpOnly: true, sameSite: 'lax', path: prefix });
    const params = new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: redirect,
      scope: 'mcp:invoke', resource, state, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    res.redirect(303, issuer + '/oauth/authorize?' + params);
  }));

  app.get(prefix + '/callback', route(async (req, res, { session }) => {
    if (!session?.state || req.query.state !== session.state || (req.query.iss && req.query.iss !== issuer)) {
      return res.status(400).type('text').send('授权窗口已过期或与当前浏览器不匹配，请返回工作台重新连接。');
    }
    const { verifier, client, redirect } = session;
    delete session.state;
    delete session.verifier;
    session.exchanging = true;
    try {
      if (req.query.error || typeof req.query.code !== 'string' || !req.query.code) {
        throw new MallError('未完成授权，可回到工作台重新连接。');
      }
      const r = await request(issuer + '/oauth/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: req.query.code,
          redirect_uri: redirect, client_id: client, code_verifier: verifier, resource }),
      });
      if (!r.ok) throw new MallError('商城授权未完成（HTTP ' + r.status + '），请重新连接。');
      const token = await r.json();
      if (!token.access_token || !/^bearer$/i.test(token.token_type)) throw new MallError('未收到有效的商城授权。');
      session.token = token.access_token;
      session.expires = Date.now() + Math.min(Number(token.expires_in) || 3600, 8 * 3600) * 1000;
    } catch (error) {
      session.error = error instanceof MallError ? error.message : '连接超时或失败，请回到工作台重试。';
    } finally { delete session.exchanging; }
    res.redirect(303, prefix + '/complete');
  }));
  app.get(prefix + '/complete', route(async (_req, res, { session }) => {
    res.type('text').send(session?.token ? '已连接立创商城。请关闭此页，返回工作台查看查询结果。'
      : session?.error || '连接已失效，请返回工作台重新连接。');
  }));

  app.post(prefix + '/disconnect', route(async (_req, res, { sid, cookie }) => {
    sessions.delete(sid);
    res.clearCookie(cookie, { path: prefix, httpOnly: true, sameSite: 'lax' });
    res.json({ connected: false });
  }));
  app.post(prefix + '/query', route(async (req, res, { session, sid }) => {
    if (!session?.token) throw new MallError('请先连接立创商城。', 401);
    if (session.busy) throw new MallError('本次查询尚未结束。', 409);
    const items = parseItems(req.body?.items);
    session.busy = true;
    try {
      const result = await queryMall(session.token, items, request);
      if (!sessions.has(sid)) throw new MallError('已断开连接。', 401);
      res.json(result);
    } catch (error) {
      if (error.status === 401) sessions.delete(sid);
      throw error;
    } finally { delete session.busy; }
  }));
}
