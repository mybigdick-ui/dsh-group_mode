/**
 * The `/group` slash command plus the plain-text gesture boundary (for
 * surfaces without command adjudication, e.g. headless CLI). Both activate
 * group mode by injecting the primary with the activation directive.
 *
 * @module dsh-group-mode/command
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'

export const GROUP_COMMAND = 'group'

/**
 * The `/group` gesture is a plugin-owned message source. `MessageSourceMap`
 * is merge-extensible; augmenting it makes `kind: 'group-command'` a first
 * class source (same pattern as the reference `agent-teams-command`).
 */
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'group-command': {
      readonly kind: 'group-command'
      /** The user-supplied goal text (absent when the gesture was bare). */
      readonly goal?: string
    }
  }
}

/** Register the `/group` slash command. */
export function registerGroupCommand(ctx: Context): void {
  ctx.effect(() => ctx.commands.register({
    name: GROUP_COMMAND,
    description: 'run the current goal in group mode (multi-model collaboration)',
    input: { hint: '<goal — what the group should accomplish>' },
    handler(invocation: CommandInvocation): CommandResult {
      const goal = invocation.rawInput.trim()
      if (goal === '') {
        return { kind: 'error', text: `Usage: /${GROUP_COMMAND} <goal — what the group should accomplish>` }
      }
      invocation.agent.followup(createUserMessage({
        content: [{ type: 'text', text: `/${GROUP_COMMAND} ${invocation.rawInput}` }],
        source: { kind: 'user' },
      }))
      return { kind: 'success', text: `Group mode activated — the primary will orchestrate: ${goal}` }
    },
  }), 'group-mode: slash command')
}

/**
 * Install the `agent/pre-step` gesture boundary: a claimed user message
 * starting with `/group` gains the deterministic activation directive appended
 * after every other injection, closest to the model's answer.
 */
export function installGroupGestureBoundary(ctx: Context): void {
  ctx.on('agent/pre-step', async (
    { messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const goal = invokedGroupGoal(messages)
    if (goal === undefined) return decision
    signal.throwIfAborted()
    const activation = createUserMessage({
      content: [{ type: 'text', text: buildActivationDirective(goal) }],
      source: { kind: 'group-command', ...goal === '' ? {} : { goal } },
    })
    return { kind: 'enter', messages: [...decision.messages, activation] }
  })
}

/** Find a user message beginning with `/group`; return its goal text. */
function invokedGroupGoal(messages: unknown[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as { content?: Array<{ type?: string; text?: string }>; role?: string } | undefined
    const first = message?.content?.[0]
    if (first?.type === 'text' && typeof first.text === 'string') {
      const match = /^\s*\/group\b\s*(.*)$/s.exec(first.text)
      if (match !== null) return match[1]?.trim() ?? ''
    }
  }
  return undefined
}

/** Build the deterministic directive the primary sees after `/group`. */
function buildActivationDirective(goal: string): string {
  const goalLine = goal === '' ? '' : `目标：${goal}\n`
  return [
    '[group-mode 激活]',
    goalLine,
    '你已进入小组模式。若尚未建立小组，先调用 group_create 建立（主模型=你，次模型=配置里的 distinct 模型）。',
    '随后按 group:policy 协议，把子任务按模型能力委派给次模型（group_delegate），必要时发起模型间讨论（group_discuss）。',
    '群聊全程对用户全透明；你只需专注编排与终审。',
  ].join('\n')
}
