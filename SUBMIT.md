# 提交前还缺什么（SUBMIT.md）

本仓库在本地已构建并通过自检，**已推送到 GitHub（d98e007），还没有在 make.fun 上提交**。
2026-12-08 修复检查失败项时又改了一版（移出仓库里的快照副本，见下），
新提交待推送——提交时填最新推送的 commit sha，不要填 d98e007。
下面每一步都不要跳过；涉及钱包签名和账号授权的步骤，只能由用户本人在场完成。

## 已完成（2026-12-07，本地核对）

- [x] 作品按官方套件要求重建：`main.ts` 读密封快照（DefiLlama，截至 2026-11-14），
      写 `board.json`（200 行，观察名单 40 个全覆盖）、`radar-data.js`、`dossier.json`
- [x] 两次构建逐字节相同（确定性自检通过）
- [x] 三张截图已产出并逐张目视核对：桌面榜单 / 平板详情 / 移动筛选
- [x] `vendor/makefun-board.ts` 与官方套件逐字节一致；`input/snapshot.json` 与官方密封快照一致
- [x] make.fun 账号 @ivanis-lu 已关联 GitHub（jaysssslu）和 Solana 钱包（主钱包，
      奖励支付到该钱包）——2026-12-07 23:24 在个人资料页核实

## 还缺的步骤（按顺序）

### 1. 在 GitHub 上建公开仓库（用户操作）
- 在 GitHub 账号 **jaysssslu** 名下新建一个**公开**仓库（比赛 2026-11-14 开赛后新建的才有效，
  现在新建满足要求），例如 `token-launch-radar`。
- 仓库归属证明：仓库 owner 就是已关联到 make.fun 的 GitHub 登录 jaysssslu，
  不需要再加 `.makefun/owner.json` 认领文件。
- 不要用任何 token 或密码在聊天里操作；推送时用用户自己的 GitHub 授权。

### 2. 推送本仓库（需要用户 GitHub 授权）
```bash
cd ~/workspace/make-fun-token-radar/entry
git init
git add -A
git commit -m "Token Launch Radar: sealed-snapshot entry for token-radar-01"
git branch -M main
git remote add origin https://github.com/jaysssslu/token-launch-radar.git
git push -u origin main
```
记下推送后的完整 40 位 commit sha，提交时要填。

### 3. 打包对话记录（顶层 agent 操作，见下）
- 套件命令（在套件目录里跑）：`node cli/makefun.mjs bundle --repo <仓库目录> --out transcripts.tar.gz`
- 打包前先跑 `bundle --dry-run`，确认它找到了本次构建的全部会话：
  顶层会话 + 本次重建的子 agent 会话（agent_id 见下）+ 之前演示版的子 agent 会话。
- **注意**：子 agent 不能自己附 usage 行；顶层 agent 须按套件说明附上自己和子 agent 的
  usage 行（`--muse-usage`），再打包、检查、提交。
- 本次重建的子 agent：`1019ddcc-c072-417a-92ec-a4aa132a7c7b`（usage 行仍待附上）。
- 系统提示词：Muse 会把副本存在 `~/workspace/system/system_prompt.md`，打包时一并带上；
  如没有该文件，按套件说明用 `--system-prompt` 指定或声明缺口（不要凭记忆重写）。

### 4. 跑官方预提交检查（顶层 agent 操作）
```bash
node <套件目录>/cli/makefun.mjs check --kit <套件目录> --repo <仓库目录> --transcripts transcripts.tar.gz
```
全部通过才能提交；任一失败按它打印的修复方法改。

### 5. 在 make.fun 上提交（需要用户在场：钱包签名）
- 提交要填：公开仓库 URL + 完整 commit sha + 对话记录包。
- 提交时要用已关联的 Solana 钱包签一条 entry 消息（只证明身份，不是付款），
  签名有效期 10 分钟，一次提交只用一次。
- 每天最多 5 次提交，总共最多 10 次；截止前最后一次提交是最终作品。
- 截止：**2026-12-14 周一 18:00 北京时间**。

## 风险提示（据实说明）

- 对话记录是硬性要求：`handed_over_places` 为 `none`——如果会话只能以“交接（handed over）”
  形式上传，作品可以参与排名但**拿不到奖金**；只有套件能读取的正式会话记录才能争奖金。
  本次构建是在 Muse 会话里完成的，打包时须确认套件能正常读取（先跑 `--dry-run` 验证）。
- 仓库快照归属先到先得：如果已有别的账号提交过内容完全相同的仓库快照，提交会被拒绝；
  本作品是自己写的模型和仪表盘，与官方 starter 不同，但提交前仍以 `check` 的结果为准。
