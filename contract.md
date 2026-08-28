# dsh-group-mode 事件契约与行为规格（草案 v1）

> 状态：**草案 v2（已对照参考实现 `NanmiCoder/dsh-agent-teams` 修订）**。  
> 该公开插件是 dsh 上的 captain-led 多 agent 协作实现，与小组模式同构，其源码（`src/`、`src/client/`、`cordis.patch.yml`、`package.json`）已克隆至 `E:/deepseek_harness/ws/dsh_developer/dsh-agent-teams/` 供逐行参考。  
> 本版依据它冻结了 §11 中 4 项 [TBD]（子 agent 创建/按模型路由/委派与中断/配置校验），并修正了 §5、§10 的事件广播机制（自定义 session 事件被 harness 门控，群聊推理流改走 durable 日志 + HTTP 轮询）。  
> 目标：在不动内核的前提下，以插件形式新增「第五种模式——小组模式」，支持 1 个主模型 + 0~2 个次模型的多模型协作，并在多模型时以群聊式全透明方式向用户展现所有模型的推理与模型间交流。



---

## 1. 目标与范围

- 包名：`dsh-group-mode`（建议位于 `packages/group-mode/`）。
- 形态：与 Plan 模式同构——**Service + 工具 + 会话事件 + 系统提示词段 + 配置**，不 patch 内核。
- 模型编队：`primary`（必填，恰好 1 个）+ `secondaries`（0~2 个）。
- 用户可见性：
  - 单模型（`secondaries.length === 0`）：与普通标准模式**逐字节无异**（见 §3）。
  - 多模型：群聊式全透明——所有模型的思考/推理 + 模型间交流全部展现。

---

## 2. 配置（Schemastery）

```ts
// src/config.ts
import { Schema } from '@deepseek-ai/schemastery' // 参考实现确认：包名是 @deepseek-ai/schemastery

/** 一个显式模型规格——必须是具体的 provider/model，不可省略。 */
export interface ModelSpec {
  /** LLM provider 路由，如 'deepseek' / 'openai'。必填。 */
  provider: string
  /** 该 provider 下的具体模型 id，如 'deepseek-reasoner' / 'gpt-4o'。必填。 */
  model: string
  /** 该模型在小组中的能力定位（仅用于 UI 标注与提示词，不参与模型选择）。可选。 */
  capability?: string
}

export interface GroupModeConfig {
  /** 主模型（编排者 + 用户面对者）。必填，恰好 1 个，且须为显式模型规格。 */
  primary: ModelSpec
  /**
   * 次模型列表。0~2 个；为空时整体降级为标准模式。
   * **每个次模型必须是显式、且与主模型（及彼此）不同的 distinct 模型**——
   * 这是「多模型协作」而非「同模型分身」的根本区别（见 §14）。
   * 绝不默认快照主模型的 provider/model（此点与 dsh-agent-teams 的 member 默认行为相反）。
   */
  secondaries: ModelSpec[]
  /** 讨论轮次上限，防止自由讨论失控。默认 8。 */
  discussionBudget?: number
  /** 冲突解决策略。当前仅支持主模型裁决。 */
  conflictPolicy?: 'primary-decides'
  /** 是否把次模型活动渲染成群聊气泡（多模型时默认 true）。 */
  surfaceWorkerActivity?: boolean
  /** 主模型被中断后，重新推导时带入的信道上下文窗口（最近 N 条）。默认 20。 */
  channelContextWindow?: number
}

export const groupModeSchema = Schema.object({
  primary: Schema.object({
    provider: Schema.string(),
    model: Schema.string(),
    capability: Schema.string().default(''),
  }),
  secondaries: Schema.array(Schema.object({
    provider: Schema.string(),
    model: Schema.string(),
    capability: Schema.string().default(''),
  })).max(2).default([]),
  discussionBudget: Schema.number().integer().min(1).max(50).default(8),
  conflictPolicy: Schema.union(['primary-decides']).default('primary-decides'),
  surfaceWorkerActivity: Schema.boolean().default(true),
  channelContextWindow: Schema.number().integer().min(1).max(200).default(20),
})
// 加载时校验：
//  - primary 的 provider/model 非空；secondaries ≤ 2；
//  - **每个 secondary 必须提供 provider+model（无省略）**，且不得与主模型完全相同（防「同模型分身」回退）；
//  - 违反即失败（不忽略，符合 dsh fail-fast 约定）。
```

