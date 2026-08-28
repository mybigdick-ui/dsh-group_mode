# dsh-group-mode

DeepSeek Harness 的**第五种模式——小组模式**：1 个主模型 + 0~2 个次模型，按**模型能力**协作（而非同一模型的多个分身）。

> 与 `NanmiCoder/dsh-agent-teams` 的根本区别：**多模型协作 ≠ 同模型分身**。每个次模型都是配置里**显式给出的 distinct 模型**，绝不默认快照主模型的 provider/model。详见设计契约 `contract.md` §14。

## 设计要点（对照 dsh-agent-teams）

| 维度 | dsh-agent-teams | dsh-group-mode |
| --- | --- | --- |
| 模型来源 | member 默认快照 captain 的 provider/model | 每个 speaker 都是显式 distinct 模型 |
| 分工依据 | 角色（researcher/engineer） | 模型能力（推理/编码/检索） |
| 编队配置 | `primary` + `secondaries[]`，每项 `{provider, model, capability?}` |
| 失败策略 | 省略模型则继承主模型 | 省略/重复即 fail-fast 报错（contract §2/§14） |
| 群聊推理流 | 无（仅任务树面板） | durable `transcript.jsonl` + HTTP `/transcript` 轮询（contract §13.3） |

## 目录结构

```
group-mode/
├── package.json            # dsh.bundle.patch + dsh.client.inject/platform:'web'
├── cordis.patch.yml       # - insert: - id: group-mode - name: dsh-group-mode - config
├── tsconfig.json          # host：NodeNext / ES2022
├── tsconfig.client.json   # client：DOM + react-jsx
├── tsdown.config.ts       # CJS closure-factory (__ModuleLoader__.load)
├── src/
│   ├── index.ts           # 入口：name/inject/Config + GroupApi 控制器 + 标准模式惰走降级
│   ├── config.ts          # ModelSpec + Schemastery Config + validateGroupConfig（fail-fast，无快照分支）
│   ├── event-types.ts     # 纯类型（host+client 共用）：GroupMessage/GroupSnapshot/speakerLabelFromActivity
│   ├── types.ts           # 宿主类型：GroupState/SecondaryState/GroupApi/GroupRoster
│   ├── state.ts           # 持久化：group.json + transcript.jsonl + mailbox；withGroupLock + Windows 安全原子写
│   ├── channel.ts         # 信道：logTranscript + 按模型身份标注（speakerLabel）
│   ├── members.ts         # spawnSecondary：startContinuable 显式 agentOptions{provider,model}（无快照）
│   ├── tools.ts           # group_create / delegate / discuss / terminate / status / resolve_conflict
│   ├── command.ts         # /group 斜杠命令 + agent/pre-step 手势边界
│   ├── prompt.ts          # group:policy 系统提示词段（强调按能力路由 + 仲裁协议）
│   ├── transcript.ts      # 会话事件→群聊 transcript 记录器（assistant/chunk 缓冲，按模型身份落盘）
│   ├── conflict.ts        # 纯冲突状态机：锁表 + 冲突记录 + 主模型裁决（可离线单测）
│   ├── resolver.ts        # tools/pre-execute 拦截次模型文件写；冲突 deny + 记录；post-execute 释放锁
│   ├── events.ts          # group/* 会话事件（gated-aware 尽力发送）
│   ├── snapshot.ts        # collectGroupsActivity：HTTP 路由载荷
│   ├── server.ts          # 懒注册 GET /transcript + POST /terminate
│   └── client/
│       ├── index.tsx      # __ModuleLoader__ 挂载：shell.overlay + chat.node 卡片 + 轮询 + locale
│       ├── GroupChat.tsx  # 群聊气泡渲染（按模型身份分栏）+ 终止按钮
│       ├── GroupCard.tsx  # 会话内群聊卡片（编队 + 最新消息 + 终止按钮）
│       ├── group-card-definition.ts  # 卡片定义：锚定 group_create 的 tool/call+result（Unicode 感知 id）
│       ├── activity-monitor.ts  # 1s 轮询 /transcript（外部 store 模式）
│       └── locales.ts     # zh/en
└── contract.md            # 事件契约与行为规格（v2）
```

## 构建

```bash
pnpm install            # 安装 dsh rc.8 依赖（cordis / dsh-* / schemastery / react）
pnpm build              # tsc -p tsconfig.json && tsc -p tsconfig.client.json && tsdown
pnpm typecheck         # 仅类型检查
pnpm smoke             # 离线冒烟：transcript 读写往返 + 分组枚举 + 冲突状态机 + 模型身份标注
pnpm verify            # 46 项合规检测（verify.mjs，详见 VERIFICATION_GUIDE.md）
```

