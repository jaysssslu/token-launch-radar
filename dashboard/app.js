// Token Launch Radar 3.2：纯静态离线终端，读 window.RADAR，字段缺失自动降级。
(function () {
'use strict';
var D=window.RADAR || {};
var rows=Array.isArray(D.rows) ? D.rows.slice() : [];
var live=Array.isArray(D.live) ? D.live.slice() : [];
rows.sort(function (a, b) { return (a.rank || 1e9) - (b.rank || 1e9); });
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
  return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function num(v) { if (v==null || v==='') return null; var n=Number(v); return isFinite(n) ? n : null; }
function fmt$(n) {
  n=num(n); if (n == null) return '—';
  var a=Math.abs(n), s=n < 0 ? '-' : '';
  if (a >= 1e9) return s+'$'+(a / 1e9).toFixed(2)+'B';
  if (a >= 1e6) return s+'$'+(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)+'M';
  if (a >= 1e3) return s+'$'+Math.round(a / 1e3)+'K';
  return s+'$'+Math.round(a);
}
function fmtPct(n) { n=num(n); return n == null ? '—' : (n > 0 ? '+' : '')+n.toFixed(1)+'%'; }
function pctCls(n) { n=num(n); return n == null ? 'mut' : (n >= 0 ? 'up' : 'down'); }
function fmtAge(d) {
  d=num(d); if (d == null) return '—';
  return d >= 365 ? (d / 365).toFixed(1)+' 年' : Math.max(0, Math.round(d))+' 天';
}
function fmtRatio(r) { r=num(r); return r == null ? '—' : r.toFixed(r >= 1 ? 2 : 3)+'×'; }
function fmtRate(v) { // 0–1 小数或百分数，统一显示 %
  v=num(v); if (v == null) return '—';
  return (Math.abs(v) <= 1 ? v * 100 : v).toFixed(1)+'%';
}
function median(a) {
  if (!a.length) return null;
  var s=a.slice().sort(function (x, y) { return x - y; }), m=s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1]+s[m]) / 2;
}
function chainsOf(r) { return Array.isArray(r.chains) ? r.chains : (r.chains ? [r.chains] : []); }
function premium(r) {
  var t=num(r.tvl_usd), v=num(r.implied_value_usd);
  return (t > 0 && v != null) ? v / t : null;
}
function tierOf(r) {
  if (r.tier) return String(r.tier);
  if ((r.rank || 99) <= 12) return 'S-Tier';
  var p=premium(r);
  if (p != null && p < 0.03) return 'Dilution Trap';
  if (num(r.age_days) != null && r.age_days < 365 && num(r.change_7d) > 0) return 'Early Momentum';
  return 'Watch';
}
function tierCls(t) {
  t=String(t).toLowerCase();
  if (t.indexOf('s-tier') >= 0 || t === 's') return 's';
  if (t.indexOf('dilut') >= 0 || t.indexOf('trap') >= 0) return 'trap';
  if (t.indexOf('early') >= 0 || t.indexOf('momentum') >= 0) return 'early';
  if (t.indexOf('watch') >= 0) return 'mid';
  return 'none';
}
var TIER_COLOR={ s: '#e3b341', trap: '#f26d6d', early: '#a78bfa', mid: '#4cc2ff', none: '#7d8ca3' };
function watchOf(r) {
  if (r.watch != null) return r.watch === true || r.watch === 1 || r.watch === '1';
  return (r.rank || 1e9) <= (num(D.watchlist_size) || 40);
}
function badge(r) {
  var t=tierOf(r);
  return '<span class="badge b-'+tierCls(t)+'">'+esc(t)+'</span>';
}
function nameCell(r) {
  return '<td class="nm">'+esc(r.name || r.slug) +
  (watchOf(r) ? '<span class="star" title="观察名单">★</span>' : '') +
  (flagsOf(r).length ? '<span class="flagdot" title="有风险红标">⚑</span>' : '') +
  '<small>'+esc(r.slug || '')+'</small></td>';
}
function flagsOf(r) {
  if (Array.isArray(r.flags)) return r.flags.filter(Boolean).map(String);
  return r.flags ? [String(r.flags)] : [];
}
function olsFit() {
  var pts=live.filter(function (r) { return num(r.tvl_usd) > 0 && num(r.mcap_usd) > 0; });
  if (pts.length < 3) return null;
  var xs=pts.map(function (r) { return Math.log(r.tvl_usd); });
  var ys=pts.map(function (r) { return Math.log(r.mcap_usd); });
  var mx=xs.reduce(function (s, v) { return s+v; }, 0) / xs.length;
  var my=ys.reduce(function (s, v) { return s+v; }, 0) / ys.length;
  var sxy=0, sxx=0;
  xs.forEach(function (x, i) { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) * (x - mx); });
  var b=sxx ? sxy / sxx : 0, a=my - b * mx;
  var sd=Math.sqrt(ys.reduce(function (s, y, i) {
  var e=y - (a+b * xs[i]); return s+e * e;
  }, 0) / Math.max(1, ys.length - 2));
  return { a: a, b: b, sigma: sd, derived: true };
}
var fit=(function () {
  var f=D.scatter_fit;
  if (f && num(f.a) != null && num(f.b) != null) {
  var ref=live.filter(function (r) { return num(r.tvl_usd) > 0 && (num(r.implied_value_usd) > 0 || num(r.mcap_usd) > 0); });
  function err(log10) {
  if (!ref.length) return log10 ? 1 : 0;
  return median(ref.map(function (r) {
  var p=log10 ? Math.pow(10, f.a+f.b * Math.log10(r.tvl_usd))
  : Math.exp(f.a+f.b * Math.log(r.tvl_usd));
  return Math.abs(Math.log(p / (num(r.implied_value_usd) > 0 ? r.implied_value_usd : r.mcap_usd)));
  }));
  }
  if (err(true) < err(false)) {
  return { a: f.a * Math.LN10, b: f.b, sigma: (num(f.sigma) || 0) * Math.LN10 };
  }
  return { a: f.a, b: f.b, sigma: num(f.sigma) || 0 };
  }
  return olsFit();
})();
function fitPred(tvl) { return (fit && tvl > 0) ? Math.exp(fit.a+fit.b * Math.log(tvl)) : null; }
live.forEach(function (r) {
  if (!(num(r.implied_value_usd) > 0)) r._implied=fitPred(num(r.tvl_usd));
  else r._implied=num(r.implied_value_usd);
  r._resid=num(r.residual_log) != null ? num(r.residual_log)
  : (num(r.mcap_usd) > 0 && r._implied > 0 ? Math.log(r.mcap_usd / r._implied) : null);
  r._ratio=(num(r.mcap_usd) > 0 && r._implied > 0) ? r.mcap_usd / r._implied : null;
});
var liveSorted=live.filter(function (r) { return r._ratio != null; })
  .sort(function (a, b) { return a._ratio - b._ratio; });