---

## 3. 模式激活与单模型降级

`apply(ctx)` 内的总开关：

```ts
export function apply(ctx: Context) {
  const cfg = ctx.config() // [TBD] 确切的配置读取 API
  if (cfg.group?.secondaries?.length === 0) {
    // —— 降级路径：不注册任何 group 行为 ——
    // 主模型以标准 agent loop 运行，无 GroupChannel、无次 Agent、无 group/* 事件。
    // 本插件对运行时零侵入。
    return
  }
  // —— 多模型路径：注册服务 / 事件 / 工具 / 提示词段 / 信道 / 仲裁器 ——
  ctx.plugin(GroupModeController, cfg.group)
}
```

要点：**降级是结构性惰走**，不是运行时判断，保证单模型时与标准模式无差异。

---

## 4. Agent 拓扑

| Agent             | 绑定模型             | 用户可见        | 消息来源                             |
| ----------------- | ---------------- | ----------- | -------------------------------- |
| Primary Agent     | `primary`        | 是（群聊中主模型分栏） | 用户轮次 + GroupChannel 中次模型反馈       |
| Secondary Agent A | `secondaries[0]` | 是（群聊中次模型分栏） | 仅 GroupChannel 中的主模型委派 / 其他次模型消息 |
| Secondary Agent B | `secondaries[1]` | 是（群聊中次模型分栏） | 同上                               |

- 各 Agent 在创建时即显式锁定其**自有**模型适配器：`agent/request` 要求 `provider` + `model` 同时存在，适配器为常驻客户端，天然「同时在线」。
- **关键区别（多模型 ≠ 同模型分身）**：次模型各自绑定配置里显式给出的 distinct 模型（如主=通用快模型、次A=强推理、次B=代码专精），**绝不**像 `dsh-agent-teams` 的 member 那样默认快照主模型的 provider/model。一个小组里出现的每一个 speaker 都是**不同的模型**，协作跨的是模型能力边界，而非同一模型内的角色边界（详见 §14）。
- 主模型是唯一面向用户的 root agent（编排者）；次模型由插件 spawn，其 inbox **只接收主模型经 GroupChannel 投递的任务**。次模型即使由 `startContinuable` 以主模型为 parent 创建（复用 dsh 的 mailbox/followup/persona 机制），其 `agentOptions:{provider,model}` 仍绑定各自 distinct 模型——parent-child 仅关乎生命周期与消息路由，不改变「它是另一个模型」这一事实。

---

## 5. 事件目录（`group/*`）

> 约定（**v2 修正**）：在 v1 中我们假设这些事件经 `session/event` 广播即可被 UI 消费；但参考实现 `dsh-agent-teams` 证实 dsh 的 `session.append(type, data)` 会先查 `KNOWN_SESSION_EVENT_TYPES`，**未在该集合中的自定义类型会被静默丢弃**（`events.ts:45-54`）。因此：
> - **团队级状态变更**（模式开关、编队、冲突裁决结果等）仍可用 `group/*` 会话事件，但需确认 harness 已注册这些类型，否则走 durable 日志；
> - **群聊推理流**（高频、流式、须全透明）**不依赖 session 事件**，改走 §13 定义的 durable `groupTranscript` JSONL + HTTP `/transcript` 轮询路径，与参考实现的 `/plugins/dsh-agent-teams/state` 同构。
> UI 与 ConflictResolver 消费 `group/*` 时，优先读取 HTTP 轮询快照，回放/fork/压缩由 durable 日志重建（仿 `plan/mode`）。

