/**
 * dsh-group-mode — the fifth dsh mode: 1 primary + 0-2 secondaries, wired as a
 * multi-model collaboration (NOT same-model avatars).
 *
 * When `secondaries` is empty the plugin degrades to standard mode with ZERO
 * runtime intrusion. Otherwise it registers a `group:policy` system-prompt
 * section, the `group_*` tools, the `/group` command + gesture boundary, and a
 * lazy HTTP `/transcript` route the web client polls for the fully-transparent
 * group chat.
 *
 * Subagent lifecycle: on `terminate` we `interrupt()` (fire-and-forget) then
 * `drainContinuableChildren()` to truly release the Activation handle, preventing
 * unbounded subagent accumulation across create/terminate cycles.
 *
 * @module dsh-group-mode
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { join } from 'node:path'
import { validateGroupConfig, type GroupModeConfig, type ModelSpec } from './config.ts'
import { groupPolicyText, GROUP_POLICY_SECTION_NAME } from './prompt.ts'
import { registerGroupTools } from './tools.ts'
import { registerGroupCommand, installGroupGestureBoundary } from './command.ts'
import { registerModelsRoute, registerGroupWebSurface } from './server.ts'
import { createGroupDir, writeGroup, findGroupByPrimary, listGroupIds, readGroup, sanitizeKey, withGroupLock } from './state.ts'
import { logTranscript } from './channel.ts'
import { spawnSecondary } from './members.ts'
import { installTranscriptRecorder } from './transcript.ts'
import { ConflictRegistry, type ConflictRecord } from './conflict.ts'
import { installConflictResolver } from './resolver.ts'
import { installGroupLlmRoutes } from './adapter.ts'
import { resolveLiveConfig } from './live-config.ts'
import { resolveStateRoots } from './snapshot.ts'
import type { GroupApi, GroupRoster, GroupState, GroupWorkingMemory, PrimaryStatus, SecondaryStatus, SessionSpeaker, WorkspaceRoot } from './types.ts'
import { removeGroupDir } from './state.ts'
import type { GroupSpeaker, ModelRef } from './event-types.ts'
import { PRIMARY_STATUS_LABEL, SECONDARY_STATUS_LABEL } from './event-types.ts'
import { readTranscriptTail } from './channel.ts'
import { installGroupSettings } from './settings.ts'

export const name = 'group-mode'
export const inject = ['tools', 'llm', 'subagents', 'systemPrompt', 'agents', 'commands', 'settings']
export { Config } from './config.ts'

export function apply(ctx: Context, config: GroupModeConfig): void {
  // Fail-fast: explicit distinct models are required (contract §14).
  validateGroupConfig(config)

  // Register the models endpoint unconditionally so the settings card always
  // has live provider/model options, even when no secondaries are configured yet.
  registerModelsRoute(ctx)

  // §13.4: register the group-mode settings scope FIRST so the live merged
  // config (schema defaults < composition base < user-layer WebUI overrides)
  // can be resolved below. Without this the scope is never set and the live
  // read falls back to the composition base forever.
  installGroupSettings(ctx, config)

  // Resolve the LIVE merged config up front. The WebUI settings card writes
  // the user's chosen provider/model/capability into the settings scope; this
  // is what makes those selections actually take effect at group-create time
  // instead of being trapped in the apply() closure (see live-config.ts).
  const live = resolveLiveConfig(ctx, config)

  // Degrade: no secondaries => standard mode, zero intrusion.
  // Uses `live` (not the raw closure) so a user who ADDS secondaries via the
  // WebUI without a plugin re-apply still activates group mode.
  if (live.secondaries.length === 0) return

  const registry = new ConflictRegistry()
  const api = createGroupController(ctx, live, registry)

  ctx.systemPrompt.section({
    name: GROUP_POLICY_SECTION_NAME,
    order: live.promptSectionOrder,
    text: groupPolicyText(live),
  })
  registerGroupTools(ctx, live, api)
  registerGroupCommand(ctx)
  installGroupGestureBoundary(ctx)
  registerGroupWebSurface(ctx, live, api)
  // Independent-model routes: each configured model gets its own adapter route
  // (baseUrl/apiKey); the primary's calls are rewritten to `group-primary`.
  installGroupLlmRoutes(ctx, live, api)
  // The fully-transparent group chat: route every group member's reasoning /
  // text stream into the durable transcript (contract §13.3).
  installTranscriptRecorder(ctx, api)
  // Contract §9: police secondary file writes; deny on contention + arbitrate.
  installConflictResolver(ctx, api, registry)
}

/**
 * The controller: owns the group lifecycle and all ctx.subagents / transcript
 * wiring, exposed to tools/commands through the {@link GroupApi} surface.
 */
