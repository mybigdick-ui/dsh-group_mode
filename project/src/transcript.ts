/**
 * Transcript recorder — the host-side bridge between the harness's durable
 * session event stream and the group-chat transcript (contract §13.3).
 *
 * For every session that belongs to a group (the primary's session or a
 * secondary's durable child id), `assistant/chunk` deltas (reasoning + text)
 * are buffered and flushed into `transcript.jsonl` at `assistant/message`,
 * attributed by MODEL IDENTITY. User messages on the primary session also
 * enter the log so the group chat shows the full conversation.
 *
 * The event listener is registered once on the plugin context; `session/event`
 * is a scope-filtered emit whose handler receives `(session, event)` — the
 * session id is the speaker attribution key.
 *
 * @module dsh-group-mode/transcript
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-llm'
import { logTranscript } from './channel.ts'
import type { GroupApi } from './types.ts'
import type { GroupMessage, GroupSpeaker } from './event-types.ts'

/** In-flight stream buffer for one session. */
interface PendingStream {
  turn?: number
  step?: number
  reasoning: string
  text: string
}

/** Minimal text-block shape (UserMessage/AssistantMessage content). */
interface TextBlockLike {
  type?: string
  text?: string
}

/**
 * Register the `session/event` recorder. Idempotent per apply; call once in
 * {@link ../index} after the controller is built.
 */
export function installTranscriptRecorder(ctx: Context, api: GroupApi): void {
  const pending = new Map<string, PendingStream>()

  ctx.on('session/event', (session, event) => {
    // Sessions outside any group are not transcribed; unknown sessions are a
    // cheap no-op after the first (cached) lookup.
    void api.speakerForSession(session.id).then((owner) => {
      if (owner === undefined) return

      if (event.type === 'assistant/chunk') {
        const { turn, step, chunk } = event.data
        const stream = pending.get(session.id) ?? { reasoning: '', text: '' }
        stream.turn = turn
        stream.step = step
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
        // Only the primary session carries user messages.
        if (owner.speaker !== 'primary') return
        const text = extractTextBlocks(event.data.content)
        if (text === '') return
        void logTranscript(owner.stateRoot, owner.groupId, {
          speaker: 'user',
          kind: 'text',
          content: text,
          ts: Date.now(),
        })
      }
    })
  })

  /** Flush one session's buffered reasoning/text into the transcript. */
  function flush(sessionId: string, stateRoot: string, groupId: string, speaker: GroupSpeaker): void {
    const stream = pending.get(sessionId)
    const records: GroupMessage[] = []
    if (stream !== undefined) {
      if (stream.reasoning.trim() !== '') {
        records.push({
          speaker,
          kind: 'reasoning',
          content: stream.reasoning,
          turn: stream.turn,
          step: stream.step,
          ts: Date.now(),
        })
      }
      if (stream.text.trim() !== '') {
        records.push({
          speaker,
          kind: speaker === 'primary' ? 'text' : 'report',
          content: stream.text,
          turn: stream.turn,
          step: stream.step,
          ts: Date.now(),
        })
      }
      pending.delete(sessionId)
    }
    for (const record of records) {
      void logTranscript(stateRoot, groupId, record)
    }
  }
}

/** Concatenate the text blocks of a message content array. */
function extractTextBlocks(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return (content as TextBlockLike[])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
    .trim()
}
