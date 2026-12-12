// Token Launch Radar 的评分模型：密封快照进，一张排名榜单出。
//
// 模型版本 radar-3.2：离线训练（scripts/train.py，sklearn Huber + LightGBM
// regression_l1 + CatBoost MAE，双目标 log(mcap) 与 log(mcap/tvl)），参数导出
// 到 lib/params.json；本文件在评分容器里只用 Node 标准库做确定性纯函数推理，
// 不联网、不读时钟（年龄锚定快照 as_of）。
//
// 集成成员（家族级非负权重，OOF 优化，组内均分）：
//   huber_y1/y2   sklearn HuberRegressor（核心特征子集，标准化）
//   lgbm_y1/y2    LightGBM L1 梯度提升（depth4 / leaves12 / min_child15，3 种子 bagging）
//   cat_y1/y2     CatBoost MAE oblivious 树（3 种子 bagging）
//   formula31     radar-3.1 乘性公式（运行时按快照已发币集重新校准 A 与分类系数）
//   powerlaw      简单 TVL 幂律 log(mcap)=a+b·log(tvl)（运行时 Huber 稳健拟合）
// 树模型与 Huber 的特征含 formula_log / powerlaw_log 两个堆叠特征（训练时
// 训练行用内层 OOF 校准防泄漏），以及 category 目标编码与链生态溢价
// （OOF 平滑；推理时按当前快照已发币集重算，快照已发币样本不足时回落到
// params.json 里导出的训练期映射）。
//
// 红线：特征禁用 mcap_usd / gecko_id / symbol。mcap 只作训练标签与划分已发币
// 校准集（mcap>1e4、tvl>1e4、非 CEX、mcap/tvl 1–99 分位去极值，与 radar-3.1
// calibrate 口径一致）；gecko_id/symbol 只用于判定“未记录到代币”。
//
// 不确定性：Bear/Bull 为 OOF 残差共形校准的 P20/P80（按 category 分桶、
// 样本不足收缩回全局），不是固定百分比浮动；覆盖率见 params.json 的 cv。
//
// 榜单覆盖观察名单全部 40 个（保底），再按模型分取 160 个观察名单之下、
// 未记录到代币、可排名的协议，共 200 行严格降序；另附 24 个已发币协议作
// 市场对照（带模型隐含值与残差），不参与排名。

import paramsJson from './params.json' with { type: 'json' };

/** 快照里的一个协议：恰好十个字段。 */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** 整份快照。 */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** radar-3.1 公式常数（公式仍是集成成员之一，仪表盘方法论栏会写出）。 */
export interface ModelConstants {
  base_multiple: number;
  tvl_exponent: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  missing_growth: number;
  unknown_age: number;
}

export const FORMULA = {
  tvl_exponent: 0.6,
  growth_weight: 0.1,
  growth_floor: -50,
  growth_cap: 100,
  missing_growth: 0.98,
  unknown_age: 0.95,
} as const;

/** 模型版本号。 */
export const MODEL_VERSION = 'radar-3.2';

/** 观察名单之下补多少行早期协议（按模型分取）。 */
export const EARLY_ROWS = 160;

/** 已发币对照带多少行（按市值取）。 */
export const LIVE_ROWS = 24;

/** 按快照内已发币协议校准出来的 radar-3.1 公式参数。 */
export interface Calibration {
  model: ModelConstants;
  category_mult: Record<string, number>;
  overall_median: number;
  listed_kept: number;
  listed_total: number;
}

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function quantile(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, n - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** 已发币校准集下标（与训练脚本 kept_listed 完全一致的口径）。 */
export function keptListed(snapshot: Snapshot): { kept: number[]; listedTotal: number } {
  const listed: number[] = [];
  snapshot.protocols.forEach((p, i) => {
    if (p.mcap_usd !== null && p.mcap_usd > 10_000 && p.tvl_usd > 10_000 && p.category !== 'CEX')
      listed.push(i);
  });
  const ratios = listed
    .map((i) => snapshot.protocols[i]!.mcap_usd! / snapshot.protocols[i]!.tvl_usd)
    .sort((a, b) => a - b);
  const lo = quantile(ratios, 0.01);
  const hi = quantile(ratios, 0.99);
  const kept = listed.filter((i) => {
    const p = snapshot.protocols[i]!;
    const r = p.mcap_usd! / p.tvl_usd;
    return r >= lo && r <= hi;
  });
  return { kept, listedTotal: listed.length };
}

/**
 * radar-3.1 校准：A 取去极值后 mcap / TVL^0.6 的中位数；分类系数取各分类
 * 残差中位数除以全市场残差中位数，贝叶斯平滑 (n·f+5)/(n+5) 后 clamp [0.75,1.35]。
 */
export function calibrate(snapshot: Snapshot): Calibration {
  const { kept, listedTotal } = keptListed(snapshot);
  const aValues = kept
    .map((i) => {
      const p = snapshot.protocols[i]!;
      return p.mcap_usd! / Math.pow(p.tvl_usd, FORMULA.tvl_exponent);
    })
    .sort((a, b) => a - b);
  const A = median(aValues);
  const byCategory = new Map<string, number[]>();
  for (const i of kept) {
    const p = snapshot.protocols[i]!;
    if (p.category === null) continue;
    const arr = byCategory.get(p.category) ?? [];
    arr.push(p.mcap_usd! / Math.pow(p.tvl_usd, FORMULA.tvl_exponent));
    byCategory.set(p.category, arr);
  }
  const category_mult: Record<string, number> = {};
  for (const [cat, arr] of byCategory) {
    const raw = median(arr.sort((a, b) => a - b)) / A;
    category_mult[cat] = clamp((arr.length * raw + 5) / (arr.length + 5), 0.75, 1.35);
  }
  return {
    model: {
      base_multiple: A,
      tvl_exponent: FORMULA.tvl_exponent,
      growth_weight: FORMULA.growth_weight,
      growth_floor: FORMULA.growth_floor,
      growth_cap: FORMULA.growth_cap,
      missing_growth: FORMULA.missing_growth,
      unknown_age: FORMULA.unknown_age,
    },
    category_mult,
    overall_median: A,
    listed_kept: kept.length,
    listed_total: listedTotal,
  };
}

/** 年龄系数（发币窗口曲线，非单调）。 */
export function ageMultiplier(age: number | null): number {
  if (age === null) return FORMULA.unknown_age;
  if (age < 90) return 0.9;
  if (age < 180) return 1.0;
  if (age <= 730) return 1.08;
  if (age <= 1460) return 1.0;
  return 0.85;
}

/** 多链系数：对数平滑。 */
export function breadthMultiplier(chains: string[]): number {
  return 1 + 0.04 * Math.log(Math.max(chains.length, 1));
}

/** 分类系数（校准版）：无已发币样本的分类回落到 1.0。 */
export function categoryMultCalibrated(category: string | null, cal: Calibration): number {
  if (category === null) return 1.0;
  return cal.category_mult[category] ?? 1.0;
}

const DAY_MS = 86_400_000;

/** 从 as_of 到 listed_at 的天数；任一日期缺失或非法时返回 null。 */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export interface ImpliedBreakdown {
  implied: number;
  growthPct: number | null;
  growthMult: number;
  ageMult: number;
  catMult: number;
  breadthMult: number;
  age: number | null;
}

/** 一个协议按 radar-3.1 公式的隐含价值及分项系数（集成成员之一）。 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  cal: Calibration,
): ImpliedBreakdown {
  const age = ageDays(asOf, protocol.listed_at);
  const growthPct =
    protocol.change_7d === null
      ? null
      : clamp(protocol.change_7d, FORMULA.growth_floor, FORMULA.growth_cap);
  const growthMult =
    growthPct === null ? FORMULA.missing_growth : 1 + (growthPct / 100) * FORMULA.growth_weight;
  const ageMult = ageMultiplier(age);
  const catMult = categoryMultCalibrated(protocol.category, cal);
  const breadthMult = breadthMultiplier(protocol.chains);
  const base = cal.model.base_multiple * Math.pow(protocol.tvl_usd, FORMULA.tvl_exponent);
  const implied = Math.max(1, Math.round(base * growthMult * ageMult * catMult * breadthMult));
  return { implied, growthPct, growthMult, ageMult, catMult, breadthMult, age };
}

/** radar-2 的旧公式，只供回测对照用。 */
const RADAR2 = {
  base_multiple: 0.25,
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
} as const;

export const CATEGORY_MULT_RADAR2: Record<string, number> = {
  Derivatives: 1.15,
  Dexs: 1.1,
  Lending: 1.1,
  'Prediction Market': 1.1,
  Yield: 1.05,
  RWA: 1.05,
  CDP: 1.05,
  'Risk Curators': 1.05,
  'Onchain Capital Allocator': 1.05,
  'Basis Trading': 1.05,
  'Leveraged Farming': 1.05,
  'Yield Aggregator': 1.05,
  Bridge: 0.9,
  'Canonical Bridge': 0.9,
  'Liquid Staking': 0.9,
  'Liquid Restaking': 0.9,
  'Restaked BTC': 0.9,
  CEX: 0.9,
};

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 一个协议按 radar-2 的隐含价值（回测对照）。 */
export function impliedValueRadar2(protocol: SnapshotProtocol, asOf: string): number {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = clamp(rawGrowth, RADAR2.growth_floor, RADAR2.growth_cap);
  const growthMult = 1 + (growthPct / 100) * RADAR2.growth_weight;
  const ageForModel = age ?? RADAR2.unknown_age_days;
  const maturityMult =
    RADAR2.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), RADAR2.maturity_days) / RADAR2.maturity_days) *
      RADAR2.maturity_range;
  const catMult =
    protocol.category === null ? 1.0 : (CATEGORY_MULT_RADAR2[protocol.category] ?? 1.0);
  const base = protocol.tvl_usd * RADAR2.base_multiple;
  return Math.max(1, Math.round(base * growthMult * maturityMult * catMult));
}