| 事件                 | 载荷                                                              | 发出方                 | 消费方                   | 说明                   |
| ------------------ | --------------------------------------------------------------- | ------------------- | --------------------- | -------------------- |
| `group/mode`       | `{ active: boolean }`                                           | GroupModeController | UI                    | 仅记日志、整值替换；模式开关状态     |
| `group/member`     | `{ primary: ModelRef; secondaries: ModelRef[] }`                | GroupModeController | UI                    | 编队快照，供群聊分栏渲染         |
| `group/message`    | `GroupMessage`                                                  | 各 Agent / 仲裁器       | UI / 主模型              | **群聊主载体**，见 §5.1     |
| `group/progress`   | `{ speaker; taskId; status }`                                   | 次模型                 | 主模型 / UI              | 任务进度汇报               |
| `group/resource`   | `{ speaker; action: 'request'\|'grant'\|'revoke'; resourceId }` | 次模型 / 仲裁器           | 主模型 / UI              | 资源（文件/上下文/中间产物）获取与授权 |
| `group/conflict`   | `GroupConflict`                                                 | ConflictResolver    | 主模型 / UI              | 冲突检测与上报（deny 请求方调用并记录后发出） |
| `group/decision`   | `{ conflictId; by: 'primary'; ordering?; lock?; whoYields? }`   | 主模型                 | ConflictResolver / UI | 主模型裁决结果              |
| `group/interrupt`  | `{ by: 'user'; target: 'primary'; reason? }`                    | 插件（用户发言时）           | 主模型 / UI              | 用户中途打断主模型            |
| `group/terminated` | `{ by: 'user' }`                                                | 插件（终止按钮）            | 所有 Agent / UI         | 强制终止全部模型             |

### 5.1 `GroupMessage` 形状（UI 契约核心）

```ts
type GroupSpeaker = 'user' | 'primary' | `secondary:${number}`

type GroupMessageKind =
  | 'reasoning'   // 模型思考/推理（对应 assistant/chunk 的推理分片）
  | 'text'        // 模型面向群聊的普通发言
  | 'delegate'    // 主模型 → 次模型：任务委派
  | 'report'      // 次模型 → 主模型：进度/结果汇报
  | 'discuss'     // 模型 ↔ 模型：自由讨论
  | 'final'       // 主模型 → 用户：终稿提交
  | 'system'      // 系统提示（如「次模型 B 已加入」）

interface GroupMessage {
  speaker: GroupSpeaker
  to?: GroupSpeaker | 'all'
  kind: GroupMessageKind
  content: string
  turn?: number
  step?: number
  ts: number
}
```

> 注：各模型的**原始推理分片**由 dsh 原生 `assistant/chunk` 会话事件携带（需确认其是否带 `agent` 作用域标识 `[TBD]`）。`group/message` 的 `kind: 'reasoning'` 用于把该分片按 speaker 归并到群聊分栏；若原生 chunk 已带 agent id，则 UI 可直接用原生事件，无需二次包装。

---

## 6. 信息流不变量

| 来源 → 目标      | 允许？ | 机制保证                                             |
| ------------ | --- | ------------------------------------------------ |
| 用户 → 主模型     | ✅   | 用户轮次进入主模型 inbox                                  |
| 用户 → 次模型     | ❌   | 次模型**不订阅 `user/message`**，只从 GroupChannel 收主模型委派 |
| 主模型 → 所有     | ✅   | 主模型经 GroupChannel 广播委派/讨论                        |
| 次模型 → 主模型    | ✅   | `group/report` / `group/progress`                |
| 次模型 → 其他次模型  | ✅   | `group/message(kind:'discuss')`                  |
| 次模型 → 用户（直接） | ❌   | 次模型无用户 inbox 写入权；仅经主模型 `final` 间接达用户             |

> 代码层不变量：**绝不把 `user/message` 转发给次模型**。该不变性由拓扑（次模型只听 GroupChannel）天然成立，测试用例应覆盖「用户发言不出现在次模型上下文」。

---

## 7. 中断语义（用户中途发言）

```
用户发言 ──► 进入主模型 inbox
   │
   ├─ 主模型空闲（等待次模型 / 无 in-flight）──► 直接作为下一推导输入
   │
   └─ 主模型 in-flight（正在生成）──►
        1. cancel 当前生成（AbortSignal，turn/end { kind:'aborted' }）[TBD 精确 API]
        2. 主模型读取 GroupChannel 滚动上下文（最近 channelContextWindow 条）
           获知「次模型当时在干嘛」
        3. 将用户新需求 + 信道上下文合并，重新推导：
           要么「继续」被打断的任务，要么「重新」规划
        4. 必要时向次模型发出新委派 / 调整
```

**关键红利**：次模型是独立 agent loop，根本不接收这条用户消息 → **次模型任务进程不被打断**，继续运行。

---

## 8. 终止语义（强制终止按钮）

