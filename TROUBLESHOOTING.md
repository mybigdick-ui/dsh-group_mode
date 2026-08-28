# dsh-group-mode 错误自检与维修指南

> 面向复刻者：遇到报错时按本章逐级排查，每节给出症状→诊断命令→维修方案。

---

## A. 构建阶段错误

### A-1：`Module not found: @deepseek-ai/dsh-workspace`

**症状**：`pnpm build` 报 `ERR_MODULE_NOT_FOUND`，提示找不到 `@deepseek-ai/dsh-workspace`。

**诊断**：
```bash
ls node_modules/@deepseek-ai/dsh-workspace/package.json
# 若不存在，说明依赖未安装
pnpm list @deepseek-ai/dsh-workspace
```

**维修**：
```bash
pnpm add -D @deepseek-ai/dsh-workspace@0.1.0-rc.8
pnpm build
```

**根因**：`src/snapshot.ts` 导入了 `@deepseek-ai/dsh-workspace`，但原 `package.json` devDependencies 遗漏此项（已在当前版本修复）。

---

### A-2：`plugin tree failed to load` / `Cannot find module 'lib/index.js'`

**症状**：dsh web 启动时报插件树加载失败，或 `lib/index.js` 找不到。

**诊断**：
```bash
# 1. 确认 lib/ 目录存在
ls lib/index.js
ls lib/client.js

# 2. 若不存在，说明未构建
# 3. 若存在，检查符号链接是否断裂
ls -la ../node_modules/dsh-group-mode  # 在 profile 目录下
```

**维修**：
```bash
cd <PROJECT_DIR>
# 若 lib.tmp1 残留（旧构建误命名），先清理
rm -rf lib lib.tmp1
pnpm build
```

**根因**：`package.json` 的 `main = lib/index.js`，ESM 解析失败；或之前构建输出被误命名为 `lib.tmp1` 未清理。

---

### A-3：TypeScript 类型报错

**症状**：`pnpm typecheck` 报类型错误，如 `cannot get property "X" without inject`。

**诊断**：
```bash
pnpm typecheck 2>&1 | head -30
```

**常见原因及维修**：

| 报错 | 根因 | 维修 |
|---|---|---|
| `cannot get property "settings" without inject` | `inject` 数组缺 `'settings'` | 检查 `src/index.ts:49`，确认 `inject` 含 `'settings'` |
| `types.d.ts` 找不到 | 客户端类型声明丢失 | 确保 `src/client/types.d.ts` 存在 |
| CSS module 类型报错 | 缺少 `.d.ts` 声明 | 确保 `src/css-modules.d.ts` 存在 |

---

## B. 安装阶段错误

### B-1：`pnpm.cmd add` 报 `safe-delete` 冲突

**症状**：Windows PowerShell 下 `pnpm.cmd add <path>` 报 `EPERM` 或 `safe-delete` 相关错误。

**诊断**：
```powershell
# 检查目标 node_modules 是否有只读属性
(Get-Item "<PROFILE_DIR>\node_modules\dsh-group-mode").Attributes
```

**维修**：
```powershell
# 方法一：先移除旧链接再添加
cd "<PROFILE_DIR>"
pnpm.cmd remove dsh-group-mode
pnpm.cmd add "<PROJECT_DIR>"

# 方法二：手动创建符号链接（绕过 pnpm）
# Windows 管理员权限
mklink /J "<PROFILE_DIR>\node_modules\dsh-group-mode" "<PROJECT_DIR>"
```

---

### B-2：`dsh.plugin` 命令不存在

**症状**：`dsh plugin --profile web add ...` 报命令未找到。

**维修**：
```bash
# 检查 dsh 版本
dsh --version

# 若版本过旧，升级 dsh
npm update -g @deepseek-ai/dsh

# 或使用 pnpm 直装
cd "<PROFILE_DIR>"
pnpm.cmd add "<PROJECT_DIR>"
```

---

## C. 运行时错误

### C-1：`SubagentDepthError: subagent depth 1 exceeds maxDepth 0`

**症状**：创建小组后，次模型 spawn 立即失败，报错如上。

**诊断**：
```bash
# 检查 cordis.patch.yml 中的 maxDepth
grep maxDepth cordis.patch.yml
# 检查编译后的 lib/config.js 中 default 值
grep -A2 "maxDepth" lib/config.js
```

**维修**：
1. 确认 `cordis.patch.yml` 中有 `maxDepth: 3`（非 0）
2. 若已有但仍报错，确认已重新构建：`pnpm build`
3. 重启 dsh web

