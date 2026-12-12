#!/usr/bin/env python3
"""radar-3.2 离线训练。用 ~/workspace/.venv-ml/bin/python 运行
（sklearn 1.10 / lightgbm 4.7 / catboost 1.2.10）：
  - sklearn HuberRegressor 线性基准（双目标，标准化特征）
  - LightGBM regression_l1（depth4 / leaves12 / min_child15，双目标）
  - CatBoost MAE（oblivious 树，双目标）
另保留 radar-3.1 公式与简单 TVL 幂律作为集成成员（回测不赢公式时如实保留）。
若 ML 库不可用，回退到文件内纯 numpy 实现（Huber IRLS / L1 直方图 GBDT /
oblivious MAE 树），导出格式不变。

红线：特征禁用 mcap_usd / gecko_id / symbol。mcap 只作标签与划分已发币集
（mcap>1e4, tvl>1e4, 非 CEX, mcap/tvl 1-99 分位去极值，与 model.ts calibrate
口径一致）。推理在评分容器纯 Node 标准库确定性运行：本脚本导出紧凑
lib/params.json，lib/model.ts 用纯函数复刻特征工程与树遍历。

用法：~/workspace/.venv-ml/bin/python scripts/train.py [--input snapshot.json] [--repeats 6]
"""
import argparse, json, math, os, sys
from datetime import date
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ENTRY = os.path.dirname(HERE)
MAIN_CHAINS = ["Ethereum", "Solana", "Base", "Arbitrum", "Binance", "Sui", "Polygon", "Avalanche"]
# 快照里 BNB 链写作 "Binance"；推理端同时接受 "BNB"。
FEATURES = [
    "log_tvl", "log_tvl_sq", "g_symlog", "g_abs", "g_pos", "g_neg", "g_missing",
    "log_age", "age_missing", "age_lt90", "age_90_180", "age_180_730",
    "age_730_1460", "age_gt1460", "chain_count", "log_chains",
    "log_tvl_per_chain", "log_tvl_div_chain",
    "on_ethereum", "on_solana", "on_base", "on_arbitrum", "on_bnb", "on_sui",
    "on_polygon", "on_avalanche",
    "cat_tvl_pct", "cat_tvl_rel", "growth_vs_cat", "cat_size_log",
    "cohort_tvl_pct", "tvl_velocity", "mean_chain_logfreq",
    "cat_te", "chain_premium", "formula_log", "powerlaw_log",
]
NF = len(FEATURES)
TE_SMOOTH = 8.0

HP = dict(
    huber_alpha=1000.0, huber_delta=1.0,
    gbdt_trees=240, gbdt_lr=0.03, gbdt_leaves=12, gbdt_depth=4,
    gbdt_min_child=15, gbdt_subsample=0.8, gbdt_colsample=0.7, gbdt_l2=5.0,
    obliv_trees=300, obliv_lr=0.03, obliv_depth=4, obliv_min_child=8,
    obliv_subsample=0.85, cat_l2=8.0, n_seeds=3,
    weight_penalty=0.05,
)


def clamp(v, lo, hi):
    return min(hi, max(lo, v))


def parse_day(s):
    if not s:
        return None
    y, m, d = (int(x) for x in s.split("-"))
    return date(y, m, d).toordinal()


class Context:
    """全量快照的无监督统计（分类/同龄队列分位数等），推理端运行时同法重算。"""

    def __init__(self, snap):
        self.snap = snap
        self.ps = snap["protocols"]
        self.as_of_ord = parse_day(snap["as_of"])
        self.log_tvl = np.array([math.log(max(p["tvl_usd"], 1.0)) for p in self.ps])
        self.age = []
        for p in self.ps:
            lo = parse_day(p.get("listed_at"))
            self.age.append(None if lo is None else max(0, self.as_of_ord - lo))
        self.g = [None if p.get("change_7d") is None else clamp(p["change_7d"], -75.0, 200.0)
                  for p in self.ps]
        # 分类统计
        cats = {}
        for i, p in enumerate(self.ps):
            cats.setdefault(p.get("category"), []).append(i)
        self.cat_median_logtvl, self.cat_median_g, self.cat_size = {}, {}, {}
        self.cat_pct = np.full(len(self.ps), 0.5)
        for c, idx in cats.items():
            self.cat_median_logtvl[c] = float(np.median(self.log_tvl[idx]))
            gs = [self.g[i] for i in idx if self.g[i] is not None]
            self.cat_median_g[c] = float(np.median(gs)) if gs else 0.0
            self.cat_size[c] = len(idx)
            self._pct(idx, self.cat_pct)
        # 同龄队列
        cohorts = {}
        for i, a in enumerate(self.age):
            cohorts.setdefault(self._cohort(a), []).append(i)
        self.cohort_pct = np.full(len(self.ps), 0.5)
        for idx in cohorts.values():
            self._pct(idx, self.cohort_pct)
        # 链频次
        freq = {}
        for p in self.ps:
            for c in p["chains"]:
                freq[c] = freq.get(c, 0) + 1
        self.chain_logfreq = {c: math.log1p(n) for c, n in freq.items()}

    @staticmethod
    def _cohort(a):
        if a is None:
            return "unknown"
        if a < 90:
            return "lt90"
        if a < 365:
            return "90_365"
        if a < 730:
            return "365_730"
        if a <= 1460:
            return "730_1460"
        return "gt1460"

    def _pct(self, idx, out):
        if len(idx) == 1:
            out[idx[0]] = 0.5
            return
        vals = self.log_tvl[idx]
        order = np.argsort(vals, kind="stable")
        ranks = np.empty(len(idx))
        i = 0
        while i < len(idx):
            j = i
            while j + 1 < len(idx) and vals[order[j + 1]] == vals[order[i]]:
                j += 1
            ranks[order[i:j + 1]] = (i + j) / 2.0
            i = j + 1
        for k, ii in enumerate(idx):
            out[ii] = ranks[k] / (len(idx) - 1)

    def features(self, i, cat_te, chain_prem, formula_log=0.0, powerlaw_log=0.0):
        p = self.ps[i]
        lt = float(self.log_tvl[i])
        g = self.g[i]
        g_missing = 1.0 if g is None else 0.0
        gv = 0.0 if g is None else g
        age = self.age[i]
        age_eff = 730 if age is None else age
        chains = p["chains"]
        cc = max(len(chains), 1)
        chain_set = set(chains)
        if "BNB" in chain_set:
            chain_set.add("Binance")
        cat = p.get("category")
        row = [
            lt,
            clamp(((lt - 18.0) / 3.0) ** 2, 0.0, 9.0),
            math.copysign(math.log1p(abs(gv)), gv),
            math.log1p(abs(gv)),
            max(gv, 0.0) / 100.0,
            min(gv, 0.0) / 100.0,
            g_missing,
            math.log1p(age_eff),
            1.0 if age is None else 0.0,
            1.0 if age is not None and age < 90 else 0.0,
            1.0 if age is not None and 90 <= age < 180 else 0.0,
            1.0 if age is not None and 180 <= age <= 730 else 0.0,
            1.0 if age is not None and 730 < age <= 1460 else 0.0,
            1.0 if age is not None and age > 1460 else 0.0,
            float(len(chains)),
            math.log(cc),
            lt / cc,
            lt - math.log(cc),
        ]
        row += [1.0 if c in chain_set else 0.0 for c in MAIN_CHAINS]
        row += [
            float(self.cat_pct[i]),
            lt - self.cat_median_logtvl.get(cat, lt),
            (gv - self.cat_median_g.get(cat, 0.0)) / 100.0 if g is not None else 0.0,
            math.log1p(self.cat_size.get(cat, 1)),
            float(self.cohort_pct[i]),
            lt / math.log1p(age_eff + 1),
            float(np.mean([self.chain_logfreq.get(c, 0.0) for c in chains])) if chains else 0.0,
            cat_te,
            chain_prem,
            formula_log,
            powerlaw_log,
        ]
        assert len(row) == NF, (len(row), NF)
        return row