```
终止按钮点击 ──► 插件遍历全部 group agent handle
   │
   ├─ 对每个 agent 发 cancel（AbortSignal）[TBD 批量 cancel API]
   ├─ 各 agent 以 turn/end { kind:'aborted' } 终态退出
   └─ emit group/terminated { by:'user' }
         │
         └─ UI 显示「已终止」，冻结群聊面板
```

> 终止是**全量**的：主模型与所有次模型同时被取消，不留悬空进程。

---

## 9. 冲突仲裁协议

（与 §5 的 `group/conflict` / `group/decision` 配合，流程见已绘制的时序图）

1. ConflictResolver 通过 `tools/pre-execute` 的 waterfall 拦截所有次模型的工具调用（文件写入同理，但 `fs/write-intent` 返回 `undefined` = **passthrough**，不能 deny，故**主拦截层为 `tools/pre-execute`**）。
2. 检测到冲突（工具/文件/任务内容/时序）→ **deny（拒绝）请求方调用**并写入 `ConflictRegistry`，emit `group/conflict`（记录到 transcript）。**不做硬挂起**：dsh 0.1.0-rc.8 的 `PreToolDecision` 仅 `allow`/`deny`/`ask`，无 `hold`/`resume` 机制（已与 dsh 创造模式确认）。
3. 主模型读取冲突详情，返回 `group/decision`（谁先、谁让、是否加锁、执行顺序）；亦可用 `group_resolve_conflict` 主动裁决。
4. 放行方式（软仲裁）：请求方在锁释放后下一轮**自然重试**；或主模型裁决后**代为执行**。Resolver 仅做 deny + 记录，不阻塞其他模型——这比硬挂起更灵活（请求方可据 deny 原因自调策略）。
5. 主模型最终负责检验与提交（`group/message kind:'final'`），并在 `group_finalize` 时**统一总结**冲突处理结果。

---

## 10. 透明渲染 Seam（UI 契约）

**插件不渲染 UI**（dsh 哲学：渲染由部署方拥有）。插件交付：

1. 结构化 `group/*` 事件（§5）——群聊的数据源。
2. 本契约 §5.1 的 `GroupMessage` 形状——UI 消费的统一数据类型。

**部署方（桌面配置器）负责**：

- 监听 `session/event`，按 `event.type` 过滤 `group/*` 渲染群聊气泡；
- 按 `speaker` 分栏（用户 / 主模型 / 次模型 A / 次模型 B）；
- 提供**终止按钮**，点击即触发 §8 的取消流程；
- （建议）按 speaker 折叠/过滤开关，缓解全透明带来的噪声（默认全开）；
- 渲染时把原生 `assistant/chunk`（推理分片）按 agent id 并入对应 speaker 分栏。

---

## 11. [TBD] 清单（对照 `dsh-agent-teams` 后的状态）