**根因**：坑 #1 — `src/members.ts` 曾硬编码 `maxDepth: 0`，已修复为读 `config.maxDepth`（默认 3）。

---

### C-2：`cannot get property "settings" without inject`

**症状**：dsh web 启动即崩溃，日志中有此报错。

**诊断**：
```bash
grep "inject" src/index.ts | head -3
# 应看到：export const inject = ['tools', 'llm', 'subagents', 'systemPrompt', 'agents', 'commands', 'settings']
```

**维修**：
```bash
# 检查 src/index.ts:49
sed -n '49p' src/index.ts
# 若缺少 'settings'，编辑加入
# 然后重建
pnpm build
```

**根因**：坑 #2 — `src/settings.ts` 访问 `ctx.settings` 但未在 `inject` 数组中声明。

---

### C-3：WebUI 设置卡片空白，Provider/Model 下拉无内容

**症状**：设置面板出现但下拉列表为空。

**诊断**：
```bash
# 检查 models 路由是否正常注册
# 在 dsh web 运行中访问：
curl http://127.0.0.1:8742/plugins/dsh-group-mode/models
# 应返回 JSON 数组
```

**维修**：
1. 确认 `src/server.ts` 中 `registerModelsRoute(ctx)` 在 `secondaries.length === 0` early-return **之前**被调用
2. 确认 `apply()` 中调用顺序：`registerModelsRoute(ctx)` → `installGroupSettings()` → `resolveLiveConfig()` → `installGroupLlmRoutes()`
3. 重建 + 重启 dsh web

**根因**：坑 #5 — `registerModelsRoute` 被 early-return 阻断。

---

### C-4：`primary session leads multiple active groups`

**症状**：`group_create` 时报此错误，或 dsh 启动时插件加载失败。

**诊断**：
```bash
# 查找残留的 .group-mode 目录
ls -R <workspace>/.group-mode/
# 检查旧组是否未清理
```

**维修**：
1. 手动清理旧状态目录：
   ```bash
   rm -rf <workspace>/.group-mode/*
   ```
2. 确认 `src/index.ts` 的 `terminate()` 末尾有 `await removeGroupDir(roster.stateRoot, roster.state.id)`
3. 若源码正确但仍报错，重启 dsh web

**根因**：坑 #2 — `terminate()` 未删除状态目录；已修复。

---

### C-5：客户端 UI 完全不渲染（GroupCard 不可见）

**症状**：HTTP 200 正常，但对话流内无小组模式 UI。

**诊断**：
```bash
# 检查 dsh.client.inject 是否多列了项
cat package.json | grep -A6 '"dsh.client.inject"'
# 应恰好 4 项，不含 dsh-client-ui-settings
```

**维修**：
```bash
# 编辑 package.json，确保 dsh.client.inject 恰好 4 项：
# "@deepseek-ai/dsh-client-locale",
# "@deepseek-ai/dsh-client-runtime",
# "@deepseek-ai/dsh-client-ui-conversation",
# "@deepseek-ai/dsh-client-ui-layout"
# 移除其他项（尤其是 dsh-client-ui-settings）
pnpm build
```

**根因**：坑 #3 — 多列 `@deepseek-ai/dsh-client-ui-settings` 导致客户端加载器静默跳过整个插件。

---

### C-6：Settings Card 的下拉选项文字不可见

**症状**：dropdown 展开后选项文字完全透明/不可见。

**维修**：
```bash
# 确认 src/client/settings-card.tsx 使用 <Menu> 而非 <select>
grep -n "Menu\|select" src/client/settings-card.tsx | head -10
# 若仍是 <select>，改为 <Menu> primitive
pnpm build
```

**根因**：坑 #4 — 原生 `<option>` 元素无法被 CSS 覆盖（浏览器硬性限制）。

---

### C-7：旧组导致 dsh 启动崩溃

**症状**：dsh web 启动报 `isGroupState` 校验失败，插件加载期 crash。

**诊断**：
```bash
# 查找有问题的旧组
ls <workspace>/.group-mode/
# 检查各组的 group.json 是否有 primaryStatus 字段
cat <workspace>/.group-mode/<groupId>/group.json | grep primaryStatus
```

**维修**：
1. 清理旧组（安全操作）：
   ```bash
   rm -rf <workspace>/.group-mode/
   ```
2. 确认 `src/state.ts` 中 `isGroupState` 允许 `primaryStatus === undefined`（已有放宽校验）
3. 确认 `readGroup` / `readGroupSync` 对缺失字段注入 `'idle'`