function createGroupController(ctx: Context, config: GroupModeConfig, registry: ConflictRegistry) {
  const roots = (): WorkspaceRoot[] => resolveStateRoots(ctx, config.stateDir)

  async function getRoster(primaryId: string): Promise<GroupRoster | undefined> {
    for (const root of roots()) {
      const state = await findGroupByPrimary(root.stateRoot, primaryId)
      if (state !== undefined) return { state, stateRoot: root.stateRoot, primarySessionId: primaryId }
    }
    return undefined
  }

  function requireLivePrimary(primaryId: string): Agent {
    const agent = ctx.agents.get(primaryId as SessionId)
    if (agent === undefined) throw new Error('[group-mode] primary agent not live for this session')
    return agent
  }

  // session id → speaker attribution, cached per process. The disk fallback
  // also resolves cold-resumed sessions (harness restart) whose roster was
  // never built in memory this run.
  const speakerCache = new Map<string, SessionSpeaker | undefined>()
  async function speakerForSession(sessionId: string): Promise<SessionSpeaker | undefined> {
    if (speakerCache.has(sessionId)) return speakerCache.get(sessionId)
    for (const root of roots()) {
      const ids = await listGroupIds(root.stateRoot)
      for (const id of ids) {
        const group = await readGroup(root.stateRoot, id)
        if (group === undefined) continue
        if (group.primarySessionId === sessionId) {
          const hit: SessionSpeaker = { stateRoot: root.stateRoot, groupId: group.id, speaker: 'primary' }
          speakerCache.set(sessionId, hit)
          return hit
        }
        const secondary = group.secondaries.find((s) => s.childId === sessionId)
        if (secondary !== undefined) {
          const hit: SessionSpeaker = {
            stateRoot: root.stateRoot,
            groupId: group.id,
            speaker: `secondary:${secondary.index}` as GroupSpeaker,
          }
          speakerCache.set(sessionId, hit)
          return hit
        }
      }
    }
    speakerCache.set(sessionId, undefined)
    return undefined
  }

  /** Persist a secondary status transition + log it to the transcript. */
  async function setSecondaryStatus(roster: GroupRoster, index: number, status: SecondaryStatus): Promise<void> {
    const sec = roster.state.secondaries.find((s) => s.index === index)
    if (sec === undefined || sec.status === status) return
    const prev = sec.status
    sec.status = status
    await writeGroup(roster.stateRoot, roster.state)
    await logTranscript(roster.stateRoot, roster.state.id, {
      speaker: 'system',
      kind: 'system',
      content: `次${index} 状态：${SECONDARY_STATUS_LABEL[prev] ?? prev} → ${SECONDARY_STATUS_LABEL[status] ?? status}`,
      ts: Date.now(),
    })
  }

  async function markWorking(roster: GroupRoster, index: number): Promise<void> {
    await setSecondaryStatus(roster, index, 'working')
  }
  async function markListening(roster: GroupRoster, index: number): Promise<void> {
    await setSecondaryStatus(roster, index, 'listening')
  }
  async function markReporting(roster: GroupRoster, index: number): Promise<void> {
    await setSecondaryStatus(roster, index, 'reporting')
  }
  async function markBlocked(roster: GroupRoster, index: number): Promise<void> {
    await setSecondaryStatus(roster, index, 'blocked')
  }
  async function markIdle(roster: GroupRoster, index: number): Promise<void> {
    await setSecondaryStatus(roster, index, 'idle')
  }

  /** Persist a primary status transition + log it to the transcript. */
  async function setPrimaryStatus(roster: GroupRoster, status: PrimaryStatus): Promise<void> {
    if (roster.state.primaryStatus === status) return
    const prev = roster.state.primaryStatus
    roster.state.primaryStatus = status
    await writeGroup(roster.stateRoot, roster.state)
    await logTranscript(roster.stateRoot, roster.state.id, {
      speaker: 'system',
      kind: 'system',
      content: `主模型 状态：${PRIMARY_STATUS_LABEL[prev] ?? prev} → ${PRIMARY_STATUS_LABEL[status] ?? status}`,
      ts: Date.now(),
    })
  }

  // ── B1 working-memory (Phase 2.5: per-group, durable, rule-compacted) ──
  // The live source of truth is `roster.state.workingMemory` (persisted to
  // group.json via writeGroup). `currentWorkingMemory` is the projection the
  // systemPrompt variable returns; we refresh it whenever we touch a roster so
  // the primary's next assemble() sees this group's latest memory. (Single-group
  // usage is the norm; multi-group sharing one string is a pre-existing
  // limitation, inherited from the original single-instance design.)
  let currentWorkingMemory = '（暂无小组工作记忆）'
  const MEMORY_LOG_CAP = 16
  function memOf(roster: GroupRoster): GroupWorkingMemory {
    if (roster.state.workingMemory === undefined) roster.state.workingMemory = { summary: '', log: [] }
    return roster.state.workingMemory
  }
  function renderWorkingMemory(roster: GroupRoster): string {
    const mem = memOf(roster)
    const parts: string[] = []
    if (mem.summary) parts.push(`【长期摘要】${mem.summary}`)
    if (mem.log.length) parts.push(`【近期活动】\n${mem.log.join('\n')}`)
    return parts.length ? parts.join('\n') : '（暂无小组工作记忆）'
  }
  function projectMemory(roster: GroupRoster): void {
    currentWorkingMemory = renderWorkingMemory(roster)
  }
  async function appendMemory(roster: GroupRoster, line: string): Promise<void> {
    const mem = memOf(roster)
    mem.log.push(line)
    // Rule-based compaction (no LLM): fold the oldest half into the summary so
    // the injected context stays meaningful over long sessions.
    if (mem.log.length > MEMORY_LOG_CAP) {
      const foldCount = Math.ceil(mem.log.length / 2)
      const folded = mem.log.splice(0, foldCount)
      const compressed = folded
        .map((l) => l.replace(/\s+/g, ' ').trim().slice(0, 50))
        .join('；')
      mem.summary = mem.summary ? `${mem.summary}；${compressed}` : compressed
    }
    await withGroupLock(`group:${roster.stateRoot}:${roster.state.id}`, () =>
      writeGroup(roster.stateRoot, roster.state))
    projectMemory(roster)
  }
  // Register once; the fn re-reads the buffer on every primary prompt assembly
  // (dsh confirms systemPrompt.variable is re-evaluated per assemble()).
  // Cast to a minimal shape: the method is confirmed present at runtime by dsh,
  // but we avoid depending on its (possibly absent) upstream type declaration.
  const systemPromptExt = ctx.systemPrompt as unknown as {
    variable(name: string, fn: () => string | undefined): () => void
  }
  systemPromptExt.variable('group_working_memory', () => currentWorkingMemory)

  // ── B0 context seed: recent group context + live status + delegate/report pairs ──
  async function buildContextSeed(roster: GroupRoster): Promise<string> {
    const tail = await readTranscriptTail(roster.stateRoot, roster.state.id, config.channelContextWindow)
    // Recent model exchanges (non-user, non-system text/reasoning)
    const recent = tail
      .filter((m) => m.speaker !== 'user' && m.kind !== 'system')
      .slice(-config.channelContextWindow)
      .map((m) => {
        const who = m.speaker === 'primary' ? '主' : m.speaker.startsWith('secondary:') ? `次${m.speaker.slice(10)}` : m.speaker
        return `- ${who}（${m.kind}）：${m.content.slice(0, 140)}`
      })
    // Recent delegate/report pairs — shows primary what was asked AND what was
    // returned, giving better cross-turn context than commands alone.
    const pairLines: string[] = []
    let pendingDelegate = ''
    for (const m of tail) {
      if (m.kind === 'delegate' && m.speaker === 'primary') {
        pendingDelegate = `${m.content.slice(0, 80)}`
      } else if (m.kind === 'report' && pendingDelegate !== '') {
        pairLines.push(`▶ ${pendingDelegate}`)
        pairLines.push(`  → ${m.content.slice(0, 100)}`)
        pendingDelegate = ''
      } else if (m.kind === 'report' && m.speaker.startsWith('secondary:')) {
        const idx = m.speaker.slice('secondary:'.length)
        pairLines.push(`  [次${idx} 回传] ${m.content.slice(0, 100)}`)
      }
    }
    if (pairLines.length > 0) pairLines.unshift('【近期货运对】')
    const statusLine = `当前状态：主[${PRIMARY_STATUS_LABEL[roster.state.primaryStatus] ?? roster.state.primaryStatus}] `
      + roster.state.secondaries.map((s) => `次${s.index}[${SECONDARY_STATUS_LABEL[s.status] ?? s.status}]`).join(' ')
    return [
      '【近期小组语境（已剔除用户原始发言，仅含模型间协作记录）】',
      statusLine,
      ...recent,
      ...pairLines,
      '【以上为上下文，请据此与同伴协作；若某次模型处于「忙/听取中/回传中」，可自行决定等待或派新任务】',
    ].join('\n')
  }

  // ── B1.3 memory refresh on turn boundary ──
  // Primary finishes an assistant message → next assemble() will see fresh memory.
  // A plain user→primary turn just ended: `listening_user` was set on the
  // user/message arrival, so return the primary to idle. Crucially we do NOT
  // touch the delegate/discuss states (listening_secondary / discussing) — those
  // manage their own lifecycle and must not be clobbered by a turn-end hook.
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'assistant/message') return
    void apiSpeakerThenSet(session.id, /* turnEnd */ true)
  })
  // User message on primary → mark listening and refresh memory.
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message') return
    void apiSpeakerThenSet(session.id, /* turnEnd */ false)
  })
  async function apiSpeakerThenSet(sessionId: string, turnEnd: boolean): Promise<GroupRoster | undefined> {
    const owner = await speakerForSession(sessionId)
    if (owner === undefined || owner.speaker !== 'primary') return undefined
    const roster = await getRoster(sessionId)
    if (roster === undefined) return undefined
    projectMemory(roster)
    if (turnEnd) {
      // B1.3 fix: only reset a finished plain turn (listening_user→idle).
      // Never clobber an in-progress delegate (listening_secondary) or
      // discuss (discussing) status, which set their own terminal state.
      if (roster.state.primaryStatus === 'listening_user') {
        await setPrimaryStatus(roster, 'idle')
      }
    } else {
      await setPrimaryStatus(roster, 'listening_user')
    }
    return roster
  }

  async function createGroup(primaryId: string, name: string): Promise<GroupRoster> {
    const primaryAgent = requireLivePrimary(primaryId)
    const cwd = primaryAgent.session.header.cwd ?? process.cwd()
    const stateRoot = join(cwd, config.stateDir)
    const groupName = name.trim() || '默认小组'
    const groupId = sanitizeKey(groupName) || `group-${Date.now()}`
    const state: GroupState = {
      id: groupId,
      name: groupName,
      primaryRef: {
        provider: config.primary.provider,
        model: config.primary.model,
        capability: config.primary.capability,
      },
      primarySessionId: primaryId,
      primaryStatus: 'idle',
      secondaries: [],
      createdAt: Date.now(),
      discussionTurn: 0,
      workingMemory: { summary: '', log: [] },
    }
    await createGroupDir(stateRoot, state)
    await logTranscript(stateRoot, groupId, {
      speaker: 'system',
      kind: 'system',
      content: `小组已创建：主模型 ${config.primary.model}`,
      ts: Date.now(),
    })
    for (let i = 0; i < config.secondaries.length; i += 1) {
      const spec = config.secondaries[i]!
      const ref = { provider: spec.provider, model: spec.model, capability: spec.capability }
      const secondary = await spawnSecondary(ctx, config, {
        index: i,
        spec,
        ref,
        parentSessionId: primaryId,
        signal: new AbortController().signal,
      })
      state.secondaries.push(secondary)
      await logTranscript(stateRoot, groupId, {
        speaker: 'system',
        kind: 'system',
        content: `次${i} 已加入：${ref.model}`,
        ts: Date.now(),
      })
    }
    await writeGroup(stateRoot, state)
    return { state, stateRoot, primarySessionId: primaryId }
  }

  /**
   * Fire-and-forget delegate (Phase 1.5): the primary tool call returns
   * immediately so the agent loop advances while the secondary runs in the
   * background. State transitions still happen atomically via the helper;
   * the caller does not await the subagent followup.
   */
  async function delegate(roster: GroupRoster, toIndex: number, content: string): Promise<void> {
    const secondary = roster.state.secondaries.find((s) => s.index === toIndex)
    if (secondary === undefined) throw new Error(`[group-mode] no secondary at index ${toIndex}`)
    const primary = requireLivePrimary(roster.primarySessionId)
    const seed = await buildContextSeed(roster)
    await setPrimaryStatus(roster, 'listening_secondary')
    await markWorking(roster, toIndex)
    const full = `${seed}\n\n${content}`
    // Fire-and-forget: do NOT await the followup — the tool caller will
    // have already returned with concludeTurn() so the primary loop advances.
    ctx.subagents.followup(
      primary,
      secondary.childId as SessionId,
      [{ type: 'text', text: full }],
      { source: { kind: 'plugin', plugin: 'dsh-group-mode' }, signal: new AbortController().signal },
    ).catch((err: unknown) => {
      // Log but do not propagate — the tool caller is already gone.
      console.error(`[group-mode] delegate followup to secondary ${toIndex} failed:`, err)
    }).finally(async () => {
      await markReporting(roster, toIndex)
      await markIdle(roster, toIndex)
      await logTranscript(roster.stateRoot, roster.state.id, {
        speaker: 'primary',
        to: `secondary:${toIndex}`,
        kind: 'delegate',
        content,
        ts: Date.now(),
      })
      appendMemory(roster, `[委派次${toIndex}] ${content.slice(0, 60)}`)
      appendMemory(roster, `[次${toIndex}完成委派] ${content.slice(0, 40)}`)
      await setPrimaryStatus(roster, 'idle')
    })
    // Intentionally NOT awaited — primary model turns immediately.
  }

  /**
   * Broadcast (or targeted) discuss.
   * A2: dispatches to all targets in PARALLEL via Promise.all — the primary
   * is not blocked waiting for one secondary to finish before sending to the next.
   */
  async function discuss(roster: GroupRoster, content: string, toIndex?: number): Promise<void> {
    const primary = requireLivePrimary(roster.primarySessionId)
    const targets = toIndex === undefined
      ? roster.state.secondaries
      : roster.state.secondaries.filter((s) => s.index === toIndex)
    const seed = await buildContextSeed(roster)
    await setPrimaryStatus(roster, 'discussing')
    const full = `${seed}\n\n${content}`
    const tasks = targets.map(async (secondary) => {
      await markListening(roster, secondary.index)
      try {
        await ctx.subagents.followup(
          primary,
          secondary.childId as SessionId,
          [{ type: 'text', text: full }],
          { source: { kind: 'plugin', plugin: 'dsh-group-mode' }, signal: new AbortController().signal },
        )
      } finally {
        await markReporting(roster, secondary.index)
        await markIdle(roster, secondary.index)
      }
    })
    // Fire-and-forget: do NOT await Promise.all — the tool caller returns
    // immediately with concludeTurn() so the primary loop advances.
    Promise.all(tasks)
      .catch((err: unknown) => console.error('[group-mode] discuss followups failed:', err))
      .finally(async () => {
        await setPrimaryStatus(roster, 'idle')
        await logTranscript(roster.stateRoot, roster.state.id, {
          speaker: 'primary',
          to: toIndex === undefined ? 'all' : `secondary:${toIndex}`,
          kind: 'discuss',
          content,
          ts: Date.now(),
        })
        appendMemory(roster, `[广播讨论] ${content.slice(0, 60)}`)
        appendMemory(roster, `[讨论完成] ${content.slice(0, 40)}`)
      })
    // Intentionally NOT awaited — primary model turns immediately.
  }

  /**
   * Terminate: interrupt all secondaries, drain their Activation handles to
   * truly release process resources (A0), write `'removed'` status back to
   * durable state. State directory cleanup is done by removeGroupDir (already added v13).
   */
  async function terminate(roster: GroupRoster): Promise<void> {
    const primary = requireLivePrimary(roster.primarySessionId)
    const childIds = roster.state.secondaries.map((s) => s.childId as SessionId)

    // Phase 1: stop processing current turns (fire-and-forget).
    for (const childId of childIds) {
      ctx.subagents.interrupt(childId, { kind: 'ancestor', agent: primary })
    }
    // Phase 2: truly release Activation handles — drainContinuableChildren
    // disposes the Activation immediately; interrupt alone would leave the
    // child parked and cold-resumable on the next followup (process leak).
    await ctx.subagents.drainContinuableChildren(primary, childIds)

    // Mark all secondaries removed in durable state.
    for (const sec of roster.state.secondaries) {
      sec.status = 'removed'
    }
    await setPrimaryStatus(roster, 'idle')

    await logTranscript(roster.stateRoot, roster.state.id, {
      speaker: 'system',
      kind: 'system',
      content: '小组已终止（次模型已中断并回收）',
      ts: Date.now(),
    })
    await removeGroupDir(roster.stateRoot, roster.state.id)
  }

  /**
   * Mid-task secondary swap (contract addendum). Builds a handoff summary from
   * the durable transcript (the old child's recent reports — no need to parse a
   * live response), drains the old child (A0), spawns a fresh child with the new
   * model, then injects the summary so it continues the in-flight task. The
   * group is NOT torn down; collaboration stays continuous.
   */
  async function switchSecondary(
    roster: GroupRoster,
    index: number,
    specInput: { provider: string; model: string; capability?: string; baseUrl?: string; apiKey?: string },
  ): Promise<{ oldModel: string; newModel: string }> {
    const secondary = roster.state.secondaries.find((s) => s.index === index)
    if (secondary === undefined) throw new Error(`[group-mode] no secondary at index ${index}`)
    const primary = requireLivePrimary(roster.primarySessionId)
    const oldModel = secondary.ref.model

    // 1. Handoff summary from the durable transcript (old child's recent output).
    const tail = await readTranscriptTail(roster.stateRoot, roster.state.id, config.channelContextWindow)
    const handoff = tail
      .filter((m) => m.speaker === `secondary:${index}` && (m.kind === 'report' || m.kind === 'text' || m.kind === 'reasoning'))
      .slice(-6)
      .map((m) => `- ${m.content.slice(0, 200)}`)
      .join('\n')

    // 2. Drain the old child (A0) — releases the Activation handle.
    await ctx.subagents.drainContinuableChildren(primary, [secondary.childId as SessionId])

    // 3. Spawn a fresh child with the new model.
    const spec: ModelSpec = {
      provider: specInput.provider,
      model: specInput.model,
      capability: specInput.capability ?? '',
      baseUrl: specInput.baseUrl ?? '',
      apiKey: specInput.apiKey ?? '',
    }
    const ref: ModelRef = { provider: spec.provider, model: spec.model, capability: spec.capability }
    const fresh = await spawnSecondary(ctx, config, {
      index,
      spec,
      ref,
      parentSessionId: roster.primarySessionId,
      signal: new AbortController().signal,
    })

    // 4. Keep the same index; swap the child reference.
    const entry = roster.state.secondaries.find((s) => s.index === index)!
    entry.childId = fresh.childId
    entry.ref = ref
    entry.status = 'idle'
    entry.joinedAt = Date.now()

    // 5. Inject the handoff summary so the new child continues the task.
    const seed = handoff.trim() === ''
      ? '（无既有进度可交接，按新任务处理）'
      : `【交接】上一任次${index} 的进度摘要：\n${handoff}\n请基于以上继续当前任务。`
    await ctx.subagents.followup(
      primary,
      fresh.childId as SessionId,
      [{ type: 'text', text: seed }],
      { source: { kind: 'plugin', plugin: 'dsh-group-mode' }, signal: new AbortController().signal },
    )

    await logTranscript(roster.stateRoot, roster.state.id, {
      speaker: 'system',
      kind: 'system',
      content: `🔄 次${index} 切换：${oldModel} → ${spec.model}（交接摘要已注入）`,
      ts: Date.now(),
    })
    await writeGroup(roster.stateRoot, roster.state)
    return { oldModel, newModel: spec.model }
  }

  function status(roster: GroupRoster): string {
    const p = roster.state.primaryStatus
    const lines = [
      `小组「${roster.state.name}」`,
      `主模型：${roster.state.primaryRef.model} [${PRIMARY_STATUS_LABEL[p] ?? p}]`,
      `轮次：${roster.state.discussionTurn}`,
    ]
    for (const secondary of roster.state.secondaries) {
      lines.push(`次${secondary.index}：${secondary.ref.model} [${SECONDARY_STATUS_LABEL[secondary.status] ?? secondary.status}]`)
    }
    const open = registry.listOpen()
    if (open.length > 0) {
      lines.push('未决冲突：')
      for (const conflict of open) {
        lines.push(`  ${conflict.id} — ${conflict.resource}（${conflict.requester} ↔ ${conflict.holder}）`)
      }
    }
    // Phase 2.5: surface the durable working memory so the operator can verify
    // what the primary actually "remembers" between turns.
    lines.push('—— 主模型工作记忆 ——')
    lines.push(renderWorkingMemory(roster))
    return lines.join('\n')
  }

  async function resolveConflict(
    roster: GroupRoster,
    conflictId: string,
    whoYields: 'requester' | 'holder',
    reason?: string,
  ): Promise<ConflictRecord | undefined> {
    const record = registry.resolve(conflictId, { whoYields, reason })
    if (record === undefined) return undefined
    const yielding = whoYields === 'requester' ? record.requester : record.holder
    await logTranscript(roster.stateRoot, roster.state.id, {
      speaker: 'system',
      kind: 'system',
      content: `⚖️ 主模型仲裁：冲突 ${record.id}（资源 "${record.resource}"）由 ${yielding} 让步，状态 → ${record.status}${reason !== undefined ? `。理由：${reason}` : ''}`,
      ts: Date.now(),
    })
    return record
  }

  async function finalize(roster: GroupRoster, content: string): Promise<{ finalTurn: number }> {
    const trimmed = content.trim()
    if (trimmed === '') throw new Error('[group-mode] final content must not be empty')
    await setPrimaryStatus(roster, 'executing')
    roster.state.discussionTurn += 1
    const turn = roster.state.discussionTurn
    await logTranscript(roster.stateRoot, roster.state.id, {
      speaker: 'primary',
      kind: 'final',
      content: trimmed,
      turn,
      ts: Date.now(),
    })
    await writeGroup(roster.stateRoot, roster.state)
    await setPrimaryStatus(roster, 'idle')
    return { finalTurn: turn }
  }

  return {
    resolveStateRoots: roots,
    getRoster,
    createGroup,
    delegate,
    discuss,
    terminate,
    setPrimaryStatus,
    switchSecondary,
    status,
    speakerForSession,
    resolveConflict,
    finalize,
  }
}
