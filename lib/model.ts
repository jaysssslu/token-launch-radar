// Token Launch Radar 的评分模型：密封快照进，一张排名榜单出。
//
// 只用快照自带的十个字段打分，不编造快照里没有的数据：
// 快照里没有用户数、收入、鲸鱼流向、聪明钱评分，所以本作品不设这些指标，
// 也不设“新上线代币 / 鲸鱼动向 / 聪明钱”面板；仪表盘只展示快照能证明的东西。
//
//   基础值  = tvl_usd × 0.25
//   增长    = clamp(change_7d, -60, 120)（change_7d 为空时按 0 算）
//   增长系数 = 1 + (增长 / 100) × 0.5
//   成熟系数 = 0.6 + min(上线天数, 1095) / 1095 × 0.4（上线日期未知时按 365 天算）
//   分类系数 = 见 CATEGORY_MULT（发币叙事强的赛道略高，桥 / 质押类略低）
//   隐含价值 = max(1, round(基础值 × 增长系数 × 成熟系数 × 分类系数))
//
// 榜单覆盖快照观察名单的全部 40 个协议（下限，不是上限），再按 TVL 补 160 个
// 观察名单之下、未记录到代币、可排名的协议，共 200 行；另附 24 个已发币协议
// 只作市场对照，不参与排名。任何协议名都不特殊处理：同一函数给每一行打分。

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

/** 模型常数，仪表盘“方法论”栏会原样写出。 */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
};

/** 模型版本号：仪表盘会写明，便于区分。 */
export const MODEL_VERSION = 'radar-2';

/** 观察名单之下补多少行早期协议（按 TVL 取）。 */
export const EARLY_ROWS = 160;

/** 已发币对照带多少行（按市值取）。 */
export const LIVE_ROWS = 24;

/** 分类系数：按 DefiLlama 的英文分类名匹配。 */
export const CATEGORY_MULT: Record<string, number> = {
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

export function categoryMult(category: string | null): number {
  if (category === null) return 1.0;
  return CATEGORY_MULT[category] ?? 1.0;
}

/** 挖矿计划的一步。 */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** board.json 的一行。 */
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
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    category_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** 仪表盘用的精简行（含挖矿计划，由同一模型生成）。 */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  category_multiplier: number;
  farm_steps: string[];
}

/** 已发币协议：只展示市场自己的数值，不参与排名。 */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** 仪表盘的全部数据。 */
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
  rows: RadarRow[];
  live: LiveRow[];
}

/** 快照形状不对时抛出的错误。 */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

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
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  catMult: number;
  age: number | null;
}

/** 一个协议的隐含价值及分项系数。 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
): ImpliedBreakdown {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) *
      model.maturity_range;
  const catMult = categoryMult(protocol.category);
  const base = protocol.tvl_usd * model.base_multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * catMult));
  return { implied, growthPct, growthMult, maturityMult, catMult, age };
}

/** DefiLlama 的版本标记规则：名字以版本号结尾的是另一个协议的池子。 */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** 是否未记录到任何代币（注意：这不等于“没有代币”，只是快照里没记录）。 */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** 是否可排名：未记录到代币、不是交易所、名字不带版本标记。 */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** 榜单：观察名单全部 + 观察名单之下 TVL 最高的 160 个可排名协议，按隐含价值排序。 */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model);
    return { p, v };
  });
  scored.sort(
    (a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0),
  );
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      base_multiple: model.base_multiple,
      growth_pct: s.v.growthPct,
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      category_multiplier: s.v.catMult,
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** 一步写成一句话：动作 + 费用 + 用时；长度控制在 20–600 字之间。 */
export function stepText(step: FarmStep): string {
  let s = `${step.text}费用：${step.cost}；用时：${step.time}。`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s}完成后在协议自己的页面上确认仓位已记录。`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : '其主链';
}

/** 一笔挖矿仓位大概放多少钱：按协议 TVL 分档。 */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** 至少持有多少天：越年轻的协议，窗口越长。 */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** 按分类给出的主操作。 */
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
  if (c.includes('prediction'))
    return `在 ${name} 存入 $${capital}，下一个市场方向的仓位`;
  if (c.includes('curator') || c.includes('allocator'))
    return `在 ${chain} 上向 ${name} 的金库存入 $${capital}，持有份额`;
  if (c.includes('stable'))
    return `在 ${chain} 上通过 ${name} 铸造或存入 $${capital} 的稳定资产`;
  if (c.includes('rwa'))
    return `在 ${chain} 上铸造 $${capital} 的 ${name} 收益资产并持有`;
  if (c.includes('insurance'))
    return `在 ${chain} 上向 ${name} 购买 $${capital} 的保险并保留保单`;
  return `在 ${chain} 上向 ${name} 存入 $${capital} 的 USDC，保持仓位敞开`;
}

/**
 * 一个协议的挖矿计划：六步，每步都是动作 + 费用 + 用时。
 * 只从协议自己的快照记录（分类、链、TVL、上线天数）推导，不按名字手写。
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  return [
    {
      text: '准备一个只放挖矿资金的新钱包，助记词离线保管，不要发给任何人',
      cost: '首笔交易 gas 不到 $3',
      time: '5 分钟',
    },
    {
      text: action,
      cost: `$${capital} 本金，gas 约 $${capital >= 150 ? 8 : 4}`,
      time: '15 分钟搭建',
    },
    {
      text: '每周做一次合格操作，例如存款、借款、兑换或投票',
      cost: '每周 gas 约 $2',
      time: '每周 10 分钟',
    },
    {
      text: `仓位至少持有 ${hold} 天，让活跃记录落在不止一次快照里`,
      cost: `$${capital} 一直放在仓位里`,
      time: `${hold} 天`,
    },
    {
      text: '取款前先打开协议自己的积分或奖励页面，只点它自己公布的链接领奖，绝不为领奖付费',
      cost: '查看不花钱，领奖不付费',
      time: '10 分钟',
    },
    {
      text: '把钱包地址、日期和每笔交易记在挖矿日志里，方便复盘或退出',
      cost: '只花记账的时间',
      time: '5 分钟',
    },
  ];
}

/** 已发币协议，按市值取前 24 个，只作市场对照。 */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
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
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    category_multiplier: row.model.category_multiplier,
    farm_steps: row.farm_steps,
  };
}

/** 仪表盘的全部数据：榜单 + 已发币对照 + 模型。 */
export function buildRadar(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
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

/** 榜单自检：覆盖观察名单、排名连续、按隐含价值降序、每行有挖矿计划。 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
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
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12)
      return `${r.slug} 只有 ${r.farm_steps.length} 步挖矿计划`;
    for (const s of r.farm_steps)
      if (s.length < 20 || s.length > 600)
        return `${r.slug} 有一步挖矿计划是 ${s.length} 字`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0)
      return `${r.slug} 的隐含价值是 ${r.implied_value_usd}`;
  }
  return null;
}

/** 仪表盘数据脚本：纯静态页直接引用，不联网。 */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
