/**
 * Host-plane types for dsh-group-mode. Imports the pure shared types from
 * {@link ./event-types}.
 *
 * @module dsh-group-mode/types
 */
import type { GroupSpeaker, ModelRef } from './event-types.ts'
import type { ConflictRecord } from './conflict.ts'

/** Lifecycle status of a spawned secondary agent. */
export type SecondaryStatus =
  | 'idle' // 闲：待命
  | 'working' // 忙：执行委派任务中
  | 'listening' // 听取中：正在处理广播/讨论输入
  | 'reporting' // 回传中：向主模型发送结果
  | 'blocked' // 受阻：遇难题/错误，等待与同伴协商
  | 'removed' // 已移除（terminate 或中途切换）

/** Lifecycle status of the primary (host) agent, self-managed by the plugin. */
export type PrimaryStatus =
  | 'idle' // 闲：无任务
  | 'listening_user' // 听取用户：正在分析用户发言
  | 'executing' // 忙：主模型自身执行/推理/工具
  | 'listening_secondary' // 听取次模型：正在接收某次模型回传
  | 'discussing' // 讨论中：正在与次模型群聊/广播

/** Durable record of one secondary (spawned subagent). */
export interface SecondaryState {
  /** Child session id returned by `ctx.subagents.startContinuable`. */
  childId: string
  index: number
  ref: ModelRef
  status: SecondaryStatus
  joinedAt: number
}

/**
 * Durable primary working memory (Phase 2.5).
 *
 * Two tiers keep the injected context meaningful over long sessions:
 * - `summary`: long-term key facts / decisions, produced by rule-based
 *   compaction of older activity lines (no LLM call, zero latency/cost).
 * - `log`: recent activity lines (delegation intent + completion markers).
 * Stored on disk inside `GroupState` so it survives server restarts and stays
 * per-group (the old plugin-scope `memoryLog` single-instance bled across groups
 * and was lost on restart).
 */
export interface GroupWorkingMemory {
  /** Long-term key facts / decisions, produced by rule-based compaction. */
  summary: string
  /** Recent activity lines (delegation intent + completion markers). */
  log: string[]
}

/** Durable group record at `<workspace>/<stateDir>/<groupId>/group.json`. */
export interface GroupState {
  id: string
  name: string
  primaryRef: ModelRef
  /** Session id of the primary (the user-facing root agent). */
  primarySessionId: string
  /** Self-managed primary status machine (see PrimaryStatus). */
  primaryStatus: PrimaryStatus
  secondaries: SecondaryState[]
  createdAt: number
  discussionTurn: number
  /** Durable primary working memory (Phase 2.5); absent in pre-2.5 groups. */
  workingMemory?: GroupWorkingMemory
}

/** In-memory roster of an active group within one process. */
export interface GroupRoster {
  state: GroupState
  /** Resolved state root (workspace/<stateDir>) for this group. */
  stateRoot: string
  /** The primary's live session id. */
  primarySessionId: string
}

/** Resolved workspace + its group state root. */
export interface WorkspaceRoot {
  workspace: string
  stateRoot: string
}

/** Speaker attribution for one session: which group + which speaker it is. */
export interface SessionSpeaker {
  stateRoot: string
  groupId: string
  speaker: GroupSpeaker
}

/**
 * The controller surface the host tools/commands drive. Implemented once in
 * {@link ../index} and shared with tools.ts / command.ts so they never touch
 * ctx.subagents / ctx.agents directly.
 */
export interface GroupApi {
  /** All workspace state roots for the configured stateDir. */
  resolveStateRoots(): WorkspaceRoot[]
  /** Active group for a primary session, or undefined. */
  getRoster(primarySessionId: string): Promise<GroupRoster | undefined>
  /** Create a group: durable record + spawn every configured secondary. */
  createGroup(primarySessionId: string, name: string): Promise<GroupRoster>
  /** Primary -> one secondary: task delegation. */
  delegate(roster: GroupRoster, toIndex: number, content: string): Promise<void>
  /** Primary <-> secondary(s): free discussion (broadcast when toIndex omitted). */
  discuss(roster: GroupRoster, content: string, toIndex?: number): Promise<void>
  /** Interrupt all secondaries (full group kill). */
  terminate(roster: GroupRoster): Promise<void>
  /** Update the self-managed primary status machine. */
  setPrimaryStatus(roster: GroupRoster, status: PrimaryStatus): Promise<void>
  /**
   * Mid-task secondary swap (contract addendum): ask the old child for a
   * handoff summary, drain it, spawn a fresh child with the new model, and
   * inject the summary so it continues the in-flight task.
   */
  switchSecondary(
    roster: GroupRoster,
    index: number,
    spec: { provider: string; model: string; capability?: string; baseUrl?: string; apiKey?: string },
  ): Promise<{ oldModel: string; newModel: string }>
  /** Human-readable summary for the status tool. */
  status(roster: GroupRoster): string
  /**
   * Resolve which group + speaker a session belongs to (primary session id or
   * a secondary's durable child id). Used by the transcript recorder to
   * attribute reasoning/text streams by model identity.
   */
  speakerForSession(sessionId: string): Promise<SessionSpeaker | undefined>
  /**
   * Primary-only arbitration (contract §9): settle an open resource conflict.
   * Returns the settled record (undefined when the id is unknown/settled) and
   * logs the decision to the group transcript.
   */
  resolveConflict(
    roster: GroupRoster,
    conflictId: string,
    whoYields: 'requester' | 'holder',
    reason?: string,
  ): Promise<ConflictRecord | undefined>
  /**
   * Primary-only final submission (contract §5.1 `final` / §12 Phase 5):
   * records the primary's final answer as a `final` transcript bubble and
   * advances the discussion turn.
   */
  finalize(roster: GroupRoster, content: string): Promise<{ finalTurn: number }>
}
