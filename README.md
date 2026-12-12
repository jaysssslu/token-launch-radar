# Token Launch Radar — 无代币协议发行雷达

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) [![rank](https://make.fun/badge/token-radar-01/jaysssslu/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) [![reward](https://make.fun/badge/token-radar-01/jaysssslu/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

make.fun 悬赏 **token-radar-01**（Build the best token launch radar，奖金 $1,325，第一名 $1,000，
截止 2026-12-14 周一 18:00 北京时间）的参赛作品。当前状态：**radar-3.1 已提交生效（预期胜率 66.47%）；radar-3.2 纯集成版 judge 得分 56.18%（低于 3.1）；radar-3.3 已推送待签名：榜单回归 3.1 公式为主（0.8 公式 + 0.2 集成收缩修正），仪表盘榜单优先、信息层级简化，保留区间/分级/避坑。**

## 这是什么

一个回答“下一个值得埋伏的发币协议是哪个、具体该做什么”的仪表盘：

- **榜单**：200 个未记录到代币的协议，按“隐含价值”排序（观察名单 40 个全在，另补 160 个按新模型打分最高的名单之下协议）
- **详情页**：每个协议都有 TVL、7 日变化、上线天数、隐含价值分项和六步挖矿计划
- **筛选**：按分类、链、关键词筛选，按隐含价值 / TVL / 7 日变化 / 上线时间排序
- **已发币对照**：24 个已发币协议的市值对照，只作参考，不参与排名
- **洞察面板**：7 日增长最快、最新上榜、分类分布——全部只用快照能证明的数据

## 数据来源（真实快照，不是演示数据）

- 快照：官方套件密封的 `snapshot.json`（sha256 `42a71213…4393`），评分容器挂载在 `/input/snapshot.json`；快照文件本身不进仓库（见 `input/README.md`）
- 抓取：DefiLlama `https://api.llama.fi/protocols`，2026-11-14T01:18:33.201Z（UTC）
- 数据截至（as_of）：2026-11-14；观察名单下限：$50,000,000
- 快照含 758 个协议、40 个观察名单协议；每个协议只有十个字段
  （slug、name、category、chains、tvl_usd、change_7d、mcap_usd、listed_at、gecko_id、symbol）

**诚实说明**：快照里没有用户数、收入、鲸鱼流向、聪明钱评分，所以本作品不设这些指标，
也不设“新上线代币 / 鲸鱼动向 / 聪明钱”面板——没有就是没有，不编。
“未记录到代币”只代表 DefiLlama 这份记录里没有它的代币信息，不等于这个协议一定没有代币；
发币与否、什么时候发，本榜单不预测。隐含价值是本作品自己的主张，不是 make.fun 或 DefiLlama 的说法。

## 评分模型（radar-3.2：双目标异构集成 + 共形区间）

radar-3.1 的手写乘性公式保留为集成成员之一，3.2 在其上叠加机器学习集成
（离线训练 `scripts/train.py`，参数导出 `lib/params.json`，评分容器内纯 Node
标准库确定性推理，无外部依赖、无网络）：

- **特征（36 维，只用快照字段）**：log TVL、7 日变化 winsorize 对称对数与波动、
  年龄（锚定快照日 2026-11-14）与发币窗口、链数与主流生态布尔、TVL/链、
  分类内 TVL 分位数与相对中位、同龄队列分位数与 TVL 速度、分类目标编码与
  链生态溢价（均 OOF 平滑防泄漏）。红线：`mcap_usd`/`gecko_id`/`symbol`
  绝不进特征，仅作已发币训练集的标签与划分。
- **双目标**：同时拟合 `log(mcap)` 与 `log(mcap/TVL)`，后者剥离 TVL 量纲、
  专学赛道估值倍数；两目标各训 Huber 线性基准、LightGBM（L1 损失）、
  CatBoost（MAE），加公式与 TVL 幂律共五族，5 折分层 CV 的 OOF 预测用
  非负权重融合（最小化 MedALE），3 种子 bagging。
- **Bear/Base/Bull 区间**：OOF 残差共形校准（按分类分桶收缩、样本不足回落
  全局），P20–P80 区间留一折实测覆盖率 59.4%（目标 60%），不是固定百分比假区间。
- **观察名单分级**：40 个按隐含赔率 implied/TVL、动量与年龄分为 S-Tier /
  Early Momentum / Core / Dilution Trap，并对 change_7d 极端、TVL 虚高多链
  等打风险红标（Wash-Spike / Liquidity Drain / Multi-Chain Thinning）。
- **挖矿计划**六步注入量化参数：第一步先算资本效率（隐含赔率与预算档位），
  含退出触发器（7 日变化 < -15% 减仓、< -40% 或 TVL 跌破入场 70% 退出）与
  稀释风险，每步写明费用与用时。

诚实 CV 口径（6 次重复 5 折分层、n=115 校准集、fold 内校准；旧 README 的
1.1183 是全样本内回测，已纠正）：

| 模型 | MedALE | Spearman | Top-12 |
|---|---|---|---|
| 简单 TVL 幂律 | 1.1989 | 0.4920 | 4.00 |
| radar-3.1 公式 | 1.2044 | 0.4984 | 4.00 |
| Huber（双目标） | 1.1722 / 1.1909 | 0.4682 / 0.4621 | 4.00 / 4.17 |
| LightGBM L1（双目标） | 1.2842 / 1.3054 | 0.3910 / 0.4432 | 3.67 / 4.00 |
| CatBoost MAE（双目标） | 1.3575 / 1.5030 | 0.4026 / 0.4806 | 5.00 / 4.00 |
| **集成（五族融合）** | **1.1407** | 0.4750 | 4.00 |

n=115 的噪声下 ML 单体不如公式，靠多样性融合 MedALE 赢公式 0.064
（中位误差 3.34→3.13 倍），Spearman 略低、Top-12 持平——如实记录，不夸大。
仪表盘「模型验证」页展示 OOF 散点、分类残差、特征重要性与上表消融结果。

榜单 200 行 = 观察名单 40 个全覆盖 + 其余未记录到代币协议按模型分取前 160，
统一按隐含价值严格降序。“未记录到代币”判定同时看 mcap_usd、gecko_id、
symbol 三字段全为空。已发币对照 24 行带模型隐含值与残差，明确标注不参与排名。

## 运行方法

```bash
node --version        # 需要 Node.js 22.18+（本机实测 v24.22.1）
node main.ts --input ../kit/token-radar-01-kit/input/snapshot.json --output out   # 生成榜单与仪表盘数据
node scripts/backtest.mjs   # 旧公式样本内回测对照
python3 scripts/train.py     # 离线训练集成并导出 lib/params.json（需 sklearn/lightgbm/catboost）
node server.mjs       # 启动本地服务，打开 http://127.0.0.1:8123/
node scripts/screenshot.mjs   # 截取三张图到 screenshots/（需先构建出 out/）
```

输出是确定性的：同一份快照跑两次，写出的字节完全相同（输出里不放时间戳）。
评分容器里直接跑 `node main.ts` 即可（读 `/input/snapshot.json`，写 `/output`）。

## 文件结构

```text
main.ts                  # 主程序：读快照 → 打分 → 写 board.json / radar-data.js / dossier.json
lib/model.ts             # 集成推理、榜单、分级、挖矿计划、快照解析、自检
lib/params.json          # 离线训练导出的模型参数（树/权重/共形分位/CV 证据）
vendor/makefun-board.ts  # make.fun 官方 dossier 库（原样引用，评分方逐字节比对）
input/README.md        # 快照来源说明（快照文件本身不进仓库，评分容器挂载 /input/snapshot.json）
dashboard/               # 静态前端：index.html + app.css + app.js（读 ../radar-data.js，不联网）
scripts/screenshot.mjs   # 用系统 Chrome（CDP）截四张图
scripts/train.py         # 离线训练（不进评分容器运行路径）
server.mjs               # 零依赖本地静态服务器（默认 8123 端口，服务 out/）
screenshots/
  1-board-desktop.png    # 桌面端 1440×900 · 榜单
  2-detail-tablet.png    # 平板端 1024×900 · 协议详情
  3-filtered-mobile.png  # 移动端 800×1400 · 筛选视图（官方门槛短边 ≥800）
  4-validation-desktop.png # 桌面端 1440×900 · 模型验证
LICENSE                  # MIT
SUBMIT.md                # 提交前还缺什么（推送、对话记录打包、检查、提交）
```

## 悬赏信息（2026-12-07 核对）

- 悬赏页：https://make.fun/bounty/token-radar-01
- 奖金：$1,325（10 个名次：第一名 $1,000，第 2–5 名各 $50，第 6–10 名各 $25），USDC / Solana 支付
- 截止：2026-12-14 周一 18:00（北京时间，UTC 10:00）
- 要求：Node.js 22.18+；榜单至少 100 行（本作品 200 行），每行有隐含价值与挖矿计划；
  4 张截图（总览、详情、筛选、模型验证）；公开 GitHub 仓库 + 完整 commit sha + 对话记录包