/** DefiLlama 的版本标记规则：名字以版本号结尾的是另一个协议的池子。 */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** 是否未记录到任何代币（不等于“没有代币”，只是快照里没记录）。 */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** 是否可排名：未记录到代币、不是交易所、名字不带版本标记。 */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

// ---------------------------------------------------------------------------
// radar-3.2 推理引擎：params.json 参数 + 运行时无监督/校准统计，纯函数。
// 特征顺序与 scripts/train.py 的 FEATURES 严格一致（36 维）。
// ---------------------------------------------------------------------------

type TreeNode = number | [number, number, TreeNode, TreeNode];
interface OblivTree {
  l: [number, number][]; // levels: [feature, threshold]
  v: number[]; // leaf values
}
interface HuberParams {
  mu: number[];
  sd: number[];
  beta: number[];
}
interface RadarParams {
  model_version: string;
  features: string[];
  members: string[];
  weights: number[];
  huber_y1: HuberParams;
  huber_y2: HuberParams;
  lgbm: { lr: number; init_y1: number; init_y2: number };
  cat: { lr: number; init_y1: number; init_y2: number; bit_order: string };
  formula_fallback: { A: number; cat_mult: Record<string, number> };
  powerlaw_fallback: [number, number];
  te_fallback: {
    global_logratio: number;
    cat: Record<string, number>;
    chain: Record<string, number>;
  };
  conformal: {
    q20: number;
    q80: number;
    by_category: Record<string, [number, number]>;
    coverage: number;
  };
  cv: { medale: number; spearman: number; top12: number; coverage: number };
  validation: {
    oof: [number, number, string | null][];
    importance: [string, number][];
    ablation: { model: string; medale: number; spearman: number; top12: number }[];
    coverage: number;
  };
  lgbm_y1: TreeNode[];
  lgbm_y2: TreeNode[];
  cat_y1: OblivTree[];
  cat_y2: OblivTree[];
}

const PARAMS = paramsJson as unknown as RadarParams;

const MAIN_CHAINS = [
  'Ethereum',
  'Solana',
  'Base',
  'Arbitrum',
  'Binance', // 快照里 BNB 链写作 Binance；推理同时接受 'BNB'
  'Sui',
  'Polygon',
  'Avalanche',
] as const;

interface Context {
  snapshot: Snapshot;
  logTvl: number[];
  age: (number | null)[];
  gWinsor: (number | null)[];
  catMedianLogTvl: Map<string | null, number>;
  catMedianG: Map<string | null, number>;
  catSize: Map<string | null, number>;
  catPct: number[];
  cohortPct: number[];
  chainLogFreq: Map<string, number>;
}

function cohortKey(age: number | null): string {
  if (age === null) return 'unknown';
  if (age < 90) return 'lt90';
  if (age < 365) return '90_365';
  if (age < 730) return '365_730';
  if (age <= 1460) return '730_1460';
  return 'gt1460';
}

function fillPercentiles(ctx: { logTvl: number[] }, groups: Map<string, number[]>, out: number[]): void {
  for (const idx of groups.values()) {
    if (idx.length === 1) {
      out[idx[0]!] = 0.5;
      continue;
    }
    const sorted = [...idx].sort((a, b) => ctx.logTvl[a]! - ctx.logTvl[b]! || a - b);
    let i = 0;
    while (i < sorted.length) {
      let j = i;
      while (j + 1 < sorted.length && ctx.logTvl[sorted[j + 1]!] === ctx.logTvl[sorted[i]!]) j++;
      const pct = (i + j) / 2 / (sorted.length - 1);
      for (let k = i; k <= j; k++) out[sorted[k]!] = pct;
      i = j + 1;
    }
  }
}

