/**
 * dsh-group-mode tools: `group_create`, `group_delegate`, `group_discuss`,
 * `group_terminate`, `group_status`. Registered into the shared `tools`
 * registry; the primary model drives them through natural language.
 *
 * None of these tools render UI or touch ctx.subagents directly — they call
 * the {@link GroupApi} controller (implemented in index.ts), which owns all
 * subagent/transcript wiring.
 *
 * @module dsh-group-mode/tools
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { GroupModeConfig } from './config.ts'
import type { GroupApi } from './types.ts'

/** Resolve the calling agent's session id (the primary). */
function primaryIdOf(exec: ToolRunContext): SessionId {
  if (!exec.agent) {
    throw new Error('group_* tools require a calling agent (exec.agent was undefined)')
  }
  return exec.agent.id as SessionId
}

/** Register every `group_*` tool. */
export function registerGroupTools(ctx: Context, _config: GroupModeConfig, api: GroupApi): void {
  ctx.tools.register(defineTool({
    name: 'group_create',
    description: 'Create a group: you (the calling agent) become the primary. Spawns every configured secondary as a DISTINCT model. Returns the group id.',
    parameters: {
      name: { type: 'string', required: true, description: 'Name for the group (used as its stable id).' },
      goal: { type: 'string', description: 'The goal the group will work on.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          group_id: { type: 'string', required: true },
          primary: { type: 'string', required: true },
          secondaries: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: `Group "${value.group_id}" created. Primary ${value.primary}; secondaries: ${value.secondaries.join(', ') || 'none'}.`,
      }],
    },
    async execute(args, exec) {
      const roster = await api.createGroup(primaryIdOf(exec), args.name)
      return {
        group_id: roster.state.id,
        primary: roster.state.primaryRef.model,
        secondaries: roster.state.secondaries.map((m) => `次${m.index}:${m.ref.model}`),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_delegate',
    description: 'Delegate a task to one secondary by index (0-based). The secondary works a full turn and reports back. Primary-only.',
    parameters: {
      to_index: { type: 'number', required: true, description: 'Secondary index (0-based).' },
      content: { type: 'string', required: true, description: 'The delegation instruction.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { delegated_to: { type: 'string', required: true } },
      },
      render: (args, value) => [{ type: 'text', text: `Delegated to ${value.delegated_to}.` }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) throw new Error('[group-mode] no active group — call group_create first')
      // Phase 1.5: non-blocking delegate. Mark the turn complete so the primary
      // model's agent loop advances immediately while the secondary runs in
      // the background. The tool result still carries the delegation info.
      // NOTE: `concludeTurn` is a dsh runtime internal API (ToolExecutionSuccess).
      // If its signature or semantics change upstream, the fire-and-forget pattern
      // will silently stop working — the tool will return early but the loop will
      // not advance. Watch for this if upgrading dsh beyond rc.8.
      exec.concludeTurn()
      api.delegate(roster, args.to_index, args.content)
      const sec = roster.state.secondaries.find((s) => s.index === args.to_index)
      return { delegated_to: sec ? `次${sec.index}:${sec.ref.model}` : `次${args.to_index}` }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_discuss',
    description: 'Open a free discussion message to a secondary. Omit to_index to broadcast to all secondaries.',
    parameters: {
      content: { type: 'string', required: true, description: 'Discussion content.' },
      to_index: { type: 'number', description: 'Optional secondary index; omit to broadcast.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { sent_to: { type: 'string', required: true } },
      },
      render: (args, value) => [{ type: 'text', text: `Discuss sent to ${value.sent_to}.` }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) throw new Error('[group-mode] no active group — call group_create first')
      exec.concludeTurn()
      api.discuss(roster, args.content, args.to_index)
      return { sent_to: args.to_index === undefined ? 'all secondaries' : `次${args.to_index}` }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_terminate',
    description: 'Terminate the group: interrupt all secondaries. (The UI terminate button additionally cancels the primary.)',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { terminated: { type: 'boolean', required: true } },
      },
      render: (args, value) => [{ type: 'text', text: value.terminated ? 'Group terminated.' : 'No active group.' }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) return { terminated: false }
      await api.terminate(roster)
      return { terminated: true }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_status',
    description: 'Show the current group lineup, status, and any open resource conflicts.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { summary: { type: 'string', required: true } },
      },
      render: (args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) throw new Error('[group-mode] no active group — call group_create first')
      return { summary: api.status(roster) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_resolve_conflict',
    description: 'Primary-only. Resolve an OPEN resource conflict between two secondaries (contract §9). who_yields: "requester" = the blocked speaker defers and retries later; "holder" = the lock owner hands the resource to the requester.',
    parameters: {
      conflict_id: { type: 'string', required: true, description: 'The open conflict id (see group_status / transcript ⚠️ records).' },
      who_yields: { type: 'string', required: true, description: '"requester" or "holder".' },
      reason: { type: 'string', description: 'Optional arbitration note (recorded to the transcript).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          resolved: { type: 'boolean', required: true },
          status: { type: 'string', required: true },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: value.resolved ? `Conflict ${args.conflict_id} resolved (${value.status}).` : `No open conflict ${args.conflict_id}.`,
      }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) throw new Error('[group-mode] no active group — call group_create first')
      const whoYields = args.who_yields === 'holder' ? 'holder' : 'requester'
      const record = await api.resolveConflict(roster, args.conflict_id, whoYields, args.reason)
      if (record === undefined) return { resolved: false, status: 'not-found-or-settled' }
      return { resolved: true, status: record.status }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_finalize',
    description: 'Primary-only. Submit the final answer to the user after incorporating all secondary reports: records a `final` transcript bubble (contract §5.1) and advances the discussion turn.',
    parameters: {
      content: { type: 'string', required: true, description: 'The final submission text for the user.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { final_turn: { type: 'number', required: true } },
      },
      render: (args, value) => [{ type: 'text', text: `Final submitted (turn ${value.final_turn}).` }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) throw new Error('[group-mode] no active group — call group_create first')
      const { finalTurn } = await api.finalize(roster, args.content)
      return { final_turn: finalTurn }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'group_switch_secondary',
    description: 'Mid-task secondary swap: replace the secondary at `index` with a new model WITHOUT tearing down the group. The old child is drained, a fresh child spawns with the new model, and a handoff summary is injected so it continues the in-flight task.',
    parameters: {
      index: { type: 'number', required: true, description: 'Secondary index (0-based) to replace.' },
      provider: { type: 'string', required: true, description: 'Provider for the new model (e.g. "deepseek").' },
      model: { type: 'string', required: true, description: 'Concrete model id for the new secondary.' },
      capability: { type: 'string', description: 'Optional capability label (UI only).' },
      baseUrl: { type: 'string', description: 'Optional OpenAI-compatible endpoint for the new model.' },
      apiKey: { type: 'string', description: 'Optional API key for the new model endpoint.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'number', required: true },
          old_model: { type: 'string', required: true },
          new_model: { type: 'string', required: true },
        },
      },
      render: (args, value) => [{ type: 'text', text: `次${value.index} 已切换：${value.old_model} → ${value.new_model}（交接摘要已注入）` }],
    },
    async execute(args, exec) {
      const roster = await api.getRoster(primaryIdOf(exec))
      if (roster === undefined) throw new Error('[group-mode] no active group — call group_create first')
      const { oldModel, newModel } = await api.switchSecondary(roster, args.index, {
        provider: args.provider,
        model: args.model,
        capability: args.capability,
        baseUrl: args.baseUrl,
        apiKey: args.apiKey,
      })
      return { index: args.index, old_model: oldModel, new_model: newModel }
    },
  }))
}