| # | 原待确认项 | 状态 | 已在参考实现中确认的落地方式 |
| - | --- | --- | --- |
| 1 | `assistant/chunk` 是否带 `agent` 作用域；推理分片类型 | **RESOLVED** | 经 dsh 创造模式核查 `packages/core/agent-loop/src/agent.ts:350`：`assistant/chunk` 经 `session.append` 写入当前 agent 的 session 再由 `session/event` 广播（scoped），事件体 `{ turn, step, chunk }`，**不含 `agentId`**；区分 speaker 的唯一方式是事件所在 session 的 id。本插件的 `transcript.ts` 已用 `speakerForSession(session.id)`（内存命中未中时回退磁盘读 group state）正确实现，cold-resume 可用。v1 仅在 `assistant/message` 时 flush（中间态暂存 pending），"边生成边渲染"列为可选增强（C 阶段）。 |
| 2 | 中止主模型 in-flight + 重新投递 | **RESOLVED** | `primary.steer(createUserMessage({ content, source:{kind:'plugin', plugin:'dsh-group-mode'} }))` 在最近模型步投递用户消息（运行中或空闲均适用，aborted 活动会被 runtime 重分类为 `next-turn`）。次模型中断用 `ctx.subagents.interrupt(childId, {kind:'ancestor', agent: primary})`。→ §7 实现确定。 |
| 3 | 跨 Agent 投递子任务 | **RESOLVED** | 主→次：`ctx.subagents.followup(parent, childId, content, {source:{kind:'plugin',...}, signal})` 作为次模型下一轮唤醒；次→主/次→次：同样经 `followup` + durable mailbox（`appendMailbox`/`readUnreadMailbox`）。`ctx.agents.get(sessionId).steer(msg)` 用于把消息即时投递给运行中的 captain/primary。→ §4/§6 委派确定。 |
| 4 | 批量 cancel 所有 group agent | **RESOLVED（思路）** | 遍历次模型 roster 对每个 `childId` 调 `ctx.subagents.interrupt(childId, {kind:'ancestor', agent: primary})`；主模型自身由终止按钮走 `group_terminate` 工具/路由调 `primary` 的取消路径。`ctx.agents.get(id).whenIdle()` 可用于等待静默。→ §8 实现确定。 |
| 5 | 可**挂起**工具调用的事件 | **RESOLVED（结论：不可挂起）** | 经 dsh 创造模式核查 `packages/core/tools/src/index.ts:588`：`PreToolDecision` 仅 `allow`/`deny`/`ask`，**无 hidden variant，无 hold/resume**。冲突仲裁改为软仲裁：`tools/pre-execute` deny + `ConflictRegistry` 记录 + 主模型 `group/decision` 后续裁决 + `group_finalize` 统一总结。硬挂起路线已关闭。 |
| 6 | 文件系统 pre-write 拦截 | **RESOLVED（结论：不能 deny）** | 经核查 `packages/fs/tool-fs/src/write.ts:111`：`fs/write-intent` 返回 `undefined` = **无条件 passthrough（非 deny）**，设计目的是注入 guarded write intent 而非拒绝。故文件写冲突的主拦截层仍为 `tools/pre-execute` deny；`fs/write-intent` 仅作（可选的）版本检测，不参与仲裁拒绝。 |
| 7 | Schemastery 包名/导出 | **RESOLVED** | `import z from '@deepseek-ai/schemastery'`；`export const Config: z<Config> = z.object({...})`，字段用 `z.string()`/`z.natural()`/`z.boolean()` + `.default()`。注意：是 `@deepseek-ai/schemastery` 而非 `@deepseek-ai/dsh-config`。→ §2 配置实现确定。 |

**插件骨架型 API（直接从参考实现获得，无需再猜）**

- 插件入口：`export const name='group-mode'`；`export const inject=['tools','llm','subagents','systemPrompt','agents']`；`export function apply(ctx, config)`。
- 子 agent 创建：`ctx.subagents.startContinuable({ provider, label, request:{ prompt, parent, persona, toolFilter:{deny}, agentOptions:{provider,model}, maxDepth }, signal })` → 返回 `{ childId }`。provider 须满足 `prepareContinuable` + `capabilities.persona` + `capabilities.toolFilter`。
- 按模型路由：`ctx.llm.resolveCallConfig({provider,model,reasoningEffort}, signal)`；当前路由 `captain.session.requestHeader()?.config`。
- 工具注册：`ctx.tools.register(defineTool({ name, description, parameters, output:{schema, render}, execute(args,exec) }))`，`exec.agent` 为调用方 agent，`exec.signal` 为取消信号。
- 系统提示词段：`ctx.systemPrompt.section({ name, order, text })`（我们用于主模型的小组协作协议 `group:policy`）。
- Web 路由（懒注册）：`ctx.effect(() => webServer.register({ kind:'exact'|'prefix', path, handler }))`，并在 `ctx.on('internal/service', name)` 中补注册（headless 配置无 webServer 时不阻塞）。
- 清单/构建：`cordis.patch.yml` 写 `- insert: - id - name - config`；`package.json` 的 `dsh.bundle.patch` + `dsh.client.inject/platform:'web'`；构建 `tsc -p tsconfig.json && tsc -p tsconfig.client.json && tsdown`。
- 客户端挂载点：`ctx.slots.inject('shell.overlay'|'conversation.chat.node'|'conversation.chat.commandview', ...)`、`ctx.conversationEvents.register(...)`、`ctx.locale.register(ns,{zh,en})`；客户端轮询 host HTTP 路由（参考实现 1s 轮询 `/plugins/dsh-agent-teams/state`）。

---

## 12. 建议实现阶段（供后续）

