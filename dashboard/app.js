// Token Launch Radar 仪表盘：纯静态页，不联网。
// 读 window.RADAR（main.ts 从密封快照生成的 radar-data.js），渲染榜单、
// 每个协议的详情、筛选和已发币对照。所有数字都来自快照，不编造。
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('board');
  if (!DATA) {
    if (app) app.textContent = '数据未加载：请先运行 node main.ts 生成 radar-data.js。';
    return;
  }

  var params = new URLSearchParams(location.search);
  var state = {
    q: params.get('q') || '',
    category: params.get('category') || '',
    chain: params.get('chain') || '',
    sort: params.get('sort') || 'value',
    view: params.get('view') || 'board',
    slug: params.get('slug') || '',
  };

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return '未公布';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return '未知';
    if (days >= 365) return (days / 365).toFixed(1) + ' 年';
    return Math.max(0, Math.round(days)) + ' 天';
  }
  function fmtDate(s) {
    return s || '未知';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function link(view, extra) {
    var q = new URLSearchParams();
    q.set('view', view);
    if (extra) Object.keys(extra).forEach(function (k) { q.set(k, extra[k]); });
    return '?' + q.toString();
  }
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  }

  var totalImplied = DATA.rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
  var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || '未分类'; }))).sort();
  var chains = Array.from(new Set(DATA.rows.reduce(function (a, r) { return a.concat(r.chains); }, []))).sort();

  // ---- 顶部信息 ----
  document.getElementById('metaLine').textContent =
    '数据截至 ' + DATA.as_of + '（DefiLlama 快照）· 观察名单 ' + DATA.watchlist_size +
    ' 个 · 榜单 ' + DATA.board_size + ' 行';
  document.getElementById('asOf').textContent = DATA.as_of;
  document.getElementById('sourceLine').textContent = DATA.source;

  var stats = document.getElementById('statsStrip');
  [
    ['榜单行数', DATA.board_size + ' 个协议'],
    ['观察名单', DATA.watchlist_size + ' 个'],
    ['总隐含价值', fmtUsd(totalImplied)],
    ['覆盖分类', categories.length + ' 个'],
    ['覆盖链', chains.length + ' 条'],
  ].forEach(function (kv) {
    var d = el('div', 'stat', '<b>' + esc(kv[1]) + '</b><span>' + esc(kv[0]) + '</span>');
    stats.appendChild(d);
  });

  // ---- 五个面板：只用快照能证明的数据 ----
  function panelList(id, items) {
    var body = document.querySelector('#' + id + ' .panel-body');
    body.innerHTML = items.map(function (it) {
      return '<div class="p-row"><a href="' + it.href + '">' + esc(it.name) + '</a>' +
        '<span>' + esc(it.note) + '</span></div>';
    }).join('');
  }
  var growth = DATA.rows.slice().sort(function (a, b) {
    return (b.change_7d === null ? -Infinity : b.change_7d) - (a.change_7d === null ? -Infinity : a.change_7d);
  }).slice(0, 5);
  panelList('panelGrowth', growth.map(function (r) {
    return { name: r.name, note: fmtPct(r.change_7d), href: link('detail', { slug: r.slug }) };
  }));
  var recent = DATA.rows.filter(function (r) { return r.listed_at; })
    .sort(function (a, b) { return b.listed_at < a.listed_at ? -1 : 1; }).slice(0, 5);
  panelList('panelRecent', recent.map(function (r) {
    return { name: r.name, note: fmtDate(r.listed_at), href: link('detail', { slug: r.slug }) };
  }));
  var catCount = {};
  DATA.rows.forEach(function (r) { var c = r.category || '未分类'; catCount[c] = (catCount[c] || 0) + 1; });
  var topCats = Object.keys(catCount).sort(function (a, b) { return catCount[b] - catCount[a]; }).slice(0, 5);
  panelList('panelCategories', topCats.map(function (c) {
    return { name: c, note: catCount[c] + ' 个协议', href: link('filtered', { category: c }) };
  }));
  panelList('panelLive', DATA.live.slice(0, 5).map(function (r) {
    return { name: r.name, note: '市值 ' + fmtUsd(r.mcap_usd), href: link('live') };
  }));
  document.querySelector('#panelNote .panel-body').innerHTML =
    '<p>快照里没有用户数、收入、鲸鱼流向，本页不展示这些指标。“未记录到代币”≠没有代币。</p>' +
    '<p>榜单 200 行：观察名单 40 个全在，另补 160 个按新模型打分最高的名单之下未发币协议。</p>';

  // ---- 筛选栏 ----
  var qInput = document.getElementById('q');
  var fCat = document.getElementById('fCategory');
  var fChain = document.getElementById('fChain');
  var fSort = document.getElementById('fSort');
  categories.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c; fCat.appendChild(o);
  });
  chains.forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c; fChain.appendChild(o);
  });
  qInput.value = state.q; fCat.value = state.category; fChain.value = state.chain; fSort.value = state.sort;

  function applyFilter() {
    state.q = qInput.value.trim();
    state.category = fCat.value;
    state.chain = fChain.value;
    state.sort = fSort.value;
    renderBoard();
  }
  [qInput, fCat, fChain, fSort].forEach(function (n) { n.addEventListener('input', applyFilter); });
  document.getElementById('fReset').addEventListener('click', function () {
    qInput.value = ''; fCat.value = ''; fChain.value = ''; fSort.value = 'value';
    applyFilter();
  });

  function filteredRows() {
    var rows = DATA.rows.filter(function (r) {
      if (state.q && r.name.toLowerCase().indexOf(state.q.toLowerCase()) < 0) return false;
      if (state.category && (r.category || '未分类') !== state.category) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      return true;
    });
    var key = state.sort;
    rows.sort(function (a, b) {
      if (key === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (key === 'growth')
        return (b.change_7d === null ? -Infinity : b.change_7d) - (a.change_7d === null ? -Infinity : a.change_7d);
      if (key === 'age')
        return (b.age_days === null ? -1 : b.age_days) - (a.age_days === null ? -1 : a.age_days);
      return b.implied_value_usd - a.implied_value_usd;
    });
    return rows;
  }

  // ---- 榜单 ----
  function renderBoard() {
    var rows = filteredRows();
    var tb = document.getElementById('boardBody');
    tb.innerHTML = rows.map(function (r) {
      var cls = r.change_7d === null ? '' : (r.change_7d >= 0 ? 'up' : 'down');
      return '<tr><td>' + r.rank + '</td>' +
        '<td><a href="' + link('detail', { slug: r.slug }) + '">' + esc(r.name) + '</a></td>' +
        '<td>' + esc(r.category || '未分类') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 2).join('、')) + (r.chains.length > 2 ? ' 等' : '') + '</td>' +
        '<td>' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="' + cls + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td><b>' + fmtUsd(r.implied_value_usd) + '</b></td>' +
        '<td>' + fmtAge(r.age_days) + '</td></tr>';
    }).join('');
    document.getElementById('rowCount').textContent = '共 ' + rows.length + ' 个协议（榜单总共 ' + DATA.board_size + ' 行）';
  }

  // ---- 详情 ----
  function renderDetail() {
    var r = null;
    DATA.rows.forEach(function (x) { if (x.slug === state.slug) r = x; });
    var view = document.getElementById('detailView');
    document.getElementById('boardView').hidden = true;
    document.getElementById('filterBar').hidden = true;
    view.hidden = false;
    if (!r) {
      view.innerHTML = '<p>找不到这个协议：' + esc(state.slug) + '</p><p><a href="' + link('board') + '">← 回榜单</a></p>';
      return;
    }
    var base = Math.round(DATA.model.base_multiple * Math.pow(r.tvl_usd, DATA.model.tvl_exponent));
    var steps = r.farm_steps.map(function (s) {
      return '<li>' + esc(s) + '</li>';
    }).join('');
    view.innerHTML =
      '<p><a href="' + link('board') + '">← 回榜单</a></p>' +
      '<div class="detail"><h2>' + esc(r.name) + ' <span class="rank-badge">第 ' + r.rank + ' 名</span></h2>' +
      '<p class="d-meta">' + esc(r.category || '未分类') + ' · ' + esc(r.chains.join('、')) +
      ' · 上线 ' + fmtDate(r.listed_at) + '（' + fmtAge(r.age_days) + '）</p>' +
      '<div class="d-grid">' +
      '<div><span>TVL</span><b>' + fmtUsd(r.tvl_usd) + '</b></div>' +
      '<div><span>7 日变化</span><b>' + fmtPct(r.change_7d) + '</b></div>' +
      '<div><span>隐含价值</span><b>' + fmtUsd(r.implied_value_usd) + '</b></div>' +
      '<div><span>代币状态</span><b>快照未记录到代币</b></div>' +
      '</div>' +
      '<h3>隐含价值怎么算出来</h3>' +
      '<p>基础值 A × TVL^' + DATA.model.tvl_exponent + ' = ' + fmtUsd(base) + '（A = ' + DATA.model.base_multiple.toFixed(2) +
      '，由快照内已发币协议校准）；增长系数 ' + r.growth_multiplier +
      '；年龄系数（发币紧迫性） ' + r.age_multiplier + '；分类系数 ' + r.category_multiplier +
      '；多链系数 ' + r.breadth_multiplier +
      '。五项相乘再取整，就是 ' + fmtUsd(r.implied_value_usd) + '。</p>' +
      '<p class="datanote">“快照未记录到代币”只代表 DefiLlama 这份 2026-11-14 的记录里没有它的代币信息，' +
      '不等于这个协议一定没有发过币；发币与否、什么时候发，本榜单不预测。</p>' +
      '<h3>挖矿计划（六步）</h3><ol class="steps">' + steps + '</ol></div>';
    var banner = document.getElementById('viewBanner');
    banner.hidden = false;
    banner.textContent = '详情：' + r.name + '（第 ' + r.rank + ' 名）';
  }

  // ---- 已发币对照 ----
  function renderLive() {
    document.getElementById('boardView').hidden = true;
    document.getElementById('filterBar').hidden = true;
    document.getElementById('liveView').hidden = false;
    document.getElementById('liveBody').innerHTML = DATA.live.map(function (r) {
      return '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.category || '未分类') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 2).join('、')) + '</td>' +
        '<td>' + fmtUsd(r.tvl_usd) + '</td><td><b>' + fmtUsd(r.mcap_usd) + '</b></td>' +
        '<td>' + fmtPct(r.change_7d) + '</td></tr>';
    }).join('');
    var banner = document.getElementById('viewBanner');
    banner.hidden = false;
    banner.textContent = '已发币对照：按市值取前 ' + DATA.live_size + ' 个，仅作对照，不参与排名';
  }

  // ---- 方法论 ----
  document.getElementById('methodText').textContent =
    '隐含价值 = A × TVL^' + DATA.model.tvl_exponent + ' × 增长系数 × 年龄系数 × 分类系数 × 多链系数。' +
    'A = ' + DATA.model.base_multiple.toFixed(2) + '，由快照内已发币协议的真实市值校准' +
    '（mcap / TVL^' + DATA.model.tvl_exponent + ' 的中位数，去极值后）；指数由已发币协议回归与交叉验证选定；' +
    '增长系数 = 1 + 0.10 × clamp(7 日变化，-50%，100%)（未公布按 0.98 算）——7 日 TVL 变化对市值的弹性远小于 1，只做温和修正；' +
    '年龄系数（发币窗口）：上线不足 90 天 0.90、90–180 天 1.00、180–730 天 1.08（黄金发币窗口）、' +
    '730–1460 天 1.00、1460 天以上 0.85、未知 0.95；' +
    '分类系数由各分类已发币协议残差 mcap/TVL^' + DATA.model.tvl_exponent + ' 的中位数校准，贝叶斯平滑后 clamp 到 0.75–1.35；' +
    '多链系数 = 1 + 0.04 × ln(链数)。' +
    '这是本作品自己的主张，不是 make.fun 或 DefiLlama 的说法；模型版本 ' + DATA.model_version + '。';

  // ---- 按 view 渲染 ----
  if (state.view === 'detail') {
    renderDetail();
  } else if (state.view === 'live') {
    renderLive();
  } else {
    if (state.view === 'filtered') {
      var banner = document.getElementById('viewBanner');
      banner.hidden = false;
      var bits = [];
      if (state.category) bits.push('分类=' + state.category);
      if (state.chain) bits.push('链=' + state.chain);
      if (state.q) bits.push('搜索=' + state.q);
      banner.textContent = '筛选视图' + (bits.length ? '（' + bits.join('，') + '）' : '') +
        ' · 共 ' + filteredRows().length + ' 个协议';
    }
    renderBoard();
  }
})();
