# input/ 快照说明

`snapshot.json` 是官方套件里密封的协议快照，**原样复制，未改动**（sha256 见下）。
主程序默认读评分容器挂载的 `/input/snapshot.json`；本地没有 `/input` 时，
才读这份仓库自带的副本，方便在没有挂载的情况下复现构建。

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