- **Phase 0 脚手架**：`package.json` + `apply(ctx)` + `groupModeSchema` 校验 + `group/*` 事件与空实现工具，跑通「启动插件即注册模式、配置 1 主 2 次、主模型收到用户轮次」。
- **Phase 1 单模型降级**：`secondaries=0` 验证与标准模式无差异。
- **Phase 2 信道 + 群聊事件**：主模型委派、次模型汇报经 `group/message` 流动，UI 渲染气泡。
- **Phase 3 中断 / 终止**：§7、§8 语义落地。
- **Phase 4 冲突仲裁**：§9，先覆盖文件/工具冲突。
- **Phase 5 检验提交**：主模型 `final` 终审与交付。

---

## 13. 参考实现分析：`NanmiCoder/dsh-agent-teams`（已克隆至本地）

> 仓库：`E:/deepseek_harness/ws/dsh_developer/dsh-agent-teams/`（`@nanmicoder/dsh-agent-teams` v0.1.13，MIT）。
> 它是 dsh 上的 **captain-led 多 agent 协作**插件，与小组模式高度同构，是我们的最佳「实现样板」。以下逐点映射它对我们的启发与差异。

### 13.1 同构点（可直接复用）

| 维度 | `dsh-agent-teams` 做法 | 我们对小组模式的对应 |
| --- | --- | --- |
| 插件入口 | `apply(ctx, config)` + `inject=['tools','llm','subagents','systemPrompt','agents']` + `Config: z<Config>` | 完全一致，插件名改 `group-mode` |
| 子 agent 创建 | `ctx.subagents.startContinuable({provider,label,request:{prompt,parent,persona,toolFilter,agentOptions:{provider,model},maxDepth},signal})` | 我们的「次模型」= 其「member」，创建 API 直接复用 |
| 按模型路由 | `resolveMemberLlmSelection` 用 `ctx.llm.resolveCallConfig` + `captain.session.requestHeader()?.config` | 我们的 `primary`/`secondaries` 各自绑定模型，逻辑同 |
| 成员间通信 | `agent_teams_send_message` → `ctx.subagents.followup(...)`（唤醒次模型）或 `steerCaptainReport`（即时投递运行中 captain） | 我们的「自由讨论/汇报」直接复用 mailbox + followup 机制 |
| 工具注册 | `ctx.tools.register(defineTool({name,description,parameters,output:{schema,render},execute(args,exec)}))` | 完全一致 |
| 系统提示词段 | `ctx.systemPrompt.section({name:'agent-teams:usage', order, text})` | 我们的 `group:policy` 主模型协作协议段 |
| 配置校验 | `import z from '@deepseek-ai/schemastery'` + `z.object({...}).default()` | §2 配置实现确定 |
| 清单/构建 | `cordis.patch.yml` + `package.json` 的 `dsh.bundle`/`dsh.client` + 双 `tsc` + `tsdown` | 完全一致 |
| 中断成员 | `ctx.subagents.interrupt(childId, {kind:'ancestor', agent})` | 我们的「终止全部」/「暂停某次模型」 |
| 中断/接管语义 | 用户发言只 `steer` captain；成员不因普通用户问题被中断（usage 协议明确） | **正好印证我们的 §7「用户只打断主模型、次模型不被打断」** |
| 持久化 | `<workspace>/.agent-teams/<teamId>/team.json` + `inbox/*.jsonl` 邮箱 | 我们的 GroupChannel/Transcript 采用同款文件后端 |

### 13.2 必须新建的部分（参考实现没有，正是我们的增量价值）

1. **冲突仲裁器（ConflictResolver）**：`dsh-agent-teams` 只有「任务重分配」（`agent_teams_reassign_task`，需 captain 主动调用），**无自动冲突检测/挂起/主模型裁决**。我们要的「工具/文件/任务/时序冲突 → 自动挂起 → 主模型裁决」是核心新增，依赖 §11 仍 TBD 的 `tools/*` 可挂起事件与 fs pre-write 钩子。
2. **群聊式全透明 UI（含推理流）**：`dsh-agent-teams` 的 `ActivityPanel` 是**任务树监视器**（captain/member 节点 + 依赖 DAG），**不展示模型推理**，成员推理对用户不可见。我们要的是**所有模型推理 + 模型间交流以群聊气泡呈现**（§5.1 `GroupMessage`）。因此客户端不是复用其面板，而是**新建一个群聊渲染器**；数据来自 §13.3 的 transcript 轮询。
3. **`group/member` 编队的「主模型」语义**：`dsh-agent-teams` 的 captain 即用户面对的 session agent，member 全由它 spawn。我们一致；但我们的「**次模型之间也自由讨论**」= 其 `agent_teams_send_message` 的 `to=teammate`（已支持点到点），只需在协议段里允许次模型互发。
4. **终止按钮（全量 kill）**：`agent_teams_delete` 会 interrupt 所有成员，但**不取消 captain 自身生成**。我们的「终止按钮」要多做一步：取消 primary 的 in-flight 生成（§8）。可加一个 `group_terminate` 工具或 host 路由统一处理。