def kept_listed(ctx):
    """与 model.ts calibrate 完全一致的已发币集口径。"""
    listed = [i for i, p in enumerate(ctx.ps)
              if p.get("mcap_usd") is not None and p["mcap_usd"] > 1e4
              and p["tvl_usd"] > 1e4 and p.get("category") != "CEX"]
    ratios = sorted(ctx.ps[i]["mcap_usd"] / ctx.ps[i]["tvl_usd"] for i in listed)

    def q(a, x):
        pos = x * (len(a) - 1)
        lo = int(math.floor(pos))
        return a[lo] + (a[min(lo + 1, len(a) - 1)] - a[lo]) * (pos - lo)

    lo, hi = q(ratios, 0.01), q(ratios, 0.99)
    return [i for i in listed if lo <= ctx.ps[i]["mcap_usd"] / ctx.ps[i]["tvl_usd"] <= hi], len(listed)


# ---------- 目标编码（category / 链生态溢价，OOF 平滑） ----------
def te_maps(ctx, train_idx, logratio):
    glob = float(np.mean([logratio[i] for i in train_idx]))
    cat_sum, cat_n, ch_sum, ch_n = {}, {}, {}, {}
    for i in train_idx:
        c = ctx.ps[i].get("category")
        cat_sum[c] = cat_sum.get(c, 0.0) + logratio[i]
        cat_n[c] = cat_n.get(c, 0) + 1
        for ch in ctx.ps[i]["chains"]:
            ch_sum[ch] = ch_sum.get(ch, 0.0) + logratio[i]
            ch_n[ch] = ch_n.get(ch, 0) + 1
    cat_map = {c: (cat_sum[c] + TE_SMOOTH * glob) / (cat_n[c] + TE_SMOOTH) - glob for c in cat_sum}
    ch_map = {c: (ch_sum[c] + TE_SMOOTH * glob) / (ch_n[c] + TE_SMOOTH) - glob for c in ch_sum}
    return glob, cat_map, ch_map


def te_apply(ctx, idx, maps):
    glob, cat_map, ch_map = maps
    out = []
    for i in idx:
        p = ctx.ps[i]
        cte = cat_map.get(p.get("category"), 0.0)
        prem = float(np.mean([ch_map.get(ch, 0.0) for ch in p["chains"]])) if p["chains"] else 0.0
        out.append((cte, prem))
    return out