/** 全量快照无监督统计（与训练脚本 Context 同法；决赛快照上运行时重算）。 */
function buildContext(snapshot: Snapshot): Context {
  const ps = snapshot.protocols;
  const logTvl = ps.map((p) => Math.log(Math.max(p.tvl_usd, 1)));
  const age = ps.map((p) => ageDays(snapshot.as_of, p.listed_at));
  const gWinsor = ps.map((p) =>
    p.change_7d === null ? null : clamp(p.change_7d, -75, 200),
  );
  const catGroups = new Map<string, number[]>();
  ps.forEach((p, i) => {
    const key = p.category ?? '__null__';
    const arr = catGroups.get(key) ?? [];
    arr.push(i);
    catGroups.set(key, arr);
  });
  const catMedianLogTvl = new Map<string | null, number>();
  const catMedianG = new Map<string | null, number>();
  const catSize = new Map<string | null, number>();
  for (const [key, idx] of catGroups) {
    const cat = key === '__null__' ? null : key;
    catMedianLogTvl.set(cat, median(idx.map((i) => logTvl[i]!).sort((a, b) => a - b)));
    const gs = idx.map((i) => gWinsor[i]).filter((g): g is number => g !== null);
    catMedianG.set(cat, gs.length > 0 ? median(gs.sort((a, b) => a - b)) : 0);
    catSize.set(cat, idx.length);
  }
  const catPct = new Array<number>(ps.length).fill(0.5);
  fillPercentiles({ logTvl }, catGroups, catPct);
  const cohortGroups = new Map<string, number[]>();
  age.forEach((a, i) => {
    const key = cohortKey(a);
    const arr = cohortGroups.get(key) ?? [];
    arr.push(i);
    cohortGroups.set(key, arr);
  });
  const cohortPct = new Array<number>(ps.length).fill(0.5);
  fillPercentiles({ logTvl }, cohortGroups, cohortPct);
  const freq = new Map<string, number>();
  for (const p of ps) for (const c of p.chains) freq.set(c, (freq.get(c) ?? 0) + 1);
  const chainLogFreq = new Map<string, number>();
  for (const [c, n] of freq) chainLogFreq.set(c, Math.log1p(n));
  return {
    snapshot,
    logTvl,
    age,
    gWinsor,
    catMedianLogTvl,
    catMedianG,
    catSize,
    catPct,
    cohortPct,
    chainLogFreq,
  };
}

interface RuntimeCalib {
  cal: Calibration;
  powerlaw: [number, number]; // log(mcap) = a + b·log(tvl)
  catTe: Map<string, number>;
  chainPremium: Map<string, number>;
  kept: number[];
}

/** Huber 稳健线性拟合 y≈a+b·x（IRLS，delta=1），幂律成员与散点拟合共用。 */
function huberLine(xs: number[], ys: number[]): [number, number] {
  const n = xs.length;
  let w = new Array<number>(n).fill(1);
  let a = 0;
  let b = 0;
  for (let iter = 0; iter < 50; iter++) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      sw += w[i]!;
      sx += w[i]! * xs[i]!;
      sy += w[i]! * ys[i]!;
      sxx += w[i]! * xs[i]! * xs[i]!;
      sxy += w[i]! * xs[i]! * ys[i]!;
    }
    const det = sw * sxx - sx * sx;
    if (Math.abs(det) < 1e-12) break;
    const aNew = (sy * sxx - sx * sxy) / det;
    const bNew = (sw * sxy - sx * sy) / det;
    const done = Math.abs(aNew - a) < 1e-12 && Math.abs(bNew - b) < 1e-12;
    a = aNew;
    b = bNew;
    if (done) break;
    w = ys.map((y, i) => {
      const r = Math.abs(y - (a + b * xs[i]!));
      return r <= 1 ? 1 : 1 / r;
    });
  }
  return [a, b];
}

const TE_SMOOTH = 8;

/**
 * 运行时校准：公式 A/分类系数、幂律、category 目标编码、链生态溢价都按当前
 * 快照的已发币校准集重算（与训练时 fold 内校准同口径，决赛重评自动适应新
 * 快照）；已发币样本 <20 时回落 params.json 导出的训练期参数。
 */
function runtimeCalib(ctx: Context): RuntimeCalib {
  const snapshot = ctx.snapshot;
  const { kept } = keptListed(snapshot);
  if (kept.length < 20) {
    const cal: Calibration = {
      model: {
        base_multiple: PARAMS.formula_fallback.A,
        tvl_exponent: FORMULA.tvl_exponent,
        growth_weight: FORMULA.growth_weight,
        growth_floor: FORMULA.growth_floor,
        growth_cap: FORMULA.growth_cap,
        missing_growth: FORMULA.missing_growth,
        unknown_age: FORMULA.unknown_age,
      },
      category_mult: PARAMS.formula_fallback.cat_mult,
      overall_median: PARAMS.formula_fallback.A,
      listed_kept: kept.length,
      listed_total: kept.length,
    };
    return {
      cal,
      powerlaw: PARAMS.powerlaw_fallback,
      catTe: new Map(Object.entries(PARAMS.te_fallback.cat)),
      chainPremium: new Map(Object.entries(PARAMS.te_fallback.chain)),
      kept,
    };
  }
  const cal = calibrate(snapshot);
  const xs = kept.map((i) => ctx.logTvl[i]!);
  const ys = kept.map((i) => Math.log(snapshot.protocols[i]!.mcap_usd!));
  const powerlaw = huberLine(xs, ys);
  const logRatio = kept.map(
    (i) => Math.log(snapshot.protocols[i]!.mcap_usd! / snapshot.protocols[i]!.tvl_usd),
  );
  const glob = logRatio.reduce((s, v) => s + v, 0) / logRatio.length;
  const catSum = new Map<string, number>();
  const catN = new Map<string, number>();
  const chSum = new Map<string, number>();
  const chN = new Map<string, number>();
  kept.forEach((pi, k) => {
    const p = snapshot.protocols[pi]!;
    if (p.category !== null) {
      catSum.set(p.category, (catSum.get(p.category) ?? 0) + logRatio[k]!);
      catN.set(p.category, (catN.get(p.category) ?? 0) + 1);
    }
    for (const ch of p.chains) {
      chSum.set(ch, (chSum.get(ch) ?? 0) + logRatio[k]!);
      chN.set(ch, (chN.get(ch) ?? 0) + 1);
    }
  });
  const catTe = new Map<string, number>();
  for (const [c, s] of catSum)
    catTe.set(c, (s + TE_SMOOTH * glob) / (catN.get(c)! + TE_SMOOTH) - glob);
  const chainPremium = new Map<string, number>();
  for (const [c, s] of chSum)
    chainPremium.set(c, (s + TE_SMOOTH * glob) / (chN.get(c)! + TE_SMOOTH) - glob);
  return { cal, powerlaw, catTe, chainPremium, kept };
}

/** radar-3.1 公式对数预测（堆叠特征 formula_log 亦用此值）。 */
function formulaLog(ctx: Context, i: number, rc: RuntimeCalib): number {
  const p = ctx.snapshot.protocols[i]!;
  const v = impliedValue(p, ctx.snapshot.as_of, rc.cal);
  const base =
    Math.log(rc.cal.model.base_multiple) +
    FORMULA.tvl_exponent * ctx.logTvl[i]! +
    Math.log(v.growthMult * v.ageMult * v.catMult * v.breadthMult);
  return base;
}

