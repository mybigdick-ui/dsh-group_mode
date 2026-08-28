/**
 * Host-side conflict interception (contract §9).
 *
 * Hooks the scope-filtered `tools/pre-execute` waterfall: when a SECONDARY
 * calls a file-mutating tool on a resource another speaker holds, the call is
 * DENIED with an instructive reason (the secondary sees it and can defer or do
 * other work) and an open conflict is recorded to the group transcript for the
 * primary to arbitrate via `group_resolve_conflict`. The lock covers the tool
 * call's lifetime and is released at `tools/post-execute`.
 *
 * The primary itself is never blocked — it is the arbiter.
 *
 * @module dsh-group-mode/resolver
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type { ConflictRegistry } from './conflict.ts'
import type { GroupApi } from './types.ts'
import { logTranscript } from './channel.ts'

/** tool-fs surface: tools that mutate a file resource. */
const FILE_MUTATORS = new Set(['write', 'edit', 'write_image'])

/** Extract the file resource a tool call targets, if any. */
function resourceOf(name: string, args: unknown): string | undefined {
  if (!FILE_MUTATORS.has(name)) return undefined
  if (typeof args !== 'object' || args === null) return undefined
  const record = args as Record<string, unknown>
  const candidate = record['path'] ?? record['file_path'] ?? record['target']
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : undefined
}

/**
 * Install the resolver. Call once in {@link ../index} after the controller is
 * built (the registry is shared with the controller's resolveConflict).
 */
export function installConflictResolver(ctx: Context, api: GroupApi, registry: ConflictRegistry): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const caller = exec.agent
    if (caller === undefined) return next()
    const owner = await api.speakerForSession(caller.id)
    // Only group secondaries are policed; the primary is the arbiter.
    if (owner === undefined || owner.speaker === 'primary') return next()
    const resource = resourceOf(exec.name, exec.arguments)
    if (resource === undefined) return next()

    const attempt = registry.tryAcquire(resource, owner.speaker)
    if (attempt.ok) return next()

    const { conflict } = attempt
    await logTranscript(owner.stateRoot, owner.groupId, {
      speaker: 'system',
      kind: 'system',
      content: `⚠️ 资源冲突：${owner.speaker} 尝试写入 "${resource}"，但资源正被 ${conflict.holder} 占用（conflict ${conflict.id}）。调用已拒绝，等待主模型仲裁。`,
      ts: Date.now(),
    })
    return {
      kind: 'deny',
      reason: `资源 "${resource}" 正被 ${conflict.holder} 占用（冲突 ${conflict.id}）。`
        + '请等待主模型用 group_resolve_conflict 仲裁后重试，或先推进不冲突的任务。',
    }
  })

  ctx.on('tools/post-execute', (exec, _result, next) => {
    const resource = resourceOf(exec.name, exec.arguments)
    if (resource !== undefined) {
      // Best-effort release once the (possibly secondary) call settles.
      const caller = exec.agent
      if (caller !== undefined) {
        void api.speakerForSession(caller.id).then((owner) => {
          if (owner !== undefined) registry.release(resource, owner.speaker)
        })
      }
    }
    return next()
  })
}
