// Independent workbench panel. Keep its DOM and styles outside of the React root.
(() => {
  const host = document.createElement('div');
  document.body.append(host);
  const view = host.attachShadow({ mode: 'open' });
  view.innerHTML = '<link rel="stylesheet" href="/lcsc-workbench.css">' + `
    <dialog aria-labelledby="lc-title">
      <header>
        <div class="brand"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 8 12 3l9 5v9l-9 5-9-5zM3 8l9 5 9-5M12 13v9M7.5 5.5l9 5"/></svg></div>
        <div><h2 id="lc-title">立创商城</h2><p>补购清单 · 价格与库存</p></div>
        <span id="state" role="status">检查连接中</span>
        <button id="disconnect" class="link" hidden>断开连接</button>
        <button id="close" aria-label="关闭商城">×</button>
      </header>
      <div class="body">
        <div class="bar">
          <strong id="count">待查清单</strong><span id="total"></span>
          <button id="edit" class="link">编辑清单</button>
        </div>
        <section id="editor">
          <label for="items">粘贴立创编号和数量，每行一项。也可以粘贴备料工具的 JSON 结果。</label>
          <textarea id="items" spellcheck="false" rows="6" placeholder="每行输入一个立创编号和补购数量"></textarea>
          <div class="actions"><button id="clear" class="link">清空</button><button id="preview">核对清单</button></div>
        </section>
        <div id="notice" role="alert" hidden></div>
        <div id="grid" hidden>
          <table><thead><tr><th>立创编号 / 型号</th><th>补购量</th><th>起订 / 倍数</th><th>建议订量</th><th>库存状态</th><th>单价 · 元</th><th>小计 · 元</th></tr></thead><tbody></tbody></table>
        </div>
        <div id="summary" hidden></div>
      </div>
      <footer>
        <div><p id="privacy">只查询商品编号，不上传项目文件，不创建订单。</p>
        <small>起售价不等于本次数量报价，库存状态不代表保证供货。</small></div>
        <form action="/api/lcsc/connect" method="post" target="_blank" rel="noopener">
          <button id="connect" class="primary" disabled>连接商城并查询 ↗</button>
        </form>
        <button id="query" class="primary" hidden>查询价格和库存</button>
      </footer>
    </dialog>`;
  const $ = sel => view.querySelector(sel);
  const dialog = $('dialog'), editor = $('#items'), state = $('#state');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '立创商城';
  button.title = '查询价格与库存';
  button.className = 'mall-tab';
  function mount() {
    const header = document.querySelector('#root header');
    if (!header) return;
    const nav = header.querySelector('nav');
    if (nav) {
      if (button.parentElement !== nav) nav.append(button);
    } else if (button.parentElement !== header) header.insertBefore(button, header.lastElementChild);
  }
  new MutationObserver(mount).observe(document.getElementById('root'), {childList:true,subtree:true});
  mount();
  const storeKey = 'lcsc-quote-items.v1';
  let connected = false, checking = false, items = [], pending = false, poll, timeout, run = 0;
  function message(text) {
    $('#notice').hidden = !text;
    $('#notice').textContent = text;
  }
  async function api(path, body) {
    const response = await fetch('/api/lcsc/' + path, body ? {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    } : {cache:'no-store'});
    if (!response.headers.get('Content-Type')?.includes('json')) throw Error('未连接商城后端，请检查工作台服务。');
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 401) status(false);
      throw Error(data.error || '请求失败，请重试。');
    }
    return data;
  }
  function status(ok) {
    connected = ok;
    state.textContent = ok ? '已连接' : pending ? '等待授权' : '未连接';
    state.classList.toggle('online', ok);
    $('#disconnect').hidden = !ok;
    $('#connect').hidden = ok;
    $('#query').hidden = !ok;
    $('#connect').disabled = pending;
  }
  function readItems() {
    const text = editor.value.trim();
    if (!text) throw Error('请先填写料号和补购数量。');
    let rows;
    if (/^[{[]/.test(text)) {
      let data;
      try { data = JSON.parse(text); } catch { throw Error('请粘贴完整的 JSON 清单。'); }
      rows = Array.isArray(data) ? data : data.quoteItems;
      if (!Array.isArray(rows)) throw Error('请先处理备料表中未映射的料号。');
    } else {
      rows = text.split(/\r?\n/).filter(s => s.trim()).map(line => {
        const cells = line.trim().split(/[\s,，;；]+/);
        return { productCode:cells[0], quantity:cells.length === 2 ? Number(cells[1]) : NaN };
      });
    }
    const grouped = new Map();
    if (!rows.length || rows.length > 100) throw Error('请提供 1 至 100 行有效的料号和数量。');
    rows.forEach((row,i) => {
      const code = String(row?.productCode ?? '').toUpperCase().trim();
      const qty = row?.quantity;
      if (!/^C[1-9]\d{0,14}$/.test(code) || !Number.isSafeInteger(qty) || qty < 1 ||
          (grouped.get(code) || 0) + qty > 999999999) throw Error('第 ' + (i + 1) + ' 行需要 C 码和正整数数量。');
      grouped.set(code, (grouped.get(code) || 0) + qty);
    });
    return [...grouped].map(([productCode, quantity]) => ({productCode, quantity}));
  }
  function render(rows, time) {
    const body = $('tbody');
    body.replaceChildren();
    $('#grid').hidden = false;
    $('#count').textContent = rows.length + ' 种物料';
    $('#total').textContent = '补购 ' + rows.reduce((sum,r)=>sum+r.quantity,0).toLocaleString('zh-CN') + ' 件';
    let priced = 0, sum = 0;
    for (const r of rows) {
      const tr = body.insertRow();
      function cell(text) {
        const td = tr.insertCell();
        td.textContent = text ?? '—';
        return td;
      }
      const code = cell('');
      const name = document.createElement(r.url ? 'a' : 'strong');
      name.textContent = r.productCode;
      if (r.url) { name.href = r.url; name.target = '_blank'; name.rel = 'noopener noreferrer'; }
      code.append(name);
      if (r.model) {
        const sub = document.createElement('small'); sub.textContent = r.model; sub.title = r.package || ''; code.append(sub);
      }
      cell(r.quantity);
      cell(time && !r.error ? (r.minimum ?? '—') + ' / ' + (r.multiple ?? '—') : null);
      const qty = cell(r.orderQuantity);
      if (r.orderQuantity > r.quantity) qty.className = 'warn';
      const stock = cell(r.error || r.stock || (time ? "未返回" : null));
      if (r.error || (time && !r.stock) || r.stock === '无货') stock.className = 'warn';
      if (['有货','充足'].includes(r.stock)) stock.className = 'good';
      const priceCell = cell(r.price != null ? '¥' + r.price + (r.subtotal == null ? '（参考）' : '') : (time ? '未报价' : null));
      if (r.tierStart) {
        const info = document.createElement('small');
        info.textContent = r.tierStart + (r.tierEnd ? '–' + r.tierEnd : '+') + ' 件';
        priceCell.append(info);
      }
      if (r.subtotal != null) { sum += Math.round(r.subtotal*100); priced++; }
      cell(r.subtotal != null ? r.subtotal.toFixed(2) : null);
    }
    $('#summary').hidden = !time;
    if (time) $('#summary').textContent = new Date(time).toLocaleString('zh-CN') + '  ·  ' +
      (priced ? '适用档位 ' + priced + '/' + rows.length + ' 项，参考小计 ¥' + (sum/100).toFixed(2) : '暂无适用档位的小计') +
      '  ·  不含运费' + (priced < rows.length ? '  ·  未计价 ' + (rows.length-priced) + ' 项' : '') +
      (rows.some(r=>!r.stock) ? '  ·  部分库存待核实' : '');
  }
  function edit() {
    $('#editor').hidden = false; $('#grid').hidden = $('#summary').hidden = $('#edit').hidden = true;
    $('#count').textContent = '待查清单'; $('#total').textContent = '';
    message(''); editor.focus();
  }
  function preview() {
    try {
      items = readItems();
      editor.value = items.map(r => r.productCode + ' ' + r.quantity).join('\n');
      try { sessionStorage.setItem(storeKey, editor.value); } catch {}
      $('#editor').hidden = true; $('#edit').hidden = false;
      message(''); render(items); return true;
    } catch (e) { message(e.message); return false; }
  }
  function waiting(value) {
    pending = value;
    $('#edit').disabled = value;
    editor.disabled = value;
    $('#preview').disabled = $('#clear').disabled = value;
    status(connected);
    if (!value) { clearInterval(poll); clearTimeout(timeout); }
  }
  async function query() {
    if (!preview()) return;
    const id = ++run;
    $('#query').disabled = $('#edit').disabled = true;
    $('#query').textContent = '正在查价…';
    try {
      const data = await api('query', {items});
      if (id === run) render(data.rows, data.queriedAt);
    } catch (error) { if (id === run) message(error.message); }
    finally { $('#query').disabled = $('#edit').disabled = false; $('#query').textContent = '查询价格和库存'; }
  }
  async function check() {
    if (checking) return;
    checking = true;
    try {
      const data = await api('status');
      status(data.connected);
      if (pending && (connected || data.error)) {
        waiting(false);
        if (connected) await query(); else message(data.error);
      } else if (!pending && data.error) message(data.error);
    } catch (e) { waiting(false); message(e.message); }
    finally { checking = false; }
  }
  $('form').onsubmit = event => {
    if (!preview()) { event.preventDefault(); return; }
    waiting(true);
    message('请在新打开的嘉立创官方页面完成登录和授权。成功后将自动查询清单。');
    poll = setInterval(check, 2500);
    timeout = setTimeout(() => { waiting(false); message('等待已结束，请重新连接商城。'); }, 15 * 60000);
  };
  $('#query').onclick = query;
  $('#edit').onclick = edit;
  $('#preview').onclick = preview;
  $('#clear').onclick = () => { editor.value = ''; try { sessionStorage.removeItem(storeKey); } catch {} edit(); };
  $('#disconnect').onclick = async () => {
    try { await api('disconnect', {}); run++; status(false); preview(); message('已断开本地连接。'); }
    catch (e) { message(e.message); }
  };
  $('#close').onclick = () => dialog.close();
  dialog.onclose = () => { waiting(false); if (location.hash === '#lcsc') history.replaceState(null,'', location.pathname + location.search); };
  function show() {
    if (dialog.open) return;
    dialog.showModal();
    if (!editor.value) {
      try { editor.value = sessionStorage.getItem(storeKey) || ''; } catch {}
      if (editor.value) preview(); else edit();
    }
    check();
  }
  button.onclick = show;
  addEventListener('hashchange', () => { if (location.hash === '#lcsc') show(); });
  addEventListener('focus', () => { if (dialog.open) check(); });
  if (location.hash === '#lcsc') show();
})();