/** 36 维特征，与 scripts/train.py Context.features 逐项一致。 */
function features(ctx: Context, i: number, rc: RuntimeCalib, fLog: number, pLog: number): number[] {
  const p = ctx.snapshot.protocols[i]!;
  const lt = ctx.logTvl[i]!;
  const g = ctx.gWinsor[i]!;
  const gv = g === null ? 0 : g;
  const age = ctx.age[i]!;
  const ageEff = age === null ? 730 : age;
  const cc = Math.max(p.chains.length, 1);
  const chainSet = new Set(p.chains);
  if (chainSet.has('BNB')) chainSet.add('Binance');
  const catTe = p.category === null ? 0 : (rc.catTe.get(p.category) ?? 0);
  const chainPrem =
    p.chains.length > 0
      ? p.chains.reduce((s, c) => s + (rc.chainPremium.get(c) ?? 0), 0) / p.chains.length
      : 0;
  const row: number[] = [
    lt,
    clamp(((lt - 18) / 3) ** 2, 0, 9),
    Math.sign(gv) * Math.log1p(Math.abs(gv)),
    Math.log1p(Math.abs(gv)),
    Math.max(gv, 0) / 100,
    Math.min(gv, 0) / 100,
    g === null ? 1 : 0,
    Math.log1p(ageEff),
    age === null ? 1 : 0,
    age !== null && age < 90 ? 1 : 0,
    age !== null && age >= 90 && age < 180 ? 1 : 0,
    age !== null && age >= 180 && age <= 730 ? 1 : 0,
    age !== null && age > 730 && age <= 1460 ? 1 : 0,
    age !== null && age > 1460 ? 1 : 0,
    p.chains.length,
    Math.log(cc),
    lt / cc,
    lt - Math.log(cc),
  ];
  for (const c of MAIN_CHAINS) row.push(chainSet.has(c) ? 1 : 0);
  row.push(
    ctx.catPct[i]!,
    lt - (ctx.catMedianLogTvl.get(p.category) ?? lt),
    g === null ? 0 : (gv - (ctx.catMedianG.get(p.category) ?? 0)) / 100,
    Math.log1p(ctx.catSize.get(p.category) ?? 1),
    ctx.cohortPct[i]!,
    lt / Math.log1p(ageEff + 1),
    p.chains.length > 0
      ? p.chains.reduce((s, c) => s + (ctx.chainLogFreq.get(c) ?? 0), 0) / p.chains.length
      : 0,
    catTe,
    chainPrem,
    fLog,
    pLog,
  );
  return row;
}

function huberPredict(m: HuberParams, x: number[]): number {
  let s = m.beta[0]!;
  for (let j = 0; j < x.length; j++) {
    const bj = m.beta[j + 1]!;
    if (bj !== 0) s += (bj * (x[j]! - m.mu[j]!)) / m.sd[j]!;
  }
  return s;
}

function evalTree(node: TreeNode, x: number[]): number {
  let cur = node;
  while (Array.isArray(cur)) cur = x[cur[0]]! <= cur[1] ? cur[2] : cur[3];
  return cur;
}

function evalObliv(tree: OblivTree, x: number[], bitOrder: string): number {
  let leaf = 0;
  tree.l.forEach(([f, thr], k) => {
    const bit = x[f]! > thr ? 1 : 0;
    // CatBoost 导出的叶索引为 LSB 序（首个分裂是最低位）；numpy 回退实现为 MSB 序。
    if (bitOrder === 'lsb') leaf |= bit << k;
    else leaf = leaf * 2 + bit;
  });
  return tree.v[leaf] ?? 0;
}

export interface Prediction {
  /** 集成对数预测（已 clamp 到 [0, 28]）。 */
  logImplied: number;
  implied: number;
  bear: number;
  bull: number;
  formulaLog: number;
  powerlawLog: number;
  growthMult: number;
  ageMult: number;
  catMult: number;
  breadthMult: number;
  age: number | null;
  attribution: {
    tvl: number;
    growth: number;
    age: number;
    category: number;
    chains: number;
    other: number;
  };
}

/** 单个协议的 radar-3.2 集成预测 + 共形区间 + log 空间归因。 */
function predict(ctx: Context, i: number, rc: RuntimeCalib): Prediction {
  const p = ctx.snapshot.protocols[i]!;
  const lt = ctx.logTvl[i]!;
  const fLog = formulaLog(ctx, i, rc);
  const pLog = rc.powerlaw[0] + rc.powerlaw[1] * lt;
  const x = features(ctx, i, rc, fLog, pLog);
  const memberPred: Record<string, number> = {
    huber_y1: huberPredict(PARAMS.huber_y1, x),
    huber_y2: lt + huberPredict(PARAMS.huber_y2, x),
    lgbm_y1:
      PARAMS.lgbm.init_y1 +
      PARAMS.lgbm.lr * PARAMS.lgbm_y1.reduce((s, t) => s + evalTree(t, x), 0),
    lgbm_y2:
      lt +
      PARAMS.lgbm.init_y2 +
      PARAMS.lgbm.lr * PARAMS.lgbm_y2.reduce((s, t) => s + evalTree(t, x), 0),
    cat_y1:
      PARAMS.cat.init_y1 +
      PARAMS.cat.lr * PARAMS.cat_y1.reduce((s, t) => s + evalObliv(t, x, PARAMS.cat.bit_order), 0),
    cat_y2:
      lt +
      PARAMS.cat.init_y2 +
      PARAMS.cat.lr * PARAMS.cat_y2.reduce((s, t) => s + evalObliv(t, x, PARAMS.cat.bit_order), 0),
    formula31: fLog,
    powerlaw: pLog,
  };
  let logImplied = 0;
  PARAMS.members.forEach((m, k) => {
    logImplied += (PARAMS.weights[k] ?? 0) * (memberPred[m] ?? fLog);
  });
  logImplied = clamp(logImplied, 0, 28);
  const implied = Math.max(1, Math.round(Math.exp(logImplied)));
  const q =
    p.category === null
      ? undefined
      : PARAMS.conformal.by_category[p.category];
  const q20 = q ? q[0] : PARAMS.conformal.q20;
  const q80 = q ? q[1] : PARAMS.conformal.q80;
  const bear = Math.max(1, Math.min(implied, Math.round(Math.exp(logImplied + q20))));
  const bull = Math.max(implied, Math.round(Math.exp(logImplied + q80)));
  const v = impliedValue(p, ctx.snapshot.as_of, rc.cal);
  // 归因：公式分项（tvl/增长/年龄/分类/多链）+ 集成修正项 other，
  // 六项求和严格等于 log(隐含价值)（四舍五入到 4 位后由 other 吸收尾差）。
  const tvlPart = Math.log(rc.cal.model.base_multiple) + FORMULA.tvl_exponent * lt;
  const parts = {
    tvl: round4(tvlPart),
    growth: round4(Math.log(v.growthMult)),
    age: round4(Math.log(v.ageMult)),
    category: round4(Math.log(v.catMult)),
    chains: round4(Math.log(v.breadthMult)),
    other: 0,
  };
  parts.other = round4(
    logImplied - (parts.tvl + parts.growth + parts.age + parts.category + parts.chains),
  );
  return {
    logImplied,
    implied,
    bear,
    bull,
    formulaLog: fLog,
    powerlawLog: pLog,
    growthMult: v.growthMult,
    ageMult: v.ageMult,
    catMult: v.catMult,
    breadthMult: v.breadthMult,
    age: v.age,
    attribution: parts,
  };
}

