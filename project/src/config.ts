/**
 * dsh-group-mode configuration (Schemastery).
 *
 * The single most important rule lives here: `primary` and EVERY entry of
 * `secondaries` must be an EXPLICIT, DISTINCT model. There is NO
 * snapshot-the-primary fallback (that is the `dsh-agent-teams` behaviour we
 * deliberately reject — see contract §14). A missing model or a duplicate
 * fails loud at load (dsh fail-fast convention).
 *
 * @module dsh-group-mode/config
 */
import z from '@deepseek-ai/schemastery'

/** An explicit model spec — provider + model are both required, never omitted. */
export interface ModelSpec {
  /** LLM provider route, e.g. 'deepseek' / 'openai'. Required. */
  provider: string
  /** Concrete model id under that provider, e.g. 'deepseek-reasoner'. Required. */
  model: string
  /** Capability label (UI only; never used for routing). Optional. */
  capability?: string
  /**
   * OpenAI-compatible endpoint base URL for this INDEPENDENT model
   * (e.g. `https://api.example.com/v1`). Empty => fall back to the provider
   * route's own default adapter (standard dsh routing).
   */
  baseUrl?: string
  /** API key for this model's endpoint. Secret; never echoed in responses. */
  apiKey?: string
}

/** Resolved plugin configuration. */
export interface GroupModeConfig {
  /** Group state dir under each workspace (default `.group-mode`). */
  stateDir: string
  /** Subagent provider used to spawn secondaries ('spawn' | 'fork'). */
  groupProvider: string
  /** Max delegation depth for each secondary subagent (default 3). */
  maxDepth: number
  /** The single orchestrator + user-facing model. Exactly one, explicit. */
  primary: ModelSpec
  /** 0-2 distinct secondary models. Empty => standard-mode degrade. */
  secondaries: ModelSpec[]
  /** Free-discussion round cap (default 8). */
  discussionBudget: number
  /** Conflict resolution policy (currently only primary-decides). */
  conflictPolicy: 'primary-decides'
  /** Render secondary activity as group-chat bubbles (default true). */
  surfaceWorkerActivity: boolean
  /** Channel context window (recent N records) re-fed on primary interrupt. */
  channelContextWindow: number
  /** `group:policy` system-prompt section order (default 117, after delegation policy). */
  promptSectionOrder: number
}

/** Stable model identity key, used for distinctness checks. */
export function modelKey(spec: { provider: string; model: string }): string {
  return `${spec.provider}/${spec.model}`
}

export const Config: z<GroupModeConfig> = z.object({
  stateDir: z.string().default('.group-mode'),
  groupProvider: z.string().default('spawn'),
  primary: z.object({
    provider: z.string(),
    model: z.string(),
    capability: z.string().default(''),
    baseUrl: z.string().default(''),
    apiKey: z.string().role('secret').default(''),
  }),
  secondaries: z.array(z.object({
    provider: z.string(),
    model: z.string(),
    capability: z.string().default(''),
    baseUrl: z.string().default(''),
    apiKey: z.string().role('secret').default(''),
  })).max(2).default([]),
  discussionBudget: z.natural().min(1).max(50).default(8),
  maxDepth: z.natural().min(0).max(10).default(3),
  conflictPolicy: z.union(['primary-decides'] as const).default('primary-decides'),
  surfaceWorkerActivity: z.boolean().default(true),
  channelContextWindow: z.natural().min(1).max(200).default(20),
  promptSectionOrder: z.natural().default(117),
})

/**
 * Fail-fast validation. Called from {@link apply} before any group behaviour
 * is registered. Throws on:
 * - empty primary provider/model;
 * - more than 2 secondaries;
 * - any secondary missing provider/model (no snapshot fallback);
 * - a secondary equal to the primary or to another secondary (must be distinct).
 */
export function validateGroupConfig(config: GroupModeConfig): void {
  if (!config.primary.provider || !config.primary.model) {
    throw new Error('[group-mode] `primary` must specify an explicit provider AND model — there is no snapshot fallback.')
  }
  if (config.secondaries.length > 2) {
    throw new Error('[group-mode] at most 2 secondaries are allowed.')
  }
  const seen = new Set<string>([modelKey(config.primary)])
  for (const secondary of config.secondaries) {
    if (!secondary.provider || !secondary.model) {
      throw new Error('[group-mode] every `secondary` must specify an explicit provider AND model — there is no snapshot fallback.')
    }
    const key = modelKey(secondary)
    if (seen.has(key)) {
      throw new Error(
        `[group-mode] duplicate model "${key}" detected. Multi-model collaboration requires DISTINCT models; `
        + 'this plugin is NOT same-model avatars.',
      )
    }
    seen.add(key)
  }
}