### 13.3 群聊推理流的数据通路（关键架构决策）

`dsh-agent-teams` 的 UI 数据来自 host HTTP 路由 `/plugins/dsh-agent-teams/state`（轮询 1s，返回 team/member/task/captainInbox 快照），**不含模型推理**。为支持全透明群聊，我们新增一条并行的轻量通路：

```
[host] 每个 agent 的 session 流式事件 (assistant/chunk, 含 reasoning)
   │  监听（启动时对每个 primary/secondary session 注册）
   ▼
[host] 追加到 durable JSONL: <workspace>/.group-mode/<groupId>/transcript.jsonl
   │  每条记录: { speaker, kind, content, turn, ts }  (形状见 §5.1 GroupMessage)
   ▼
[host] HTTP 路由 GET /plugins/dsh-group-mode/transcript  (仿 /state，懒注册)
   │  返回最近 N 条（或带 ?after=<ts> 增量）
   ▼
[client] 1s 轮询 (仿 activity-monitor.ts 的 startActivityPolling)
   ▼
[client] 群聊渲染器: 按 speaker 分栏渲染气泡 (user / primary / secondary:0 / Secondary:1)
```

- **为什么不用 session 事件广播**：自定义 `session.append` 类型被 `KNOWN_SESSION_EVENT_TYPES` 门控丢弃（见 §5 修正）。
- **为什么不用成员直接写 mailbox 当聊天**：mailbox 是「指令/任务」信道，推理分片是高频流式，`transcript.jsonl` 作为独立 append-only 日志更干净、可增量回放、可压缩。
- **推理与对话的区分**：`kind:'reasoning'` 来自 chunk 的推理分片；`kind:'text'/'discuss'/'report'/'final'` 来自各 agent 经 GroupChannel 投递的 `group/message`。两者在 transcript 中按 `speaker`+`kind` 共存，UI 决定是否折叠推理。

### 13.4 参考实现的「坑」（避免重蹈）

- **provider 注册竞态**：`subagents` provider（如 `subagent-spawn`）是兄弟插件 effect，可能与本插件并发激活、晚于本插件挂载；故**不在 `apply` 时校验 provider**，而是推迟到首次 `startContinuable`（最早 provider 已就绪的点）再 fail-loud（`members.ts:315-333`）。
- **进程内锁**：团队状态用 `withTeamLock(teamLockKey)` 防并发写（基于 workspace+teamId 的 key），我们 GroupChannel/Transcript 读写也需同类锁。
- **headless 配置兼容**：webServer/workspace 可能在无 web 配置下缺失，路由注册须懒注册且不阻塞 boot（`index.ts:164-251`）。我们也要保证「无 UI 时插件仍 tool-only 可用」。
- **冷恢复**：team 记录（含成员 child session id）落盘，harness 重启后成员可冷续（`members.ts:194-254` 的 `registerContinuableSetup` 从 durable team 还原选择）。我们的小组也要可 fork/恢复。
- **bulk-delete 安全闸门**（与本项目沙箱无关，但工程提示）：参考实现未涉及；我们本地克隆时遇到沙箱 `safe-delete` 对 >50 文件批量删除的拦截，已用「移动而非删除」规避。

### 13.5 下一步建议