// ---------------------------------------------------------------------------
// 风险标记 / 观察名单分级 / 量化挖矿计划
// ---------------------------------------------------------------------------

/**
 * 风险标记（阈值写死在此，仪表盘原样展示）：
 *   Wash-Spike          change_7d > +150%（疑似刷量插针）
 *   Liquidity Drain     change_7d < -40%（流动性一周腰斩级流出）
 *   Multi-Chain Thinning tvl < $500k 且 chains >= 5（多链摊薄；本快照 TVL 下限
 *                        约 $5M，该标记在决赛快照 TVL 更低时才会触发）
 *   Stale Listing       上线 > 1460 天仍未发币（钉子户）
 *   Thin TVL            tvl < $10M
 *   Missing Growth/Age  change_7d / listed_at 缺失
 *   Crowded Category    分类协议数 >= 50 且自身 TVL 在分类内低于中位
 */
export function riskFlags(ctx: Context, i: number): string[] {
  const p = ctx.snapshot.protocols[i]!;
  const flags: string[] = [];
  if (p.change_7d !== null && p.change_7d > 150) flags.push('Wash-Spike');
  if (p.change_7d !== null && p.change_7d < -40) flags.push('Liquidity Drain');
  if (p.tvl_usd < 500_000 && p.chains.length >= 5) flags.push('Multi-Chain Thinning');
  const age = ctx.age[i]!;
  if (age !== null && age > 1460) flags.push('Stale Listing');
  if (p.tvl_usd < 10_000_000) flags.push('Thin TVL');
  if (p.change_7d === null) flags.push('Missing Growth');
  if (age === null) flags.push('Missing Age');
  if ((ctx.catSize.get(p.category) ?? 0) >= 50 && ctx.catPct[i]! < 0.5)
    flags.push('Crowded Category');
  return flags;
}

export type Tier = 'S' | 'momentum' | 'core' | 'trap';

/**
 * 观察名单分级（仅 watchlist 行打 tier，其余为 null；按顺序判定）：
 *   trap     资本效率 implied/tvl < 0.05，或 change_7d < -15%，或
 *            上线 > 1095 天且 change_7d <= 0，或带 Wash-Spike/Liquidity Drain
 *   momentum 上线 <= 365 天且（change_7d >= +3% 或同龄队列 TVL 分位 >= 0.85）
 *   S        implied/tvl >= 0.15 且 change_7d >= -5% 且无严重标记
 *   core     其余观察名单协议
 */
export function tierOf(
  p: SnapshotProtocol,
  age: number | null,
  implied: number,
  cohortPct: number,
  flags: string[],
): Tier {
  const odds = implied / Math.max(p.tvl_usd, 1);
  const g = p.change_7d;
  if (
    odds < 0.05 ||
    (g !== null && g < -15) ||
    (age !== null && age > 1095 && g !== null && g <= 0) ||
    flags.includes('Wash-Spike') ||
    flags.includes('Liquidity Drain')
  )
    return 'trap';
  if (age !== null && age <= 365 && ((g !== null && g >= 3) || cohortPct >= 0.85))
    return 'momentum';
  if (odds >= 0.15 && (g === null || g >= -5)) return 'S';
  return 'core';
}

/** 挖矿计划的一步。 */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** 一步写成一句话：动作 + 费用 + 用时；长度控制在 20–600 字之间。 */
export function stepText(step: FarmStep): string {
  let s = `${step.text}费用：${step.cost}；用时：${step.time}。`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s}完成后在协议自己的页面上确认仓位已记录。`;
  return s;
}

function fmtUsd(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${Math.round(v)}`;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : '其主链';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `在 ${chain} 上向 ${name} 存入 $${capital} 的 USDC 做借贷，保持仓位敞开`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm'))
    return `在 ${chain} 上向 ${name} 的主力池提供 $${capital} 的流动性，保持仓位敞开`;
  if (c.includes('bridge'))
    return `通过 ${name} 把 $${capital} 的 USDC 跨到 ${chain}，并在目标链上使用这笔资金`;
  if (c.includes('staking') || c.includes('restak'))
    return `通过 ${name} 质押 $${capital} 的链上质押资产，并保管好质押凭证`;
  if (c.includes('perpetual') || c.includes('derivative'))
    return `在 ${name} 存入 $${capital} 的 USDC 做保证金，开一笔小额对冲仓`;
  if (c.includes('prediction')) return `在 ${name} 存入 $${capital}，下一个市场方向的仓位`;
  if (c.includes('curator') || c.includes('allocator'))
    return `在 ${chain} 上向 ${name} 的金库存入 $${capital}，持有份额`;
  if (c.includes('stable')) return `在 ${chain} 上通过 ${name} 铸造或存入 $${capital} 的稳定资产`;
  if (c.includes('rwa')) return `在 ${chain} 上铸造 $${capital} 的 ${name} 收益资产并持有`;
  if (c.includes('insurance')) return `在 ${chain} 上向 ${name} 购买 $${capital} 的保险并保留保单`;
  return `在 ${chain} 上向 ${name} 存入 $${capital} 的 USDC，保持仓位敞开`;
}

export interface FarmContext {
  implied: number;
  bear: number;
  bull: number;
  cohortPct: number;
  catSize: number;
  tier: Tier | null;
  flags: string[];
}

