# Token Launch Radar — 无代币协议发行雷达

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) [![rank](https://make.fun/badge/token-radar-01/jaysssslu/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) [![reward](https://make.fun/badge/token-radar-01/jaysssslu/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

make.fun 悬赏 **token-radar-01**（Build the best token launch radar，奖金 $1,325，第一名 $1,000，
截止 2026-12-14 周一 18:00 北京时间）的参赛作品。当前状态：**本地已构建并通过自检，未推送、未提交**。

## 这是什么

一个回答“下一个值得埋伏的发币协议是哪个、具体该做什么”的仪表盘：

- **榜单**：200 个未记录到代币的协议，按“隐含价值”排序（观察名单 40 个全在，另补 160 个名单之下的高 TVL 协议）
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

## 评分模型（模型版本 radar-2，仪表盘“方法论”栏亦有说明）

**隐含价值** = TVL × 0.25 × 增长系数 × 成熟系数 × 分类系数

- 增长系数 = 1 + clamp(7 日变化，-60%，120%) × 0.5（未公布按 0 算）
- 成熟系数 = 0.6 + min(上线天数，1095) / 1095 × 0.4（上线日期未知按 365 天算）
- 分类系数：衍生品 1.15、DEX / 借贷 / 预测市场 1.10、收益 / RWA / CDP / 风控类 1.05、
  其余 1.00、桥与质押类 0.90

**挖矿计划**按每协议的分类、链、TVL 和上线天数生成，共六步。

## 运行方法

```bash
node --version        # 需要 Node.js 22.18+（本机实测 v24.22.1）
node main.ts --input ../kit/token-radar-01-kit/input/snapshot.json --output out   # 生成榜单与仪表盘数据
node server.mjs       # 启动本地服务，打开 http://127.0.0.1:8123/
node scripts/screenshot.mjs   # 截取三张图到 screenshots/（需先构建出 out/）
```

输出是确定性的：同一份快照跑两次，写出的字节完全相同（输出里不放时间戳）。
评分容器里直接跑 `node main.ts` 即可（读 `/input/snapshot.json`，写 `/output`）。

## 文件结构

```text
main.ts                  # 主程序：读快照 → 打分 → 写 board.json / radar-data.js / dossier.json
lib/model.ts             # 评分模型、榜单、挖矿计划、快照解析、自检
vendor/makefun-board.ts  # make.fun 官方 dossier 库（原样引用，评分方逐字节比对）
input/README.md        # 快照来源说明（快照文件本身不进仓库，评分容器挂载 /input/snapshot.json）
dashboard/               # 静态前端：index.html + app.css + app.js（读 ../radar-data.js，不联网）
scripts/screenshot.mjs   # 用系统 Chrome（CDP）截三张图
server.mjs               # 零依赖本地静态服务器（默认 8123 端口，服务 out/）
screenshots/
  1-board-desktop.png    # 桌面端 1440×900 · 榜单
  2-detail-tablet.png    # 平板端 1024×900 · 协议详情
  3-filtered-mobile.png  # 移动端 390×844 · 筛选视图
LICENSE                  # MIT
SUBMIT.md                # 提交前还缺什么（推送、对话记录打包、检查、提交）
```

## 悬赏信息（2026-12-07 核对）

- 悬赏页：https://make.fun/bounty/token-radar-01
- 奖金：$1,325（10 个名次：第一名 $1,000，第 2–5 名各 $50，第 6–10 名各 $25），USDC / Solana 支付
- 截止：2026-12-14 周一 18:00（北京时间，UTC 10:00）
- 要求：Node.js 22.18+；榜单至少 100 行（本作品 200 行），每行有隐含价值与挖矿计划；
  3 张截图（榜单、详情、筛选视图）；公开 GitHub 仓库 + 完整 commit sha + 对话记录包
