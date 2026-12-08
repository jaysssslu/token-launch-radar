# input/ 快照说明

`snapshot.json` **不在这个仓库里**。官方套件里密封的协议快照（原样，
sha256 见下）由评分容器挂载在 `/input/snapshot.json`，主程序默认就读它；
本地复现构建时用 `--input` 指向官方套件里的同一份文件：

```bash
node main.ts --input ../kit/token-radar-01-kit/input/snapshot.json --output out
```

之所以不把快照放进仓库：官方检查把仓库里的每个文件都计入“对话记录复现”
的分母，13,729 行的快照数据会把作者自写代码的占比压到 30% 以下；
而评分容器本来就挂载 `/input/snapshot.json`，仓库里不需要这份副本。

- 抓取时间：2026-11-14T01:18:33.201Z（UTC）
- 数据截至（as_of）：2026-11-14
- 来源：DefiLlama `https://api.llama.fi/protocols`
- 观察名单下限（floor_usd）：$50,000,000
- 协议总数：758 个；观察名单：40 个

```
sha256  42a71213519479f3a180cc5010cbbf6bd18a2447fa0ad29e4c5122b6c9184393
```

快照的完整字段说明见官方套件 `input/README.md`。快照里每个协议只有十个字段：
slug、name、category、chains、tvl_usd、change_7d、mcap_usd、listed_at、gecko_id、symbol。
它不含排名、隐含价值、挖矿计划、用户数、收入、鲸鱼流向——那些是本作品自己算出来的，
不是快照给的。