var under5=liveSorted.slice(0, 5);
var over5=liveSorted.slice(-5).reverse();
function bearBull(r) {
  var bear=num(r.bear_usd), bull=num(r.bull_usd), base=num(r.implied_value_usd);
  if (bear == null && base != null) bear=base * Math.exp(-(fit ? fit.sigma || 0.7 : 0.7));
  if (bull == null && base != null) bull=base * Math.exp(fit ? fit.sigma || 0.7 : 0.7);
  return { bear: bear, base: base, bull: bull };
}
function intervalTxt(r) {
  var i=bearBull(r);
  return fmt$(i.bear)+' – '+fmt$(i.bull);
}
function logTicks(lo, hi) {
  var t=[], e=Math.ceil(Math.log10(lo));
  for (; Math.pow(10, e) <= hi; e++) t.push(Math.pow(10, e));
  if (t.length < 3) {
    for (var e2=Math.ceil(Math.log10(lo)-0.5); Math.pow(10, e2+0.5) <= hi; e2++) {
      var v=Math.pow(10, e2+0.5); if (v >= lo) t.push(v);
    }
    t.sort(function (a, b) { return a-b; });
  }
  return t;
}
function scatterSVG(o) {
  var W=o.w || 720, H=o.h || 430, p=o.pad || { l: 64, r: 16, t: 14, b: 44 };
  var iw=W - p.l - p.r, ih=H - p.t - p.b;
  function sx(v) { return p.l+(Math.log10(v) - o.x0) / (o.x1 - o.x0) * iw; }
  function sy(v) { return p.t+ih - (Math.log10(v) - o.y0) / (o.y1 - o.y0) * ih; }
  var s='<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(o.title || '散点图')+'">';
  o.xTicks.forEach(function (t) {
  s += '<line class="grid-l" x1="'+sx(t)+'" y1="'+p.t+'" x2="'+sx(t)+'" y2="'+(p.t+ih)+'"/>' +
  '<text class="ax" x="'+sx(t)+'" y="'+(p.t+ih+16)+'" text-anchor="middle">'+esc(o.xFmt(t))+'</text>';
  });
  o.yTicks.forEach(function (t) {
  s += '<line class="grid-l" x1="'+p.l+'" y1="'+sy(t)+'" x2="'+(p.l+iw)+'" y2="'+sy(t)+'"/>' +
  '<text class="ax" x="'+(p.l - 7)+'" y="'+(sy(t)+3.5)+'" text-anchor="end">'+esc(o.yFmt(t))+'</text>';
  });
  s += '<line class="axis-l" x1="'+p.l+'" y1="'+(p.t+ih)+'" x2="'+(p.l+iw)+'" y2="'+(p.t+ih)+'"/>' +
  '<line class="axis-l" x1="'+p.l+'" y1="'+p.t+'" x2="'+p.l+'" y2="'+(p.t+ih)+'"/>' +
  '<text class="axt" x="'+(p.l+iw / 2)+'" y="'+(H - 4)+'" text-anchor="middle">'+esc(o.xLab)+'</text>' +
  '<text class="axt" transform="rotate(-90 14 '+(p.t+ih / 2)+')" x="14" y="'+(p.t+ih / 2) +
  '" text-anchor="middle">'+esc(o.yLab)+'</text>';
  s += o.body(sx, sy, { l: p.l, t: p.t, iw: iw, ih: ih });
  return s+'</svg>';
}
function domain(vals, pad) {
  var logs=vals.filter(function (v) { return v > 0; }).map(Math.log10);
  if (!logs.length) return [5, 10];
  var lo=Math.min.apply(null, logs), hi=Math.max.apply(null, logs);
  var span=Math.max(hi - lo, 0.6);
  return [lo - span * (pad || 0.08), hi+span * (pad || 0.08)];
}
var K=D.kpis || {}, CV=K.cv || (D.validation && D.validation.cv) || {};
function cvVal(k) {
  if (num(CV[k]) != null) return num(CV[k]);
  var ab=D.validation && D.validation.ablation;
  if (Array.isArray(ab) && ab.length) {
  var best=ab.slice().sort(function (a, b) {
  return k === 'medale' ? (a[k] || 9) - (b[k] || 9) : (b[k] || 0) - (a[k] || 0);
  })[0];
  return num(best[k]);
  }
  return null;
}
function coverage() {
  if (num(CV.coverage) != null) return num(CV.coverage);
  if (D.validation && num(D.validation.coverage) != null) return num(D.validation.coverage);
  return null;
}
function renderHead() {
  $('metaLine').innerHTML =
  '快照 <b>'+esc(D.as_of || '—')+'</b> · 模型 <b>'+esc(D.model_version || 'radar')+'</b><br>' +
  '榜单 '+(D.board_size || rows.length)+' · 观察 '+(D.watchlist_size || rows.filter(watchOf).length) +
  ' · 已发币对照 '+(D.live_size || live.length) +
  (num(D.floor_usd) ? ' · TVL 门槛 '+fmt$(D.floor_usd) : '');
  $('tabNote').textContent='OFFLINE · SNAPSHOT '+(D.as_of || '');
  $('footLine').innerHTML='Token Launch Radar · 数据截至 '+esc(D.as_of || '—') +
  ' · 来源 '+esc(D.source || '快照数据') +
  '<br>隐含价值为模型估计，不是发行承诺；「未记录到代币」不等于确定未发币。';
  $('methodTag').textContent=String(D.model_version || 'MODEL').toUpperCase();
  $('methodNote').textContent='快照日 '+(D.as_of || '—')+'；TVL 门槛 ' +
  (num(D.floor_usd) ? fmt$(D.floor_usd) : '—')+'；榜单 '+(D.board_size || rows.length) +
  ' 行（观察名单 '+(D.watchlist_size || '—')+'+早期池 '+(D.early_size || '—') +
  '），已发币对照 '+(D.live_size || live.length)+' 行仅作校准与对照。';
}
function kpiCard(label, big, sub) {
  return '<div class="kpi"><span>'+esc(label)+'</span><b>'+big+'</b><p>'+sub+'</p></div>';
}
function renderKpis() {
  var protocols=num(K.protocols) != null ? K.protocols : (D.board_size || rows.length)+(D.live_size || live.length);
  var listed=num(K.listed) != null ? K.listed : (D.live_size || live.length);
  var watch=num(K.watchlist) != null ? K.watchlist : (D.watchlist_size || rows.filter(watchOf).length);
  var med=cvVal('medale'), sp=cvVal('spearman'), t12=cvVal('top12'), cov=coverage();
  $('kpis').innerHTML =
  kpiCard('协议总数', protocols+' <small>个</small>',
  'pre-token 榜单 <span class="mono">'+(D.board_size || rows.length)+'</span> · 已发币对照 <span class="mono">'+listed+'</span>') +
  kpiCard('观察名单', watch+' <small>个</small>',
  '早期池 <span class="mono">'+(D.early_size != null ? D.early_size : Math.max(0, rows.length - watch)) +
  '</span> · TVL 门槛 <span class="mono">'+fmt$(D.floor_usd)+'</span>') +
  kpiCard('交叉验证 CV', (med == null ? '—' : med.toFixed(3))+' <small>MedALE</small>',
  'Spearman <span class="mono">'+(sp == null ? '—' : sp.toFixed(3))+'</span> · Top12 命中 <span class="mono">' +
  (t12==null?'—':t12.toFixed(1)+'/12')+'</span>') +
  kpiCard('区间覆盖率', fmtRate(cov),
  'Bear–Bull 共形区间实测覆盖 · σ <span class="mono">'+(fit ? fit.sigma.toFixed(2) : '—')+'</span>');
  var oofN=D.validation && Array.isArray(D.validation.oof) ? D.validation.oof.length : null;
  $('valKpis').innerHTML =
  kpiCard('MedALE（中位绝对 log 误差）', med == null ? '—' : med.toFixed(3), '越小越准 · OOF 样本 <span class="mono">'+(oofN == null ? '—' : oofN)+'</span>') +
  kpiCard('Spearman 排序相关', sp == null ? '—' : sp.toFixed(3), '榜单顺序与真实市值顺序的一致性') +
  kpiCard('Top12 命中', t12==null?'—':t12.toFixed(1)+' <small>/ 12</small>', '模型前 12 与真实前 12 的重合度') +
  kpiCard('区间覆盖率', fmtRate(cov), '真实市值落入 Bear–Bull 的比例（共形校准）');
}
function bySlug(slug) {
  for (var i=0; i < rows.length; i++) if (rows[i].slug === slug) return rows[i];
  return null;
}
function pickRow(r, note) {
  if (!r) return '';
  return '<div class="pick" data-slug="'+esc(r.slug)+'"><span class="pick-n">'+esc(r.name || r.slug) +
  '<small>'+esc(r.category || '')+' · #'+(r.rank || '—')+'</small></span>' +
  '<span class="pick-v"><b>'+fmt$(r.implied_value_usd)+'</b><br>'+esc(note)+'</span></div>';
}
function renderMemo() {
  var memo=D.memo || {};
  var findings=Array.isArray(memo.findings) ? memo.findings.filter(Boolean).map(String) : [];
  if (!findings.length) {
  var top=rows[0], cats={};
  rows.forEach(function (r) { cats[r.category || '未分类']=(cats[r.category || '未分类'] || 0)+1; });
  var topCat=Object.keys(cats).sort(function (a, b) { return cats[b] - cats[a]; })[0];
  findings=[
  top ? '榜首 '+top.name+' 隐含价值 '+fmt$(top.implied_value_usd)+'，TVL '+fmt$(top.tvl_usd)+'，溢价 '+fmtRatio(premium(top))+'。' : '榜单为空。',
  '榜单覆盖 '+Object.keys(cats).length+' 个分类，最多为 '+topCat+'（'+cats[topCat]+' 个）。',
  under5.length ? '已发币对照中市值最低于模型的是 '+under5[0].name+'（实际/隐含 '+fmtRatio(under5[0]._ratio)+'），校准时需警惕分类性低估。' : '已发币对照样本不足。'
  ];
  }
  $('memoFindings').innerHTML=findings.slice(0, 3).map(function (f) {
  return '<li>'+esc(f)+'</li>';
  }).join('');
  var top5=(Array.isArray(memo.top5) ? memo.top5 : []).map(bySlug).filter(Boolean);
  if (!top5.length) top5=rows.slice(0, 5);
  $('memoTop').innerHTML=top5.slice(0, 5).map(function (r) {
  return pickRow(r, tierOf(r)+' · 溢价 '+fmtRatio(premium(r)));
  }).join('') || '<div class="empty">暂无名单</div>';
  var avoid=(Array.isArray(memo.avoid3) ? memo.avoid3 : []).map(bySlug).filter(Boolean);
  if (!avoid.length) {
  avoid=rows.filter(watchOf).slice()
  .sort(function (a, b) { return (premium(a) || 9) - (premium(b) || 9); }).slice(0, 3);
  }
  $('memoAvoid').innerHTML=avoid.slice(0, 3).map(function (r) {
  var f=flagsOf(r);
  return pickRow(r, f.length ? '⚑ '+f[0] : '溢价仅 '+fmtRatio(premium(r)));
  }).join('') || '<div class="empty">暂无名单</div>';
}
function renderScatter() {
  var pts=live.filter(function (r) { return num(r.tvl_usd) > 0 && num(r.mcap_usd) > 0; });
  if (!pts.length || !fit) { $('scatter').innerHTML='<div class="empty">无已发币对照点，无法绘制拟合图</div>'; return; }
  var xd=domain(pts.map(function (r) { return r.tvl_usd; }), 0.1);
  var yd=domain(pts.map(function (r) { return r.mcap_usd; }).concat(
  [fitPred(Math.pow(10, xd[0])), fitPred(Math.pow(10, xd[1]))]), 0.1);
  var hi={};
  under5.forEach(function (r) { hi[r.slug]='under'; });
  over5.forEach(function (r) { hi[r.slug]='over'; });
  $('scatter').innerHTML=scatterSVG({
  title: 'TVL 与市值对数散点及拟合线', x0: xd[0], x1: xd[1], y0: yd[0], y1: yd[1],
  xTicks: logTicks(Math.pow(10, xd[0]), Math.pow(10, xd[1])),
  yTicks: logTicks(Math.pow(10, yd[0]), Math.pow(10, yd[1])),
  xFmt: fmt$, yFmt: fmt$, xLab: 'TVL（log）', yLab: '实际市值（log）',
  body: function (sx, sy) {
  var s='', N=48, top=[], bot=[], line=[];
  for (var i=0; i <= N; i++) {
  var x=Math.pow(10, xd[0]+(xd[1] - xd[0]) * i / N), p=fitPred(x);
  line.push(sx(x).toFixed(1)+','+sy(p).toFixed(1));
  top.push(sx(x).toFixed(1)+','+sy(p * Math.exp(fit.sigma)).toFixed(1));
  bot.unshift(sx(x).toFixed(1)+','+sy(p * Math.exp(-fit.sigma)).toFixed(1));
  }
  s += '<polygon class="band" points="'+top.concat(bot).join(' ')+'"/>' +
  '<polyline class="fit-l" points="'+line.join(' ')+'"/>';
  pts.forEach(function (r) {
  if (hi[r.slug]) return;
  s += '<circle cx="'+sx(r.tvl_usd)+'" cy="'+sy(r.mcap_usd)+'" r="3.2" fill="#7d8ca3" fill-opacity=".75"><title>' +
  esc(r.name)+' · TVL '+fmt$(r.tvl_usd)+' · 市值 '+fmt$(r.mcap_usd)+'</title></circle>';
  });
  var labeled=under5.concat(over5);
  labeled.forEach(function (r, i) {
  var kind=hi[r.slug], cx=sx(r.tvl_usd), cy=sy(r.mcap_usd);
  var right=cx < 560, dy=[-10, 18, -25, 33, -40][i%5]+(kind==='over' ? -3 : 3);
  s += '<circle cx="'+cx+'" cy="'+cy+'" r="5" fill="'+(kind === 'under' ? '#35d0ba' : '#f26d6d') +
  '" stroke="#0b0f14" stroke-width="1.4"><title>'+esc(r.name)+' · 实际/隐含 '+fmtRatio(r._ratio)+'</title></circle>' +
  '<text class="pt-lab" x="'+(cx+(right ? 9 : -9))+'" y="'+(cy+dy)+'" text-anchor="' +
  (right ? 'start' : 'end')+'">'+esc(r.name)+'</text>';
  });
  return s;
  }
  });
  $('scatterNote').textContent='拟合 log 市值='+fit.a.toFixed(2)+'+'+fit.b.toFixed(3) +
  ' · log TVL，σ='+fit.sigma.toFixed(2)+'（n='+pts.length+' 个已发币样本' +
  (fit.derived ? '，本页由对照点 OLS 推导' : '')+'）。点在线下方=市场定价低于模型，上方=高于模型。';
}
function rowCells(r, full) {
  var s='<td class="rk">'+(r.rank || '—')+'</td>'+nameCell(r) +
  '<td class="cat">'+esc(r.category || '未分类')+'</td>';
  if (full) s += '<td class="chn">'+esc(chainsOf(r).join('、') || '—')+'</td>';
  s += '<td class="r">'+fmt$(r.tvl_usd)+'</td>' +
  '<td class="r '+pctCls(r.change_7d)+'">'+fmtPct(r.change_7d)+'</td>';
  if (full) s += '<td class="r">'+fmtAge(r.age_days)+'</td>';
  s += '<td class="r iv">'+fmt$(r.implied_value_usd)+'</td>' +
  '<td class="r mut">'+intervalTxt(r)+'</td>' +
  '<td class="r">'+fmtRatio(premium(r))+'</td><td>'+badge(r)+'</td>';
  return s;
}
function renderTop12() {
  $('top12Body').innerHTML=rows.slice(0, 12).map(function (r) {
  return '<tr data-slug="'+esc(r.slug)+'">'+rowCells(r, false)+'</tr>';
  }).join('') || '<tr><td colspan="9" class="empty">榜单为空</td></tr>';
}
function liveTable(list) {
  return '<div class="twrap"><table class="tbl"><thead><tr><th>协议</th><th>分类</th><th class="r">TVL</th>' +
  '<th class="r">实际市值</th><th class="r">模型隐含</th><th class="r">残差 log</th><th class="r">7日</th></tr></thead><tbody>' +
  list.map(function (r) {
  var res=r._resid;
  return '<tr><td class="nm">'+esc(r.name || r.slug)+'<small>'+esc(chainsOf(r).join('、'))+'</small></td>' +
  '<td class="cat">'+esc(r.category || '未分类')+'</td>' +
  '<td class="r">'+fmt$(r.tvl_usd)+'</td><td class="r iv">'+fmt$(r.mcap_usd)+'</td>' +
  '<td class="r mut">'+fmt$(r._implied)+'</td>' +
  '<td class="r '+(res == null ? 'mut' : res >= 0 ? 'res-pos' : 'res-neg')+'">' +
  (res == null ? '—' : (res > 0 ? '+' : '')+res.toFixed(2))+'</td>' +
  '<td class="r '+pctCls(r.change_7d)+'">'+fmtPct(r.change_7d)+'</td></tr>';
  }).join('')+'</tbody></table></div>';
}
function renderLive() {
  var sorted=live.slice().sort(function (a, b) { return (b.mcap_usd || 0) - (a.mcap_usd || 0); });
  var half=Math.ceil(sorted.length / 2);
  $('liveCols').innerHTML=sorted.length
  ? liveTable(sorted.slice(0, half))+liveTable(sorted.slice(half))
  : '<div class="empty">无已发币对照数据</div>';
}
var TIER_DESC={
  s: '规模与溢价俱佳，优先埋伏的核心仓位。',
  trap: 'TVL 大但隐含溢价薄，稀释/低倍数陷阱，慎入。',
  early: '年龄小、增长快，早期动量，仓位宜轻、跟踪勤。',
  mid: '观察名单其余成员，等待催化。', none: '未分级。'
};
function renderMatrix() {
  var watch=rows.filter(watchOf);
  var groups={};
  watch.forEach(function (r) {
  var t=tierOf(r);
  (groups[t]=groups[t] || []).push(r);
  });
  var tierNames=Object.keys(groups).sort(function (a, b) {
  var order={ s: 0, early: 1, trap: 2, mid: 3, none: 4 };
  return order[tierCls(a)] - order[tierCls(b)];
  });
  $('matrixLegend').innerHTML=tierNames.map(function (t) {
  return '<span><i class="dot" style="background:'+TIER_COLOR[tierCls(t)]+'"></i>' +
  esc(t)+' ×'+groups[t].length+'</span>';
  }).join('');
  $('tierCols').innerHTML=tierNames.map(function (t) {
  var list=groups[t].slice().sort(function (a, b) {
  return (b.implied_value_usd || 0) - (a.implied_value_usd || 0);
  });
  return '<div class="tier-col tc-'+tierCls(t)+'"><h3>'+esc(t) +
  '<span class="cnt">'+list.length+' 个</span></h3><p class="desc">'+TIER_DESC[tierCls(t)]+'</p>' +
  list.slice(0, 6).map(function (r) {
  return pickRow(r, '溢价 '+fmtRatio(premium(r)));
  }).join('')+'</div>';
  }).join('') || '<div class="empty">观察名单为空</div>';
  var pts=watch.filter(function (r) { return num(r.tvl_usd) > 0 && premium(r) > 0; });
  if (!pts.length) { $('matrix').innerHTML='<div class="empty">无可绘制的观察名单点</div>'; return; }
  var xd=domain(pts.map(function (r) { return r.tvl_usd; }), 0.09);
  var yd=domain(pts.map(premium), 0.12);
  var medX=median(pts.map(function (r) { return r.tvl_usd; }));
  var medY=median(pts.map(premium));
  var labelSet={};
  pts.slice().sort(function (a, b) { return (b.implied_value_usd || 0) - (a.implied_value_usd || 0); })
  .slice(0, 6).forEach(function (r) { labelSet[r.slug]=1; });
  $('matrix').innerHTML=scatterSVG({
  title: '观察名单分级矩阵', h: 400, x0: xd[0], x1: xd[1], y0: yd[0], y1: yd[1],
  xTicks: logTicks(Math.pow(10, xd[0]), Math.pow(10, xd[1])),
  yTicks: logTicks(Math.pow(10, yd[0]), Math.pow(10, yd[1])),
  xFmt: fmt$, yFmt: function (v) { return fmtRatio(v); },
  xLab: 'TVL（log）', yLab: '隐含价值 / TVL（log）',
  body: function (sx, sy, box) {
  var s='<line class="med-l" x1="'+sx(medX)+'" y1="'+box.t+'" x2="'+sx(medX) +
  '" y2="'+(box.t+box.ih)+'"/><line class="med-l" x1="'+box.l+'" y1="'+sy(medY) +
  '" x2="'+(box.l+box.iw)+'" y2="'+sy(medY)+'"/>' +
  '<text class="ax" x="'+(box.l+box.iw - 4)+'" y="'+(box.t+13)+'" text-anchor="end">大 TVL · 高溢价</text>' +
  '<text class="ax" x="'+(box.l+4)+'" y="'+(box.t+box.ih - 6)+'">小 TVL · 低溢价</text>';
  pts.forEach(function (r) {
  var cx=sx(r.tvl_usd), cy=sy(premium(r));
  s += '<circle class="pt" data-slug="'+esc(r.slug)+'" cx="'+cx+'" cy="'+cy+'" r="5.5" fill="' +
  TIER_COLOR[tierCls(tierOf(r))]+'" fill-opacity=".88" stroke="#0b0f14"><title>'+esc(r.name) +
  ' · '+esc(tierOf(r))+' · 隐含 '+fmt$(r.implied_value_usd)+'</title></circle>';
  if (labelSet[r.slug]) {
  var right=cx < 540;
  s += '<text class="pt-lab" x="'+(cx+(right ? 9 : -9))+'" y="'+(cy - 7) +
  '" text-anchor="'+(right ? 'start' : 'end')+'">'+esc(r.name)+'</text>';
  }
  });
  return s;
  }
  });
}
var F={ q: '', cat: '', chain: '', tier: '', sort: 'value', watch: false };
function uniq(vals) {
  var seen={}, out=[];
  vals.forEach(function (v) { if (v && !seen[v]) { seen[v]=1; out.push(v); } });
  return out.sort();
}
function fillSelect(id, vals) {
  var el=$(id), cur=el.value;
  el.innerHTML=el.options[0].outerHTML+vals.map(function (v) {
  return '<option value="'+esc(v)+'">'+esc(v)+'</option>';
  }).join('');
  el.value=cur;
}
function initFilters() {
  fillSelect('fCat', uniq(rows.map(function (r) { return r.category || '未分类'; })));
  fillSelect('fChain', uniq(rows.reduce(function (a, r) { return a.concat(chainsOf(r)); }, [])));
  fillSelect('fTier', uniq(rows.map(tierOf)));
  ['q', 'fCat', 'fChain', 'fTier', 'fSort', 'fWatch'].forEach(function (id) {
  $(id).addEventListener('input', function () { readFilters(); renderBoard(); syncHash(); });
  });
  $('fReset').addEventListener('click', function () {
  F={ q: '', cat: '', chain: '', tier: '', sort: 'value', watch: false };
  writeFilters(); renderBoard(); syncHash();
  });
}
function readFilters() {
  F.q=$('q').value.trim(); F.cat=$('fCat').value; F.chain=$('fChain').value;
  F.tier=$('fTier').value; F.sort=$('fSort').value; F.watch=$('fWatch').checked;
}
function writeFilters() {
  $('q').value=F.q; $('fCat').value=F.cat; $('fChain').value=F.chain;
  $('fTier').value=F.tier; $('fSort').value=F.sort; $('fWatch').checked=F.watch;
}
function filtered() {
  var q=F.q.toLowerCase();
  var out=rows.filter(function (r) {
  if (q && ((r.name || '')+' '+(r.slug || '')).toLowerCase().indexOf(q) < 0) return false;
  if (F.cat && (r.category || '未分类') !== F.cat) return false;
  if (F.chain && chainsOf(r).indexOf(F.chain) < 0) return false;
  if (F.tier && tierOf(r) !== F.tier) return false;
  if (F.watch && !watchOf(r)) return false;
  return true;
  });
  var key={
  value: function (r) { return r.implied_value_usd || 0; },
  tvl: function (r) { return r.tvl_usd || 0; },
  growth: function (r) { return num(r.change_7d) == null ? -1e9 : r.change_7d; },
  age: function (r) { return num(r.age_days) == null ? -1 : r.age_days; },
  premium: function (r) { return premium(r) || 0; },
  rank: function (r) { return -(r.rank || 1e9); }
  }[F.sort] || function (r) { return r.implied_value_usd || 0; };
  return out.sort(function (a, b) { return key(b) - key(a); });
}
function renderBoard() {
  var list=filtered();
  $('boardBody').innerHTML=list.map(function (r) {
  return '<tr data-slug="'+esc(r.slug)+'">'+rowCells(r, true)+'</tr>';
  }).join('') || '<tr><td colspan="11" class="empty">无符合筛选的协议</td></tr>';
  $('rowCount').textContent='显示 '+list.length+' / '+rows.length+' 行' +
  (F.watch ? ' · 仅观察名单' : '')+(F.cat ? ' · '+F.cat : '')+(F.chain ? ' · '+F.chain : '');
}
function boardHash() {
  var p=[];
  if (F.cat) p.push('cat='+encodeURIComponent(F.cat));
  if (F.chain) p.push('chain='+encodeURIComponent(F.chain));
  if (F.tier) p.push('tier='+encodeURIComponent(F.tier));
  if (F.q) p.push('q='+encodeURIComponent(F.q));
  if (F.sort !== 'value') p.push('sort='+F.sort);
  if (F.watch) p.push('watch=1');
  return '#board'+(p.length ? '?'+p.join('&') : '');
}
function syncHash() {
  if (!detailSlug) history.replaceState(null, '', boardHash());
}
var detailSlug='', lastBoardHash='#board';
function bars(items, diverging) {
  var max=Math.max.apply(null, items.map(function (i) { return Math.abs(i[1]); }).concat([1e-9]));
  return '<div class="bars">'+items.map(function (i) {
  var v=i[1], w=Math.abs(v) / max * (diverging ? 50 : 100);
  var left=diverging ? (v >= 0 ? 50 : 50 - w) : 0;
  var color=diverging ? (v >= 0 ? '#35d0ba' : '#f26d6d') : '#4cc2ff';
  return '<div class="bar-row"><span class="bl">'+esc(i[0])+'</span>' +
  '<span class="bar-track">'+(diverging ? '<span class="bar-zero" style="left:50%"></span>' : '') +
  '<span class="bar-fill" style="left:'+left+'%;width:'+Math.max(w, 0.6)+'%;background:'+color+'"></span></span>' +
  '<span class="bv">'+esc(i[2])+'</span></div>';
  }).join('')+'</div>';
}
function attributionItems(r) {
  var a=r.attribution, labels={ tvl: 'TVL 规模', growth: '7日增长', age: '年龄窗口', category: '分类效应', chains: '链广度', other: '其他' };
  if (a && typeof a === 'object') {
  var items=Object.keys(labels).filter(function (k) { return num(a[k]) != null; })
  .map(function (k) { var v=num(a[k]); return [labels[k], Math.sign(v)*Math.min(Math.abs(v),2), (v > 0 ? '+' : '')+v.toFixed(2)]; });
  Object.keys(a).forEach(function (k) {
  if (!labels[k] && num(a[k]) != null) items.push([k, num(a[k]), Number(a[k]).toFixed(2)]);
  });
  if (items.length) return items;
  }
  var old=[['7日增长', r.growth_multiplier], ['年龄窗口', r.age_multiplier],
  ['分类效应', r.category_multiplier], ['链广度', r.breadth_multiplier]];
  var items2=old.filter(function (i) { return num(i[1]) > 0; })
  .map(function (i) { var v=Math.log(i[1]); return [i[0], v, (v > 0 ? '+' : '')+v.toFixed(2)]; });
  return items2.length ? items2 : null;
}
function farmStep(s) {
  if (s && typeof s === 'object') {
  var txt=[s.title || s.step || s.name, s.detail || s.desc || s.action].filter(Boolean).join('：');
  return { txt: txt || JSON.stringify(s), cost: s.cost || s.fee || '', time: s.time || s.duration || '' };
  }
  var t=String(s || ''), cost='', time='';
  var m=t.match(/费用[:：]\s*([^；;。]+)/); if (m) cost=m[1].trim();
  m=t.match(/用时[:：]\s*([^；;。]+)/); if (m) time=m[1].trim();
  t=t.replace(/费用[:：][^。]*。?/, '').replace(/用时[:：][^。]*。?/, '').trim();
  return { txt: t, cost: cost, time: time };
}
function openDetail(slug) {
  var r=bySlug(slug);
  detailSlug=slug;
  $('drawer').hidden=false; $('scrim').hidden=false;
  document.body.style.overflow='hidden';
  if (!r) {
  $('detailBody').innerHTML='<p class="empty">找不到协议：'+esc(slug)+'</p>';
  return;
  }
  var iv=bearBull(r), attr=attributionItems(r), flags=flagsOf(r);
  var pos=50;
  if (iv.bear > 0 && iv.bull > iv.bear && iv.base > 0) {
  pos=Math.min(98, Math.max(2,
  (Math.log(iv.base) - Math.log(iv.bear)) / (Math.log(iv.bull) - Math.log(iv.bear)) * 100));
  }
  var steps=Array.isArray(r.farm_steps) ? r.farm_steps : [];
  $('detailBody').innerHTML =
  '<div class="d-rank">RANK #'+(r.rank || '—')+(watchOf(r) ? ' · ★ 观察名单' : ' · 早期池')+'</div>' +
  '<h2 class="d-name">'+esc(r.name || r.slug)+'</h2>' +
  '<div class="d-meta">'+esc(r.category || '未分类')+' · '+esc(chainsOf(r).join('、') || '—') +
  '<br>年龄 '+fmtAge(r.age_days)+'（锚定快照日 '+esc(D.as_of || '—')+'）· slug '+esc(r.slug || '')+'</div>' +
  '<div class="d-badges">'+badge(r) +
  (flags.length ? '<span class="badge b-trap">⚑ '+flags.length+' 项风险红标</span>' : '')+'</div>' +
  '<div class="d-grid">' +
  '<div><span>TVL</span><b>'+fmt$(r.tvl_usd)+'</b></div>' +
  '<div><span>7 日变化</span><b class="'+pctCls(r.change_7d)+'">'+fmtPct(r.change_7d)+'</b></div>' +
  '<div><span>隐含价值</span><b>'+fmt$(r.implied_value_usd)+'</b></div>' +
  '<div><span>隐含 / TVL</span><b>'+fmtRatio(premium(r))+'</b></div></div>' +
  '<h3>Bear / Base / Bull 区间</h3>' +
  '<div class="interval"><div class="iv-track"><span class="iv-base" style="left:'+pos+'%"></span></div>' +
  '<div class="iv-lab"><span>BEAR<br><b>'+fmt$(iv.bear)+'</b></span>' +
  '<span class="mid">BASE<br><b>'+fmt$(iv.base)+'</b></span>' +
  '<span class="end">BULL<br><b>'+fmt$(iv.bull)+'</b></span></div></div>' +
  '<p class="note">共形校准区间，覆盖率 '+fmtRate(coverage())+'；白线为 Base（对数位置）。</p>' +
  '<h3>价值归因（log 贡献）</h3>' +
  (attr ? bars(attr, true) : '<div class="empty">无归因明细</div>') +
  '<h3>风险红标</h3>' +
  (flags.length
  ? '<div class="flags">'+flags.map(function (f) { return '<span class="flag">⚑ '+esc(f)+'</span>'; }).join('')+'</div>'
  : '<p class="noflag">✓ 未触发风险红标</p>') +
  '<h3>Farm 计划 · 六步</h3>' +
  (steps.length ? '<ol class="steps">'+steps.map(function (s) {
  var f=farmStep(s);
  return '<li>'+esc(f.txt) +
  ((f.cost || f.time) ? '<span class="chips">' +
  (f.cost ? '<span class="chip">费用 <b>'+esc(f.cost)+'</b></span>' : '') +
  (f.time ? '<span class="chip">用时 <b>'+esc(f.time)+'</b></span>' : '')+'</span>' : '')+'</li>';
  }).join('')+'</ol>' : '<div class="empty">无 Farm 计划</div>') +
  '<p class="note">「未记录到代币」≠确定未发币；Farm 只走官方链接，绝不为领奖付费。</p>';
  $('drawer').scrollTop=0;
}
function closeDetail() {
  detailSlug='';
  $('drawer').hidden=true; $('scrim').hidden=true;
  document.body.style.overflow='';
}
function renderValidation() {
  var V=D.validation || {};
  var oof=Array.isArray(V.oof) ? V.oof.filter(function (p) {
  return Array.isArray(p) && num(p[0]) != null && num(p[1]) != null;
  }) : [];
  if (oof.length) {
  var maxV=Math.max.apply(null, oof.map(function (p) { return Math.max(p[0], p[1]); }));
  var toUsd=maxV > 12 ? Math.exp : function (v) { return Math.pow(10, v); }; // ln 或 log10 自动判
  var vals=[];
  oof.forEach(function (p) { vals.push(toUsd(p[0]), toUsd(p[1])); });
  var dd=domain(vals, 0.06), lo=Math.pow(10, dd[0]), hi=Math.pow(10, dd[1]);
  $('cvScatter').innerHTML=scatterSVG({
  title: 'CV 预测与真实散点', h: 400, x0: dd[0], x1: dd[1], y0: dd[0], y1: dd[1],
  xTicks: logTicks(lo, hi), yTicks: logTicks(lo, hi), xFmt: fmt$, yFmt: fmt$,
  xLab: '真实市值（log）', yLab: 'OOF 预测（log）',
  body: function (sx, sy) {
  var s='<line class="diag" x1="'+sx(lo)+'" y1="'+sy(lo)+'" x2="'+sx(hi)+'" y2="'+sy(hi)+'"/>';
  oof.forEach(function (p) {
  s += '<circle cx="'+sx(toUsd(p[0]))+'" cy="'+sy(toUsd(p[1])) +
  '" r="3" fill="#4cc2ff" fill-opacity=".65"><title>'+esc(p[2] || '')+'</title></circle>';
  });
  return s;
  }
  });
  var mae=median(oof.map(function (p) { return Math.abs(p[1] - p[0]); }));
  $('cvNote').textContent='金线 y=x，点越贴线越准。n='+oof.length +
  '，中位绝对 log 误差 '+mae.toFixed(3)+'。';
  var byCat={};
  oof.forEach(function (p) {
  var c=p[2] || '未分类';
  (byCat[c]=byCat[c] || []).push(p[1] - p[0]);
  });
  var residItems=Object.keys(byCat).map(function (c) {
  var a=byCat[c], mean=a.reduce(function (s, v) { return s+v; }, 0) / a.length;
  return [c, mean, (mean > 0 ? '+' : '')+mean.toFixed(2)+' · n='+a.length];
  }).sort(function (a, b) { return b[1] - a[1]; });
  $('resid').innerHTML=bars(residItems, true);
  } else {
  $('cvScatter').innerHTML='<div class="empty">无 OOF 明细</div>';
  $('resid').innerHTML='<div class="empty">无 OOF 明细</div>';
  $('cvNote').textContent='';
  }
  var imp=Array.isArray(V.importance) ? V.importance.filter(function (i) {
  return Array.isArray(i) && num(i[1]) != null;
  }) : [];
  $('importance').innerHTML=imp.length ? bars(imp.slice()
  .sort(function (a, b) { return b[1] - a[1]; })
  .map(function (i) { return [String(i[0]), num(i[1]), num(i[1]).toFixed(3)]; }), false)
  : '<div class="empty">无特征重要性数据</div>';
  var abl=Array.isArray(V.ablation) ? V.ablation : [];
  if (abl.length) {
  var bestMed=Math.min.apply(null, abl.map(function (a) { return num(a.medale) == null ? 9 : a.medale; }));
  $('ablBody').innerHTML=abl.map(function (a) {
  var best=num(a.medale) === bestMed;
  return '<tr><td class="nm">'+esc(a.model || '—')+(best ? ' <span class="badge b-s">最佳</span>' : '')+'</td>' +
  '<td class="r">'+(num(a.medale) == null ? '—' : a.medale.toFixed(3))+'</td>' +
  '<td class="r">'+(num(a.spearman) == null ? '—' : a.spearman.toFixed(3))+'</td>' +
  '<td class="r">'+(num(a.top12)==null?'—':a.top12.toFixed(2)+' / 12')+'</td></tr>';
  }).join('');
  $('ablNote').textContent='MedALE 越小、Spearman 与 Top12 越高越好；最佳行已标注。';
  } else {
  $('ablBody').innerHTML='<tr><td colspan="4" class="empty">无消融结果</td></tr>';
  $('ablNote').textContent='';
  }
}
var rendered={};
function show(view) {
  ['overview', 'board', 'validation'].forEach(function (v) {
  $('view-'+v).hidden=v !== view;
  });
  Array.prototype.forEach.call(document.querySelectorAll('#tabs a'), function (a) {
  a.classList.toggle('on', a.dataset.v === view || (view === 'overview' && a.dataset.v === 'live' && location.hash === '#live'));
  });
  if (!rendered[view]) {
  rendered[view]=1;
  if (view === 'overview') { renderScatter(); renderTop12(); renderLive(); }
  if (view === 'board') { renderMatrix(); renderBoard(); }
  if (view === 'validation') renderValidation();
  }
}
function route() {
  var hash=location.hash || '#overview';
  var qpos=hash.indexOf('?');
  var path=qpos >= 0 ? hash.slice(0, qpos) : hash;
  var params=new URLSearchParams(qpos >= 0 ? hash.slice(qpos+1) : '');
  if (path.indexOf('#detail/') === 0) {
  show('board');
  openDetail(decodeURIComponent(path.slice(8)));
  return;
  }
  closeDetail();
  if (path === '#board') {
  F={ q: params.get('q') || '', cat: params.get('cat') || '', chain: params.get('chain') || '',
  tier: params.get('tier') || '', sort: params.get('sort') || 'value',
  watch: params.get('watch') === '1' };
  writeFilters();
  show('board');
  renderBoard();
  lastBoardHash=hash;
  } else if (path === '#validation' || path === '#model') {
  show('validation');
  } else if (path === '#live') {
  show('overview');
  setTimeout(function () { $('liveCard').scrollIntoView(); }, 30);
  } else {
  show('overview');
  if (path === '#overview' || path === '#' || path === '') window.scrollTo(0, 0);
  }
}
function gotoDetail(slug) {
  if ((location.hash || '').indexOf('#board') === 0) lastBoardHash=location.hash;
  location.hash='#detail/'+encodeURIComponent(slug);
}
document.addEventListener('click', function (e) {
  var t=e.target.closest ? e.target.closest('[data-slug]') : null;
  if (t && t.dataset.slug) gotoDetail(t.dataset.slug);
});
$('drawerX').addEventListener('click', function () { location.hash=lastBoardHash; });
$('scrim').addEventListener('click', function () { location.hash=lastBoardHash; });
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && detailSlug) location.hash=lastBoardHash;
});
window.addEventListener('hashchange', route);
if (!rows.length && !live.length) {
  $('metaLine').textContent='数据未加载：请先生成 ../radar-data.js';
}
renderHead();
renderKpis();
renderMemo();
initFilters();
if (!location.hash) {
  var qp=new URLSearchParams(location.search);
  if (qp.get('view') === 'detail' && qp.get('slug')) location.hash='#detail/'+qp.get('slug');
  else if (qp.get('view') === 'live') location.hash='#live';
  else if (qp.get('category')) location.hash='#board?cat='+encodeURIComponent(qp.get('category'));
}
route();
})();
