/**
 * Best-effort `group/*` session-event emitters.
 *
 * NOTE: These are intentionally NO-OP. Writing to ctx.get('session') via
 * session.append() advances the session's internal seq counter for custom
 * event types that DSH silently drops (KNOWN_SESSION_EVENT_TYPES gate). The
 * counter advancement without corresponding file writes creates seq gaps in
 * session.jsonl, corrupting the log. The authoritative group-chat data lives
 * in transcript.jsonl; no session.append calls are needed.
 *
 * @module dsh-group-mode/events
 */
import type { Context } from '@deepseek-ai/cordis'
import type { GroupMessage } from './event-types.ts'

/** No-op: do NOT call session.append() — it corrupts seq numbers. */
export function emitGroupEvent(_ctx: Context, _type: string, _data: unknown): void {
  // Intentionally empty. See module doc.
}

/** Convenience: emit a `group/message` record. */
export function emitGroupMessage(_ctx: Context, _message: GroupMessage): void {
  // No-op — see emitGroupEvent.
}
