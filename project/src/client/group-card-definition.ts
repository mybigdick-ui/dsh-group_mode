/**
 * Group conversation card: a compact in-conversation summary shown when a
 * group is created — the group name, the model lineup (primary + secondaries
 * by MODEL IDENTITY), the latest transcript lines, and a terminate button.
 *
 * The fold anchors to the harness's durable first-party `tool/call` +
 * `tool/result` records for `group_create` (no out-of-repo session event
 * type), so the card survives restarts. The live lineup/transcript is resolved
 * by polling the shared snapshot store (activity-monitor).
 *
 * @module dsh-group-mode/client/card
 */

import type {
  ChatConversationViewNode, ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-runtime/client'
// Module-loading imports: the declaration merges below extend modules that
// must be present in the program — a type-only import both loads them and is
// erased from the bundle.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-session/types'

/** Final keyed Chat payload for the group summary card. */
export interface GroupCardData {
  readonly groupId: string
  /** The primary session that owns this group (card follows it). */
  readonly primarySessionId: string
  readonly groupName: string
  readonly secondaries: readonly { index: number; model: string; capability?: string }[]
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ChatNodeDataMap {
    /** Compact group summary card anchoring the conversation. */
    'group-mode': GroupCardData
  }
}

/** Folded group record (the node's business state). */
export interface GroupNodeState {
  readonly groupId: string
  readonly name: string
  readonly accepted: boolean
}

/**
 * Parse the only create-call fields the card owns. The groupId derivation
 * mirrors the HOST `sanitizeKey` (Unicode-aware, CJK survives) so the card's
 * initial lookup matches the durable group id on disk — unlike the reference
 * implementation's ASCII-only fold, which silently mismatches CJK names.
 */
export function parseGroupCreateArgs(value: string): { groupId: string; name: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || !('name' in parsed) || typeof parsed.name !== 'string') {
      return undefined
    }
    const name = parsed.name.trim()
    if (name === '') return undefined
    const cleaned = name.normalize('NFC').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
    return { groupId: cleaned === '' ? 'group' : cleaned, name }
  } catch {
    return undefined
  }
}

/** Durable first-party tool events folded into one keyed Chat node. */
export const groupCardDefinition: ConversationNodeDefinition<GroupNodeState> = {
  kind: 'group-mode',
  target: 'chat',
  match: (event) => {
    if (event.type === 'tool/call' && event.data.name === 'group_create') {
      return parseGroupCreateArgs(event.data.arguments) === undefined
        ? null
        : { id: String(event.data.callId), role: 'start' }
    }
    if (event.type === 'tool/result' && event.data.message.source.kind === 'tool') {
      return { id: String(event.data.message.source.callId), role: 'update' }
    }
    return null
  },
  start: (context, match) => {
    if (match.event.type !== 'tool/call') {
      throw new Error('group-mode card start requires group_create tool/call')
    }
    const parsed = parseGroupCreateArgs(match.event.data.arguments)
    if (parsed === undefined) throw new Error('group-mode card start requires valid create arguments')
    return { ...parsed, accepted: false }
  },
  update: (context, match) => {
    if (match.event.type !== 'tool/result') return context.state
    const failed = match.event.data.error !== undefined
      || match.event.data.message.content.some((block) => block.type === 'tool-result' && block.isError === true)
    if (failed) return context.state
    return { ...context.state, accepted: true }
  },
  buildViewNode: (context: ConversationNodeContext<GroupNodeState>): ChatConversationViewNode | null => {
    if (context.start === undefined) return null
    const state = context.state as GroupNodeState
    if (!state.accepted) return null
    return {
      key: context.key,
      kind: 'group-mode',
      id: context.id,
      target: 'chat',
      anchorSeq: context.start.event.seq,
      location: context.start.location,
      visibility: 'visible',
      data: {
        groupId: state.groupId,
        primarySessionId: '',
        groupName: state.name,
        secondaries: [],
      },
    }
  },
}