def stratified_folds(y, k, seed):
    rng = np.random.default_rng(seed)
    bins = np.minimum((np.argsort(np.argsort(y)) * 5) // len(y), 4)
    folds = [[] for _ in range(k)]
    for b in range(5):
        idx = np.where(bins == b)[0]
        rng.shuffle(idx)
        for j, ii in enumerate(idx):
            folds[j % k].append(int(ii))
    return [sorted(f) for f in folds]


def te_oof(ctx, train_idx, logratio, y_for_strat, seed):
    """训练行自身的内层 OOF 目标编码，防泄漏。"""
    pos = {g: j for j, g in enumerate(train_idx)}
    folds = stratified_folds(np.array([y_for_strat[i] for i in train_idx]), 5, seed)
    out = [None] * len(train_idx)
    for f in folds:
        inner_train = [train_idx[j] for j in range(len(train_idx)) if j not in set(f)]
        maps = te_maps(ctx, inner_train, logratio)
        vals = te_apply(ctx, [train_idx[j] for j in f], maps)
        for j, v in zip(f, vals):
            out[j] = v
    assert all(v is not None for v in out)
    return out


def design(ctx, idx, te_vals, stack_vals=None):
    if stack_vals is None:
        stack_vals = [(0.0, 0.0)] * len(idx)
    return np.array([ctx.features(i, te_vals[j][0], te_vals[j][1],
                                  stack_vals[j][0], stack_vals[j][1])
                     for j, i in enumerate(idx)], dtype=np.float64)


# ---------- 线性成员：Huber IRLS + Ridge ----------
def huber_ridge(X, y, alpha, delta, iters=30):
    mu, sd = X.mean(0), X.std(0)
    sd = np.where(sd < 1e-9, 1.0, sd)
    Z = (X - mu) / sd
    Z1 = np.column_stack([np.ones(len(X)), Z])
    w = np.ones(len(X))
    beta = np.zeros(Z1.shape[1])
    pen = np.eye(Z1.shape[1]) * alpha
    pen[0, 0] = 1e-9
    for _ in range(iters):
        Zw = Z1 * np.sqrt(w)[:, None]
        beta_new = np.linalg.solve(Zw.T @ Zw + pen, Zw.T @ (y * np.sqrt(w)))
        r = y - Z1 @ beta_new
        w = np.where(np.abs(r) <= delta, 1.0, delta / np.maximum(np.abs(r), 1e-9))
        if np.max(np.abs(beta_new - beta)) < 1e-10:
            beta = beta_new
            break
        beta = beta_new
    return dict(mu=mu, sd=sd, beta=beta)


def huber_predict(m, X):
    Z = (X - m["mu"]) / m["sd"]
    return m["beta"][0] + Z @ m["beta"][1:]


# ---------- 直方图 L1 梯度提升（LightGBM 角色替代） ----------
class HistGBDT:
    def __init__(self, hp, seed):
        self.hp, self.seed = hp, seed
        self.trees = []          # nested: [feat, thr, left, right] | leaf float
        self.importance = np.zeros(NF)

    def fit(self, X, y):
        hp = self.hp
        rng = np.random.default_rng(self.seed)
        n = len(y)
        self.init = float(np.median(y))
        # 分箱边界（训练集分位数，<=31 个）
        self.edges = []
        B = np.zeros((n, NF), dtype=np.int32)
        for f in range(NF):
            qs = np.unique(np.quantile(X[:, f], np.linspace(0, 1, 33)[1:-1]))
            self.edges.append(qs)
            B[:, f] = np.searchsorted(qs, X[:, f], side="left")
        self.nbins = [len(e) + 1 for e in self.edges]
        max_bins = max(self.nbins)
        onehot = np.zeros((n, NF, max_bins), dtype=np.float32)
        for f in range(NF):
            onehot[np.arange(n), f, B[:, f]] = 1.0
        pred = np.full(n, self.init)
        for t in range(hp["gbdt_trees"]):
            rows = rng.choice(n, size=max(20, int(n * hp["gbdt_subsample"])), replace=False)
            cols = rng.choice(NF, size=max(8, int(NF * hp["gbdt_colsample"])), replace=False)
            col_mask = np.zeros(NF, dtype=bool)
            col_mask[cols] = True
            r = np.sign(y - pred)  # L1 伪残差
            tree = self._grow(B, onehot, rows, r, y - pred, col_mask, rng)
            leaf_vals = {}
            self._collect(tree, leaf_vals)
            upd = np.zeros(n)
            for node_id, idx in leaf_vals.items():
                upd[idx] = tree[node_id]["value"]
            pred = pred + hp["gbdt_lr"] * upd
            self.trees.append(self._nest(tree, 0))
        return self

    def _best_split(self, onehot, idx, r, col_mask):
        hp = self.hp
        S = (r[idx, None, None] * onehot[idx]).sum(0)      # NF x bins
        C = onehot[idx].sum(0)
        Sc = np.cumsum(S, axis=1)
        Cc = np.cumsum(C, axis=1)
        St, Ct = Sc[:, -1:], Cc[:, -1:]
        Sl, Cl = Sc[:, :-1], Cc[:, :-1]
        Sr, Cr = St - Sl, Ct - Cl
        l2 = hp["gbdt_l2"]
        with np.errstate(divide="ignore", invalid="ignore"):
            gain = Sl ** 2 / (Cl + l2) + Sr ** 2 / (Cr + l2) - St ** 2 / (Ct + l2)
        gain[(Cl < hp["gbdt_min_child"]) | (Cr < hp["gbdt_min_child"])] = -np.inf
        gain[~col_mask] = -np.inf
        # 超出该特征实际箱数的列无效
        for f in range(NF):
            if self.nbins[f] - 1 < gain.shape[1]:
                gain[f, self.nbins[f] - 1:] = -np.inf
        f, b = np.unravel_index(np.argmax(gain), gain.shape)
        return float(gain[f, b]), int(f), int(b)

    def _grow(self, B, onehot, rows, r, resid, col_mask, rng):
        hp = self.hp
        nodes = {0: dict(idx=rows, depth=0, value=float(np.median(resid[rows])))}
        next_id = 1
        cand = {}
        g, f, b = self._best_split(onehot, rows, r, col_mask)
        cand[0] = (g, f, b)
        while len([1 for nd in nodes.values() if "feat" not in nd]) < hp["gbdt_leaves"]:
            live = [(cand[i][0], i) for i in cand if "feat" not in nodes[i]
                    and nodes[i]["depth"] < hp["gbdt_depth"] and cand[i][0] > 1e-9]
            if not live:
                break
            _, nid = max(live)
            g, f, b = cand[nid]
            idx = nodes[nid]["idx"]
            left = idx[B[idx, f] <= b]
            right = idx[B[idx, f] > b]
            if len(left) < hp["gbdt_min_child"] or len(right) < hp["gbdt_min_child"]:
                cand[nid] = (-np.inf, f, b)
                continue
            self.importance[f] += g
            nodes[nid].update(feat=f, thr=float(self.edges[f][b]), left=next_id, right=next_id + 1)
            for child, cidx in ((next_id, left), (next_id + 1, right)):
                nodes[child] = dict(idx=cidx, depth=nodes[nid]["depth"] + 1,
                                    value=float(np.median(resid[cidx])))
                cand[child] = self._best_split(onehot, cidx, r, col_mask)
            next_id += 2
        return nodes

    def _collect(self, nodes, out, nid=0):
        nd = nodes[nid]
        if "feat" not in nd:
            out[nid] = nd["idx"]
        else:
            self._collect(nodes, out, nd["left"])
            self._collect(nodes, out, nd["right"])

    def _nest(self, nodes, nid):
        nd = nodes[nid]
        if "feat" not in nd:
            return round(float(nd["value"]), 5)
        return [int(nd["feat"]), round(float(nd["thr"]), 5),
                self._nest(nodes, nd["left"]), self._nest(nodes, nd["right"])]

    def predict(self, X):
        out = np.full(len(X), self.init)
        for tree in self.trees:
            for i in range(len(X)):
                node = tree
                while isinstance(node, list):
                    node = node[2] if X[i, node[0]] <= node[1] else node[3]
                out[i] += self.hp["gbdt_lr"] * node
        return out


# ---------- Oblivious MAE 树（CatBoost 角色替代） ----------
class ObliviousGBDT:
    def __init__(self, hp, seed):
        self.hp, self.seed = hp, seed
        self.trees = []  # {levels:[[f,thr]...], leaves:[v...]}
        self.importance = np.zeros(NF)

    def fit(self, X, y):
        hp = self.hp
        rng = np.random.default_rng(self.seed)
        n = len(y)
        self.init = float(np.median(y))
        edges = []
        B = np.zeros((n, NF), dtype=np.int32)
        for f in range(NF):
            qs = np.unique(np.quantile(X[:, f], np.linspace(0, 1, 33)[1:-1]))
            edges.append(qs)
            B[:, f] = np.searchsorted(qs, X[:, f], side="left")
        self.edges = edges
        pred = np.full(n, self.init)
        for t in range(hp["obliv_trees"]):
            rows = rng.choice(n, size=max(20, int(n * hp["obliv_subsample"])), replace=False)
            r = np.sign(y - pred)
            assign = {i: 0 for i in rows}
            levels = []
            for depth in range(hp["obliv_depth"]):
                best = (-np.inf, None, None)
                groups = {}
                for i in rows:
                    groups.setdefault(assign[i], []).append(i)
                for f in range(NF):
                    nb = len(edges[f]) + 1
                    gain = 0.0
                    ok = True
                    for idx in groups.values():
                        idx = np.array(idx)
                        S = np.bincount(B[idx, f], weights=r[idx], minlength=nb)
                        C = np.bincount(B[idx, f], minlength=nb).astype(float)
                        Sc, Cc = np.cumsum(S)[:-1], np.cumsum(C)[:-1]
                        Sr, Cr = S.sum() - Sc, C.sum() - Cc
                        with np.errstate(divide="ignore", invalid="ignore"):
                            gg = Sc ** 2 / (Cc + 1.0) + Sr ** 2 / (Cr + 1.0) - S.sum() ** 2 / (C.sum() + 1.0)
                        gg[(Cc < hp["obliv_min_child"]) | (Cr < hp["obliv_min_child"])] = -np.inf
                        gain += gg  # 逐箱累加，取同一箱号
                    b = int(np.argmax(gain))
                    if gain[b] > best[0]:
                        best = (float(gain[b]), f, b)
                if best[1] is None or best[0] <= 1e-9:
                    break
                _, f, b = best
                self.importance[f] += best[0]
                levels.append([int(f), round(float(edges[f][b]), 5)])
                for i in rows:
                    assign[i] = assign[i] * 2 + (1 if B[i, f] > b else 0)
            nleaf = 2 ** len(levels)
            leaves = []
            resid = y - pred
            for leaf in range(nleaf):
                idx = [i for i in rows if assign[i] == leaf]
                leaves.append(round(float(np.median(resid[idx])) if idx else 0.0, 5))
            for i in range(n):
                leaf = 0
                for f, thr in levels:
                    leaf = leaf * 2 + (1 if X[i, f] > thr else 0)
                pred[i] += hp["obliv_lr"] * leaves[leaf]
            self.trees.append(dict(levels=levels, leaves=leaves))
        return self

    def predict(self, X):
        out = np.full(len(X), self.init)
        for tree in self.trees:
            for i in range(len(X)):
                leaf = 0
                for f, thr in tree["levels"]:
                    leaf = leaf * 2 + (1 if X[i, f] > thr else 0)
                out[i] += self.hp["obliv_lr"] * tree["leaves"][leaf]
        return out


# ---------- radar-3.1 公式成员 / 简单幂律 ----------
def formula_calibrate(ctx, train_idx):
    alpha = 0.6
    vals = sorted(ctx.ps[i]["mcap_usd"] / ctx.ps[i]["tvl_usd"] ** alpha for i in train_idx)
    A = float(np.median(vals))
    by_cat = {}
    for i in train_idx:
        by_cat.setdefault(ctx.ps[i].get("category"), []).append(
            ctx.ps[i]["mcap_usd"] / ctx.ps[i]["tvl_usd"] ** alpha)
    cat_mult = {}
    for c, arr in by_cat.items():
        if c is None:
            continue
        raw = float(np.median(arr)) / A
        cat_mult[c] = clamp((len(arr) * raw + 5) / (len(arr) + 5), 0.75, 1.35)
    return A, cat_mult


def age_mult(age):
    if age is None:
        return 0.95
    if age < 90:
        return 0.90
    if age < 180:
        return 1.0
    if age <= 730:
        return 1.08
    if age <= 1460:
        return 1.0
    return 0.85


def formula_predict_log(ctx, idx, A, cat_mult):
    out = []
    for i in idx:
        p = ctx.ps[i]
        g = p.get("change_7d")
        gm = 0.98 if g is None else 1 + clamp(g, -50, 100) / 100 * 0.10
        am = age_mult(ctx.age[i])
        cm = cat_mult.get(p.get("category"), 1.0)
        bm = 1 + 0.04 * math.log(max(len(p["chains"]), 1))
        out.append(math.log(A) + 0.6 * ctx.log_tvl[i] + math.log(gm * am * cm * bm))
    return np.array(out)


def powerlaw_fit(ctx, train_idx, y1):
    X = ctx.log_tvl[train_idx].reshape(-1, 1)
    m = huber_ridge(X, y1, alpha=1e-6, delta=1.0)
    b = float(m["beta"][1] / m["sd"][0])
    a = float(m["beta"][0] - m["beta"][1] * m["mu"][0] / m["sd"][0])
    return a, b



# ---------- 真 ML 库成员（sklearn / LightGBM / CatBoost），缺失时回退 numpy 实现 ----------
try:
    from sklearn.linear_model import HuberRegressor as _SkHuber
    from lightgbm import LGBMRegressor as _LGBM
    from catboost import CatBoostRegressor as _Cat
    HAVE_ML = True
except Exception:
    HAVE_ML = False


HUBER_COLS = [FEATURES.index(x) for x in
              ("formula_log", "powerlaw_log", "log_tvl", "g_symlog",
               "cohort_tvl_pct", "cat_te", "chain_premium")]


def huber_fit(X, y, hp):
    """sklearn HuberRegressor（核心特征子集+标准化）；回退 IRLS。
    返回全长 mu/sd/beta（未用特征 beta=0），JS 端统一点乘。"""
    cols = HUBER_COLS
    Xs = X[:, cols]
    if not HAVE_ML:
        sub = huber_ridge(Xs, y, hp["huber_alpha"], hp["huber_delta"])
        mu_s, sd_s, beta_s = sub["mu"], sub["sd"], sub["beta"]
    else:
        mu_s, sd_s = Xs.mean(0), Xs.std(0)
        sd_s = np.where(sd_s < 1e-9, 1.0, sd_s)
        m = _SkHuber(epsilon=1.35, alpha=hp["huber_alpha"] / len(y), max_iter=2000)
        m.fit((Xs - mu_s) / sd_s, y)
        beta_s = np.concatenate([[m.intercept_], m.coef_])
    mu = np.zeros(NF); sd = np.ones(NF); beta = np.zeros(NF + 1)
    mu[cols] = mu_s; sd[cols] = sd_s
    beta[0] = beta_s[0]; beta[1:][cols] = beta_s[1:]
    return dict(mu=mu, sd=sd, beta=beta)


class LGBMWrapper:
    """LightGBM regression_l1；导出嵌套树 [feat,thr,left,right]|leaf，叶值已含收缩。"""

    def __init__(self, hp, seed):
        self.hp, self.seed = hp, seed
        self.init = 0.0
        self.bit_order = "msb"

    def fit(self, X, y):
        if not HAVE_ML:
            fb = HistGBDT(self.hp, self.seed).fit(X, y)
            self.trees, self.importance, self.init = fb.trees, fb.importance, fb.init
            self._fb = fb
            return self
        hp = self.hp
        n_seeds = hp.get("n_seeds", 1)
        per = max(10, hp["gbdt_trees"] // n_seeds)
        mono = [0] * NF
        mono[FEATURES.index("formula_log")] = 1
        self._ms, self.trees = [], []
        self.importance = np.zeros(NF)
        for k in range(n_seeds):
            m = _LGBM(objective=hp.get("gbdt_objective", "regression_l1"), alpha=hp.get("gbdt_huber_alpha", 1.0), max_depth=hp["gbdt_depth"],
                      num_leaves=hp["gbdt_leaves"], min_child_samples=hp["gbdt_min_child"],
                      n_estimators=per, learning_rate=hp["gbdt_lr"],
                      subsample=hp["gbdt_subsample"], subsample_freq=1,
                      colsample_bytree=hp["gbdt_colsample"], reg_lambda=hp["gbdt_l2"],
                      monotone_constraints=mono if hp.get("gbdt_objective") == "huber" else None,
                      random_state=self.seed + k * 1000, verbosity=-1, n_jobs=1)
            m.fit(X, y)
            self._ms.append(m)
            dump = m.booster_.dump_model()
            self.trees += [self._nest(t["tree_structure"], 1.0 / n_seeds)
                           for t in dump["tree_info"]]
            self.importance += np.array(m.feature_importances_, dtype=float)
        return self

    def _nest(self, node, scale=1.0):
        if "leaf_value" in node:
            return round(float(node["leaf_value"]) * scale, 4)
        return [int(node["split_feature"]), round(float(node["threshold"]), 5),
                self._nest(node["left_child"], scale), self._nest(node["right_child"], scale)]

    def predict(self, X):
        if not HAVE_ML:
            return self._fb.predict(X)
        return np.mean([m.predict(X) for m in self._ms], axis=0)


class CatWrapper:
    """CatBoost MAE oblivious 树；导出 levels/leaves，叶索引 LSB 序（首个分裂为最低位）。"""

    def __init__(self, hp, seed):
        self.hp, self.seed = hp, seed
        self.init = 0.0
        self.scale = 1.0
        self.bit_order = "lsb"

    def fit(self, X, y):
        if not HAVE_ML:
            fb = ObliviousGBDT(self.hp, self.seed).fit(X, y)
            self.trees = [dict(l=t["levels"], v=t["leaves"]) for t in fb.trees]
            self.importance, self.init = fb.importance, fb.init
            self.bit_order = "msb"
            self._fb = fb
            return self
        import tempfile
        hp = self.hp
        n_seeds = hp.get("n_seeds", 1)
        per = max(10, hp["obliv_trees"] // n_seeds)
        mono = {FEATURES.index("formula_log"): 1}
        self._ms, self.trees = [], []
        self.importance = np.zeros(NF)
        biases = []
        for k in range(n_seeds):
            m = _Cat(loss_function="MAE", depth=hp["obliv_depth"],
                     iterations=per, learning_rate=hp["obliv_lr"],
                     l2_leaf_reg=hp["cat_l2"], random_seed=self.seed + k * 1000,
                     monotone_constraints=mono,
                     verbose=False, thread_count=1,
                     allow_writing_files=False)
            m.fit(X, y)
            self._ms.append(m)
            with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as fh:
                path = fh.name
            m.save_model(path, format="json")
            j = json.load(open(path))
            os.unlink(path)
            bias = j["scale_and_bias"][1]
            biases.append(float(bias[0] if isinstance(bias, list) else bias))
            self.trees += [dict(l=[[int(sp["float_feature_index"]),
                                     round(float(sp["border"]), 4)]
                                    for sp in t["splits"]],
                                v=[round(float(v) / n_seeds, 4)
                                   for v in t["leaf_values"]])
                           for t in j["oblivious_trees"]]
            self.importance += np.array(m.get_feature_importance(), dtype=float)
        self.scale = 1.0
        self.init = float(np.mean(biases))
        return self

    def predict(self, X):
        if not HAVE_ML:
            return self._fb.predict(X)
        return np.mean([m.predict(X) for m in self._ms], axis=0)


MEMBERS = ["huber_y1", "huber_y2", "lgbm_y1", "lgbm_y2",
           "cat_y1", "cat_y2", "formula31", "powerlaw"]


def train_members(ctx, train_idx, y1_map, logratio, hp, seed):
    """在 train_idx（已发币集子集）上训练全部成员，返回 predict(idx)->dict。"""
    y1 = np.array([y1_map[i] for i in train_idx])
    y2 = np.array([logratio[i] for i in train_idx])
    te_tr = te_oof(ctx, train_idx, logratio, y1_map, seed + 7)
    # 堆叠特征：公式/幂律预测。训练行用内层 OOF 校准，防泄漏；推理行用全训练集校准。
    A_full, cat_full = formula_calibrate(ctx, train_idx)
    pa_full, pb_full = powerlaw_fit(ctx, train_idx, y1)
    stack_tr = [None] * len(train_idx)
    inner = stratified_folds(y1, 5, seed + 23)
    for f in inner:
        itr = [train_idx[j] for j in range(len(train_idx)) if j not in set(f)]
        iva = [train_idx[j] for j in f]
        Ai, cmi = formula_calibrate(ctx, itr)
        pai, pbi = powerlaw_fit(ctx, itr, np.array([y1_map[i] for i in itr]))
        fl = formula_predict_log(ctx, iva, Ai, cmi)
        pl = pai + pbi * ctx.log_tvl[iva]
        for j, a, b in zip(f, fl, pl):
            stack_tr[j] = (float(a), float(b))
    Xtr = design(ctx, train_idx, te_tr, stack_tr)
    maps = te_maps(ctx, train_idx, logratio)
    models = {}
    models["huber_y1"] = ("huber", huber_fit(Xtr, y1, hp))
    models["huber_y2"] = ("huber2", huber_fit(Xtr, y2, hp))
    models["lgbm_y1"] = ("lgbm", LGBMWrapper(hp, seed + 11).fit(Xtr, y1))
    models["lgbm_y2"] = ("lgbm2", LGBMWrapper(hp, seed + 13).fit(Xtr, y2))
    models["cat_y1"] = ("cat", CatWrapper(hp, seed + 17).fit(Xtr, y1))
    models["cat_y2"] = ("cat2", CatWrapper(hp, seed + 19).fit(Xtr, y2))
    A, cat_mult = A_full, cat_full
    pa, pb = pa_full, pb_full
    def _norm(v):
        v = np.asarray(v, dtype=float)
        return v / v.sum() if v.sum() > 0 else v
    importance = (_norm(models["lgbm_y1"][1].importance) + _norm(models["lgbm_y2"][1].importance)
                  + _norm(models["cat_y1"][1].importance) + _norm(models["cat_y2"][1].importance))

    def predict(idx):
        te = te_apply(ctx, idx, maps)
        fl = formula_predict_log(ctx, idx, A, cat_mult)
        pl = pa + pb * ctx.log_tvl[idx]
        X = design(ctx, idx, te, list(zip(fl.tolist(), pl.tolist())))
        lt = ctx.log_tvl[idx]
        return {
            "huber_y1": huber_predict(models["huber_y1"][1], X),
            "huber_y2": lt + huber_predict(models["huber_y2"][1], X),
            "lgbm_y1": models["lgbm_y1"][1].predict(X),
            "lgbm_y2": lt + models["lgbm_y2"][1].predict(X),
            "cat_y1": models["cat_y1"][1].predict(X),
            "cat_y2": lt + models["cat_y2"][1].predict(X),
            "formula31": formula_predict_log(ctx, idx, A, cat_mult),
            "powerlaw": pa + pb * lt,
        }

    extra = dict(models=models, maps=maps, A=A, cat_mult=cat_mult,
                 powerlaw=(pa, pb), importance=importance, Xtr=Xtr)
    return predict, extra


def metrics(y, pred, slugs):
    err = np.abs(pred - y)
    medale = float(np.median(err))

    def ranks(v):
        order = np.argsort(-v, kind="stable")
        r = np.empty(len(v))
        i = 0
        while i < len(v):
            j = i
            while j + 1 < len(v) and v[order[j + 1]] == v[order[i]]:
                j += 1
            r[order[i:j + 1]] = (i + j) / 2 + 1
            i = j + 1
        return r

    rx, ry = ranks(pred), ranks(y)
    spear = float(np.corrcoef(rx, ry)[0, 1])
    top_pred = set(np.argsort(-pred, kind="stable")[:12].tolist())
    top_true = set(np.argsort(-y, kind="stable")[:12].tolist())
    return medale, spear, len(top_pred & top_true)


FAMILIES = [["huber_y1", "huber_y2"], ["lgbm_y1", "lgbm_y2"],
            ["cat_y1", "cat_y2"], ["formula31"], ["powerlaw"]]


def _spearman(y, pred):
    def ranks(v):
        order = np.argsort(-v, kind="stable")
        r = np.empty(len(v))
        r[order] = np.arange(1, len(v) + 1)
        return r
    return float(np.corrcoef(ranks(pred), ranks(y))[0, 1])


def optimize_weights(P_list, y, penalty):
    """家族级非负权重（组内均分），最小化 MedALE - 0.25*Spearman + penalty*sum(w^2)。
    P_list: 每 repeat 的 OOF 成员预测矩阵（列序=MEMBERS）。"""
    fam_P = []
    for P in P_list:
        cols = []
        for fam in FAMILIES:
            idx = [MEMBERS.index(m) for m in fam]
            cols.append(P[:, idx].mean(1))
        fam_P.append(np.column_stack(cols))
    m = len(FAMILIES)
    rng = np.random.default_rng(20261114)

    def obj(w):
        med = np.median(np.abs(np.concatenate([F @ w for F in fam_P])
                               - np.tile(y, len(fam_P))))
        spear = np.mean([_spearman(y, F @ w) for F in fam_P])
        return float(med - 0.25 * spear + penalty * float(w @ w))

    cands = [np.ones(m) / m]
    for i in range(m):
        e = np.zeros(m); e[i] = 1.0; cands.append(e)
    for _ in range(12000):
        cands.append(rng.dirichlet(np.ones(m) * 0.8))
    best = min(cands, key=obj)
    step = 0.2
    while step > 1e-4:
        improved = False
        for i in range(m):
            for j in range(m):
                if i == j or best[j] < step:
                    continue
                w = best.copy(); w[i] += step; w[j] -= step
                if obj(w) < obj(best) - 1e-12:
                    best, improved = w, True
        if not improved:
            step /= 2
    w_full = np.zeros(len(MEMBERS))
    for fi, fam in enumerate(FAMILIES):
        for mm in fam:
            w_full[MEMBERS.index(mm)] = best[fi] / len(fam)
    return w_full


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=os.path.join(
        ENTRY, "..", "kit", "token-radar-01-kit", "input", "snapshot.json"))
    ap.add_argument("--repeats", type=int, default=6)
    ap.add_argument("--hp", default="{}", help="JSON 覆盖超参（调参用）")
    ap.add_argument("--no-export", action="store_true")
    ap.add_argument("--dump-oof", default="")
    args = ap.parse_args()
    hp = dict(HP)
    hp.update(json.loads(args.hp))

    snap = json.load(open(args.input))
    ctx = Context(snap)
    kept, listed_total = kept_listed(ctx)
    print(f"protocols={len(ctx.ps)} listed_total={listed_total} kept={len(kept)} as_of={snap['as_of']}")
    y1_map = {i: math.log(ctx.ps[i]["mcap_usd"]) for i in kept}
    logratio = {i: math.log(ctx.ps[i]["mcap_usd"] / ctx.ps[i]["tvl_usd"]) for i in kept}
    y = np.array([y1_map[i] for i in kept])
    slugs = [ctx.ps[i]["slug"] for i in kept]
    cats = [ctx.ps[i].get("category") for i in kept]

    # 重复 5 折分层 CV
    oof = {m: [] for m in MEMBERS}       # 每 repeat 一份 OOF（kept 顺序）
    fold_of = []
    for rep in range(args.repeats):
        folds = stratified_folds(y, 5, 20261114 + rep * 101)
        fold_id = np.empty(len(kept), dtype=int)
        preds = {m: np.full(len(kept), np.nan) for m in MEMBERS}
        for fi, f in enumerate(folds):
            val_idx = [kept[j] for j in f]
            train_idx = [kept[j] for j in range(len(kept)) if j not in set(f)]
            predict, _ = train_members(ctx, train_idx, y1_map, logratio, hp,
                                       seed=1000 + rep * 100 + fi)
            pv = predict(val_idx)
            for m in MEMBERS:
                preds[m][f] = pv[m]
            fold_id[f] = fi
        for m in MEMBERS:
            oof[m].append(preds[m])
        fold_of.append(fold_id)

    def agg(pred_list):
        ms = [metrics(y, p, slugs) for p in pred_list]
        return tuple(float(np.mean([x[k] for x in ms])) for k in range(3))

    print(f"\n{'model':12s} {'MedALE':>8s} {'Spearman':>9s} {'top12':>6s}")
    ablation = []
    for m in MEMBERS:
        a = agg(oof[m])
        ablation.append(dict(model=m, medale=round(a[0], 4), spearman=round(a[1], 4),
                             top12=round(a[2], 2)))
        print(f"{m:12s} {a[0]:8.4f} {a[1]:9.4f} {a[2]:6.2f}")

    # OOF 融合权重（pooled repeats）
    y_pool = np.tile(y, args.repeats)
    w = optimize_weights([np.column_stack([oof[m][r] for m in MEMBERS])
                          for r in range(args.repeats)], y, hp["weight_penalty"])
    ens_oof = [np.column_stack([oof[m][r] for m in MEMBERS]) @ w for r in range(args.repeats)]
    a = agg(ens_oof)
    ablation.append(dict(model="ensemble", medale=round(a[0], 4), spearman=round(a[1], 4),
                         top12=round(a[2], 2)))
    print(f"{'ensemble':12s} {a[0]:8.4f} {a[1]:9.4f} {a[2]:6.2f}")
    print("weights:", {m: round(float(w[i]), 4) for i, m in enumerate(MEMBERS) if w[i] > 0.001})
    # 权重稳定性：逐 repeat 优化
    for r in range(args.repeats):
        wr = optimize_weights([np.column_stack([oof[m][r] for m in MEMBERS])], y, hp["weight_penalty"])
        print(f"  rep{r} w:", {m: round(float(wr[i]), 3) for i, m in enumerate(MEMBERS) if wr[i] > 0.01})

    # 共形区间：残差分位数（分类分桶收缩到全局）；覆盖率用 leave-one-fold-out 估计
    resid_pool = y_pool - np.concatenate(ens_oof)
    cats_pool = cats * args.repeats
    gq20, gq80 = float(np.quantile(resid_pool, 0.2)), float(np.quantile(resid_pool, 0.8))

    def bucket_quantiles(resid, cat_list):
        out = {}
        for c in set(cat_list):
            rc = [resid[i] for i in range(len(cat_list)) if cat_list[i] == c]
            n_unique = len(set([j for j in range(len(cats)) if cats[j] == c]))
            if n_unique >= 8:
                q20 = (n_unique * float(np.quantile(rc, 0.2)) + 10 * gq20) / (n_unique + 10)
                q80 = (n_unique * float(np.quantile(rc, 0.8)) + 10 * gq80) / (n_unique + 10)
                out[c] = [round(q20, 4), round(q80, 4)]
        return out

    cat_q = bucket_quantiles(resid_pool, cats_pool)
    covered = total = 0
    for r in range(args.repeats):
        resid = y - ens_oof[r]
        for fi in range(5):
            tr = fold_of[r] != fi
            va = ~tr
            rq20 = float(np.quantile(resid[tr], 0.2))
            rq80 = float(np.quantile(resid[tr], 0.8))
            # 分类桶（只用训练折残差，收缩）
            for j in np.where(va)[0]:
                c = cats[j]
                rc = resid[tr & np.array([cats[k] == c for k in range(len(cats))])]
                if len(rc) >= 8:
                    q20 = (len(rc) * float(np.quantile(rc, 0.2)) + 10 * rq20) / (len(rc) + 10)
                    q80 = (len(rc) * float(np.quantile(rc, 0.8)) + 10 * rq80) / (len(rc) + 10)
                else:
                    q20, q80 = rq20, rq80
                covered += 1 if q20 <= resid[j] <= q80 else 0
                total += 1
    coverage = covered / total
    print(f"conformal global q20={gq20:.4f} q80={gq80:.4f} buckets={len(cat_q)} "
          f"LOFO coverage(P20-P80)={coverage:.4f}")

    if args.dump_oof:
        np.savez(args.dump_oof, y=y,
                 **{m: np.array(oof[m]) for m in MEMBERS})
    if args.no_export:
        return

    # 全量训练并导出
    predict, extra = train_members(ctx, kept, y1_map, logratio, hp, seed=4242)
    models = extra["models"]
    glob, cat_map, ch_map = extra["maps"]
    imp = extra["importance"]
    hub_imp = np.abs(models["huber_y1"][1]["beta"][1:]) + np.abs(models["huber_y2"][1]["beta"][1:])
    imp_total = imp / max(imp.sum(), 1e-9) + 0.25 * hub_imp / max(hub_imp.sum(), 1e-9)
    imp_total = imp_total / imp_total.sum()
    importance = sorted(([FEATURES[i], round(float(imp_total[i]), 4)] for i in range(NF)),
                        key=lambda x: -x[1])

    def huber_json(m):
        return dict(mu=[round(float(v), 6) for v in m["mu"]],
                    sd=[round(float(v), 6) for v in m["sd"]],
                    beta=[round(float(v), 6) for v in m["beta"]])

    params = dict(
        model_version="radar-3.2",
        trained_as_of=snap["as_of"],
        n_train=len(kept),
        features=FEATURES,
        members=MEMBERS,
        weights=[round(float(v), 6) for v in w],
        huber_y1=huber_json(models["huber_y1"][1]),
        huber_y2=huber_json(models["huber_y2"][1]),
        lgbm=dict(lr=1.0 if HAVE_ML else hp["gbdt_lr"],
                  init_y1=round(models["lgbm_y1"][1].init, 6),
                  init_y2=round(models["lgbm_y2"][1].init, 6)),
        cat=dict(lr=models["cat_y1"][1].scale if HAVE_ML else hp["obliv_lr"],
                 init_y1=round(models["cat_y1"][1].init, 6),
                 init_y2=round(models["cat_y2"][1].init, 6),
                 bit_order=models["cat_y1"][1].bit_order),
        formula_fallback=dict(A=round(extra["A"], 6),
                              cat_mult={k: round(v, 4) for k, v in sorted(extra["cat_mult"].items())}),
        powerlaw_fallback=[round(extra["powerlaw"][0], 6), round(extra["powerlaw"][1], 6)],
        te_fallback=dict(global_logratio=round(glob, 6),
                         cat={k: round(v, 4) for k, v in sorted(cat_map.items()) if k},
                         chain={k: round(v, 4) for k, v in sorted(ch_map.items())}),
        conformal=dict(q20=round(gq20, 4), q80=round(gq80, 4), by_category=cat_q,
                       coverage=round(coverage, 4)),
        cv=dict(medale=round(a[0], 4), spearman=round(a[1], 4), top12=round(a[2], 2),
                coverage=round(coverage, 4), repeats=args.repeats, folds=5, n=len(kept)),
        validation=dict(
            oof=[[round(float(y[j]), 4), round(float(ens_oof[0][j]), 4), cats[j]]
                 for j in range(len(kept))],
            importance=importance,
            ablation=ablation,
            coverage=round(coverage, 4),
        ),
        notes=("sklearn HuberRegressor + LightGBM regression_l1 (depth4/leaves12/min_child15) "
               "+ CatBoost MAE, dual target log(mcap)/log(mcap/tvl); "
               "formula31 & powerlaw recalibrated at runtime from snapshot listed set, "
               "exported values are fallback") if HAVE_ML else
              "pure-numpy fallback substitutes (ML libs unavailable)",
    )
    trees = {
        "lgbm_y1": models["lgbm_y1"][1].trees,
        "lgbm_y2": models["lgbm_y2"][1].trees,
        "cat_y1": models["cat_y1"][1].trees,
        "cat_y2": models["cat_y2"][1].trees,
    }
    out_path = os.path.join(ENTRY, "lib", "params.json")
    with open(out_path, "w") as fh:
        fh.write("{\n")
        items = list(params.items())
        for k, v in items:
            fh.write(f"{json.dumps(k)}:{json.dumps(v, separators=(',', ':'))},\n")
        for name, tree_list in trees.items():
            fh.write(f"{json.dumps(name)}:[\n")
            for t in tree_list:
                fh.write(json.dumps(t, separators=(",", ":")) + ",\n")
            fh.write("],\n")
        fh.write('"end":true\n}\n')
    # 修掉数组末尾多余逗号：重读校验
    raw = open(out_path).read().replace(",\n]", "\n]")
    json.loads(raw)
    open(out_path, "w").write(raw)
    print(f"params.json {len(raw)} bytes -> {out_path}")


if __name__ == "__main__":
    main()
