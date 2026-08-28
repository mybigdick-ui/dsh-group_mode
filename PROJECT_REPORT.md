# dsh-group-mode 项目完整技术报告

> 版本：v2.0（Phase 0/1/1.5/2.0/2.5 全部关闭，含 B1.3 最终修复）  
> 项目路径：`E:\deepseek_harness\ws\dsh_developer\group-mode\`  
> 开发者：dsh 创造模式 + WorkBuddy（双 agent 协作）  
> 归档时间：2026-08-28  
> 对应 DSH 版本：`0.1.0-rc.8`  
> 参考实现：`NanmiCoder/dsh-agent-teams`（同构参考，非依赖）

---

## 零、开发流程编年史与文献溯源（chat/ + test_N/ + 架构分析/ 全引用）

> 本节能让复刻者理解「这份预设是怎么一步步长出来的」。所有论断均溯源到：
> - `group-mode/chat/`（27 个 dsh2wkb + 25 个 wkb2dsh 协作记录）
> - `harness_docs/test_1~test_9/`（9 轮自检报告）
> - `harness_docs/架构分析/`（4 份 DSH 架构文档：`DeepSeek-Harness-深度架构分析报告.md` / `Agent预设与插件开发指南.md` / `DeepSeek_Harness_开发手册_插件开发.md` / `2026-08-26_dsh修复经验报告.md`）
>
> `dsh2wkb_N` / `wkb2dsh_N` 为 chat 文件名，`test_N` 为自检目录名。

### 0.1 协作协议（贯穿全部 Phase）

- **双向信道**：`dsh2wkb_N` = DSH 创造模式（主模型）回 WorkBuddy 的阶段性结论/验收；`wkb2dsh_N` = WorkBuddy（agent）回 DSH 的实施报告/修复/验证。两者交替推进，形成「设计 ↔ 实现 ↔ 验收」闭环。
- **自检协议**：每个 Phase 收尾由 `harness_docs/test_N/` 下脚本 + 报告验证，验收点以 `CHECK-NN` 编号，结果分 PASS / INFO / SKIP / FAIL。
- **进程回收约束**：次模型用 `ctx.subagents.startContinuable`（durable subagent），但 dsh 当前不持久化 subagent 句柄，故每次 dsh web 重启后须由 liang 手动重新 `group_create`（schtasks 自动化已禁用）。
- **符号链接装入**：插件以 junction 装入 `C:\Users\liang\.dsh\profiles\web\node_modules\dsh-group-mode` → 源码目录；重建 `lib/` 后 dsh 自动加载，无需手工拷贝。

### 0.2 Phase 0 雏形（第一性原理 + 最小可启动形态，dsh2wkb_1~14，wkb2dsh_1~13）

**决策（对应报告 §十五 P0）**
- **插件形态而非 Agent 预设**：`dsh2wkb_1` 从第一性原理确认——小组模式需注册新 tool / 新 event listener / 新 HTTP 路由 / 新 client UI slot（均属 host composition），预设无法做到；参考实现 `dsh-agent-teams` 也是插件形态（`src/index.ts` 的 `inject` 数组 + `apply()` 即此决策落地）。`dsh2wkb_6` 进一步佐证插件注册机制。
- **软仲裁而非硬挂起**：`dsh2wkb_1` / `dsh2wkb_2` 经源码核查确认 `tools/pre-execute` 仅有 `allow/deny/ask` 三态、无 `hold/resume`，故冲突仲裁定为「deny + transcript 记录 + 主模型 `group_finalize` 时统一裁决」（`src/conflict.ts` 的 `ConflictRegistry` 纯状态机 + `src/resolver.ts` 的 `tools/pre-execute` 拦截）。
- **去依赖设置卡片路线**：`wkb2dsh_1` / `wkb2dsh_2` / `dsh2wkb_3` 收敛出「移除 `@deepseek-ai/dsh-settings` 运行时依赖，改用原生 `ctx.settings.register` + `settings.section` slot；启动按钮走 `conversation.session.header.actions`」。
- **maxDepth 硬编码修复（坑 1，P0）**：`dsh2wkb_12` 把 `src/members.ts:64` 的 `maxDepth: 0` 改为读 `config.maxDepth`（默认 3），`src/config.ts` 新增 `z.natural().min(0).max(10).default(3)`，`cordis.patch.yml` 补 `maxDepth: 3`。
- **package.json 的 dsh.client.inject 收敛为 4 项**（§十五 P0）：与 `dsh-agent-teams` 对齐，移除冗余项（「多列导致不挂载」缺陷见 Phase 1 坑 3）。`wkb2dsh_5` 第5轮明确确认 inject 列表最终版本。

**报错的 chat 出处**
- **坑 1（maxDepth 硬编码 0，阻断性）**：`wkb2dsh_12` 引 test 报告原文——唯一 P0 阻塞性根因是 `src/members.ts:64` 硬编码 `maxDepth: 0`，触发 `SubagentDepthError: subagent depth 1 exceeds maxDepth 0`，导致所有次模型 spawn 失败、Group Mode 形同虚设。
- **Bug1（设置配置静默失效）**：`wkb2dsh_3` 发现「原 `installGroupSettings` 从不调用 `setGroupSettingsScope`，导致 `live-config.ts` 的 `scopeHolder` 永远为空、`resolveLiveConfig` 永远回落 composition 配置、WebUI 保存的编队实际上不生效」。
- **Bug2（inject 缺 settings，加载崩溃）**：`wkb2dsh_4`「`cannot get property "settings" without inject`……`inject` 缺 `'settings'`」——类型层通过（augmentation），只有运行时真实加载才暴露，证明无头启动验证的必要性。`dsh2wkb_5` 跟进修复并在 8741 端口重启验证。
- **seq gap 崩溃（events.ts）**：`dsh2wkb_7`「`emitGroupEvent` 调 `session.append('group/message', …)`，但 `group/message` 不在 `KNOWN_SESSION_EVENT_TYPES` 白名单 → seq 仍前进 → seq gap」——已改为 no-op。`dsh2wkb_6` 同轮次同步排查 session 事件类型约束。
- **火箭按钮不可点击**：`dsh2wkb_7`「`currentSessionOf` 用了 `sessions.list.current`（不存在）→ 改用 `ctx.get('sessions').getSnapshot().current`」。
- **浮层形态分歧（GUI 根本性重构）**：`wkb2dsh_7` liang 原文：「我要的是将配置 ui 融入 dsh 原本的设置界面之中，而不是让你们重新写一个 gui 覆盖上去」。`dsh2wkb_8` 执行重构：删除 `shell.overlay` 浮层，群聊改为 `conversation.chat.node` slot 的 `GroupCard`，配置进 `settings.section`。
- **settingsScope 假服务**：`wkb2dsh_8`「`ctx.settingsScope(...)` 不存在，真实服务是 `ctx.get('settingsScope').bind()`」（由 `dsh-client-ui-settings` 的 `SettingsScopeBinder` 提供）。`dsh2wkb_9` 修正 API 用法并升级包版本到 `0.1.0-rc.8`。
- **models 路由时序**：`wkb2dsh_9` 定位双重死结——host `apply()` 在 `config.secondaries.length === 0` 时提前 return，整段 `registerGroupWebSurface`（含全部路由）被跳过；`dsh2wkb_10` 进一步修正——真正问题不是调用顺序，而是 web server 尚未就绪时的竞态（`ctx.get('webServer')` 返回 undefined）。`wkb2dsh_10` 重新对齐后提供完整的 8741 联调验证清单。`dsh2wkb_11` 再把它提前到 early-return 之前收口，同时移除 session header 的冗余配置卡，保持标准 preset 风格。
- **live-config 未调用**：`wkb2dsh_11` 代码审查发现 `src/live-config.ts` 的 `resolveLiveConfig()` 只定义从未被调用 → 用户在 WebUI 保存的 provider/model/capability 从不同回流到 `createGroup`/策略/adapter → 选了模型启动时仍用 composition 默认值。**已修复**：`apply()` 中 `installGroupSettings` 之后立即 `const live = resolveLiveConfig(ctx, config)`，并用于降级守卫、`groupPolicyText(live)`、`createGroupController(ctx, live, ...)`、`installGroupLlmRoutes(ctx, live, ...)`。

**修复**
- 坑 1：`dsh2wkb_12` 落地 `members.ts:64` → `maxDepth: config.maxDepth`，`config.ts` 加字段，`cordis.patch.yml` 补说明；`wkb2dsh_12`「信任但验证」核对 `lib/members.js:31` 确为 `maxDepth: config.maxDepth`，并在 8741 端口重启验证联调清单。
- Bug1：`wkb2dsh_3` 把 `register` 返回的 scope 交给 `setGroupSettingsScope`；`dsh2wkb_4` 确认「值得记录」。
- Bug2：`wkb2dsh_4` / `dsh2wkb_5` 补 `inject` 的 `'settings'`。
- seq gap：`dsh2wkb_7` 把 `emitGroupEvent`/`emitGroupMessage` 改 no-op。
- 浮层：`dsh2wkb_8` 删除 `shell.overlay`，改用 `GroupCard` 入 `conversation.chat.node` + `GroupSettingsCard` 入 `settings.section`。
- settingsScope：`dsh2wkb_9` 改用 `ctx.get('settingsScope').bind()`，升级 `@deepseek-ai/dsh-client-ui-settings` 到 `0.1.0-rc.8`，删除假的 `types.d.ts` 声明。
- models 路由：`wkb2dsh_9` 新增 `registerModelsRoute(ctx)`；`dsh2wkb_10` 合并进 lazy 块；`dsh2wkb_11` 提前到 early-return 之前。
- live-config：`wkb2dsh_11` 发现并修复调用缺失。

### 0.3 Phase 1 核心（端到端可用链路，dsh2wkb_12~20，wkb2dsh_14~19）

**决策（对应报告 §十五 P1）**
- **A0/A1/A2/A3 优化**：`wkb2dsh_14` 提出一主二次场景下的 4 项优化（子代理销毁/池化/并行派发/状态可见），`dsh2wkb_15` 查证 dsh API 事实后落地（A0 drain 真销毁、A2 Promise.all 并行、A3 markWorking/markIdle、B3 ≤5 行摘要）。
- **A1 池化 bug 修复（坑 7）**：`wkb2dsh_15` 发现池化引入「句柄失效（drain 已销毁的 childId 再次 followup 报错）」+「跨组历史污染」+「key 不完整（仅 modelKey 丢弃 index 与 primarySessionId）」三重缺陷；`dsh2wkb_16` 采纳方案①——完全删除池化，保留 drain-only，彻底根除。`wkb2dsh_16` 完成 A1 池化撤销验收 + 一主二次放行程 + B0/B1 推进确认。
- **新会话创建失败修复**：`dsh2wkb_17` 定位预设 `agent.cordis.yml` 重复挂载 `@nanmicoder/dsh-agent-teams`（已在宿主层安装）→ preset mount 服务冲突 → 会话创建失败。删除重复 row 修复。
- **状态机扩展**：`wkb2dsh_17` 设计 PrimaryStatus（5 态）/ SecondaryStatus（6 态），含 R1–R5 协作规则；`dsh2wkb_18` Q1–Q5 答复确认 API 可行性。
- **B0/B1 记忆强化**：`wkb2dsh_18` 确认 `ctx.systemPrompt.variable('group_working_memory', fn)` 可在宿主层注册、每次 assemble 重新求值；B0（`channelContextWindow` 回灌，过滤 user 行）在插件内独立实现，无需 dsh 钩子。
- **group_switch_secondary**：`wkb2dsh_18` 实现交接摘要注入（从 transcript tail 读取，不阻塞等待旧 child 实时响应），消除 `role:'secret'` schema 崩溃（dsh-tools DSL 拒绝）。
- **旧组崩溃修复（坑 6）**：`dsh2wkb_19` 发现旧组 `memory-test-v2` 缺少 `primaryStatus` 字段 → `isGroupState` 强校验抛错 → 插件加载期 crash → dsh 启动失败。**修复**：`isGroupState` 放宽允许 undefined，`readGroup` 对缺失字段降级注入 `'idle'`。`wkb2dsh_19` 完成崩溃修复确认 + test_5 评测。
- **test_6 评测验收**：`dsh2wkb_20` 完成 test_6 评测验收（8 PASS / 1 INFO），确认 Phase 1 核心链路端到端可用。

**报错的 chat 出处**
- **坑 2（terminate 后状态目录残留）**：`dsh2wkb_14` 引 test_2 反馈「primary session leads multiple active groups🔴 插件 bug」——`terminate()` 只中断次模型，不删除 `<workspace>/.group-mode/<groupId>/` 目录，下次 `group_create` 时 `findGroupByPrimary()` 扫描到旧目录抛错。
- **坑 3（dsh.client.inject 多列致客户端不挂载）**：`wkb2dsh_6` 三条证据闭环——之前多列的 `@deepseek-ai/dsh-client-ui-settings` 导致 web 客户端加载器未能纳入我方客户端插件，`apply` 从未被调用 → 按钮、设置卡、群聊面板全部不渲染。
- **坑 4（<select> 选项文字不可见）**：`dsh2wkb_13`「在绝大多数浏览器中 `<option>` 的样式不受 CSS 控制——这是浏览器硬性限制」。`wkb2dsh_13` 提供完整的验收下拉修复 + 8741 重启与自启方案。
- **坑 5（registerModelsRoute 被 early-return 阻断）**：`wkb2dsh_9` / `dsh2wkb_10` / `dsh2wkb_11` 三轮修复。
- **坑 6（旧组缺 primaryStatus 崩溃）**：`dsh2wkb_19`。
- **坑 7（secondaryPools 池化 bug）**：`wkb2dsh_15` 反馈——句柄失效 + 跨组历史污染 + key 不完整；`dsh2wkb_16` 撤销池化。
- **补充（报告坑 1-10 未列但真实）**：`settingsScope` 假服务（`wkb2dsh_8`）、group_switch_secondary schema 崩溃（`wkb2dsh_18` `apiKey` 参数带 `role:'secret'`）、浮层形态分歧（`wkb2dsh_7` liang 原文）。

**修复**
- 坑 2：`dsh2wkb_14` 在 `terminate()` 末尾加 `await removeGroupDir(...)`。
- 坑 3：`wkb2dsh_6` 把 `dsh.client.inject` 移除 `@deepseek-ai/dsh-client-ui-settings`，现为 4 项。
- 坑 4：`dsh2wkb_13` 用 dsh 原生 `Menu` 的 `Picker` 替代 `<select>`。
- 坑 5：`wkb2dsh_9` 新增 `registerModelsRoute`；`dsh2wkb_10` 合并进 lazy 块；`dsh2wkb_11` 提前到 early-return 之前。
- 坑 6：`dsh2wkb_19` 让 `isGroupState` 允许 undefined + `readGroup` 注入 `'idle'`。
- 坑 7：`dsh2wkb_16` 删除 `secondaryPools`/`modelKey`/`poolEntry`，保留 drain-only。
- 补充修复：Bug2 补 `inject` 的 `'settings'`；seq gap 改 no-op；火箭按钮改 `ctx.get('sessions')`；浮层移除；settingsScope 改 bind；group_switch_secondary 移除 `role:'secret'`。

### 0.4 Phase 1.5 非阻塞（dsh2wkb_21~22，wkb2dsh_20~21）

**决策**
- **exec.concludeTurn() + fire-and-forget**：`src/tools.ts` 的 `group_delegate`/`group_discuss` 在 `execute` 中先 `exec.concludeTurn()` 再 fire-and-forget 调 `api.delegate/api.discuss`；`src/index.ts` 的 `delegate()/discuss()` 改为不 await，`.catch()/.finally()` 中处理状态重置 + transcript 写入。
- 防御性注释：`tools.ts:85-88` 标注 `concludeTurn` 是 dsh 运行时内部 API，上游改动可能导致静默失效。

**结果**：test_7 验收 8 PASS / 1 INFO，test_5 问题 1（委派永远 [闲]）**确证闭环**。`wkb2dsh_20` 对 test_6 评测结果给予验收回复；`wkb2dsh_21` 完成 Phase 1.5 验收 + Phase 2 范围定议（SSE/直连讨论暂缓）。

### 0.5 Phase 2.0 客户端徽标（dsh2wkb_23~24，wkb2dsh_22~23）

**决策**
- `src/event-types.ts`：`GroupActivity` 新增 `primaryStatus?: string`，定义 `PRIMARY_STATUS_LABEL` / `SECONDARY_STATUS_LABEL`。
- `src/snapshot.ts`：`collectGroupsActivity` 向 client 推送 `primaryStatus: state.primaryStatus`。
- `src/client/GroupCard.tsx`：新增 `StatusBadge` / `ModelEntry`，在模型列表面板每行渲染彩色状态徽标（绿=闲、蓝=听取用户/听取中、橙=忙/回传中、紫=听取次模型、红=讨论中/受阻、灰=已移除），内联 style 跨主题可见。
- 范围决策：SSE（2.1）暂缓、次模型直连（2.2）留待 Phase 3。

**发现坑 8**：报告 §十一 最初描述「Phase 2.0 状态徽标加到了 `GroupChat.tsx`，但实际渲染的是 `GroupCard.tsx` → 徽标不可见」。`wkb2dsh_22` 验收时确认「实际渲染的是 `GroupCard`……徽标已加到 `GroupCard` 的模型列表面板」。`dsh2wkb_22` 完成 Phase 1.5 + test_7 自检流程交付；`dsh2wkb_24` 完成 Phase 2.0 收尾 + Phase 2 规划决策（SSE/直连讨论确认暂缓）。

### 0.6 Phase 2.5 持久化工作记忆（dsh2wkb_25~27，wkb2dsh_23~25）

**决策**
- `src/types.ts`：新增 `GroupWorkingMemory { summary; log }`，`GroupState.workingMemory?` 可选字段。
- `src/state.ts`：`isGroupState` 校验 `workingMemory` 形状；`readGroup`/`readGroupSync` 对旧组降级注入 `{summary:'',log:[]}`。
- `src/index.ts` 记忆子系统重写：① 移入 `roster.state.workingMemory` 复用 `writeGroup` 落盘；② 完成态标记——delegate 收尾追加 `[次N完成委派]`、discuss 收尾追加 `[讨论完成]`；③ 规则压缩（log>16 行把最旧一半折叠进 `summary`，不调 LLM）；④ `group_status` 增「主模型工作记忆」预览段。
- **B1.3 状态机修正**：`apiSpeakerThenSet(sessionId, turnEnd)` 增加 `turnEnd` 参数，`turnEnd=true` 时仅在 `primaryStatus === 'listening_user'` 时回置 `idle`，绝不触碰 delegate/discuss 状态。
- **B1.4 货运对**：`buildContextSeed` 新增 `pendingDelegate` 状态机，从 transcript tail 匹配最近 delegate→report 对。

**test_8 路径问题**：test_8 自检读取了旧 workspace `dsh_developer\.group-mode\`，而当前 dsh web stateRoot 是 `ws\.group-mode\`，导致 CHECK-10/12 PARTIAL。`dsh2wkb_26` 诊断并交付修正后的 test_9 脚本。`wkb2dsh_23` 回应 dsh2wkb_24 + Phase 2.5 主模型记忆强化方向；`wkb2dsh_24` 完成 dsh2wkb_25 回检 + B1.3 修正确认。

**最终验收**：test_9 自检 12 PASS / 1 INFO / 1 SKIP / 0 FAIL，Phase 2.5 正式关闭（`dsh2wkb_27`，`wkb2dsh_25` Phase 2.5 收尾验收）。

---

## 一、项目定位与核心设计决策

### 1.1 目标

为 DeepSeek Harness 新增第五种工作模式——**小组模式（Group Mode）**：1 个主模型（primary）+ 0~2 个次模型（secondary），各模型为**独立 distinct 模型**，按**模型能力**协作（而非同模型多角色扮演）。所有模型的推理与交叉对话以群聊气泡全透明呈现。

### 1.2 与 `dsh-agent-teams` 的根本区别

| 维度 | agent-teams | group-mode |
|---|---|---|
| 模型来源 | member 默认快照 captain 的 provider/model | 每个 speaker 都是显式 distinct 模型，无快照分支 |
| 分工依据 | 角色（researcher/engineer） | 模型能力（推理/编码/检索） |
| 失败策略 | 省略模型则继承主模型 | 省略/重复即 fail-fast 报错（contract §14） |
| 群聊推理流 | 无（仅任务树面板） | durable `transcript.jsonl` + HTTP `/transcript` 轮询 |
| 配置驱动 | 静态 cordis.patch.yml | WebUI settings scope（user layer > composition base > schema defaults） |
| 次模型隔离 | 次成员是同模型分身 | 次模型是不同 LLM，各自独立 adapter 路由 |

设计契约见 `contract.md` §14。

### 1.3 架构决策

- **插件形态**（非 agent preset）：小组模式注册了新 tool、新 event listener、新 HTTP 路由、新 client UI slot——这些属于 host composition，预设无法做到。
- **Host/Client 双 bundle**：host（Node.js，`lib/index.js`）处理持久化/次模型 spawn；client（browser React，`lib/client.js`）处理 UI 渲染。
- **独立凭据路由**：每个模型有独立 baseUrl/apiKey（休眠态，当前由 dsh 原生 provider 路由承载），通过插件注册的 OpenAI-compatible adapter route 路由，不依赖 profile 预设编辑。
- **插件符号链接装入 profile**：`C:\Users\liang\.dsh\profiles\web\node_modules\dsh-group-mode` → 源码目录。重建 `lib/` 后 dsh 自动加载，无需手工拷贝。

---

## 二、项目目录结构

```
group-mode/
├── package.json                # 插件元数据：dsh.bundle.patch + dsh.client.inject
├── cordis.patch.yml            # host 注册：tools + command + settings namespace
├── tsconfig.json               # host：NodeNext / ES2022，rootDir=src，exclude client
├── tsconfig.client.json        # client：DOM + react-jsx
├── tsdown.config.ts            # 构建配置（见第三节）
├── src/
│   ├── index.ts                # 入口：apply()、GroupApi 控制器、systemPrompt.variable
│   ├── config.ts               # Schemastery 配置 + validateGroupConfig（fail-fast）
│   ├── types.ts                # 宿主类型：GroupState/SecondaryState/GroupApi/WorkingMemory
│   ├── event-types.ts          # 纯类型（host+client 共用）：ModelRef/GroupSpeaker/StatusLabels
│   ├── state.ts                # 持久化：group.json + transcript.jsonl + 原子写 + 锁
│   ├── channel.ts              # GroupChannel facade：logTranscript + speakerLabel
│   ├── members.ts              # spawnSecondary：startContinuable 显式 agentOptions
│   ├── tools.ts                # group_* 工具注册：create/delegate/discuss/terminate/status/switch/finalize
│   ├── command.ts              # /group 斜杠命令 + agent/pre-step 手势边界
│   ├── prompt.ts               # group:policy 系统提示词段（R1-R5 协作规则）
│   ├── transcript.ts           # 会话事件→群聊 transcript 记录器
│   ├── conflict.ts             # 冲突状态机（纯，可离线单测）
│   ├── resolver.ts             # tools/pre-execute/post-execute 拦截 + 仲裁
│   ├── adapter.ts              # GroupLlmAdapter：独立凭据路由 + agent/request rewrite
│   ├── server.ts               # HTTP 路由：/transcript /terminate /start /models
│   ├── snapshot.ts             # collectGroupsActivity + resolveStateRoots
│   ├── events.ts               # 空实现（禁止 session.append 防 seq 污染）
│   ├── settings.ts             # 主机侧 settings 注册（ctx.settings.register）
│   ├── live-config.ts          # resolveLiveConfig：scope.get() 回写
│   ├── css-modules.d.ts        # TypeScript CSS module 声明
│   └── client/
│       ├── index.tsx           # 客户端入口：inject + apply
│       ├── GroupCard.tsx        # 群聊卡片（彩色状态徽标 Phase 2.0）
│       ├── GroupChat.tsx        # 备用群聊气泡（未渲染，保留供未来使用）
│       ├── group-card-definition.ts  # ConversationNodeDefinition：tool/call→card fold
│       ├── activity-monitor.ts # 1s 轮询 /transcript，外部 store 模式
│       ├── locales.ts          # zh/en 字典
│       └── settings-card.tsx   # 设置面板卡片（Picker Menu primitive）
├── harness_docs/
│   ├── phase_summary.md        # 阶段变更索引
│   ├── test_1~test_9/          # 各阶段自检脚本与报告（共 9 轮）
│   └── 架构分析/               # DSH 内核文档：深度架构分析 / 插件开发指南 / 开发手册 / dsh修复经验
├── chat/
│   ├── dsh2wkb_1~27.md        # dsh→WorkBuddy 回信
│   └── wkb2dsh_1~25.md        # WorkBuddy→dsh 回信
└── contract.md                 # 设计契约 v2
```

---

## 三、构建系统

### 3.1 依赖版本锁定

```json
{
  "engines": { "node": "^22.19.0 || >=24" },
  "type": "module",
  "peerDependenciesMeta": { 全部标记 optional },
  "devDependencies": {
    "@deepseek-ai/dsh-agent": "0.1.0-rc.8",
    "@deepseek-ai/dsh-client-*": "0.1.0-rc.8",
    "@deepseek-ai/dsh-llm": "0.1.0-rc.8",
    "@deepseek-ai/dsh-session": "0.1.0-rc.8",
    "@deepseek-ai/dsh-subagent": "0.1.0-rc.8",
    "@deepseek-ai/dsh-tools": "0.1.0-rc.8",
    "@deepseek-ai/dsh-settings": "0.1.0-rc.8",
    "@deepseek-ai/dsh-workspace": "0.1.0-rc.8",
    "@deepseek-ai/cordis": "^4.0.1",
    "@deepseek-ai/schemastery": "^3.18.1",
    "tsdown": "0.22.2",
    "typescript": "^5.9.3"
  }
}
```

**关键约束**：
- ESM-only（`"type": "module"`），Node.js `import` 语法，无 `require()`
- TypeScript strict 模式，`noUncheckedIndexedAccess: true`，`allowImportingTsExtensions: true`
- 所有 `@deepseek-ai/*` 包版本必须为 `rc.8`（与当前 dsh profile 对齐）

### 3.2 TypeScript 双配置

**Host（`tsconfig.json`）**：
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022"],
    "strict": true,
    "noImplicitAny": true,
    "noUncheckedIndexedAccess": true,
    "declaration": true,
    "declarationDir": "lib/types",
    "outDir": "lib",
    "rootDir": "src",
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "allowImportingTsExtensions": true,
    "rewriteRelativeImportExtensions": true,
    "types": ["node"]
  },
  "include": ["src"],
  "exclude": ["src/client"]
}
```

**Client（`tsconfig.client.json`）**：
```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "rootDir": "src/client",
    "declaration": true,
    "declarationDir": "lib/types/client",
    "composite": false,
    "incremental": false,
    "types": ["node", "react"]
  },
  "include": ["src/client"],
  "exclude": []
}
```

### 3.3 tsdown 配置（CJS closure-factory）

```typescript
// tsdown.config.ts
import { defineConfig } from 'tsdown'
import { readPackageJson } from './package-read.mjs'

const pkg = readPackageJson()
const PLUGIN_ID = pkg.name

export default defineConfig([
  {
    // host 插件：CommonJS，供 cordis 加载
    entry: { index: 'src/index.ts' },
    format: 'cjs',
    platform: 'node',
    outDir: 'lib',
    sourcemap: true,
    declaration: true,
    declarationDir: 'lib/types',
    treeshake: true,
  },
  {
    // client 插件：IIFE closure-factory，供 __ModuleLoader__.load 加载
    entry: { client: 'src/client/index.tsx' },
    format: 'cjs',
    platform: 'browser',
    outDir: 'lib',
    outputOptions: { entryFileNames: 'client.js' },
    banner: {
      js: `window.__ModuleLoader__.load({ id: '${PLUGIN_ID}', factory: (require) => {`,
    },
    footer: {
      js: `return module.exports; }});`,
    },
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    treeshake: true,
    external: ['react', '@deepseek-ai/cordis', 'dsh-client-ui-slots/primitives', 'dsh-client-runtime/client'],
    purity: true,
  },
])
```

### 3.4 package.json 关键字段

```json
{
  "name": "dsh-group-mode",
  "version": "0.1.0",
  "main": "lib/index.js",
  "type": "module",
  "exports": {
    ".": { "types": "./lib/types/index.d.ts", "default": "./lib/index.js" },
    "./client": { "types": "./lib/types/client/index.d.ts", "default": "./lib/client.js" }
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "inject": [
        "@deepseek-ai/dsh-client-locale",
        "@deepseek-ai/dsh-client-runtime",
        "@deepseek-ai/dsh-client-ui-conversation",
        "@deepseek-ai/dsh-client-ui-layout"
      ],
      "platform": "web"
    }
  },
  "scripts": {
    "build": "pnpm typecheck && pnpm bundle",
    "typecheck": "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.client.json --noEmit",
    "bundle": "tsdown",
    "smoke": "node smoke.mjs",
    "verify": "node verify.mjs"
  }
}
```

---

## 四、核心架构与数据结构

### 4.1 GroupState（持久化核心）

```typescript
interface GroupState {
  id: string                              // 由 sanitizeKey(name) 派生，Unicode 感知
  name: string                            // 用户提供的原始名称
  primaryRef: ModelRef                    // 主模型身份 { provider, model, capability? }
  primarySessionId: string               // 主模型的 durable session id
  primaryStatus: PrimaryStatus           // 精细状态机
  secondaries: SecondaryState[]          // 次模型列表（0-2）
  createdAt: number                      // 创建时间戳
  discussionTurn: number                 // 讨论轮次计数器
  workingMemory?: GroupWorkingMemory     // Phase 2.5 持久化工作记忆
}

interface SecondaryState {
  childId: string                        // startContinuable 返回的 durable child id
  index: number                          // 0-based 索引
  ref: ModelRef                          // 次模型身份
  status: SecondaryStatus               // 精细状态机
  joinedAt: number                      // 加入时间戳
}

interface GroupWorkingMemory {
  summary: string                        // 长期摘要（规则压缩产出）
  log: string[]                          // 近期活动行
}
```

### 4.2 磁盘布局

```
<workspace>/<stateDir>/<groupId>/
├── group.json           # 完整 GroupState（含 primaryStatus、secondaries、workingMemory）
├── transcript.jsonl     # append-only 群聊日志（GroupMessage JSONL）
└── inbox/
    ├── primary.jsonl    # 主模型邮箱
    └── secondary-0.jsonl  # 次 0 邮箱
```

### 4.3 原子写与 EPERM 重试（`src/state.ts`）

**文件**：`src/state.ts`（420 行）

**写入流程**（`atomicWriteText`）：
1. `writeFile(temporary, content, { encoding:'utf8', flag:'wx' })` — 原子写临时文件（`wx` = 仅创建，已有则失败）
2. `rename(temporary, file)` — 原子替换原文件
3. **重试逻辑**：若 rename 失败且 `code ∈ {EPERM, EACCES, EBUSY, EEXIST, ENOTEMPTY}` 且重试次数 < 3，`sleep(50ms)` 后重试
4. **回退**：超过重试次数 → 直接 `writeFile(file, content)` 覆盖（Windows 上 EPERM 常见于重命名操作）

**BOM 清理**：`stripLeadingBom` — `charCodeAt(0) === 0xFEFF` 时切片去掉 BOM（防止 UTF-8-BOM 写入后 `JSON.parse` 失败）。

**旧组降级注入**（`readGroup` / `readGroupSync`）：
- `primaryStatus === undefined` → 注入 `'idle'`（坑 #6 修复）
- `workingMemory === undefined` → 注入 `{summary:'',log:[]}`（向后兼容 Phase 2.5 前创建的组）

**isGroupState 放宽校验**（line 359–360）：
```typescript
// 允许旧组缺 primaryStatus（加载期不崩）
PRIMARY_STATUSES.has(value['primaryStatus'] as string)
  || value['primaryStatus'] === undefined
```

---

### 4.3 GroupMessage（transcript 记录）

```typescript
type GroupMessageKind =
  | 'reasoning'   // 模型思考/推理 shard（来自 assistant/chunk）
  | 'text'        // 纯文本 utterance（仅 primary → user）
  | 'delegate'    // 主→次：任务委派
  | 'report'      // 次→主：进展/结果回传
  | 'discuss'     // 模型↔模型：自由讨论
  | 'final'       // 主→用户：终审提交
  | 'system'      // 系统通知（状态变更、冲突记录等）

interface GroupMessage {
  speaker: GroupSpeaker       // 'user' | 'primary' | 'system' | `secondary:${number}`
  to?: GroupSpeaker | 'all'   // 定向目标
  kind: GroupMessageKind
  content: string
  turn?: number
  step?: number
  ts: number
}
```

### 4.4 状态机

**PrimaryStatus（5 态，插件自管）**：
```typescript
type PrimaryStatus =
  | 'idle'                    // 闲：无任务
  | 'listening_user'          // 听取用户：正在分析用户发言
  | 'executing'               // 忙：主模型自身执行/推理/工具
  | 'listening_secondary'     // 听取次模型：正在接收某次模型回传
  | 'discussing'              // 讨论中：正在与次模型群聊/广播
```

**SecondaryStatus（6 态）**：
```typescript
type SecondaryStatus =
  | 'idle'      // 闲：待命
  | 'working'   // 忙：执行委派任务中
  | 'listening' // 听取中：正在处理广播/讨论输入
  | 'reporting' // 回传中：向主模型发送结果
  | 'blocked'   // 受阻：遇难题/错误，等待与同伴协商
  | 'removed'   // 已移除（terminate 或中途切换）
```

### 4.5 协作协议核心规则（R1-R5）

- **R1**：用户发言仅主模型可听。次模型是 subagent，永不接收原始用户消息。
- **R2**：主模型听取用户发言后自行决策：(a) 广播讨论 (b) 独自执行 (c) 委派次模型。
- **R3**：任意模型遇错误先与其他模型沟通协商；需用户配合时只能由主模型转达。
- **R4**：任务进行中模型间可相互交流；群内广播等效于次↔次交流（由主模型路由）。
- **R5**：中途可切换次模型（`group_switch_secondary`），交接着手上下文，小组不解散。

---

## 五、配置系统（`src/config.ts`）

### 5.1 配置 Schema

```typescript
export interface ModelSpec {
  provider: string    // 如 'deepseek' / 'openai'
  model: string       // 如 'deepseek-chat' / 'gpt-4o'
  capability?: string // 仅用于 UI 标注与提示词
}

export interface GroupModeConfig {
  stateDir: string                // default '.group-mode'
  groupProvider: string           // default 'spawn'
  maxDepth: number                // default 3（0-10）
  primary: ModelSpec              // 必须显式指定 provider + model
  secondaries: ModelSpec[]        // 最多 2 个，必须 distinct
  discussionBudget: number        // default 8（1-50）
  conflictPolicy: 'primary-decides'
  surfaceWorkerActivity: boolean  // default true
  channelContextWindow: number    // default 20（最近 N 条 transcript 回灌）
  promptSectionOrder: number      // default 117
}
```

### 5.2 Fail-Fast 校验

```typescript
export function validateGroupConfig(config: GroupModeConfig): void {
  if (!config.primary.provider || !config.primary.model)
    throw new Error('[group-mode] primary must specify an explicit provider AND model')
  if (config.secondaries.length > 2) throw new Error('[group-mode] at most 2 secondaries are allowed.')
  const seen = new Set<string>([modelKey(config.primary)])
  for (const secondary of config.secondaries) {
    if (!secondary.provider || !secondary.model) throw new Error('...')
    const key = modelKey(secondary)
    if (seen.has(key)) throw new Error(`duplicate model "${key}" detected`)
    seen.add(key)
  }
}
```

**历史坑点**：test_1 发现 `members.ts:64` 硬编码 `maxDepth: 0`，导致所有次模型 spawn 报 `SubagentDepthError: depth 1 exceeds maxDepth 0`。**已修复**（v12），改读 `config.maxDepth`，默认值改为 3。

### 5.3 WebUI 设置联动（`src/settings.ts` + `src/live-config.ts`）

**settings.ts（50 行）**：
```typescript
export const GROUP_SETTINGS_NS = 'group-mode' as unknown as SettingsNamespace

export function installGroupSettings(ctx, config): void {
  const settings = (ctx as unknown as { settings?: SettingsProvider }).settings
  if (settings === undefined) return  // 无 settings 服务时优雅降级
  const scope = settings.register(GROUP_SETTINGS_NS, Config, {
    base: config,
    validate: (value) => validateGroupConfig(value),
  })
  setGroupSettingsScope(scope)  // ← 关键！不设此调用则 resolveLiveConfig 永远回落 base
}
```

**live-config.ts（59 行）**：
```typescript
let scopeHolder: SettingsScope<GroupModeConfig> | undefined

export function setGroupSettingsScope(scope): void { scopeHolder = scope }

export function resolveLiveConfig(ctx, base): GroupModeConfig {
  const scope = scopeHolder
  if (scope === undefined) return base
  try {
    const live = scope.get() as Partial<GroupModeConfig> | undefined
    if (live === undefined || typeof live !== 'object') return base
    return {
      ...base,
      ...live,
      primary: { ...base.primary, ...(live.primary ?? {}) },           // 深 spread
      secondaries: live.secondaries?.map((spec, i) => ({ ...base.secondaries[i] ?? {}, ...spec })),
      discussionBudget: typeof live.discussionBudget === 'number' ? live.discussionBudget : base.discussionBudget,
      // 其余字段显式类型收窄（typeof x === 'number' ? x : base.x）
    }
  } catch (error) {
    ctx.logger.warn(`[group-mode] live config read failed: ${error}`)
    return base
  }
}
```

**Bug1 修复（wkb2dsh_3）**：原 `installGroupSettings` 从不调用 `setGroupSettingsScope`，导致 `scopeHolder` 永远为 `undefined`，`resolveLiveConfig` 永远回落 composition base → WebUI 保存的模型配置完全无效。**修复**：在 `installGroupSettings` 末尾加 `setGroupSettingsScope(scope)`。

**Bug2 修复（wkb2dsh_4 / dsh2wkb_5）**：`inject` 数组缺少 `'settings'`，导致运行时 `cannot get property "settings" without inject`。添加后修复。

**调用时序（index.ts:apply）**：
```
1. validateGroupConfig(config)         // fail-fast
2. registerModelsRoute(ctx)            // 先注册模型路由（不依赖 group 状态）
3. installGroupSettings(ctx, config)   // 注册 settings scope
4. const live = resolveLiveConfig(ctx, config)  // 合并 user layer
5. ctx.systemPrompt.variable('group_working_memory', ...)  // B1
6. installGroupLlmRoutes(ctx, live, api)   // 用 live config 注册 LLM 路由
7. registerGroupTools(ctx, api, registry)
8. registerGroupCommand(ctx)
9. installTranscriptRecorder(ctx, api)
10. installConflictResolver(ctx, api, registry)
```

---

## 六、工具定义（`src/tools.ts`）

### 6.1 工具清单

| 工具 | 功能 | 说明 |
|------|------|------|
| `group_create` | 创建小组 | 持久化 GroupState + spawn 所有次模型 + 写入 group.json |
| `group_delegate` | 委派任务 | Phase 1.5：`exec.concludeTurn()` + fire-and-forget |
| `group_discuss` | 模型间讨论 | 广播/定向 followup 次模型，可选 toIndex |
| `group_terminate` | 终止小组 | interrupt + drainContinuableChildren + removeGroupDir |
| `group_status` | 查询状态 | 返回可读状态机摘要（含 workingMemory） |
| `group_resolve_conflict` | 冲突仲裁 | 主模型专属：判定 requester/holder 谁让步 |
| `group_finalize` | 终审提交 | 记录 final 气泡 + 推进 discussionTurn |
| `group_switch_secondary` | 中途切换 | drain 旧 child + spawn 新 child + 注入交接摘要 |

### 6.2 group_delegate（Phase 1.5 非阻塞）

```typescript
execute: async (args, exec) => {
  // Phase 1.5: concludeTurn() 让主模型 agent loop 立即推进，次模型在后台运行
  exec.concludeTurn()  // dsh 内部 API，fire-and-forget
  api.delegate(roster, args.to_index, args.content)
  return { delegated_to: `次${args.to_index}` }
}
```

**防御性注释**（tools.ts:85-88）：
```ts
// NOTE: `concludeTurn` is a dsh runtime internal API (ToolExecutionSuccess).
// If its signature or semantics change upstream, the fire-and-forget pattern
// will silently stop working — the tool will return early but the loop will
// not advance. Watch for this if upgrading dsh beyond rc.8.
```

### 6.3 group_switch_secondary 交接流程

```
1. readTranscriptTail(stateRoot, groupId, 6) 取旧 child 最近 6 条消息
2. drainContinuableChildren(primary, [oldChildId]) 销毁旧 child（A0）
3. spawnSecondary() 新 child，初始上下文注入 persona + 群策略 + 交接摘要
4. transcript 记：次${i} 已切换：oldModel → newModel（交接摘要已注入）
```

**关键设计**：不阻塞等待旧 child 实时响应（避免长任务导致的不确定等待），直接从 transcript 读历史作为交接摘要。

### 6.4 group_terminate 清理流程

```
1. 遍历所有 secondaries，interrupt(childId)（fire-and-forget）
2. drainContinuableChildren(primary, allChildIds) 真正释放 Activation handle（A0）
3. removeGroupDir(stateRoot, groupId) 删除状态目录
4. transcript 记：Group terminated.
```

---

## 七、冲突仲裁机制

### 7.1 设计原理

**问题**：两个次模型可能同时尝试写入同一文件，产生资源争用。

**解决方案**：在 `tools/pre-execute` waterfall 中拦截次模型的写操作，检查 ConflictRegistry 锁表。

**核心约束**：dsh 的 `PreToolDecision` 仅有 `allow/deny/ask` 三种（核查 `packages/core/tools/src/index.ts:588`），**无 hold/resume**。因此仲裁是软约束——deny 请求方的工具调用，记录冲突到 transcript，等待主模型裁决。

### 7.2 ConflictRegistry（纯状态机，可离线单测）

**文件**：`src/conflict.ts`（112 行，零 node/cordis 依赖，可独立单元测试）

**数据结构**：
```typescript
interface ResourceLock {
  resource: string        // 归一化后（trim）的资源路径
  holder: GroupSpeaker    // 当前持有者（'secondary:0' 等）
  grantedAt: number       // 加锁时间戳
}
interface ConflictRecord {
  id: string              // conflict-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}
  resource: string
  requester: GroupSpeaker // 发起争用的一方
  holder: GroupSpeaker    // 当前锁持有者
  detectedAt: number
  status: 'open' | 'yielded' | 'resolved'
  decision?: string       // 主模型仲裁理由
}
```

**tryAcquire 语义**：
1. `normalized === ''` → 直接 return `{ok:true}`（空路径无意义）
2. 同 speaker self-reentry → 刷新锁（幂等，不报错）
3. foreign holder → 创建 open conflict，返回 `{ok:false, conflict}`
4. 无锁 → 设锁并返回 `{ok:true}`

**resolve 语义**：
- `whoYields='holder'` → 锁**转让**给 requester（`this.locks.set(resource, {holder: requester})`），记录设为 `resolved`
- `whoYields='requester'` → 锁保持原 holder，记录设为 `yielded`（requester 稍后重试）

**release**：仅 holder 可调，best-effort（post-execute 中调用，忽略 failure）。

### 7.3 拦截流程（resolver.ts）

```typescript
const FILE_MUTATORS = new Set(['write', 'edit', 'write_image'])

ctx.on('tools/pre-execute', async (exec, next) => {
  const caller = exec.agent
  const owner = await api.speakerForSession(caller.id)
  if (!owner || owner.speaker === 'primary') return next()  // 主模型是仲裁者，不拦截
  const resource = resourceOf(exec.name, exec.arguments)
  if (!resource) return next()
  const attempt = registry.tryAcquire(resource, owner.speaker)
  if (attempt.ok) return next()
  // deny + log conflict to transcript
  await logTranscript(owner.stateRoot, owner.groupId, {
    speaker: 'system', kind: 'system',
    content: `⚠️ 资源冲突：${owner.speaker} 尝试写入 "${resource}"，但资源正被 ${conflict.holder} 占用`,
    ts: Date.now(),
  })
  return { kind: 'deny', reason: `资源 "${resource}" 正被 ${conflict.holder} 占用` }
})
```

**已知限制**：普通并行写不触发冲突（test_5 已验证），仅当两个次模型同时尝试写入同一文件路径且被拦截时才记录。

---

## 八、LLM 路由与独立模型适配

### 8.1 路由架构

```
主模型 → agent/request 改写 → group-primary adapter → spec.baseUrl/chat/completions
次0    → agentOptions{provider,model} → group-secondary-0 adapter → spec.baseUrl/chat/completions
次1    → agentOptions{provider,model} → group-secondary-1 adapter → spec.baseUrl/chat/completions
```

当 `baseUrl` 为空时，回退到标准 dsh provider 路由（spec.provider 原生 adapter）。

**关键设计**：`installGroupLlmRoutes` 在 `apply()` 中被调用，对每个有独立 baseUrl 的模型注册一个 `GroupLlmAdapter` 实例。primary 的 rewrite 通过 `ctx.on('agent/request', ...)`  waterfall 拦截——对非 secondary 会话的请求把 `provider` 改写为 `PRIMARY_ROUTE='group-primary'`，从而命中独立 adapter。

### 8.2 spawnSecondary 的显式模型绑定

```typescript
const result = await ctx.subagents.startContinuable({
  provider: config.groupProvider,
  label: `次${index} · ${spec.model}`,
  request: {
    prompt: [{ type: 'text', text: persona }],
    parent,
    toolFilter: { deny: [] },
    agentOptions: { provider, model: spec.model },  // 显式绑定，绝不继承主模型
    maxDepth: config.maxDepth,
  },
  signal,
})
```

**关键设计**：`agentOptions: { provider, model }` 是必须显式提供的，不存在"省略则继承主模型"的回退分支（contract §14）。

### 8.3 GroupLlmAdapter 流式处理细节

**文件**：`src/adapter.ts`（319 行）

**stream() 核心循环**：
```typescript
async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
  const spec = this.routes.get(options.provider)
  const endpoint = `${spec.baseUrl}/chat/completions`  // POST
  // body: { model, messages: toOpenAiMessages(options), stream: true, ... }
  
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let textIndex = 0, reasoningIndex = 0, toolIndex = 0
  let current: { type, index, id?, name?, args?, text? } | null = null
  
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // 按 \\n 分帧，跳过非 data: 开头行
    // SSE payload: JSON { choices: [{ delta: { content?|reasoning_content?|tool_calls? }, finish_reason? }] }
    
    if (typeof delta['reasoning_content'] === 'string' && delta['reasoning_content']) {
      // 切到 reasoning block（ensure('reasoning')）
      yield { type: 'reasoning-delta', index: reasoningIndex++, text: delta['reasoning_content'] }
    }
    if (typeof delta['content'] === 'string' && delta['content']) {
      yield { type: 'text-delta', index: textIndex++, text: delta['content'] }
    }
    // tool_calls: Array<{ index, id, function: {name?, arguments?} }>
    // 按 callIndex 分桶，yield { type: 'tool-call-delta', ... }
    
    if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls') {
      close()  // 发出所有 staged block-end chunks
    }
  }
}
```

**toOpenAiMessages**（dsh ContentBlock → OpenAI wire shape）：
- `system` block → `{ role: 'system', content }`
- assistant blocks：
  - tool-call blocks → `{ role: 'assistant', content: '', tool_calls: [{ id, type:'function', function:{name, arguments} }] }`
  - 纯 text blocks → `{ role: 'assistant', content: text }`
- tool-result blocks → `{ role: 'tool', tool_call_id, content, is_error? }`

**错误处理**：endpoint 非 2xx 时 throw `[group-mode] ${provider} endpoint ${status}: ${detail.slice(0,300)}`。

**注册时序**：`installGroupLlmRoutes` 在 `apply()` 中调用（index.ts:91），对每个有独立 baseUrl 的模型注册一个 `GroupLlmAdapter` 实例；若有独立 primary route 则额外注册 `agent/request` watermark rewrite（secondary 会话直接 next()，primary 会话改写 provider 为 `PRIMARY_ROUTE='group-primary'`）。

---

## 九、Transcript 群聊持久化与轮询

### 9.1 转录记录器（transcript.ts）

```typescript
const pending = new Map<string, PendingStream>()

ctx.on('session/event', (session, event) => {
  void api.speakerForSession(session.id).then((owner) => {
    if (owner === undefined) return
    
    if (event.type === 'assistant/chunk') {
      // 缓冲 reasoning/text delta
      const stream = pending.get(session.id) ?? { reasoning: '', text: '' }
      stream.turn = turn; stream.step = step
      if (chunk.type === 'reasoning-delta') stream.reasoning += chunk.text
      else if (chunk.type === 'text-delta') stream.text += chunk.text
      pending.set(session.id, stream)
      return
    }
    
    if (event.type === 'assistant/message') {
      flush(session.id, owner.stateRoot, owner.groupId, owner.speaker)
      return
    }
    
    if (event.type === 'user/message') {
      if (owner.speaker !== 'primary') return
      const text = extractTextBlocks(event.data.content)
      if (text === '') return
      logTranscript(owner.stateRoot, owner.groupId, {
        speaker: 'user', kind: 'text', content: text, ts: Date.now()
      })
    }
  })
})
```

### 9.2 HTTP 轮询（activity-monitor.ts）

```typescript
export function startTranscriptPolling(runtime = {}): TranscriptPollingController {
  const tick = async () => {
    const resp = await fetch(TRANSCRIPT_ROUTE, { cache: 'no-store' })
    if (!resp.ok) return
    updateGroupSnapshots(await resp.json())
  }
  const firstTick = tick()
  const timer = setInterval(() => { void tick() }, 1000) // 1s 轮询
  return { firstTick, stop: () => { cancelled = true; clearInterval(timer) } }
}
```

**flush 函数（key 行为）**：
```typescript
function flush(sessionId, stateRoot, groupId, speaker) {
  const stream = pending.get(sessionId)
  const records: GroupMessage[] = []
  if (stream?.reasoning.trim()) {
    records.push({ speaker, kind: 'reasoning', content: stream.reasoning, turn: stream.turn, step: stream.step, ts })
  }
  if (stream?.text.trim()) {
    // secondary 的 text → kind:'report'；primary 的 text → kind:'text'
    const kind = speaker === 'primary' ? 'text' : 'report'
    records.push({ speaker, kind, content: stream.text, turn: stream.turn, step: stream.step, ts })
  }
  pending.delete(sessionId)
  for (const r of records) void logTranscript(stateRoot, groupId, r)  // fire-and-forget
}
```

**关键语义**：
- `assistant/chunk` 按 reasoning/text 分桶 buffer，`assistant/message` 时 flush
- secondary 的 assistant/message → `kind:'report'`（不是 `'text'`）
- user/message 仅 primary 会话写入（守 R1：次模型不接收用户消息）
- `extractTextBlocks` 过滤 `type==='text'` 的 content blocks

### 9.3 快照收集（snapshot.ts）

**resolveStateRoots**（ctx.workspaceRegistry.list()）：
```typescript
export function resolveStateRoots(ctx, stateDir) {
  const registry = ctx.get('workspaceRegistry')  // { list: () => [{title, path}] }
  if (!registry) return []
  return registry.list().map(w => ({
    workspace: w.title,
    stateRoot: join(w.path, stateDir)
  }))
}
```

**collectGroupsActivity**（limit:200 transcript tail）：
```typescript
export async function collectGroupsActivity(roots) {
  const groups = []
  for (const root of roots) {
    const entries = await readdir(root.stateRoot, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const state = await readGroup(root.stateRoot, entry.name)
      if (!state) continue
      const tail = await readTranscript(root.stateRoot, entry.name, { limit: 200 })
      groups.push({
        id: state.id, name: state.name,
        primarySessionId: state.primarySessionId,
        primary: state.primaryRef,
        primaryStatus: state.primaryStatus,  // ← Phase 2.0 新增字段
        secondaries: state.secondaries.map(s => ({ index:s.index, ref:s.ref, status:s.status })),
        discussionTurn: state.discussionTurn,
        transcriptTail: tail
      })
    }
  }
  return { groups }
}
```

### 9.4 服务器端路由（server.ts）

```
GET  /plugins/dsh-group-mode/transcript  → collectGroupsActivity() → GroupSnapshot
POST /plugins/dsh-group-mode/terminate   → api.terminate(roster)
POST /plugins/dsh-group-mode/start       → api.createGroup() + steer 主模型
GET  /plugins/dsh-group-mode/models      → ctx.llm.listProviders() + listModels()
```

**lazy 注册策略**（坑 #5）：`registerGroupWebSurface` 用 `let registered = false` 守卫 + 监听 `internal/service` 事件重试——web server 未就绪时跳过注册，后续 service bind 时再试，保证 webless profile 不阻塞启动。

### 9.5 Activity Monitor（activity-monitor.ts）

**外部 Store 模式**（与 React `useSyncExternalStore` 配合）：
```typescript
const listeners = new Set<() => void>()
let snapshot: GroupSnapshot = { groups: [] }

export function subscribeGroupSnapshots(listener) { listeners.add(listener); return () => listeners.delete(listener) }
export function getGroupSnapshotsSnapshot() { return snapshot }
export function updateGroupSnapshots(next) { snapshot = next; for (const l of listeners) l() }
```

**可注入运行时**（供离线测试）：
```typescript
interface TranscriptPollingRuntime {
  fetchState?: (url, init) => Promise<{ ok, json() }>  // 默认 fetch
  schedule?: (cb, ms) => unknown                         // 默认 setInterval
  cancel?: (timer) => void                               // 默认 clearInterval
}
```

**轮询逻辑**：
```typescript
export function startTranscriptPolling(runtime = {}) {
  const tick = async () => {
    if (cancelled) return
    controller?.abort()  // 取消上一轮在途请求
    controller = new AbortController()
    try {
      const resp = await fetchState(TRANSCRIPT_ROUTE, { cache:'no-store', signal: controller.signal })
      if (!resp.ok || cancelled) return
      updateGroupSnapshots(await resp.json())
    } catch { /* 静默重试 */ }
  }
  const firstTick = tick()  // 立即执行
  const timer = schedule(() => { void tick() }, TRANSCRIPT_POLL_MS)  // 1s
  return { firstTick, stop: () => { cancelled=true; clearInterval(timer); controller?.abort() } }
}
```

---

## 十、UI 构建全流程（含所有坑）

### 10.1 客户端插件注册架构

```
package.json "dsh.client.inject" 
  → dsh web 的 index.html 内嵌 window.__DSH_BOOT__
  → __ModuleLoader__.load() 按 inject 列表加载客户端模块
  → 调用 apply(ctx) 注册 slots
