/**
 * Independent-model LLM routes.
 *
 * In group mode every model (primary + secondaries) is an INDEPENDENT model
 * with its OWN baseURL + apiKey. dsh routes credentials through provider
 * adapters, so this plugin registers a dedicated OpenAI-compatible adapter
 * route per configured model:
 *
 *   `group-primary`     → primary spec's baseUrl/apiKey
 *   `group-secondary-0` → secondaries[0]'s baseUrl/apiKey
 *   `group-secondary-1` → secondaries[1]'s baseUrl/apiKey
 *
 * Routing:
 *   - Secondaries: spawned with `agentOptions: { provider: 'group-secondary-N', model }`.
 *   - Primary: the harness root agent's own route is REWRITTEN at the
 *     scope-filtered `agent/request` waterfall to `group-primary` — no profile
 *     edits needed. This is the "新增工作模式" contract: group mode is a MODE
 *     the root agent runs under, not a plugin invocation.
 *
 * When a spec has no `baseUrl` (empty), its route falls back to the spec's own
 * `provider` — standard dsh routing by that provider's default adapter.
 *
 * @module dsh-group-mode/adapter
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import { LlmAdapter, type CallId, type GenerateOptions, type LlmModelInfo, type LlmProviderInfo, type LlmResolvedModelInfo, type StreamChunk, type ToolSchema } from '@deepseek-ai/dsh-llm'
import type { GroupModeConfig, ModelSpec } from './config.ts'
import type { GroupApi } from './types.ts'

/** Adapter route of the independently-configured primary model. */
export const PRIMARY_ROUTE = 'group-primary'
/** Adapter route of the independently-configured secondary `index`. */
export function secondaryRoute(index: number): string {
  return `group-secondary-${index}`
}

/** One registered route's endpoint + credential + model. */
interface RouteSpec {
  baseUrl: string
  apiKey: string
  model: string
}

/** Whether a spec opts into the independent route (has an endpoint). */
export function hasIndependentRoute(spec: ModelSpec): boolean {
  return typeof spec.baseUrl === 'string' && spec.baseUrl.trim() !== ''
}

/**
 * A minimal OpenAI-compatible adapter: maps dsh `GenerateOptions` to a
 * streaming `/chat/completions` call and converts SSE deltas into
 * `StreamChunk`s (reasoning + text + tool-call blocks).
 */
class GroupLlmAdapter extends LlmAdapter {
  private readonly routes = new Map<string, RouteSpec>()

  register(provider: string, spec: RouteSpec): void {
    this.routes.set(provider, spec)
  }

  providerInfo(provider: string): LlmProviderInfo {
    const spec = this.routes.get(provider)
    return { id: provider, name: spec === undefined ? provider : `group · ${spec.model}` }
  }

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const spec = this.routes.get(provider)
    return spec === undefined ? [] : [{ provider, id: spec.model, name: spec.model }]
  }

  async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const spec = this.routes.get(provider)
    return { provider, id: spec?.model ?? model, name: spec?.model ?? model }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const spec = this.routes.get(options.provider)
    if (spec === undefined) {
      throw new Error(`[group-mode] no registered route for provider "${options.provider}"`)
    }
    const endpoint = `${spec.baseUrl.replace(/\/+$/, '')}/chat/completions`
    const body: Record<string, unknown> = {
      model: options.model || spec.model,
      messages: toOpenAiMessages(options),
      stream: true,
    }
    if (options.tools !== undefined && options.tools.length > 0) body.tools = options.tools.map(toOpenAiTool)
    if (options.temperature !== undefined) body.temperature = options.temperature
    if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens
    if (options.stop !== undefined && options.stop.length > 0) body.stop = options.stop

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(spec.apiKey.trim() !== '' ? { authorization: `Bearer ${spec.apiKey.trim()}` } : {}),
      },
      body: JSON.stringify(body),
      signal: options.signal,
    })
    if (!response.ok || response.body === null) {
      const detail = await response.text().catch(() => '')
      throw new Error(`[group-mode] ${options.provider} endpoint ${response.status}: ${detail.slice(0, 300)}`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let textIndex = 0
    let reasoningIndex = 0
    let toolIndex = 0
    let current: {
      type: 'text' | 'reasoning' | 'tool-call'
      index: number
      toolCallIndex?: number
      text?: string
      id?: string
      name?: string
      args?: string
    } | null = null
    // Block-switch chunks are staged here (yield is illegal inside arrow
    // helpers), then drained before each delta below.
    const staged: StreamChunk[] = []
    const close = (): void => {
      if (current === null) return
      const block = current.type === 'tool-call'
        ? { type: 'tool-call' as const, id: (current.id ?? `call-${current.index}`) as CallId, name: current.name ?? '', arguments: current.args ?? '' }
        : current.type === 'reasoning'
          ? { type: 'reasoning' as const, text: current.text ?? '' }
          : { type: 'text' as const, text: current.text ?? '' }
      staged.push({ type: 'block-end', index: current.index, block })
      current = null
    }
    const open = (type: 'text' | 'reasoning' | 'tool-call', toolCallIndex?: number): number => {
      const index = type === 'text' ? textIndex : type === 'reasoning' ? reasoningIndex : toolIndex
      staged.push({ type: 'block-start', index, blockType: type })
      current = { type, index, toolCallIndex }
      return index
    }
    const ensure = (type: 'text' | 'reasoning' | 'tool-call', toolCallIndex?: number): number => {
      if (current !== null && current.type === type
        && (type !== 'tool-call' || current.toolCallIndex === toolCallIndex)) {
        return current.index
      }
      close()
      return open(type, toolCallIndex)
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice('data:'.length).trim()
        if (data === '[DONE]') break
        let payload: unknown
        try {
          payload = JSON.parse(data)
        } catch {
          continue
        }
        const choice = (payload as { choices?: Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }> })?.choices?.[0]
        if (choice === undefined) continue
        const delta = choice.delta ?? {}

        const reasoning = delta['reasoning_content'] ?? delta['reasoning']
        if (typeof reasoning === 'string' && reasoning !== '') {
          const index = ensure('reasoning')
          current!.text = (current!.text ?? '') + reasoning
          for (const chunk of staged) yield chunk
          staged.length = 0
          yield { type: 'reasoning-delta', index, text: reasoning }
        }
        const text = delta['content']
        if (typeof text === 'string' && text !== '') {
          const index = ensure('text')
          current!.text = (current!.text ?? '') + text
          for (const chunk of staged) yield chunk
          staged.length = 0
          yield { type: 'text-delta', index, text }
        }
        const toolCalls = delta['tool_calls']
        if (Array.isArray(toolCalls)) {
          for (const call of toolCalls as Array<Record<string, unknown>>) {
            const callIndex = typeof call['index'] === 'number' ? call['index'] as number : 0
            const index = ensure('tool-call', callIndex)
            const fn = call['function'] as Record<string, unknown> | undefined
            if (current!.id === undefined && typeof call['id'] === 'string') current!.id = call['id']
            if (current!.name === undefined && typeof fn?.['name'] === 'string') current!.name = fn['name']
            const deltaText = typeof fn?.['arguments'] === 'string' ? fn['arguments'] : ''
            current!.args = (current!.args ?? '') + deltaText
            for (const chunk of staged) yield chunk
            staged.length = 0
            yield {
              type: 'tool-call-delta',
              index,
              id: (current!.id ?? `call-${index}`) as CallId,
              name: current!.name,
              argumentsDelta: deltaText,
            }
          }
        }
        if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls') {
          close()
          for (const chunk of staged) yield chunk
          staged.length = 0
        }
      }
    }
    close()
    for (const chunk of staged) yield chunk
    staged.length = 0
  }
}

