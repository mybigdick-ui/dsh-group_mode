/**
 * GroupChannel — the host-side facade the controller uses to append transcript
 * records and label speakers by MODEL IDENTITY (never by avatar role).
 *
 * In group mode every speaker is a *different model*; the UI must render that
 * identity (e.g. "主 · deepseek-chat", "次0 · deepseek-reasoner"), with the
 * capability as a subtitle. This is the hard constraint from contract §14.
 *
 * @module dsh-group-mode/channel
 */
import { appendTranscript, readTranscript, withGroupLock } from './state.ts'
import type { GroupMessage, GroupSpeaker, ModelRef, SpeakerLabel } from './event-types.ts'
import type { GroupState } from './types.ts'

/** Resolve a speaker's model-identity label from the live group state. */
export function speakerLabel(state: GroupState, speaker: GroupSpeaker): SpeakerLabel {
  if (speaker === 'user') return { title: '用户', role: 'user' }
  if (speaker === 'system') return { title: '系统', role: 'system' }
  if (speaker === 'primary') {
    const ref = state.primaryRef
    return { title: `主 · ${ref.model}`, subtitle: ref.capability, role: 'primary' }
  }
  const index = Number(speaker.slice('secondary:'.length))
  const secondary = state.secondaries.find((s) => s.index === index)
  if (secondary === undefined) return { title: speaker, role: 'secondary' }
  return { title: `次${index} · ${secondary.ref.model}`, subtitle: secondary.ref.capability, role: 'secondary' }
}

/** Build a {@link ModelRef} from a config spec. */
export function refFromSpec(spec: { provider: string; model: string; capability?: string }): ModelRef {
  return { provider: spec.provider, model: spec.model, capability: spec.capability }
}

/** Append a transcript record under the group lock. */
export async function logTranscript(stateRoot: string, groupId: string, message: GroupMessage): Promise<void> {
  await withGroupLock(`transcript:${stateRoot}:${groupId}`, () => appendTranscript(stateRoot, groupId, message))
}

/** Read the most recent `limit` transcript records (oldest first). */
export async function readTranscriptTail(stateRoot: string, groupId: string, limit = 200): Promise<GroupMessage[]> {
  return readTranscript(stateRoot, groupId, { limit })
}
