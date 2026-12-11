// 回测：用快照内已发币协议的真实市值作 ground truth，对比 radar-2 与 radar-3。
//
// 只用快照数据，不引外部数据。注意：radar-3 的校准系数（A 与分类系数）就是从
// 同一批已发币协议算出来的，所以回测是样本内验证——通过门槛是 sanity check，
// 不是官方评分（官方评分是密封 gate + AI 评委两两对比）；回测好不等于评委胜率高，
// 但回测差一定说明价值模型站不住脚。
//
// 对象：快照里全部 mcap_usd > 0 的已发币协议（mcap <= 0 是快照数据异常，对数误差
// 无定义，排除并计数）。
// 三个指标：
//   (a) 中位绝对对数误差 |ln(隐含/市值)|，越小越好；
//   (b) 隐含排名与真实市值排名的 Spearman 相关系数（平均秩），越大越好；
//   (c) top-12 命中率：隐含价值前 12 的已发币协议里，有几个进了真实市值前 12，越大越好。
// 通过门槛：radar-3 至少在 2 个指标上赢 radar-2，且第 3 个不输；否则不发布。
//
// 用法：node scripts/backtest.mjs [--input <snapshot.json 或目录>]

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  calibrate,
  impliedValue,
  impliedValueRadar2,
  parseSnapshot,
} from '../lib/model.ts';

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '../kit/token-radar-01-kit/input/snapshot.json');
const inputFile = inputArg.endsWith('.json')
  ? inputArg
  : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`backtest: 找不到快照 ${inputFile}\n`);
  process.exit(2);
}

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const cal = calibrate(snapshot);

const listedAll = snapshot.protocols.filter((p) => p.mcap_usd !== null);
const badMcap = listedAll.filter((p) => p.mcap_usd <= 0);
const rows = listedAll
  .filter((p) => p.mcap_usd > 0)
  .map((p) => ({
    slug: p.slug,
    name: p.name,
    mcap: p.mcap_usd,
    v2: impliedValueRadar2(p, snapshot.as_of),
    v3: impliedValue(p, snapshot.as_of, cal).implied,
  }));

console.log(`回测对象：${rows.length} 个已发币协议（mcap > 0）`);
console.log(`  排除：${badMcap.length} 个 mcap <= 0（数据异常，对数误差无定义）`);
console.log(
  `  其中 CEX：${rows.filter((r) => snapshot.protocols.find((p) => p.slug === r.slug)?.category === 'CEX').length} 个`,
);
console.log(
  `校准：A = ${cal.model.base_multiple.toFixed(4)}，全市场 mcap/TVL 中位数 = ${cal.overall_median.toFixed(4)}，` +
    `校准用已发币协议 ${cal.listed_kept}/${cal.listed_total} 个，` +
    `有校准分类系数的分类 ${Object.keys(cal.category_mult).length} 个`,
);

function median(sorted) {
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** (a) 中位绝对对数误差。 */
function medAbsLogErr(key) {
  const errs = rows
    .map((r) => Math.abs(Math.log(r[key] / r.mcap)))
    .sort((a, b) => a - b);
  return median(errs);
}

/** 降序排名（1 = 最大），并列取平均秩。 */
function ranks(values) {
  const idx = values.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const r = new Array(values.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
    i = j + 1;
  }
  return r;
}

function pearson(x, y) {
  const n = x.length;
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    cov += (x[i] - mx) * (y[i] - my);
    vx += (x[i] - mx) ** 2;
    vy += (y[i] - my) ** 2;
  }
  return cov / Math.sqrt(vx * vy);
}

/** (b) Spearman 相关系数。 */
function spearman(key) {
  const rx = ranks(rows.map((r) => r[key]));
  const ry = ranks(rows.map((r) => r.mcap));
  return pearson(rx, ry);
}

/** (c) top-12 命中率。 */
function topHit(key) {
  const byImp = [...rows]
    .sort((a, b) => b[key] - a[key] || (a.slug < b.slug ? -1 : 1))
    .slice(0, 12);
  const topMcap = new Set(
    [...rows].sort((a, b) => b.mcap - a.mcap).slice(0, 12).map((r) => r.slug),
  );
  return byImp.filter((r) => topMcap.has(r.slug)).length;
}

const a2 = medAbsLogErr('v2');
const a3 = medAbsLogErr('v3');
const b2 = spearman('v2');
const b3 = spearman('v3');
const c2 = topHit('v2');
const c3 = topHit('v3');

console.log('');
console.log('指标（radar-2 → radar-3）：');
console.log(`  (a) 中位绝对对数误差：${a2.toFixed(4)} → ${a3.toFixed(4)}（越小越好）`);
console.log(`  (b) Spearman 相关系数：${b2.toFixed(4)} → ${b3.toFixed(4)}（越大越好）`);
console.log(`  (c) top-12 命中率：${c2}/12 → ${c3}/12（越大越好）`);

const wins = [
  a3 < a2 ? 1 : a3 === a2 ? 0 : -1,
  b3 > b2 ? 1 : b3 === b2 ? 0 : -1,
  c3 > c2 ? 1 : c3 === c2 ? 0 : -1,
];
const winCount = wins.filter((w) => w === 1).length;
const loseCount = wins.filter((w) => w === -1).length;
const pass = winCount >= 2 && loseCount === 0;
console.log('');
console.log(
  `结论：radar-3 赢 ${winCount} 项、平 ${3 - winCount - loseCount} 项、输 ${loseCount} 项 → ` +
    (pass ? '通过门槛，可以发布' : '未通过门槛，停下汇报，不要发布'),
);
process.exit(pass ? 0 : 1);