**根因**：坑 #6 — 新版 `isGroupState` 强校验要求 `primaryStatus`，旧 JSON 无此字段。

---

### C-8：WebUI 保存的配置不生效（选了模型但启动时仍用默认值）

**症状**：在 WebUI 设置面板选择模型并保存后，新建小组仍使用 `cordis.patch.yml` 中的默认模型。

**诊断**：
```bash
# 检查 live-config.ts 是否被调用
grep "resolveLiveConfig" src/index.ts
# 应看到 apply() 中调用了 resolveLiveConfig(ctx, config)

# 检查 settings.ts 是否调用了 setGroupSettingsScope
grep "setGroupSettingsScope" src/settings.ts
```

**维修**：
1. 确认 `src/settings.ts` 末尾有 `setGroupSettingsScope(scope)` 调用
2. 确认 `src/index.ts` 的 `apply()` 中调用顺序正确：
   ```typescript
   installGroupSettings(ctx, config)    // 注册 scope
   const live = resolveLiveConfig(ctx, config)  // 合并用户配置
   installGroupLlmRoutes(ctx, live, api)  // 使用合并后的配置
   ```
3. 重建 + 重启

**根因**：Bug1 — `installGroupSettings` 未调用 `setGroupSettingsScope`，导致 `scopeHolder` 永远为 `undefined`，`resolveLiveConfig` 永远回落 composition base。

---

### C-9：主模型状态永远显示 `[听取用户]`（纯对话后）

**症状**：完成一轮普通对话（无 delegate/discuss）后，主模型状态变为 `[听取用户]` 而非 `[闲]`。

**诊断**：
```bash
# 检查 transcript.ts 中的事件监听
grep -n "apiSpeakerThenSet\|turnEnd\|listening_user" src/index.ts
```

**维修**：
```typescript
// 确认 src/index.ts 中 session/event 监听器逻辑如下：
ctx.on('session/event', (session, event) => {
  if (event.type === 'assistant/message')
    void apiSpeakerThenSet(session.id, /* turnEnd */ true)
  else if (event.type === 'user/message')
    void apiSpeakerThenSet(session.id, /* turnEnd */ false)
})

async function apiSpeakerThenSet(sessionId, turnEnd) {
  const owner = await speakerForSession(sessionId)
  if (!owner || owner.speaker !== 'primary') return
  const roster = await getRoster(sessionId)
  if (!roster) return
  projectMemory(roster)
  if (turnEnd) {
    if (roster.state.primaryStatus === 'listening_user')
      await setPrimaryStatus(roster, 'idle')  // 只回置 listening_user，不触碰 delegate/discuss
  } else {
    await setPrimaryStatus(roster, 'listening_user')
  }
}
```

**根因**：B1.3 缺陷 — 原代码无条件覆写为 `listening_user`，已修复。

---

### C-10：<select> Picker 选项文字不可见（已修复验证）

**症状**：settings-card 的 Provider/Model 下拉选项文字在 light 主题下完全不可见。

**维修**：确认 `src/client/settings-card.tsx` 使用 `<Menu>` primitive（非 native `<select>`）。若源码中仍有 `<select>`，替换为：

```tsx
<Menu open={open} anchor={<button>…</button>} items={menuItems}
      selectedId={value} onSelect={id => { onChange(id); setOpen(false) }}
      onClose={() => setOpen(false)} portal dense />
```

**根因**：坑 #4 — native `<option>` 不可被 CSS 覆盖。

---

## D. 功能自检清单

按以下顺序执行，逐项确认：

### D-1：基础功能

```bash
# 1. 构建
cd <PROJECT_DIR> && pnpm build

# 2. 冒烟测试
pnpm smoke && pnpm verify

# 3. 重启 dsh web
dsh --profile web --port 8742 --no-open
```

访问 `http://127.0.0.1:8742`，新建会话，观察：
- [ ] 设置面板出现「小组模式」section
- [ ] Provider/Model 下拉有内容（≥1 个 provider）
- [ ] 保存配置后点 🚀 启动
- [ ] 对话流内出现 `GroupCard` 卡片（含彩色徽标）

### D-2：委派功能

```
主模型操作：group_delegate(to_index=0, content="用一句话解释哈希函数")
```

观察：
- [ ] 次0 状态变为 `[忙]`
- [ ] 主模型状态变为 `[听取次模型]`
- [ ] 次0 完成后状态回 `[闲]`，主模型回 `[闲]`
- [ ] transcript 中出现次0 的回复气泡
- [ ] `group_status()` 显示次0 `[闲]`