/**
 * 量化挖矿计划：六步结构不变，每步注入模型数字——资本效率赔率
 * implied/tvl、Bear/Bull 区间、退出触发器（change_7d<-15% 减仓、<-40% 或
 * TVL 跌破 70% 退出）、稀释风险（分类拥挤度/链数/年龄）、费用与用时。
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, fc?: FarmContext): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const implied = fc?.implied ?? Math.round(p.tvl_usd * 0.25);
  const bear = fc?.bear ?? Math.round(implied * 0.25);
  const bull = fc?.bull ?? Math.round(implied * 4);
  const odds = implied / Math.max(p.tvl_usd, 1);
  const budgetPct = odds >= 0.5 ? 2 : odds >= 0.15 ? 1 : 0.5;
  const gTxt =
    p.change_7d === null ? '7日变化缺失' : `7日TVL变化${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}%`;
  const exitTvl = fmtUsd(p.tvl_usd * 0.7);
  const flagTxt =
    fc && fc.flags.length > 0 ? `当前标记：${fc.flags.join('、')}，仓位再减半。` : '当前无风险标记。';
  return [
    {
      text:
        `先算资本效率再动手：${p.name} 模型隐含价值 ${fmtUsd(implied)}（P20 ${fmtUsd(bear)} / P80 ${fmtUsd(bull)}），` +
        `隐含赔率 implied/TVL=${odds.toFixed(2)}，${gTxt}；按赔率档位只分配挖矿总预算的 ${budgetPct}%，` +
        `用只放挖矿资金的新钱包，助记词离线保管`,
      cost: '首笔交易 gas 不到 $3',
      time: '5 分钟',
    },
    {
      text:
        `${action}；入场前只从协议官网公布的链接进入，先用 $5 小额试单确认合约与到账，` +
        `滑点设 0.5% 以内；若当周 change_7d 已跌破 -15% 就推迟入场等企稳`,
      cost: `$${capital} 本金，gas 约 $${capital >= 150 ? 8 : 4}`,
      time: '15 分钟搭建',
    },
    {
      text:
        `每周做一次合格操作（存款、借款、兑换或投票）并记录当周 change_7d 与 TVL；` +
        `该协议同龄队列 TVL 分位 ${fc ? Math.round(fc.cohortPct * 100) : 50}%、` +
        `${p.category ?? '未分类'}赛道共 ${fc?.catSize ?? 1} 个协议在抢同一批空投预算，活跃度不能断档`,
      cost: '每周 gas 约 $2',
      time: '每周 10 分钟',
    },
    {
      text:
        `仓位至少持有 ${hold} 天，让活跃记录落在不止一次快照里；稀释风险：上线 ${age === null ? '天数未知' : `${age} 天`}、` +
        `覆盖 ${p.chains.length} 条链，TVL ${fmtUsd(p.tvl_usd)} 若继续膨胀而隐含价值不变，单位资金赔率会被摊薄，每 14 天重算一次 implied/TVL`,
      cost: `$${capital} 一直放在仓位里`,
      time: `${hold} 天`,
    },
    {
      text:
        `退出触发器写死：change_7d < -15% 先减仓一半，change_7d < -40% 或 TVL 跌破 ${exitTvl}（现值的 70%）全部退出；` +
        `${flagTxt}取款/领奖前只点协议自己公布的链接，绝不为领奖付费或签陌生授权`,
      cost: '查看不花钱，领奖不付费',
      time: '10 分钟',
    },
    {
      text:
        `把钱包地址、日期、每笔交易与当时的 implied/TVL 记进挖矿日志；若复盘时隐含价值跌破 P20 的 ${fmtUsd(bear)} ` +
        `或分级降为 trap，停止追加并按第 5 步触发器退出，不补仓摊平`,
      cost: '只花记账的时间',
      time: '5 分钟',
    },
  ];
}

// ---------------------------------------------------------------------------
// 榜单 / 对照 / 仪表盘数据
// ---------------------------------------------------------------------------

/** board.json 的一行（保留 radar-3.1 全部字段，新增区间/分级/归因）。 */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  bear_usd: number;
  bull_usd: number;
  watch: boolean;
  tier: Tier | null;
  flags: string[];
  attribution: Prediction['attribution'];
  model: {
    base_multiple: number;
    growth_pct: number | null;
    growth_multiplier: number;
    age_multiplier: number;
    category_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** 仪表盘行（window.RADAR.rows）。 */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_value_usd: number;
  bear_usd: number;
  bull_usd: number;
  watch: boolean;
  tier: Tier | null;
  flags: string[];
  attribution: Prediction['attribution'];
  farm_steps: string[];
  // 兼容旧仪表盘的附加字段
  mcap_usd: number | null;
  listed_at: string | null;
  growth_multiplier: number;
  age_multiplier: number;
  category_multiplier: number;
  breadth_multiplier: number;
}

/** 已发币对照行（带模型隐含值与对数残差 log(mcap)-log(implied)）。 */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  implied_value_usd: number;
  residual_log: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  kpis: {
    protocols: number;
    listed: number;
    watchlist: number;
    cv: { medale: number; spearman: number; top12: number; coverage: number };
  };
  rows: RadarRow[];
  live: LiveRow[];
  scatter_fit: { a: number; b: number; sigma: number };
  validation: RadarParams['validation'];
  memo: { findings: string[]; top5: string[]; avoid3: string[] };
}

interface Scored {
  i: number;
  pred: Prediction;
  flags: string[];
  tier: Tier | null;
  watch: boolean;
}

function scoreAll(ctx: Context, rc: RuntimeCalib): Scored[] {
  const watchSet = new Set(ctx.snapshot.watchlist);
  return ctx.snapshot.protocols.map((p, i) => {
    const pred = predict(ctx, i, rc);
    const flags = riskFlags(ctx, i);
    const watch = watchSet.has(p.slug);
    const tier = watch ? tierOf(p, pred.age, pred.implied, ctx.cohortPct[i]!, flags) : null;
    return { i, pred, flags, tier, watch };
  });
}

function boardFromScored(ctx: Context, rc: RuntimeCalib, scored: Scored[]): BoardRow[] {
  const snapshot = ctx.snapshot;
  const bySlug = new Map(snapshot.protocols.map((p, i) => [p.slug, i]));
  const chosen = new Set<number>();
  for (const slug of snapshot.watchlist) {
    const i = bySlug.get(slug);
    if (i !== undefined) chosen.add(i);
  }
  const early = scored
    .filter(
      (s) =>
        !chosen.has(s.i) &&
        isRankable(snapshot.protocols[s.i]!) &&
        snapshot.protocols[s.i]!.tvl_usd < snapshot.floor_usd,
    )
    .sort(
      (a, b) =>
        b.pred.implied - a.pred.implied ||
        (snapshot.protocols[a.i]!.slug < snapshot.protocols[b.i]!.slug ? -1 : 1),
    )
    .slice(0, EARLY_ROWS);
  for (const s of early) chosen.add(s.i);
  const rows = [...chosen].map((i) => scored[i]!);
  rows.sort(
    (a, b) =>
      b.pred.implied - a.pred.implied ||
      (snapshot.protocols[a.i]!.slug < snapshot.protocols[b.i]!.slug ? -1 : 1),
  );
  return rows.map((s, rank) => {
    const p = snapshot.protocols[s.i]!;
    const fc: FarmContext = {
      implied: s.pred.implied,
      bear: s.pred.bear,
      bull: s.pred.bull,
      cohortPct: ctx.cohortPct[s.i]!,
      catSize: ctx.catSize.get(p.category) ?? 1,
      tier: s.tier,
      flags: s.flags,
    };
    return {
      rank: rank + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token' as const,
      age_days: s.pred.age,
      implied_value_usd: s.pred.implied,
      bear_usd: s.pred.bear,
      bull_usd: s.pred.bull,
      watch: s.watch,
      tier: s.tier,
      flags: s.flags,
      attribution: s.pred.attribution,
      model: {
        base_multiple: round4(rc.cal.model.base_multiple),
        growth_pct:
          p.change_7d === null
            ? null
            : clamp(p.change_7d, FORMULA.growth_floor, FORMULA.growth_cap),
        growth_multiplier: round4(s.pred.growthMult),
        age_multiplier: round4(s.pred.ageMult),
        category_multiplier: round4(s.pred.catMult),
        breadth_multiplier: round4(s.pred.breadthMult),
        age_days: s.pred.age,
      },
      farm_steps: farmSteps(p, s.pred.age, fc).map(stepText),
    };
  });
}

