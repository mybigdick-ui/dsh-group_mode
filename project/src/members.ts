/**
 * Secondary spawning for dsh-group-mode.
 *
 * A secondary is a durable continuable subagent bound to an EXPLICIT, distinct
 * model via `agentOptions:{ provider, model }`. This is the single most
 * important divergence from `dsh-agent-teams`, whose members *default-snapshot*
 * the captain's provider/model. We forbid that: a missing model is a load-time
 * error (see config.validateGroupConfig), and at spawn time the model comes
 * solely from the configured ModelSpec.
 *
 * @module dsh-group-mode/members
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { GroupModeConfig, ModelSpec } from './config.ts'
import type { ModelRef } from './event-types.ts'
import type { SecondaryState } from './types.ts'
import { hasIndependentRoute, secondaryRoute } from './adapter.ts'

/**
 * Spawn ONE secondary subagent.
 *
 * @returns the durable {@link SecondaryState} (incl. the assigned childId).
 */
export async function spawnSecondary(
  ctx: Context,
  config: GroupModeConfig,
  opts: {
    index: number
    /** Full model spec (host-only; carries baseUrl/apiKey). */
    spec: ModelSpec
    /** Display ref (no secrets), e.g. for labels. */
    ref: ModelRef
    parentSessionId: string
    signal: AbortSignal
  },
): Promise<SecondaryState> {
  // `startContinuable` requires the LIVE parent Agent object (the primary) —
  // the session id alone is not an authority credential.
  const parent = ctx.agents.get(opts.parentSessionId as SessionId)
  if (parent === undefined) {
    throw new Error(`[group-mode] primary agent ${opts.parentSessionId} is not live; cannot spawn secondary ${opts.index}`)
  }
  // Model routing: an independently-configured model uses OUR adapter route
  // (its own baseUrl/apiKey); otherwise fall back to the spec's provider.
  const provider = hasIndependentRoute(opts.spec) ? secondaryRoute(opts.index) : opts.spec.provider
  const persona = secondaryPersona(opts.ref)
  let childId: string
  try {
    const result = await ctx.subagents.startContinuable({
      provider: config.groupProvider,
      label: `次${opts.index} · ${opts.ref.model}`,
      request: {
        // `prompt` is the child's initial user message: a ContentBlock[].
        prompt: [{ type: 'text', text: persona }],
        parent,
        persona,
        toolFilter: { deny: [] },
        // EXPLICIT model binding — never inherited from the primary.
        agentOptions: { provider, model: opts.spec.model },
        maxDepth: config.maxDepth,
      },
      signal: opts.signal,
    })
    childId = result.childId
  } catch (error) {
    // Provider registration can race concurrent plugin activation; surface an
    // actionable message rather than a cryptic stack.
    throw new Error(
      `[group-mode] failed to spawn secondary ${opts.index} (${opts.spec.provider}/${opts.spec.model}): ${String(error)}`,
    )
  }
  return {
    childId,
    index: opts.index,
    ref: opts.ref,
    status: 'idle',
    joinedAt: Date.now(),
  }
}

/**
 * Persona for a secondary. It must declare ITS OWN MODEL IDENTITY (contract
 * §14.2): it is a different model collaborating by capability, not a role hat
 * on the primary. It only listens to the primary's GroupChannel delegations.
 *
 * B3: instructs the secondary to return a concise conclusion summary (≤5 lines)
 * as the primary reply, with details deferred until asked — this keeps the
 * primary's context window uncluttered when aggregating multiple secondary reports.
 */
function secondaryPersona(ref: ModelRef): string {
  const capability = ref.capability ? `（能力：${ref.capability}）` : ''
  return [
    `你是小组模式（Group Mode）中的「次模型」，身份是模型 ${ref.model}${capability}。`,
    `你与「主模型」是不同模型，协作基于模型能力边界，而非同一模型内的角色扮演。`,
    `你只接收主模型经 GroupChannel 投递的委派（delegate）与讨论（discuss）消息；绝不订阅用户消息。`,
    `收到委派后独立完成任务，并通过 report / discuss 回传结果与进展。`,
    `回传格式要求：先给 ≤5 行的结论摘要（直接回答问题/给出最终答案），再附必要细节或计算过程；主模型会整合多条次模型的摘要，避免冗余重复。`,
  ].join('\n')
}