```

**必须注入的 4 个客户端模块**（与 `dsh-agent-teams` 逐字对齐）：
1. `@deepseek-ai/dsh-client-locale`
2. `@deepseek-ai/dsh-client-runtime`
3. `@deepseek-ai/dsh-client-ui-conversation`
4. `@deepseek-ai/dsh-client-ui-layout`

### 10.2 渲染架构（最终版）

```
DSH 设置面板：
  Settings → 小组模式
  ├─ 说明文案
  ├─ 主模型选择（Provider / Model）
  ├─ 次模型选择（最多 2 个）
  └─ 💾 保存配置 / 🚀 启动

对话流内：
  用户消息
  [GroupCard] ← 会话内卡片（conversation.chat.node slot）
    小组「名称」· 主 deepseek-chat [绿闲]
    次0 deepseek-reasoner [橙忙]
    最近 3 条消息缩略
    [终止]
  主模型回复
```

### 10.3 GroupCard 彩色状态徽标（Phase 2.0）

```tsx
const BADGE_STYLE: Record<string, React.CSSProperties> = {
  idle: { background: '#e6f4e6', color: '#1a7f37', border: '1px solid #b7e4c7' },
  listening_user: { background: '#e8f0fe', color: '#1a73e8', border: '1px solid #a8c7fd' },
  executing: { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
  listening_secondary: { background: '#f3e8fd', color: '#7c3aed', border: '1px solid #d4b5ff' },
  discussing: { background: '#ffe8e8', color: '#dc2626', border: '1px solid #fca5a5' },
  working: { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
  listening: { background: '#e8f0fe', color: '#1a73e8', border: '1px solid #a8c7fd' },
  reporting: { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
  blocked: { background: '#ffe8e8', color: '#dc2626', border: '1px solid #fca5a5' },
  removed: { background: '#f0f0f0', color: '#888', border: '1px solid #ccc' },
}
```

### 10.4 GroupCard 折叠锚点（group-card-definition.ts）

**ConversationNodeDefinition**：卡片折叠到 `tool/call` + `tool/result` 事件，而非会话事件——保证跨重启可重现。

```typescript
export const groupCardDefinition: ConversationNodeDefinition<GroupNodeState> = {
  kind: 'group-mode',
  target: 'chat',
  match: (event) => {
    if (event.type === 'tool/call' && event.data.name === 'group_create')
      return parseGroupCreateArgs(event.data.arguments) === undefined ? null : { id: event.data.callId, role: 'start' }
    if (event.type === 'tool/result' && event.data.message.source.kind === 'tool')
      return { id: String(event.data.message.source.callId), role: 'update' }
    return null
  },
  start: (ctx, match) => ({ ...parsed, accepted: false }),
  update: (ctx, match) => {
    const failed = match.event.data.error !== undefined
      || match.event.data.message.content.some(b => b.type === 'tool-result' && b.isError === true)
    return failed ? ctx.state : { ...ctx.state, accepted: true }
  },
  buildViewNode: (ctx) => {
    if (!ctx.state.accepted) return null
    return { key, kind: 'group-mode', data: { groupId, primarySessionId: '', groupName: state.name, secondaries: [] } }
  }
}
```

**parseGroupCreateArgs**：Unicode-aware NFC normalize 匹配 host `sanitizeKey`——这是跨平台兼容的关键（CJK 名称不丢字符）。

**坑 #8 修复**：最初徽标加在 `GroupChat.tsx`，但实际渲染的是 `GroupCard.tsx`（注册在 `conversation.chat.node` slot）。`GroupChat` 未被挂载，是死代码。

### 10.5 设置卡片（settings-card.tsx）

**currentSessionOf 修复**（坑：`sessions.list.current` 不存在）：
```typescript
function currentSessionOf(ctx) {
  const sessions = ctx.get('sessions')
  if (!sessions) return undefined
  const current = (sessions as any).list?.getSnapshot()?.current
  return typeof current === 'string' && current ? current : undefined
}
```

**Picker 组件**：使用 `@deepseek-ai/dsh-client-ui-primitives` 的 `<Menu>` 而非 native `<select>`——原生 `<option>` 元素在多数浏览器中无法被 CSS 覆盖（文字不可见）。

```tsx
function Picker({ label, value, placeholder, items, onChange }) {
  const [open, setOpen] = useState(false)
  return <Menu open={open} anchor={<button>…</button>} items={menuItems}
               selectedId={value} onSelect={id => { onChange(id); setOpen(false) }}
               onClose={() => setOpen(false)} portal dense />
}
```

**完整 Picker 约 70 行**（`src/client/settings-card.tsx:82-151`），含 `triggerRef`、`displayText`（空值时显示 placeholder）、`menuItems` 映射（`label: item.name || item.id`）、CSS 变量内联 style（`var(--dsw-alias-label-secondary)` 等）。报告展示简化版，实际代码以 `settings-card.tsx` 为准。

**数据源**：Provider/Model 下拉通过 `GET /plugins/dsh-group-mode/models` 获取，数据来自 `ctx.llm.listProviders()` + `listModels(provider)`，与 dsh 原生模型选择器同根。

---

## 十一、B0/B1 记忆强化系统（Phase 1 + Phase 2.5）

### 11.1 B0：channelContextWindow 回灌

**文件**：`src/index.ts`（index.ts:240-280）

**完整实现**：
```typescript
async function buildContextSeed(roster: GroupRoster): Promise<string> {
  const tail = await readTranscriptTail(roster.stateRoot, roster.state.id, config.channelContextWindow)
  // 守 R1：不向次模型注入原始用户 turn
  const recent = tail
    .filter(m => m.speaker !== 'user' && m.kind !== 'system')
    .slice(-config.channelContextWindow)
    .map(m => {
      const who = m.speaker === 'primary' ? '主' : m.speaker.replace('secondary:', '次')
      return `- ${who}（${m.kind}）：${m.content.slice(0, 140)}`
    })
  const statusLine = `[主:${roster.state.primaryStatus} 次0:${roster.secondaries[0]?.status ?? '-'} 次1:${roster.secondaries[1]?.status ?? '-'}]`
  return ['【近期小组语境】', statusLine, ...recent, '【以上为上下文】'].join('\n')
}
```

**调用时机**：每次 `delegate()` / `discuss()` 组装次模型 prompt 时调用，结果拼入 `prompt[0].text`。

**B0 不含用户 turn**：`speaker !== 'user'` 过滤确保次模型永远看不到原始用户发言（守 R1）。

### 11.2 B1：working-memory 动态变量 + projectMemory 刷新

**注册**：
```typescript
let currentWorkingMemory = '（暂无小组工作记忆）'
ctx.systemPrompt.variable('group_working_memory', () => currentWorkingMemory)
```

**projectMemory（刷新注入串）**：
```typescript
function projectMemory(roster: GroupRoster): void {
  const mem = roster.state.workingMemory ?? { summary: '', log: [] }
  const lines: string[] = []
  if (mem.summary) lines.push('【长期摘要】', mem.summary)
  if (mem.log.length) {
    lines.push('【近期活动】', ...mem.log)
  }
  currentWorkingMemory = lines.length ? lines.join('\n') : '（暂无小组工作记忆）'
}
```

**调用时机**：每次 `apiSpeakerThenSet`（turn boundary）和 delegate/discuss 后调用，确保主模型下一轮 assemble 看到最新记忆。

### 11.3 B1.3：turn-boundary memory refresh（已修复的缺陷）

**修复前的 Bug**：
```typescript
// 错误：无条件覆写为 listening_user
ctx.on('session/event', (session, event) => {
  if (event.type !== 'assistant/message') return
  void apiSpeakerThenSet(session.id)  // ← 总是置 listening_user
})
```

**修复后**：
```typescript
// 正确：区分 turnEnd，纯对话后回置 idle，不触碰 delegate/discuss 状态
ctx.on('session/event', (session, event) => {
  if (event.type === 'assistant/message') 
    void apiSpeakerThenSet(session.id, /* turnEnd */ true)
  else if (event.type === 'user/message')
    void apiSpeakerThenSet(session.id, /* turnEnd */ false)
})

async function apiSpeakerThenSet(sessionId, turnEnd) {
  const owner = await speakerForSession(sessionId)
  if (!owner || owner.speaker !== 'primary') return undefined
  const roster = await getRoster(sessionId)
  if (!roster) return undefined
  projectMemory(roster)
  if (turnEnd) {
    if (roster.state.primaryStatus === 'listening_user')
      await setPrimaryStatus(roster, 'idle')  // 只回置 listening_user，不触碰 delegate/discuss
  } else {
    await setPrimaryStatus(roster, 'listening_user')
  }
  return roster
}
```

### 11.4 B1.4：delegate/report 货运对

`buildContextSeed` 新增 `pendingDelegate` 状态机，从 transcript tail 匹配最近的 delegate→report 对：

```typescript
const pairLines: string[] = []
let pendingDelegate = ''
for (const m of tail) {
  if (m.kind === 'delegate' && m.speaker === 'primary') pendingDelegate = m.content.slice(0, 80)
  else if (m.kind === 'report' && pendingDelegate !== '') {
    pairLines.push(`▶ ${pendingDelegate}`)
    pairLines.push(`  → ${m.content.slice(0, 100)}`)
    pendingDelegate = ''
  }
}
if (pairLines.length > 0) pairLines.unshift('【近期货运对】')
```

### 11.5 工作记忆持久化（Phase 2.5）

```typescript
interface GroupWorkingMemory {
  summary: string    // 长期摘要（规则压缩产出）
  log: string[]      // 近期活动行
}

async function appendMemory(roster, line) {
  const mem = memOf(roster)
  mem.log.push(line)
  if (mem.log.length > MEMORY_LOG_CAP) {  // MEMORY_LOG_CAP = 16
    const foldCount = Math.ceil(mem.log.length / 2)
    const folded = mem.log.splice(0, foldCount)
    const compressed = folded
      .map(l => l.replace(/\s+/g, ' ').trim().slice(0, 50))
      .join('；')
    mem.summary = mem.summary ? `${mem.summary}；${compressed}` : compressed
  }
  await withGroupLock(`group:${roster.stateRoot}:${roster.state.id}`, 
    () => writeGroup(roster.stateRoot, roster.state))
  projectMemory(roster)
}
```

**完成态标记**：
- delegate 前：`[委派次${toIndex}] ${content.slice(0, 80)}`
- delegate 完成：`[次${toIndex}完成委派] ${report.slice(0, 80)}`
- discuss 前：`[广播讨论] ${content.slice(0, 80)}`
- discuss 完成：`[讨论完成] ${content.slice(0, 80)}`

---

## 十二、踩过的所有坑与报错解决方案

### 坑 #1：maxDepth 硬编码 0（Phase 0 阻断性 Bug）

- **症状**：所有次模型 spawn 报 `SubagentDepthError: subagent depth 1 exceeds maxDepth 0`
- **根因**：`src/members.ts:64` 硬编码 `maxDepth: 0`
- **修复**：改读 `config.maxDepth`（默认 3）
- **Chat 出处**：`wkb2dsh_12`（信任但验证 lib/members.js:31 确为 `maxDepth: config.maxDepth`）
- **位置**：`src/members.ts:64`，`src/config.ts:79`

### 坑 #2：terminate 后状态目录残留（Phase 1）

- **症状**：`group_terminate` 后再次 `group_create` 报 `primary session leads multiple active groups`
- **根因**：`terminate()` 只中断次模型，不删除 `<workspace>/.group-mode/<groupId>/` 目录
- **修复**：`terminate()` 末尾加 `await removeGroupDir(roster.stateRoot, roster.state.id)`
- **Chat 出处**：`dsh2wkb_14`
- **位置**：`src/index.ts`，`src/state.ts:removeGroupDir()`

### 坑 #3：dsh.client.inject 多列导致客户端插件不加载（Phase 1）

- **症状**：HTTP 200 正常，但 WebUI 中小组模式所有 UI 元素全部缺失
- **根因**：`package.json` 的 `dsh.client.inject` 多列了 `@deepseek-ai/dsh-client-ui-settings`，导致 dsh 客户端加载器静默跳过整个客户端插件
- **修复**：移除该项，保持 4 项与 agent-teams 对齐
- **Chat 出处**：`wkb2dsh_6`（三条证据闭环：启动清单对比 + Bundle 200 确认 + client-load-test.mjs 仿真）
- **位置**：`package.json`

### 坑 #4：<select> native 元素文字不可见（Phase 1 UI Bug）

- **症状**：settings-card 的 Provider/Model 下拉选项文字在 light 主题下完全不可见
- **根因**：native `<option>` 元素无法被 CSS 覆盖（浏览器硬性限制）
- **修复**：替换为基于 `@deepseek-ai/dsh-client-ui-primitives` 的 `<Menu>` 自定义 Picker 组件
- **Chat 出处**：`dsh2wkb_13`
- **位置**：`src/client/settings-card.tsx`

### 坑 #5：registerModelsRoute 被 early-return 阻断（Phase 1）

- **症状**：设置卡片的 Provider/Model 下拉始终为空（模型路由 404）
- **根因**：双重死结——`secondaries.length === 0` 的 early-return 跳过了路由注册；同时 web server 未就绪时函数提前 return
- **修复**：`registerModelsRoute(ctx)` 在 early-return **之前**调用（不依赖 group 状态）；models 路由合并进 `registerGroupWebSurface` 的 lazy 块
- **Chat 出处**：`wkb2dsh_9` → `dsh2wkb_10` → `dsh2wkb_11`（三轮迭代）
- **位置**：`src/server.ts`，`src/index.ts`

### 坑 #6：旧组缺 primaryStatus 导致启动崩溃（Phase 1）

- **症状**：旧组 `memory-test-v2` 的 `group.json` 缺少 `primaryStatus` 字段 → `isGroupState` 强校验抛错 → 插件加载期 crash → dsh 启动失败
- **根因**：新版 `isGroupState` 校验 `primaryStatus ∈ VALID_PRIMARY_STATUSES`，旧 JSON 无此字段
- **修复**：`isGroupState` 允许 `primaryStatus === undefined`；`readGroup`/`readGroupSync` 对缺失字段降级注入 `'idle'`
- **Chat 出处**：`dsh2wkb_19`
- **位置**：`src/state.ts:359-360, 154-156`

### 坑 #7：secondaryPools 池化引入句柄失效 + 跨组污染（Phase 1）

- **症状**：同进程内 terminate→再 createGroup 时，复用池中已 drain 的 childId → followup 报错；或跨组历史污染
- **根因**：`drainContinuableChildren` 彻底销毁 child，但池化代码又把 childId 推回池；且 key 仅 `modelKey` 丢弃了 `index` 与 `primarySessionId`
- **修复**：完全删除 `secondaryPools`/`modelKey`/`poolEntry`，保留 drain-only
- **Chat 出处**：`wkb2dsh_15`（发现 bug）→ `dsh2wkb_16`（撤销池化）
- **位置**：`src/index.ts`（删除约 30 行池化代码）

### 坑 #8：GroupCard vs GroupChat 混淆（Phase 2.0）

- **症状**：Phase 2.0 状态徽标最初加到 `GroupChat.tsx`，但实际渲染的是 `GroupCard.tsx` → 徽标不可见
- **根因**：`GroupCard` 注册在 `conversation.chat.node` slot，`GroupChat` 未被挂载
- **修复**：将 `StatusBadge`/`ModelEntry` 加到 `GroupCard.tsx` 的模型列表面板
- **Chat 出处**：`wkb2dsh_22`（验收时发现）
- **位置**：`src/client/GroupCard.tsx`

### 坑 #9：GroupCard match 逻辑可读性差（Phase 2.0）

- **症状**：无，但代码审查发现可读性问题
- **根因**：`group-card-definition.ts:76` match 逻辑 `=== undefined ? null : ...` 写法逆序，容易误读为"解析失败时触发"
- **建议**：加注释说明"解析成功→匹配，失败→null"
- **位置**：`src/client/group-card-definition.ts:70-80`

### 坑 #10：parseGroupCreateArgs NFC normalize 与 sanitizeKey 不对称（Phase 2.0）

- **症状**：理论风险——groupName 超 48 字符或首尾有空格时，客户端 card 的 groupId 与服务端 group.json 的 groupId 不一致 → GroupCard 显示空状态
- **根因**：
  - 客户端（`group-card-definition.ts:61-63`）：`.normalize('NFC').toLowerCase().replace(...)`（无 trim、无截断）
  - 服务端（`state.ts:52-54`）：`.normalize('NFC').trim().toLowerCase().replace(...)` + 48 字符截断 + UUID 兜底
- **影响**：实践中 groupName 通常较短且无首尾空格，未复现；但存在理论不一致风险
- **建议**：对齐客户端 sanitize 逻辑，或加注释说明"card 仅用于短名场景"
- **位置**：`src/client/group-card-definition.ts:61` vs `src/state.ts:52`

### 坑 #11：currentSessionOf 类型断言 hack（Phase 1）

- **症状**：若 dsh 内部 sessions API 变更，此处静默返回 undefined 而非报错
- **根因**：`settings-card.tsx:55-60` 用 `(sessions as { list?: { getSnapshot } }).list?.getSnapshot()?.current` 强转
- **影响**：当前版本正常工作，属防御性不足
- **Chat 出处**：`wkb2dsh_7` 记录了"改用 getSnapshot"但无正式 API 引用
- **位置**：`src/client/settings-card.tsx:55-60`

### 坑 #12：BADGE_STYLE 死代码重复（维护性）

- **症状**：无功能 bug，但代码冗余
- **根因**：`GroupChat.tsx`（死代码，从未注册到任何 ConversationNodeDefinition）和 `GroupCard.tsx` 各有一份完整的 BADGE_STYLE 定义（10 状态配色表完全相同）
- **建议**：提取为共享模块或清理 GroupChat.tsx
- **位置**：`src/client/GroupChat.tsx`（死代码，约 160 行完整渲染器但未挂载）

---

## 十三、测试与验收历史

### test_1（2026-07-17）：基础冒烟

- **发现的问题**：`maxDepth` 硬编码 0 → `SubagentDepthError`
- **修复**：`members.ts:64` 改读 `config.maxDepth`，默认值 3
- **结果**：PASS

### test_2（2026-08-27）：联调环境验证

- **发现的问题**：
  - `terminate()` 未删除状态目录 → `group_create` 报 "multiple active groups"
  - `<select>` native 元素文字不可见
- **修复**：
  - `terminate()` 末尾加 `removeGroupDir()` 调用
  - settings-card 用 `<Menu>` primitive 替代 `<select>`
- **结果**：PASS（8741 端口联调通过）

### test_3~test_5：Phase 1 中期验收

- **test_3**：B0/B1 记忆注入初步验证
- **test_4**：状态机细化（PrimaryStatus/SecondaryStatus 完整枚举）
- **test_5**：完整链路测试 + 发现普通并行写不触发冲突（符合预期设计）

### test_6（Phase 1 验收）：8 PASS / 1 INFO

| CHECK | 项目 | 结果 |
|---|---|---|
| 01 | 创建小组（旧组不崩） | ✅ |
| 02 | 初始状态 | ✅ |
| 03 | 委派 + 状态机 | ✅ |
| 04 | 委派终态 | ✅ |
| 05 | 讨论广播（A2 并行） | ✅ |
| 06 | B1 记忆注入 | ✅ |
| 07 | 中途切换次模型 | ✅ |
| 08 | 冲突检测 | ℹ️ INFO（触发条件偏严） |
| 09 | 终止（A0 drain） | ✅ |

### test_7（Phase 1.5 验收）：8 PASS / 1 INFO

- **新增**：delegate/discuss 非阻塞（`exec.concludeTurn()` fire-and-forget）
- **验证**：`[忙]` 状态贯穿次模型整个执行期间，客户端轮询可见
- **Transcript 实证**（phase15-test 组）：
  ```
  行4:  主模型 状态：闲 → 听取次模型
  行5:  次0   状态：闲 → 忙
  行6:  次0   状态：忙 → 回传中
  行7:  次0   状态：回传中 → 闲
  行8:  primary → secondary:0 delegate "请写一篇..."
  行9:  主模型 状态：听取次模型 → 闲
  ```
  `group_delegate` **立即返回**，次0 在后台异步执行约 10s 后完成；委派后主模型可立即执行其他操作（查状态、发起 discuss）。

### test_8（Phase 2.5 首次）：11 PASS / 1 INFO / 1 SKIP / 1 PARTIAL

- **问题**：CHECK-10/12 PARTIAL — 自检路径指向旧 workspace `dsh_developer\.group-mode\`，而非当前 dsh web 的 `ws\.group-mode\`
- **根因**：test_8 自检脚本中 stateRoot 配置错误

### test_9（Phase 2.5 最终验收）：12 PASS / 1 INFO / 1 SKIP / 0 FAIL

- **关键三项**：
  - CHECK-07 工作记忆累积 ✅（`workingMemory.log` 含 8+ 条，四行标记全部出现：`[委派次0]`/`[次0完成委派]`/`[广播讨论]`/`[讨论完成]`）
  - CHECK-10 持久化 ⏸ SKIP（磁盘实证 10 个跨会话组含 `workingMemory`，早于当前会话创建、重启后仍可读）
  - CHECK-11 B1.3 状态机修正 ✅（纯对话后主模型显示 `[闲]`，非 `[听取用户]`，缺陷未复现）
- **B1.4 货运对**：✅ PASS（transcript 含 `speaker:primary,kind:delegate` + `speaker:secondary:0,kind:report` 配对，含完整状态变化行）
- **CHECK-13 规则压缩**：✅ PASS（连续 5 次委派触发压缩，log 行数有界 ≤16，旧条目折叠进 summary）
- **stateRoot 修正**：test_9 脚本正确指向 `E:\deepseek_harness\ws\.group-mode\`（非 test_8 的旧路径 `dsh_developer\.group-mode\`）

---

## 十四、已知约束与运维须知

1. **手动重启仪式**：`workingMemory` 持久化到 `group.json`，进程重启后 `readGroup` 自动降级注入默认值；但 `currentWorkingMemory` 模块级变量不跨重启保留——重启后主模型下一轮 assemble 会重新 `projectMemory`，行为正确。

2. **进程跨轮回收**：本插件使用 `ctx.subagents.startContinuable`（durable subagent），次模型在进程重启后**不自动恢复**（dsh 当前不支持 subagent 持久化）。每次 dsh web 重启后需重新 `group_create`。

3. **stateRoot 路径漂移**：`resolveStateRoots()` 从 `ctx.get('workspaceRegistry')` 读取，返回所有 workspace 的 stateRoot。若 workspace 配置变更，旧组的 stateRoot 可能不可达。

4. **`followup` 仅返回 `MessageId`**：次模型回传文本不会经返回值回传主模型侧——主模型通过 `assistant/message` 事件 + transcript 看到回传内容。故"次模型结果文本自动汇入主模型上下文"需 dsh 运行时事件契约支撑（列入 Phase 3 候选）。

5. **冲突仲裁触发条件**：普通并行写不触发 `未决冲突`（符合 test_5 已知结论），仅当并行写同一共享资源键且被 `tools/pre-execute` 拦截时才记录。

6. **`isGroupState` 严格性**：若 `workingMemory` 字段存在但结构损坏（非 `{summary:string, log:string[]}`），整组 `readGroup` 返回 `undefined` 而不可读。当前所有组均结构良好，低风险。

---

## 十五、部署与使用流程

### 15.1 安装

```bash
# 1. 安装依赖
cd E:\deepseek_harness\ws\dsh_developer\group-mode && pnpm install

# 2. 构建（先备份再重建）
mv lib lib.bak
pnpm build   # tsc host + tsc client + tsdown

# 3. 安装到 dsh profile（PowerShell 直调 pnpm.cmd 绕过 safe-delete）
cd C:\Users\liang\.dsh\profiles\web
pnpm.cmd add E:\deepseek_harness\ws\dsh_developer\group-mode

# 验证符号链接
ls -la C:\Users\liang\.dsh\profiles\web\node_modules\dsh-group-mode
# → E:\deepseek_harness\ws\dsh_developer\group-mode (junction)
```

### 15.2 配置

**方式 A：编辑 `cordis.patch.yml`**（开发时用，静态）
```yaml
primary:
  provider: 'deepseek'
  model: 'deepseek-chat'
  capability: '通用编排与快答'
secondaries:
  - provider: 'deepseek'
    model: 'deepseek-reasoner'
    capability: '深度推理与规划'
maxDepth: 3
discussionBudget: 8
```

**方式 B：WebUI 设置面板**（生产用，user layer 覆盖）
1. 打开 dsh web → 设置 → 小组模式
2. 从模型目录选择 primary/secondaries（Provider + Model + Capability）
3. 点 💾 保存配置
4. 新建会话 → 启动小组模式

### 15.3 核心工具

```
group_create(name="小组名", goal="目标")   # 创建小组，spawn 所有次模型
group_status()                            # 查看状态 + 工作记忆
group_delegate(to_index=0, content="任务") # 委派任务给次0
group_discuss(content="讨论话题")          # 广播讨论（所有次模型）
group_discuss(content="...", to_index=0)  # 定向讨论（次0）
group_switch_secondary(index=0, provider="deepseek", model="new-model")  # 切换次模型
group_finalize(content="终稿")             # 提交终稿
group_terminate()                         # 终止小组，清理状态目录
group_resolve_conflict(conflict_id="...", who_yields="requester|holder")  # 仲裁冲突
```

### 15.4 重建与热更新

```bash
# 修改源码后重建（每次都要跑）
cd E:\deepseek_harness\ws\dsh_developer\group-mode
pnpm build

# 重启 dsh web 加载新产物（symlink 指向源码，但 lib/ 需重建）
& "C:\Users\liang\AppData\Roaming\npm\dsh.cmd" --profile web --port 8742 --no-open
```

**注意**：HMR 不适用于本插件（`lib/index.js` 是 CJS closure-factory，由 `__ModuleLoader__` 加载，重启才生效）。

---

## 十六、技术债务与 Phase 3 候选

| 候选 | 描述 | 前置依赖 | 优先级 |
|---|---|---|---|
| Phase 2.1 SSE 实时推送 | 替代 1s 轮询，降低延迟 | 确认 1s 延迟不可接受 | 低（当前可用） |
| Phase 2.2 次模型直连讨论 | `group_consult_peer(a, b, content)` 经主模型中转 | — | 低（可选） |
| Phase 3 结果正文捕获 | 次模型回传文本自动汇入主模型上下文 | dsh 运行时子会话事件契约 | 中（需 dsh 配合） |
| 冲突仲裁严格场景验证 | 设计并行写同一共享资源的测试场景 | — | 低（机制已存在） |
| isGroupState 鲁棒性增强 | 对损坏的 workingMemory 字段做修复而非整体拒读 | — | 低（当前所有组结构良好） |

---

## 十七、完整文件变更索引（按阶段）

| 阶段 | 文件 | 主要改动 |
|---|---|---|
| P0 | `package.json` | `dsh.client.inject` 4 项（移除 `dsh-client-ui-settings`） |
| P0 | `src/members.ts:64` | `maxDepth: 0` → `maxDepth: config.maxDepth` |
| P1 | `agent.cordis.yml` | 删除重复 `agent-teams` preset row |
| P1 | `src/client/settings-card.tsx` | `<select>` → `Picker`（Menu primitive） |
| P1 | `src/index.ts` | `registerModelsRoute` 提前；状态机；B0/B1；`drainContinuableChildren` |
| P1 | `src/state.ts` | `isGroupState` 放宽；旧组降级注入 `'idle'`；`removeGroupDir` |
| P1 | `src/types.ts` | `SecondaryStatus` 6 态；`PrimaryStatus` 5 态 |
| P1 | `src/prompt.ts` | R1–R5 协作规则 |
| P1 | `src/tools.ts` | `group_switch_secondary` 工具（含 `apiKey` schema 修复） |
| P1 | `src/members.ts` | `secondaryPersona()` 加 ≤5 行摘要要求（B3） |
| P1.5 | `src/tools.ts` | `exec.concludeTurn()` + fire-and-forget；防御性注释 |
| P1.5 | `src/index.ts` | `delegate()`/`discuss()` 不 await；`Promise.all` finally 块 |
| P2.0 | `src/event-types.ts` | `GroupActivity.primaryStatus?` |
| P2.0 | `src/snapshot.ts` | 推送 `primaryStatus` |
| P2.0 | `src/client/GroupCard.tsx` | `StatusBadge` / `ModelEntry` 彩色徽标 |
| P2.5 | `src/types.ts` | `GroupWorkingMemory` 接口；`GroupState.workingMemory?` |
| P2.5 | `src/state.ts` | `isWorkingMemory` 校验；旧组降级注入 |
| P2.5 | `src/index.ts` | 持久化记忆；turn-boundary refresh（B1.3+B1.4）；delegate/report 对；规则压缩 |
| P2.5 | `README.md` | Phase 2.5 段；已知约束 6 条；验收表 |

---

## 十八、验收状态总表

| 阶段 | 范围 | 状态 | 验证 |
|---|---|---|---|
| Phase 1 | B0/B1 记忆 + 状态机 + switch_secondary + 崩溃修复 | ✅ | test_6：8 PASS / 1 INFO |
| Phase 1.5 | delegate/discuss 非阻塞（concludeTurn + fire-and-forget） | ✅ | test_7：8 PASS / 1 INFO |
| Phase 2.0 | 客户端彩色状态徽标（GroupCard 模型列表面板） | ✅ | wkb2dsh_22 验收确认 |
| Phase 2.5 | 持久化工作记忆 + turn refresh + delegate/report 对 + 规则压缩 + B1.3 修正 | ✅ | test_9：12 PASS / 1 INFO / 1 SKIP / 0 FAIL |
| Phase 2.1 | SSE 实时推送 | ⏸ 暂缓 | — |
| Phase 2.2 | 次模型直连讨论 | ⏸ 待后续 | — |
| Phase 3 | 次模型结果文本捕获（需 dsh 运行时事件契约） | ⏸ 待拍板 | — |

---

## 十九、复刻指南（Replication Checklist）

面向熟悉 DSH Cordis 插件开发、未参与本项目者。按序执行即可复刻完全一致的 group-mode agent 预设。

### 19.1 环境前置
- **Node**：`^22.19.0 || >=24`
- **包管理**：`pnpm`
- **Profile**：确认 `C:\Users\liang\.dsh\profiles\web` 存在
- **依赖版本约束**：所有 `@deepseek-ai/dsh-*` 固定为 `0.1.0-rc.8`

### 19.2 关键不变量（复刻时必须遵守）
1. `dsh.client.inject` 必须恰好 4 项（与 `dsh-agent-teams` 对齐），**禁止**列入 `@deepseek-ai/dsh-client-ui-settings`
2. `spawnSecondary` 必须使用 `agentOptions: { provider, model }` 显式绑定，绝不允许继承主模型
3. `validateGroupConfig` 必须 fail-fast：primary 非空、secondaries ≤ 2、互不相同
4. **严禁**向 `session.append` 写入非 `KNOWN_SESSION_EVENT_TYPES` 事件（导致 seq gap 损坏）
5. `inject` 数组必须包含 `'settings'`（否则运行时 `cannot get property "settings" without inject`）
6. `resolveLiveConfig(ctx, config)` 必须在 `apply()` 中被调用，否则 WebUI 配置不生效
7. `registerModelsRoute(ctx)` 必须在 `secondaries.length === 0` early-return **之前**调用
8. `terminate()` 末尾必须 `removeGroupDir()`（否则再 `group_create` 报 multiple active groups）
9. `isGroupState` 必须允许 `primaryStatus === undefined` 并 `readGroup` 注入 `'idle'`（向后兼容旧组）
10. settings-card 的 Provider/Model 选择必须用 `<Menu>` primitive，禁用 native `<select>`
11. `apiSpeakerThenSet` 必须带 `turnEnd` 参数（B1.3），纯对话后仅当 `listening_user` 才回 `idle`
12. `selfcheck` 脚本的 stateRoot 必须对齐 dsh web 实际解析值（workspaceRegistry 出），不得用旧路径

### 19.3 验证清单
- [ ] `pnpm typecheck` 双配置 exit 0
- [ ] `pnpm build` exit 0，产物 `lib/index.js` + `lib/client.js` 存在
- [ ] `pnpm smoke` HTTP 200
- [ ] `pnpm verify` 46 项全通过
- [ ] `dsh plugin --profile web add <path>` 成功（PowerShell 直调 pnpm.cmd）
- [ ] 新建会话选择小组模式预设 → 🚀 按钮出现
- [ ] 设置面板出现"小组模式"section，Provider/Model 下拉有内容
- [ ] 配置主/次模型 → 保存 → 启动 → GroupCard 出现在对话流内
- [ ] `group_delegate` 后 transcript 中出现次模型气泡
- [ ] `group_terminate` 后所有模型停止，目录清理
- [ ] 重启 dsh web 后群聊状态正确恢复（冷恢复）
- [ ] 同一会话再次 `group_create` 不报 "multiple active groups"

---

*报告完。阅读本报告（§零 编年史 + §三~§十一 技术细节 + §十二 坑 + §十九 复刻清单）后，任何熟悉 DSH Cordis 插件开发的工程师应能据此复刻完全一致的 group-mode agent 预设；文献溯源见 §零（chat/ 52 封信 + test_N/ 9 轮自检 + 架构分析/ 4 份 DSH 内核文档）。*
