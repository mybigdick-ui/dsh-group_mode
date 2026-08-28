/**
 * Host web surface: the `/plugins/dsh-group-mode/transcript` route the client
 * polls for the group-chat stream (contract §13.3).
 *
 * Registration is LAZY: the web server and workspace registry may bind after
 * this plugin under concurrent activation (and are absent in headless
 * profiles). We try now and retry on every `internal/service` bind event, so a
 * webless profile stays tool-only and never blocks boot.
 *
 * @module dsh-group-mode/server
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GroupModeConfig } from './config.ts'
import type { GroupApi } from './types.ts'
import { collectGroupsActivity, resolveStateRoots } from './snapshot.ts'

/** Structural slice of the web-server service (compatible across rc renames). */
interface WebRouteHost {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

const WEB_SERVER_KEYS = ['webServer', 'httpServer'] as const

/** The client polls this exact route (package name without scope). */
export const TRANSCRIPT_ROUTE = '/plugins/dsh-group-mode/transcript'

/** POST target for the forced-terminate button (contract §8). */
export const TERMINATE_ROUTE = '/plugins/dsh-group-mode/terminate'

/** POST target of the one-click mode START button (工作模式语义). */
export const START_ROUTE = '/plugins/dsh-group-mode/start'

/** GET route listing every model the harness already has configured. */
export const MODELS_ROUTE = '/plugins/dsh-group-mode/models'

/**
 * Register the models GET route unconditionally.
 *
 * This route only reads `ctx.llm.listProviders()/listModels()` — it does NOT
 * depend on any group state or API. It must be registered BEFORE the
 * `secondaries.length === 0` early-return so the settings card always has
 * live model options, even for a freshly-installed plugin with no lineup yet.
 */
export function registerModelsRoute(ctx: Context): void {
  let registered = false
  const doRegister = (): void => {
    if (registered) return
    const webServer = (ctx.get(WEB_SERVER_KEYS[0]) ?? ctx.get(WEB_SERVER_KEYS[1])) as WebRouteHost | undefined
    if (webServer === undefined) return
    registered = true
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: MODELS_ROUTE,
      handler: async (_req, res) => {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        try {
          const llm = ctx.llm
          const providers = llm.listProviders()
          const groups = await Promise.all(providers.map(async (p) => {
            let models: Array<{ id: string; name: string }> = []
            try {
              const listed = await llm.listModels(p.id)
              models = listed.map((m) => ({ id: m.id, name: m.name }))
            } catch {
              models = []
            }
            return { provider: p.id, name: p.name, models }
          }))
          res.end(JSON.stringify({ groups }))
        } catch (err) {
          res.end(JSON.stringify({ groups: [], error: String(err) }))
        }
      },
    }), 'group-mode: models route')
  }
  doRegister()
  ctx.on('internal/service', (name: string) => {
    if ((WEB_SERVER_KEYS as readonly string[]).includes(name)) doRegister()
  })
}

/**
 * Register ALL HTTP routes (transcript + terminate + start) together.
 * These require a live group API, so they are gated behind the group-activation
 * check in apply(). The models route is registered separately (always available).
 */
export function registerGroupWebSurface(ctx: Context, config: GroupModeConfig, api: GroupApi): void {
  let webRegistered = false
  const registerWebSurface = (): void => {
    if (webRegistered) return
    const webServer = (ctx.get(WEB_SERVER_KEYS[0]) ?? ctx.get(WEB_SERVER_KEYS[1])) as WebRouteHost | undefined
    if (webServer === undefined) return
    webRegistered = true

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: TRANSCRIPT_ROUTE,
      handler: async (_req, res) => {
        const roots = resolveStateRoots(ctx, config.stateDir)
        const snapshot = await collectGroupsActivity(roots)
        const body = JSON.stringify(snapshot)
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(body)
      },
    }), 'group-mode: transcript route')

    // Forced terminate (contract §8): interrupt every secondary of the group
    // owned by the session passed as `?session=<primarySessionId>`.
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: TERMINATE_ROUTE,
      handler: async (req, res) => {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        const url = new URL(req.url ?? '/', 'http://x')
        const primarySessionId = url.searchParams.get('session')?.trim() ?? ''
        if (primarySessionId === '') {
          res.end(JSON.stringify({ ok: false, error: 'missing ?session=<primarySessionId>' }))
          return
        }
        const roster = await api.getRoster(primarySessionId)
        if (roster === undefined) {
          res.end(JSON.stringify({ ok: false, error: 'no active group for this session' }))
          return
        }
        await api.terminate(roster)
        res.end(JSON.stringify({ ok: true, group: roster.state.id }))
      },
    }), 'group-mode: terminate route')

    // One-click mode START: creates the group directly (no model tool call)
    // and steers the primary with the activation directive.
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: START_ROUTE,
      handler: async (req, res) => {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        const url = new URL(req.url ?? '/', 'http://x')
        const primarySessionId = url.searchParams.get('session')?.trim() ?? ''
        if (primarySessionId === '') {
          res.end(JSON.stringify({ ok: false, error: 'missing ?session=<primarySessionId>' }))
          return
        }
        const existing = await api.getRoster(primarySessionId)
        if (existing !== undefined) {
          res.end(JSON.stringify({ ok: true, group: existing.state.id, alreadyStarted: true }))
          return
        }
        const roster = await api.createGroup(primarySessionId, '小组')
        const primary = ctx.agents.get(primarySessionId as SessionId)
        primary?.steer(createUserMessage({
          content: [{ type: 'text', text: buildStartDirective() }],
          source: { kind: 'plugin', plugin: 'dsh-group-mode' },
        }))
        res.end(JSON.stringify({ ok: true, group: roster.state.id, alreadyStarted: false }))
      },
    }), 'group-mode: start route')
  }

  registerWebSurface()
  ctx.on('internal/service', (name: string) => {
    if ((WEB_SERVER_KEYS as readonly string[]).includes(name)) registerWebSurface()
  })
}

/** Build the activation directive steered into the primary on start. */
function buildStartDirective(): string {
  return [
    '[group-mode 已启动]',
    '小组模式已开启：次模型已就绪（各自独立模型）。',
    '请用 group_status 确认编队，把子任务按模型能力委派给次模型（group_delegate），',
    '必要时发起模型间讨论（group_discuss）；冲突用 group_resolve_conflict 仲裁；',
    '终稿用 group_finalize 提交。群聊全程对用户全透明。',
  ].join('\n')
}