/** 榜单：观察名单 40 全保底 + 非观察名单可排名按模型分补 160，合并严格降序。 */
export function buildBoard(snapshot: Snapshot, cal?: Calibration): BoardRow[] {
  const ctx = buildContext(snapshot);
  const rc = runtimeCalib(ctx);
  if (cal !== undefined) rc.cal = cal;
  return boardFromScored(ctx, rc, scoreAll(ctx, rc));
}

/** 已发币协议按市值取前 24 个作对照，带模型隐含值与残差。 */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  const ctx = buildContext(snapshot);
  const rc = runtimeCalib(ctx);
  const scored = scoreAll(ctx, rc);
  return liveFromScored(ctx, scored);
}

function liveFromScored(ctx: Context, scored: Scored[]): LiveRow[] {
  const snapshot = ctx.snapshot;
  return scored
    .filter((s) => {
      const p = snapshot.protocols[s.i]!;
      return !isPreToken(p) && p.category !== 'CEX';
    })
    .sort((a, b) => {
      const pa = snapshot.protocols[a.i]!;
      const pb = snapshot.protocols[b.i]!;
      return (pb.mcap_usd ?? 0) - (pa.mcap_usd ?? 0) || pb.tvl_usd - pa.tvl_usd;
    })
    .slice(0, LIVE_ROWS)
    .map((s) => {
      const p = snapshot.protocols[s.i]!;
      return {
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        mcap_usd: p.mcap_usd,
        change_7d: p.change_7d,
        implied_value_usd: s.pred.implied,
        residual_log:
          p.mcap_usd !== null && p.mcap_usd > 0
            ? round4(Math.log(p.mcap_usd) - s.pred.logImplied)
            : null,
      };
    });
}

function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    bear_usd: row.bear_usd,
    bull_usd: row.bull_usd,
    watch: row.watch,
    tier: row.tier,
    flags: row.flags,
    attribution: row.attribution,
    farm_steps: row.farm_steps,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    growth_multiplier: row.model.growth_multiplier,
    age_multiplier: row.model.age_multiplier,
    category_multiplier: row.model.category_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
  };
}

/**
 * 投委会备忘录：3 条带数字的发现 + Top5/Avoid3，全部运行时从快照计算
 * （不写死协议名，决赛重评自动更新）。
 */
function buildMemo(ctx: Context, rc: RuntimeCalib, scored: Scored[]): RadarData['memo'] {
  const snapshot = ctx.snapshot;
  const kept = rc.kept;
  const ratios = kept.map((i) => {
    const p = snapshot.protocols[i]!;
    return p.mcap_usd! / p.tvl_usd;
  });
  const overallRatio = median([...ratios].sort((a, b) => a - b));
  const findings: string[] = [];

  // 发现 1：赛道溢价——已发币样本 >=5 的分类里中位 mcap/tvl 最高者 vs 全市场。
  const byCat = new Map<string, number[]>();
  kept.forEach((pi, k) => {
    const c = snapshot.protocols[pi]!.category;
    if (c === null) return;
    const arr = byCat.get(c) ?? [];
    arr.push(ratios[k]!);
    byCat.set(c, arr);
  });
  let bestCat: { name: string; med: number; n: number } | null = null;
  let worstCat: { name: string; med: number; n: number } | null = null;
  for (const [name, arr] of byCat) {
    if (arr.length < 5) continue;
    const med = median([...arr].sort((a, b) => a - b));
    if (bestCat === null || med > bestCat.med) bestCat = { name, med, n: arr.length };
    if (worstCat === null || med < worstCat.med) worstCat = { name, med, n: arr.length };
  }
  if (bestCat !== null && worstCat !== null && bestCat.name !== worstCat.name) {
    const watchInBest = scored.filter(
      (s) => s.watch && snapshot.protocols[s.i]!.category === bestCat!.name,
    ).length;
    findings.push(
      `赛道溢价差 ${(bestCat.med / Math.max(worstCat.med, 1e-9)).toFixed(1)} 倍：${bestCat.name} 已发币协议中位 mcap/TVL=${bestCat.med.toFixed(2)}（n=${bestCat.n}），` +
        `${worstCat.name} 只有 ${worstCat.med.toFixed(2)}（n=${worstCat.n}），全市场中位 ${overallRatio.toFixed(2)}；` +
        `观察名单里只有 ${watchInBest} 个在 ${bestCat.name}，按 TVL 排队挖矿会系统性错过高溢价赛道。`,
    );
  }

  // 发现 2：年龄窗口——180–730 天 vs >1460 天的中位 mcap/tvl。
  const windowRatios: number[] = [];
  const staleRatios: number[] = [];
  kept.forEach((pi, k) => {
    const a = ctx.age[pi]!;
    if (a !== null && a >= 180 && a <= 730) windowRatios.push(ratios[k]!);
    if (a !== null && a > 1460) staleRatios.push(ratios[k]!);
  });
  if (windowRatios.length >= 5 && staleRatios.length >= 3) {
    const wm = median([...windowRatios].sort((a, b) => a - b));
    const sm = median([...staleRatios].sort((a, b) => a - b));
    const watchStale = scored.filter(
      (s) => s.watch && ctx.age[s.i] !== null && ctx.age[s.i]! > 1095,
    ).length;
    findings.push(
      `发币窗口真实存在：上线 180–730 天的已发币协议中位 mcap/TVL=${wm.toFixed(2)}（n=${windowRatios.length}），` +
        `超过 1460 天的只有 ${sm.toFixed(2)}（n=${staleRatios.length}）；观察名单里 ${watchStale} 个已上线超 1095 天，` +
        `这类“钉子户”TVL 再大也要按 trap 档位打折，而不是按规模排队。`,
    );
  }

  // 发现 3：观察名单资本效率 vs 已发币中位赔率。
  const watchScored = scored.filter((s) => s.watch);
  const odds = watchScored.map(
    (s) => s.pred.implied / Math.max(snapshot.protocols[s.i]!.tvl_usd, 1),
  );
  const medOdds = median([...odds].sort((a, b) => a - b));
  const above = odds.filter((o) => o > overallRatio).length;
  const trapCount = watchScored.filter((s) => s.tier === 'trap').length;
  const sCount = watchScored.filter((s) => s.tier === 'S').length;
  findings.push(
    `观察名单并不便宜：40 个协议模型隐含赔率 implied/TVL 中位 ${medOdds.toFixed(2)}，已发币市场中位 mcap/TVL=${overallRatio.toFixed(2)}，` +
      `只有 ${above}/40 高于市场中位；分级后 S 档 ${sCount} 个、trap 档 ${trapCount} 个——` +
      `平均用力挖 40 个等于把预算摊进 ${trapCount} 个低赔率或动量已坏的仓位。`,
  );
  while (findings.length < 3) {
    findings.push(
      `模型不确定性本身就是结论：集成 CV 中位绝对对数误差 ${PARAMS.cv.medale.toFixed(2)}（约 ${Math.exp(PARAMS.cv.medale).toFixed(1)} 倍），` +
        `P20–P80 共形区间在留一折校验中覆盖 ${(PARAMS.cv.coverage * 100).toFixed(1)}% 的已发币样本，仓位必须按 Bear 情形定大小。`,
    );
  }

  // Top5 / Avoid3：资本效率 + 动量 - 标记惩罚，运行时打分。
  const scoredWatch = watchScored.map((s) => {
    const p = snapshot.protocols[s.i]!;
    const o = s.pred.implied / Math.max(p.tvl_usd, 1);
    const g = clamp(p.change_7d ?? 0, -30, 30) / 30;
    const score =
      Math.log(Math.max(o, 1e-6)) +
      0.3 * g -
      0.25 * s.flags.length +
      (s.tier === 'S' ? 0.2 : s.tier === 'trap' ? -0.3 : 0);
    return { slug: p.slug, score };
  });
  const desc = [...scoredWatch].sort((a, b) => b.score - a.score || (a.slug < b.slug ? -1 : 1));
  const top5 = desc.slice(0, 5).map((x) => x.slug);
  const avoid3 = desc
    .slice()
    .reverse()
    .filter((x) => !top5.includes(x.slug))
    .slice(0, 3)
    .map((x) => x.slug);
  return { findings: findings.slice(0, 3), top5, avoid3 };
}

