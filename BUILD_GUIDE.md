# dsh-group-mode 复刻构建指南

> 本文档面向「初次接触本插件的 DSH 开发者」。读完并按序执行，即可从零复刻出与本项目完全一致的 Group Mode 插件。
>
> **核心原则**：`dsh-group-mode` 是 **第五种 dsh 工作模式**——1 个主模型 + 0~2 个次模型（distinct，非快照），按模型能力协作，群聊气泡全透明呈现。详见 `PROJECT_REPORT.md` §零~§十一。

---

## 一、环境前置

### 1.1 必须满足

| 项目 | 要求 | 验证命令 |
|---|---|---|
| Node.js | `^22.19.0 \|\| >=24` | `node -v` |
| pnpm | `>=8` | `pnpm -v` |
| dsh CLI | 已全局安装 | `dsh --version` |
| dsh profile | 至少一个 web profile 存在 | `dsh --list-profiles` |

### 1.2 依赖锁定版本

所有 `@deepseek-ai/dsh-*` 固定为 **`0.1.0-rc.8`**（或同系列的 rc.x）。若 dsh 版本不一致，可能出现 API 不兼容。

```bash
# 查看当前 dsh 版本
dsh --version
# 查看 profile 实际使用的 dsh-* 版本
ls <DSH_PROFILE_DIR>/node_modules/@deepseek-ai/ | grep dsh
```

---

## 二、目录结构

解压/克隆 `group_mode_share` 后，目录如下：

```
group_mode_share/
├── BUILD_GUIDE.md              # 本文档
├── PROJECT_REPORT.md           # 完整项目报告（参考，1577 行）
├── contract.md                 # 设计契约 v2（关键约束见 §14）
└── project/                    # 插件源码（核心）
    ├── src/                    # 全部源码（host + client）
    │   ├── index.ts            # 入口：apply() + GroupApi 控制器
    │   ├── config.ts           # Schemastery Config schema
    │   ├── state.ts            # 持久化：group.json + transcript.jsonl + 原子写
    │   ├── members.ts          # spawnSecondary（startContinuable 显式绑定）
    │   ├── tools.ts            # group_create / delegate / discuss / terminate / status
    │   ├── server.ts           # HTTP 路由（lazy 注册）
    │   ├── transcript.ts       # 会话事件→transcript 记录器
    │   ├── conflict.ts         # ConflictRegistry（纯状态机）
    │   ├── resolver.ts         # tools/pre-execute 拦截器
    │   ├── adapter.ts          # GroupLlmAdapter（OpenAI-compatible SSE）
    │   ├── settings.ts         # WebUI settings 注册
    │   ├── live-config.ts      # resolveLiveConfig（scope.get() 回写）
    │   ├── snapshot.ts         # collectGroupsActivity（HTTP 路由载荷）
    │   ├── channel.ts          # logTranscript + speakerLabel
    │   ├── event-types.ts      # 纯类型：GroupMessageKind / StatusLabels
    │   ├── types.ts            # GroupState / SecondaryState / GroupApi
    │   ├── prompt.ts           # group:policy 系统提示词段
    │   ├── command.ts          # /group 斜杠命令
    │   ├── events.ts           # group/* 会话事件（gated）
    │   ├── css-modules.d.ts    # TS CSS module 声明
    │   └── client/
    │       ├── index.tsx       # 客户端入口（inject + apply）
    │       ├── GroupCard.tsx   # 会话内卡片（彩色状态徽标）
    │       ├── GroupChat.tsx   # 备用渲染器（未挂载，死代码）
    │       ├── group-card-definition.ts  # ConversationNodeDefinition
    │       ├── activity-monitor.ts # 1s 轮询 /transcript
    │       ├── settings-card.tsx # 设置面板卡片
    │       ├── locales.ts      # zh/en 字典
    │       └── types.d.ts      # 客户端类型声明
    ├── package.json            # dsh.bundle + dsh.client.inject/platform:'web'
    ├── tsconfig.json           # host：NodeNext / ES2022
    ├── tsconfig.client.json    # client：DOM + react-jsx
    ├── tsdown.config.ts        # CJS closure-factory 打包
    ├── cordis.patch.yml        # bundle patch（默认编队）
    └── README.md               # 项目说明
```

---

## 三、安装步骤

### Step 1：放置项目到工作区