- **操作使用指南**：`USAGE_GUIDE.md`（安装/配置/调用/细节与注意事项）
- **检测指南**：`VERIFICATION_GUIDE.md`（A 级离线自动 + B 级运行期检测流程与预期结果）

产物：`lib/index.js`（宿主）、`lib/client.js`（CJS closure-factory，由 host 的 `window.__ModuleLoader__` 加载）、`lib/types/*`（声明）。

## 安装到 dsh profile

```bash
dsh plugin --profile <name> add dsh-group-mode
```

`cordis.patch.yml` 已写入默认编队（主=deepseek-chat，次A=deepseek-reasoner）。**请按你的真实模型修改** `primary` / `secondaries` 的 provider 与 model —— 它们是显式且必须 distinct 的。把 `secondaries` 留空即整体降级为标准模式（零侵入）。

## 运行时数据流（群聊全透明）

```
[host] transcript.ts 监听 session/event（scope-filtered，载荷带 session）
   │   assistant/chunk（reasoning-delta/text-delta）→ 按会话缓冲
   │   assistant/message → 按 speaker 落盘 <workspace>/.group-mode/<groupId>/transcript.jsonl
   │   user/message（主会话）→ 用户消息也入流
   ↓
[host] GET /plugins/dsh-group-mode/transcript（懒注册，仿 /state，?after=<ts> 增量可用）
   ↓
[client] activity-monitor.ts 1s 轮询 → useSyncExternalStore
   ↓
[client] GroupChat.tsx 按 speaker 分栏渲染气泡（主·deepseek-chat / 次0·deepseek-reasoner）
   ↓
[client] 终止按钮 → POST /plugins/dsh-group-mode/terminate?session=<primarySessionId>（§8 全量 kill）
```

> 归因：`assistant/chunk` 载荷自带 `{ turn, step, chunk }`；speaker 由
> `speakerForSession(session.id)` 解析（内存缓存 + 磁盘回退，冷恢复可用）。

> 为何不用 `session.append` 广播自定义事件：dsh 对未知 `group/*` 类型门控丢弃（contract §5）。群聊推理流改走 durable 日志 + HTTP 轮询。

## 实现阶段（contract §12）

- **Phase 0（本框架）**：插件骨架、配置校验、group_* 工具、/group 命令、/transcript 路由、群聊客户端挂载。
- **Phase 1**：单模型降级验证（secondaries=0 与标准模式无差异）。
- **Phase 2 ✅（已实现）**：信道 + 群聊事件——`transcript.ts` 把主/次模型的 `assistant/chunk`（reasoning/text）按模型身份落盘，`assistant/message` 时冲刷为推理/汇报气泡；委派经 `group_delegate` 的 `followup` + transcript 记录流动；用户消息入流；UI 渲染 + 1s 轮询。
- **Phase 3（已实现）**：中断/终止——`group_terminate` 工具 + `POST /terminate` 路由 + 客户端终止按钮（浮层 + 会话内卡片均有）；会话内 `conversation.chat.node` 群聊卡片（GroupCard：编队 + 最新消息 + 终止）；§7「用户只打断主模型」由 harness 原生 turn 取消 + 主模型读取信道上下文实现（协议已在 group:policy 中）。
- **Phase 4 ✅（已实现）**：冲突仲裁——`conflict.ts` 纯锁表 + 冲突记录 + 主模型裁决状态机（离线单测覆盖）；`resolver.ts` 挂 `tools/pre-execute` 拦截次模型文件写（write/edit/write_image），冲突即 `deny` + ⚠️ 记录入 transcript；`tools/post-execute` 释放锁；`group_resolve_conflict` 工具供主模型裁决（requester 让步 / holder 移交），裁决记入群聊。
- **Phase 5**：主模型终审 final 提交。

---

## 主模型工作记忆（Phase 2.5 · 已落地）

> 对话轮次口径的 Phase 2.5（与上文 README 自身 Phase 0–5 历史编号无关）。验收：test_9 自检 **12 PASS / 1 INFO / 1 SKIP / 0 FAIL**，关键三项（累积 / B1.3 修正 / 货运对）全 PASS；磁盘上 10 个跨会话组含 `workingMemory` 实证重启持久化。

**设计**：每个小组在 `GroupState.workingMemory` 中维护一份**持久化**的工作记忆，随 `group.json` 落盘（`state.ts` `readGroup`/`writeGroup`），**不复用插件级单例**（旧 B1 方案的 4 个缺陷：重启丢失 / 跨组串味 / 无结果落盘 / 无压缩，已全部消除）。

