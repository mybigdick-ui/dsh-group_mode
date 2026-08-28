/**
 * Shared pure types for dsh-group-mode.
 *
 * Imported by BOTH the host plane (snapshot.ts) and the client bundle
 * (activity-monitor.ts, GroupChat.tsx). Deliberately free of any `node:` or
 * `cordis` imports so the client tsconfig (which excludes `src/` host files)
 * can include this one file directly.
 *
 * @module dsh-group-mode/event-types
 */

/** A model identity. Distinct models are the whole point of group mode. */
export interface ModelRef {
  provider: string
  model: string
  /** Capability label (e.g. "深度推理"), UI-only, never used for routing. */
  capability?: string
}

/** Who is speaking in the group chat. `system` covers plugin/join notices. */
export type GroupSpeaker = 'user' | 'primary' | 'system' | `secondary:${number}`

/** Kind of a group-chat utterance (contract §5.1). */
export type GroupMessageKind =
  | 'reasoning' // model thinking/reasoning shard (from assistant/chunk)
  | 'text' // plain utterance directed at the group
  | 'delegate' // primary -> secondary: task delegation
  | 'report' // secondary -> primary: progress/result report
  | 'discuss' // model <-> model: free discussion
  | 'final' // primary -> user: final submission
  | 'system' // system note (e.g. "secondary B joined")

/** The unified chat record the UI consumes (contract §5.1). */
export interface GroupMessage {
  speaker: GroupSpeaker
  to?: GroupSpeaker | 'all'
  kind: GroupMessageKind
  content: string
  turn?: number
  step?: number
  ts: number
}

/** A single group as surfaced to the polling client. */
export interface GroupActivity {
  id: string
  name: string
  /** The primary's durable session id (used by the client terminate button). */
  primarySessionId: string
  primary: ModelRef
  /** Primary status label key (idle / listening_user / executing / listening_secondary / discussing). */
  primaryStatus?: string
  secondaries: Array<{ index: number; ref: ModelRef; status: string }>
  discussionTurn: number
  /** Most recent transcript records (oldest first), capped by the server. */
  transcriptTail: GroupMessage[]
}

/** Payload of GET /plugins/dsh-group-mode/transcript. */
export interface GroupSnapshot {
  groups: GroupActivity[]
}

/** Visual role bucket for CSS. */
export type SpeakerRole = 'user' | 'primary' | 'secondary' | 'system'

/**
 * Human-readable Chinese labels for the fine-grained status machine
 * (contract addendum: status indicators). Pure (no node imports) so the
 * web client can render them directly.
 */
export const PRIMARY_STATUS_LABEL: Record<string, string> = {
  idle: '闲',
  listening_user: '听取用户',
  executing: '忙',
  listening_secondary: '听取次模型',
  discussing: '讨论中',
}

export const SECONDARY_STATUS_LABEL: Record<string, string> = {
  idle: '闲',
  working: '忙',
  listening: '听取中',
  reporting: '回传中',
  blocked: '受阻',
  removed: '已移除',
}

/** A computed speaker label carrying MODEL IDENTITY. */
export interface SpeakerLabel {
  title: string
  subtitle?: string
  role: SpeakerRole
}

/**
 * Resolve a speaker's model-identity label from a group activity snapshot.
 * Pure (no node imports) so the client bundle can use it directly. This is
 * the UI-side mirror of host `channel.speakerLabel` — both honour contract
 * §14 (label by model identity, never by avatar role).
 */
export function speakerLabelFromActivity(activity: GroupActivity, speaker: GroupSpeaker): SpeakerLabel {
  if (speaker === 'user') return { title: '用户', role: 'user' }
  if (speaker === 'system') return { title: '系统', role: 'system' }
  if (speaker === 'primary') {
    return { title: `主 · ${activity.primary.model}`, subtitle: activity.primary.capability, role: 'primary' }
  }
  const index = Number(speaker.slice('secondary:'.length))
  const secondary = activity.secondaries.find((s) => s.index === index)
  if (secondary === undefined) return { title: speaker, role: 'secondary' }
  return { title: `次${index} · ${secondary.ref.model}`, subtitle: secondary.ref.capability, role: 'secondary' }
}