### D-3：讨论功能

```
group_discuss(content="大家认为哈希碰撞怎么防护？")
```

观察：
- [ ] 主模型状态变为 `[讨论中]`
- [ ] 所有次模型状态变为 `[听取中]`
- [ ] 各次模型独立回复后均回 `[闲]`
- [ ] 主模型给出综合结论

### D-4：切换次模型

```
group_switch_secondary(index=0, provider="...", model="新模型名")
```

观察：
- [ ] 次0 模型名变更
- [ ] 小组不解散，状态保持 `[闲]`
- [ ] transcript 中出现切换记录

### D-5：工作记忆

```
group_status()
```

观察：
- [ ] 输出中含 `—— 主模型工作记忆 ——` 段
- [ ] 初始显示 `（暂无小组工作记忆）`
- [ ] 完成 delegate 后出现 `[委派次0]` / `[次0完成委派]` 标记

### D-6：终止与重启

```
group_terminate()
```

观察：
- [ ] 输出 `Group terminated.`
- [ ] 后续 `group_status()` 报无激活小组

**重启验证**：
1. 重启 dsh web
2. 新建会话，再次 `group_create`
3. 确认不报 `multiple active groups`
4. 确认 `group_status()` 正常显示新小组

---

## E. 维修速查表

| 症状 | 可能原因 | 快速维修 |
|---|---|---|
| dsh 启动崩溃 | 插件加载失败 | 检查 `lib/index.js` 是否存在；重建 |
| 设置卡片空白 | client.inject 多列 | 检查 `package.json` 的 `dsh.client.inject`，确保恰好 4 项 |
| 下拉无模型 | models 路由 404 | 检查 `registerModelsRoute` 是否被 early-return 阻断 |
| 次模型 spawn 失败 | maxDepth=0 | 检查 `cordis.patch.yml` 的 `maxDepth` 字段 |
| 设置保存不生效 | live-config 未调用 | 检查 `settings.ts` 是否有 `setGroupSettingsScope` 调用 |
| 旧组崩溃 | primaryStatus 缺失 | 清理 `<workspace>/.group-mode/` 目录 |
| 主模型状态错乱 | B1.3 缺陷 | 检查 `apiSpeakerThenSet` 是否带 `turnEnd` 参数 |
| GroupCard 不显示 | 渲染到错误组件 | 确认徽标加在 `GroupCard.tsx`（非 `GroupChat.tsx`） |
| `multiple active groups` | terminate 未清理目录 | 手动 `rm -rf <workspace>/.group-mode/*` |
| 客户端插件不加载 | inject 列表错误 | 参考 §C-5 |

---

## F. 路径替换说明

本文档中 `<PROJECT_DIR>` 和 `<workspace>` 需要替换为实际路径：

| 占位符 | 说明 | 示例 |
|---|---|---|
| `<PROJECT_DIR>` | 插件源码所在目录 | `E:\my-dsh\plugins\group-mode` |
| `<workspace>` | dsh web 当前 workspace 目录 | `E:\deepseek_harness\ws` |
| `<DSH_PROFILE_DIR>` | dsh profile 目录 | `C:\Users\<YourName>\.dsh\profiles\web` |
| `<YourName>` | 当前用户名 | `your-username`（你的用户名） |

**stateRoot 确认方法**：
```bash
# 在 dsh web 运行中，查询 workspaceRegistry
# 或通过 transcript 路由验证
curl http://127.0.0.1:8742/plugins/dsh-group-mode/transcript
# 响应中 groups[].id 对应组的 stateRoot
```

**test_N 自检脚本路径说明**：
- 报告 §十三 引用 `harness_docs/test_N/` 下的自检报告
- 这些报告**不在** `group_mode_share/` 内，需自行参照报告内容手写 CHECK 项
- 或从原始项目 `harness_docs/test_1~test_9/` 复制过来

---

## G. 紧急恢复方案

若 dsh web 完全无法启动：

```bash
# 1. 移除有问题的插件（临时降级为标准模式）
cd "<DSH_PROFILE_DIR>"
pnpm.cmd remove dsh-group-mode

# 2. 清理可能残留的状态目录
rm -rf "<workspace>/.group-mode/"

# 3. 重启 dsh web
dsh --profile web --port 8742 --no-open

# 4. 修复插件后重新安装
cd "<PROJECT_DIR>"
pnpm build
cd "<DSH_PROFILE_DIR>"
pnpm.cmd add "<PROJECT_DIR>"
```