选择一个你方便管理的目录（以下简称 `<PROJECT_DIR>`），将 `project/` 内容放入：

```bash
# 示例路径（请替换为你自己的目录）
<PROJECT_DIR> = E:\my-dsh\plugins\group-mode
```

**注意**：若你的路径包含中文字符（如 `E:\开发\group-mode`），构建时可能遇到 `EPERM`，建议全程使用纯英文路径。

### Step 2：安装依赖

```bash
cd "<PROJECT_DIR>"
pnpm install
```

**预期结果**：`node_modules/` 目录生成，无报错。

### Step 3：构建

```bash
pnpm build
```

**构建链路**（见 `package.json` scripts.build）：
1. `tsc -p tsconfig.json` → 编译 host 侧 `src/` → `lib/`
2. `tsc -p tsconfig.client.json` → 编译 client 侧 `src/client/` → `lib/client/`
3. `tsdown` → 打包 `lib/client/index.js` → `lib/client.js`（CJS closure-factory）

**预期产物**：
- `lib/index.js` — 宿主侧入口（`__ModuleLoader__` 加载）
- `lib/client.js` — 客户端 CJS factory（由 `window.__ModuleLoader__` 调用）
- `lib/types/` — TypeScript 类型声明

### Step 4：类型检查（可选但推荐）

```bash
pnpm typecheck
```

**预期**：无任何输出（exit 0）即通过；有报错则对照错误信息修复。

### Step 5：离线冒烟测试

```bash
pnpm smoke
```

**预期**：`PASS` 表示 transcript 读写往返、分组枚举、冲突状态机、模型身份标注均正常。

### Step 6：46 项合规检测

```bash
pnpm verify
```

**预期**：`46/46 PASS`。若有 FAIL，查看具体项定位问题。

### Step 7：安装到 dsh profile

#### 7.1 确认 profile 路径

```bash
# 查看所有 profile
dsh --list-profiles

# 确认你的 web profile 路径
# 默认在：~/.dsh/profiles/<profile-name>/
# Windows 示例：C:\Users\<YourName>\.dsh\profiles\web\
```

#### 7.2 安装插件

**Windows（PowerShell）**：由于 pnpm 在 Windows 有 safe-delete 限制，需直调 `pnpm.cmd`：

```powershell
cd "C:\Users\<YourName>\.dsh\profiles\web"
pnpm.cmd add "<PROJECT_DIR>"
```

**macOS/Linux**：
```bash
cd ~/.dsh/profiles/<profile-name>
pnpm add <PROJECT_DIR>
```

**验证符号链接**：
```bash
# Windows
ls -la "C:\Users\<YourName>\.dsh\profiles\web\node_modules\dsh-group-mode"
# 应显示 -> <PROJECT_DIR>（junction 或 symlink）

# macOS/Linux
ls -la ~/.dsh/profiles/<profile-name>/node_modules/dsh-group-mode
```

### Step 8：修改配置文件

编辑 `<PROJECT_DIR>/cordis.patch.yml`，将 `primary` 和 `secondaries` 改为你的真实模型：

```yaml
primary:
  provider: deepseek          # 或 openai / ollama-gateway 等
  model: deepseek-chat        # 替换为你的主模型
  capability: '通用编排与快答'
secondaries:
  - provider: deepseek
    model: deepseek-reasoner  # 替换为你的推理模型
    capability: '深度推理与规划'
  # 第二个次模型（可选，最多 2 个）
  # - provider: openai
  #   model: gpt-4o
  #   capability: '代码实现'
maxDepth: 3
discussionBudget: 8
```

**关键**：每个模型必须**显式给出** `provider` 和 `model`，不允许省略（contract §14）。

### Step 9：重启 dsh web

```bash
# Windows（替换为你的实际路径）
& "C:\Users\<YourName>\AppData\Roaming\npm\dsh.cmd" --profile web --port 8742 --no-open
```

**注意**：若端口 8742 被占用（`EADDRINUSE`），先用 `netstat -ano | findstr :8742` 查找占用进程并结束。

### Step 10：创建会话验证