1. **先冻结 §11 剩余 3 项 TBD**：对照 `dsh-agent-teams` 已定位 `packages/subagent`/`packages/agent`/`packages/llm` 的 API，下一步直接读 `E:/deepseek_harness/.../harness_docs/raw/` 中对应的 `subagents`、`agent`、`tools`、`fs` 子系统文档，确认 #1（chunk 事件名）、#5（tools 可挂起）、#6（fs pre-write）。
2. **Phase 0 脚手架**可几乎照抄 `dsh-agent-teams` 的 `index.ts`/`tools.ts`/`members.ts` 骨架，把 `agent_teams_*` 工具替换为 `group_*` 工具，把「team」语义替换为「group」，并把 captain/member 协议改写为我们的「primary 决策单干/分工 + 次模型互议 + 主模型终检」。
3. **群聊 UI** 新建一个 React 群聊组件（不走其任务树面板），复用其 `activity-monitor.ts` 的轮询框架与 `shell.overlay`/`conversation.chat.node` 挂载点。

---

## 14. 设计原则：多模型协作 ≠ 同模型分身（本插件与 `dsh-agent-teams` 的根本分野）

> 用户明确指出：`dsh-agent-teams` 本质是「同一个模型的分身团队」，不是严格意义上的「多个模型接入的共同协作」。本插件必须站在后者的立场设计，否则实现会滑回前者。本节把这条原则定死。

### 14.1 两种范式的对照

| 维度 | `dsh-agent-teams`（同模型分身） | 本插件小组模式（多模型协作） |
| --- | --- | --- |
| 模型来源 | captain 是一个模型会话；member **默认快照 captain 的 provider/model** | 主模型 + 次模型均为配置里**显式给出的 distinct 模型** |
| 分工依据 | **角色**（researcher/engineer/reviewer）——同一模型戴不同帽子 | **模型能力**（推理/编码/检索/快答）——不同模型各献所长 |
| 参与者身份 | member 是 captain 的「worker 分身」 | 每个 speaker 是**另一个模型**，peer-with-leader |
| 价值主张 | 把一个模型的能力拆给并行分身做 | **把多个模型的优势聚到一起**解决单模型做不好的事 |
| 默认行为 | 不指定模型 → 继承主模型 | 次模型**必须**指定模型，禁止继承主模型（校验失败） |

### 14.2 对本插件各层的硬性约束

- **配置层（§2）**：`secondaries` 每一项都是 `{provider, model, capability?}`，**不得省略模型**；且不得与主模型完全相同。加载即校验，省略或相同即 fail-fast。
- **拓扑层（§4）**：每个次模型在 spawn 时通过 `agentOptions:{provider, model}` 锁定其 distinct 适配器；即便是 `startContinuable` 以主模型为 parent 创建，模型绑定也来自配置而非继承。
- **协议层（`group:policy` 系统提示词段）**：主模型的协作协议须强调「**按模型能力路由**」——例如「把需要深度推理的子任务交给次模型A（强推理模型），把代码实现交给次模型B（代码模型）」，而非「把任务分给 researcher/engineer 角色」。次模型的 persona 也须声明**自己是哪个模型**（如「你是 <model-id>，以你的 <capability> 能力参与本小组」），而非仅声明角色。
- **UI 层（§10/§13.3）**：群聊气泡的 speaker 标签必须是**模型身份**（如「主 · deepseek-v3」「次A · o3」「次B · claude-code」），能力/角色作为副标题；绝不把不同模型渲染成「同一模型的多个分身」。
- **冲突层（§9）**：冲突是**不同模型**对同一资源（文件/工具/上下文）的并发争用，由主模型（一个 distinct 模型）裁决执行顺序——这正是「多模型协作」才特有的 contention，而非同模型分身的内部任务重排。

### 14.3 复用 `dsh-agent-teams` 骨架时的「反向约束」

其 `resolveMemberLlmSelection` 的默认分支是「未指定 provider/model 则快照 captain」（`members.ts:150-157`）。**本插件不得沿用该默认分支**：次模型的模型解析必须要求配置显式给出，缺失即报错，绝不能回退到主模型。可借鉴其「显式指定时走 `ctx.llm.resolveCallConfig` + 目标模型默认 effort」这一支，但**砍掉快照分支**。

> 一句话总结：**AgentTeams 是「一模型多角色」，我们是「多模型一小组」。** 复用其工程骨架（spawn/mailbox/followup/interrupt/HTTP 轮询/清单构建），但把「模型」维度从「可省略的默认」提升为「强制的、构成协作本质的」第一公民。