/** 仪表盘的全部数据：榜单 + 已发币对照 + KPI + 验证 + 备忘录。 */
export function buildRadar(
  snapshot: Snapshot,
  cal?: Calibration,
): { board: BoardRow[]; radar: RadarData } {
  const ctx = buildContext(snapshot);
  const rc = runtimeCalib(ctx);
  if (cal !== undefined) rc.cal = cal;
  const scored = scoreAll(ctx, rc);
  const board = boardFromScored(ctx, rc, scored);
  const live = liveFromScored(ctx, scored);
  const early = board.filter((r) => !r.watch).length;
  // 散点拟合：已发币校准集 log(mcap)=a+b·log(tvl) 的 Huber 拟合与残差 sigma。
  const resid = rc.kept.map(
    (i) =>
      Math.log(snapshot.protocols[i]!.mcap_usd!) -
      (rc.powerlaw[0] + rc.powerlaw[1] * ctx.logTvl[i]!),
  );
  const medResid = median([...resid].sort((a, b) => a - b));
  const sigma =
    1.4826 * median(resid.map((r) => Math.abs(r - medResid)).sort((a, b) => a - b));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: rc.cal.model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    kpis: {
      protocols: snapshot.protocols.length,
      listed: rc.kept.length,
      watchlist: snapshot.watchlist.length,
      cv: {
        medale: PARAMS.cv.medale,
        spearman: PARAMS.cv.spearman,
        top12: PARAMS.cv.top12,
        coverage: PARAMS.cv.coverage,
      },
    },
    rows: board.map(radarRow),
    live,
    scatter_fit: {
      a: round4(rc.powerlaw[0]),
      b: round4(rc.powerlaw[1]),
      sigma: round4(sigma),
    },
    validation: PARAMS.validation,
    memo: buildMemo(ctx, rc, scored),
  };
  return { board, radar };
}

/** 快照形状不对时抛出的错误。 */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** 快照文件解析：形状不对就拒绝。 */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json 不是合法 JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new SnapshotError('snapshot.json 不是 JSON 对象');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of))
    throw new SnapshotError('snapshot.json 缺少 as_of 日期');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json 缺少 source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0)
    throw new SnapshotError('snapshot.json 缺少 floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json 缺少 protocols 数组');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string'))
    throw new SnapshotError('snapshot.json 缺少 watchlist');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v))
      throw new SnapshotError(`snapshot.json 第 ${i} 个协议不是对象`);
    const p = v as Record<string, unknown>;
    if (
      typeof p.slug !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.tvl_usd !== 'number' ||
      !Number.isFinite(p.tvl_usd)
    ) {
      throw new SnapshotError(`snapshot.json 第 ${i} 个协议缺少 slug、name 或 TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains)
        ? p.chains.filter((c): c is string => typeof c === 'string')
        : [],
      tvl_usd: p.tvl_usd,
      change_7d:
        typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd:
        typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** 榜单自检：覆盖观察名单、排名连续、严格降序、唯一 slug、无 NaN、区间有序。 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return '榜单有重复 slug';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0)
    return `榜单缺了 ${missing.length} 个观察名单协议：${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++)
    if (ranks[i] !== i + 1) return `第 ${i + 1} 名的 rank 写成了 ${ranks[i]}`;
  for (let i = 1; i < board.length; i++)
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd)
      return `第 ${i + 1} 行的隐含价值高于第 ${i} 行，排序错了`;
  if (
    board.length >= 2 &&
    board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd
  ) {
    return `全部 ${board.length} 行隐含价值相同，都是 $${board[0]!.implied_value_usd}：这不是排名`;
  }
  for (const r of board) {
    if (r.farm_steps.length !== 6) return `${r.slug} 只有 ${r.farm_steps.length} 步挖矿计划`;
    for (const s of r.farm_steps)
      if (s.length < 20 || s.length > 600)
        return `${r.slug} 有一步挖矿计划是 ${s.length} 字`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0)
      return `${r.slug} 的隐含价值是 ${r.implied_value_usd}`;
    if (!(r.bear_usd >= 1 && r.bear_usd <= r.implied_value_usd && r.bull_usd >= r.implied_value_usd))
      return `${r.slug} 的 Bear/Bull 区间 [${r.bear_usd}, ${r.bull_usd}] 不包住 ${r.implied_value_usd}`;
    const attrSum =
      r.attribution.tvl +
      r.attribution.growth +
      r.attribution.age +
      r.attribution.category +
      r.attribution.chains +
      r.attribution.other;
    if (!Number.isFinite(attrSum) || Math.abs(attrSum - Math.log(r.implied_value_usd)) > 0.01)
      return `${r.slug} 的归因求和 ${attrSum} 与 log(隐含价值) 不符`;
  }
  return null;
}

/** 仪表盘数据脚本：纯静态页直接引用，不联网。 */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