1. 打开浏览器访问 `http://127.0.0.1:8742`
2. 新建会话，选择 **小组模式** 预设（或在 `agent.cordis.yml` 中添加组模式 preset）
3. 进入设置面板 → 小组模式 section
4. 确认 Provider/Model 下拉有内容（数据来自 `GET /plugins/dsh-group-mode/models`）
5. 保存配置 → 点 🚀 启动
6. 对话流内应出现 `[GroupCard]` 卡片，显示主/次模型状态徽标

---

## 四、验证清单（逐项勾选）

| # | 检查项 | 预期结果 | 状态 |
|---|---|---|---|
| 1 | `pnpm typecheck` | exit 0，无输出 | ☐ |
| 2 | `pnpm build` | 生成 `lib/index.js` + `lib/client.js` | ☐ |
| 3 | `pnpm smoke` | PASS | ☐ |
| 4 | `pnpm verify` | 46/46 PASS | ☐ |
| 5 | `dsh plugin add` 成功 | 符号链接指向 `<PROJECT_DIR>` | ☐ |
| 6 | dsh web 启动无报错 | 日志无 `plugin tree failed to load` | ☐ |
| 7 | 设置面板出现「小组模式」section | Provider/Model 下拉有内容 | ☐ |
| 8 | 🚀 按钮可点击 | 点击后创建小组 | ☐ |
| 9 | GroupCard 出现在对话流内 | 显示彩色状态徽标 | ☐ |
| 10 | `group_delegate` 后次模型执行任务 | transcript 中出现次模型气泡 | ☐ |
| 11 | `group_terminate` 后目录清理 | `<workspace>/.group-mode/<groupId>/` 删除 | ☐ |
| 12 | 重启 dsh web 后再建组 | 不报 `multiple active groups` | ☐ |

---

## 五、使用方式

### 5.1 工具清单

| 工具 | 功能 | 示例 |
|---|---|---|
| `group_create` | 创建小组 | `group_create(name="研究组", goal="分析XX")` |
| `group_status` | 查看状态+工作记忆 | `group_status()` |
| `group_delegate` | 委派任务给次模型 | `group_delegate(to_index=0, content="请写...")` |
| `group_discuss` | 广播/定向讨论 | `group_discuss(content="讨论XX")` |
| `group_switch_secondary` | 中途切换次模型 | `group_switch_secondary(index=0, provider="...", model="...")` |
| `group_finalize` | 提交终审终稿 | `group_finalize(content="...")` |
| `group_terminate` | 终止小组+清理 | `group_terminate()` |
| `group_resolve_conflict` | 仲裁冲突 | `group_resolve_conflict(conflict_id="...", who_yields="requester")` |

### 5.2 状态机速查

**主模型状态**（`PrimaryStatus`）：`idle` / `listening_user` / `executing` / `listening_secondary` / `discussing`

**次模型状态**（`SecondaryStatus`）：`idle` / `working` / `listening` / `reporting` / `blocked` / `removed`

**彩色徽标映射**：
- 绿 = `idle`（闲）
- 蓝 = `listening_user` / `listening`（听取用户/听取中）
- 橙 = `working` / `reporting`（忙/回传中）
- 紫 = `listening_secondary`（听取次模型）
- 红 = `discussing` / `blocked`（讨论中/受阻）
- 灰 = `removed`（已移除）

---

## 六、已知约束

1. **subagent 不跨重启恢复**：dsh 当前不持久化 `startContinuable` 子代理句柄，每次 dsh web 重启后需重新 `group_create`。
2. **stateRoot 路径**：插件从 `ctx.workspaceRegistry.list()` 读取所有 workspace，stateRoot 位于 `<workspace>/.group-mode/`。自检脚本须与实际 stateRoot 一致（见 §错误自检）。
3. **冲突仲裁触发条件**：普通并行写不触发冲突，仅当两个次模型同时尝试写入同一文件路径且被 `resolver.ts` 拦截时才记录（test_5 验证）。
4. **`followup` 返回值**：次模型回传文本通过 transcript 传递，**不**经 `followup` 的 Promise 返回值回传主模型——这是 dsh 运行时限制，列入 Phase 3 候选。

---

## 七、参考文档

- **完整报告**：`PROJECT_REPORT.md`（19 章，涵盖全部技术细节、错误修复、复刻指南）
- **设计契约**：`contract.md`（关键约束 §14：模型必须显式 distinct）
- **测试报告**：`harness_docs/test_1~test_9/`（各阶段自检脚本与结果，参考报告 §十三）