```ts
interface GroupWorkingMemory { summary: string; log: string[] }
// 落盘于 <workspace>/.group-mode/<groupId>/group.json
```

- **累积标记**：`[委派次N]` / `[次N完成委派]` / `[广播讨论]` / `[讨论完成]` 由 `delegate`/`discuss` 的 `.finally` 写入；`group_status` 的「—— 主模型工作记忆 ——」段展示 `【长期摘要】` + `【近期活动】`。
- **turn-boundary refresh（B1.3）**：`session/event` 监听 `assistant/message` 与 `user/message`，下一轮 `assemble()` 即见新鲜记忆。
  - ⚠️ **已修缺陷**：原 `assistant/message` 监听器复用了 `apiSpeakerThenSet`，其内部无条件 `setPrimaryStatus('listening_user')`，会在一轮对话结束后把主模型错标「听取用户」，并覆盖进行中的 `listening_secondary`/`discussing`。修正后 `turnEnd=true` 仅在状态为 `listening_user` 时回置 `idle`，永不触碰委派/讨论态。
- **货运对（B1.4）**：`delegate` 派发与次模型 `report` 回传配对作为上下文种子注入次模型 prompt（字面「近期货运对」仅进次模型侧；主侧经 `group_status` + transcript 配对佐证）。
- **规则压缩（零成本，不调 LLM）**：`log` 超过 16 行时，将最旧一半折叠进 `summary`，`【近期活动】` 行数有界。`appendMemory` 在 `index.ts`。
- **向后兼容**：Phase 2.5 前创建的组无 `workingMemory` 字段，`readGroup` 降级注入 `{ summary:'', log:[] }`（`state.ts:159/181`）。

## 已知约束与运维须知

1. **重启持久化需手动验证仪式**：`group.json` 落盘由 `writeGroup` 保证；重启 dsh web 后 `readGroup` 原样读回。自动化自检无法在单会话内完成"重启→重载"，需人工重启后另开会话验证（见 `harness_docs/test_9` CHECK-10 附录）。**磁盘上已有跨会话保留的组即为实证**。
2. **Agent 会话内进程跨轮被回收**：WorkBuddy/dsh 会话结束时会回收该会话启动的所有子进程；`schtasks` 在本机被策略禁用。因此**稳定复测须由 liang 在本机终端手动拉起 dsh web**（如 `dsh --profile web --port 8742 --no-open`），agent 无法保活长驻服务。
3. **stateRoot 路径漂移**：当前 dsh web（端口 8742）workspace 为 `ws`，stateRoot 在 `E:\deepseek_harness\ws\.group-mode\`；旧 workspace `dsh_developer` 下的 `.group-mode\` 为历史路径（test_8 曾因路径错误导致 CHECK-10/12 PARTIAL，test_9 已修正）。自检脚本读取路径须与实际 stateRoot 一致。
4. **`followup` 仅返回 `Promise<MessageId>`**：次模型回传文本不会经返回值回传主模型侧，故"次模型结果文本自动汇入主模型上下文"需 dsh 运行时事件契约支撑——**列入 Phase 3 候选，当前未实现**。
5. **冲突仲裁触发条件**：普通并行写不触发 `未决冲突`（符合 test_5 已知结论），仅当并行写同一共享资源键且被 `resolver.ts` 的 `tools/pre-execute` 拦截时才记录。
6. **`isGroupState` 严格性**：若 `workingMemory` 字段存在但结构损坏（非 `{summary:string, log:string[]}`），整组 `readGroup` 返回 `undefined` 而不可读；当前所有组均结构良好，低风险。如需更鲁棒可在 `readGroup` 内对损坏字段做修复而非整体拒读（可选增强）。

## 收尾验收状态（对话轮次口径）

| 阶段 | 范围 | 状态 |
| --- | --- | --- |
| Phase 1 | B0/B1 记忆 + 状态机 + switch_secondary + 崩溃修复 | ✅ test_6 验收 |
| Phase 1.5 | delegate/discuss 非阻塞（concludeTurn） | ✅ test_7 验收 |
| Phase 2.0 | 客户端彩色状态徽标 | ✅ wkb2dsh_22 验收 |
| Phase 2.5 | 持久化工作记忆 + turn refresh + 货运对 + 规则压缩 + B1.3 修正 | ✅ test_9 验收（12 PASS/0 FAIL） |
| Phase 2.1 / 2.2 | SSE 实时推送 / 次模型直连讨论 | ⏸ 待后续 |
| Phase 3 | 次模型结果文本捕获（需 dsh 运行时事件契约） | ⏸ 待拍板 |