/** Minimal structural block view (dsh ContentBlock subset). */
interface BlockLike {
  type?: string
  text?: string
  id?: string
  name?: string
  arguments?: string
  callId?: string
  toolCallId?: string
  content?: string
  isError?: boolean
}

/** Convert dsh `GenerateOptions` into OpenAI wire messages. */
function toOpenAiMessages(options: GenerateOptions): unknown[] {
  const out: unknown[] = []
  if (options.system !== undefined && options.system.trim() !== '') {
    out.push({ role: 'system', content: options.system })
  }
  for (const message of options.messages) {
    const blocks = (message.content ?? []) as BlockLike[]
    const text = blocks
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('\n')
    const toolCalls = blocks
      .filter((block) => block.type === 'tool-call')
      .map((block) => ({
        id: block.id ?? block.callId ?? '',
        type: 'function',
        function: { name: block.name ?? '', arguments: block.arguments ?? '' },
      }))
    const toolResults = blocks
      .filter((block) => block.type === 'tool-result')
      .map((block) => ({
        role: 'tool',
        tool_call_id: block.toolCallId ?? block.id ?? block.callId ?? '',
        content: block.content ?? '',
        ...(block.isError === true ? { is_error: true } : {}),
      }))
    if (toolResults.length > 0) {
      out.push(...toolResults)
      continue
    }
    const entry: Record<string, unknown> = { role: message.role === 'assistant' ? 'assistant' : message.role === 'system' ? 'system' : 'user' }
    if (toolCalls.length > 0) {
      entry['content'] = text
      entry['tool_calls'] = toolCalls
    } else {
      entry['content'] = text
    }
    out.push(entry)
  }
  return out
}

/** Convert a dsh tool schema to the OpenAI wire shape. */
function toOpenAiTool(tool: ToolSchema): unknown {
  return { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }
}

/**
 * Install the independent-model routes and (for the primary) the
 * `agent/request` rewrite. Call once in apply. Routes with an empty baseUrl
 * fall back to their spec's own provider route.
 */
export function installGroupLlmRoutes(ctx: Context, config: GroupModeConfig, api: GroupApi): void {
  const adapter = new GroupLlmAdapter()
  const routes: string[] = []

  const registerSpec = (route: string, spec: ModelSpec): void => {
    if (!hasIndependentRoute(spec)) return
    adapter.register(route, { baseUrl: spec.baseUrl!, apiKey: spec.apiKey ?? '', model: spec.model })
    routes.push(route)
  }
  registerSpec(PRIMARY_ROUTE, config.primary)
  config.secondaries.forEach((secondary, index) => registerSpec(secondaryRoute(index), secondary))

  if (routes.length > 0) {
    ctx.llm.registerAdapter(routes, adapter)
  }

  // Primary rewrite: ROOT agents' model requests are routed to the
  // independently-configured primary when one is set. Secondaries keep their
  // own group-secondary-N route (bound at spawn); `speakerForSession`
  // attributes them by durable child id. This is the "新增工作模式" contract:
  // the root agent RUNS the mode, no profile edits needed.
  if (hasIndependentRoute(config.primary)) {
    const primarySpec = config.primary
    ctx.on('agent/request', async (payload, next) => {
      const owner = await api.speakerForSession(payload.agent.id)
      if (owner !== undefined && owner.speaker.startsWith('secondary:')) return next()
      const call = await next()
      return { ...call, provider: PRIMARY_ROUTE, model: primarySpec.model }
    })
  }
}
