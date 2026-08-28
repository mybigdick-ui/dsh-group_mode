/**
 * Live configuration resolution for dsh-group-mode.
 *
 * The plugin's `apply(config)` receives the static composition entry from
 * cordis.patch.yml. The WebUI settings card writes overrides into the
 * `group-mode` settings namespace (user layer). This module resolves the
 * MERGED value at call time — settings user layer > composition base > schema
 * defaults — so a user configuration saved in the WebUI actually takes effect
 * when a group is created or started, instead of being trapped in the apply
 * closure forever.
 *
 * @module dsh-group-mode/live-config
 */
import type { Context } from '@deepseek-ai/cordis'
import type { GroupModeConfig } from './config.ts'
import type { SettingsScope } from '@deepseek-ai/dsh-settings'

/** Registered scope for the group-mode namespace; set by {@link installGroupSettings}. */
let scopeHolder: SettingsScope<GroupModeConfig> | undefined

/** Record the live scope once the settings provider registers it. */
export function setGroupSettingsScope(scope: SettingsScope<GroupModeConfig>): void {
  scopeHolder = scope
}

/**
 * Resolve the live merged configuration at call time.
 *
 * @param ctx - hosting context (logger only; the settings read is scoped).
 * @param base - the static composition entry config (apply's `config`).
 * @returns the merged config: schema defaults, then composition base, then
 *   any user-layer overrides saved from the WebUI. Falls back to `base`
 *   whenever no settings provider is mounted or the read fails.
 */
export function resolveLiveConfig(ctx: Context, base: GroupModeConfig): GroupModeConfig {
  const scope = scopeHolder
  if (scope === undefined) return base
  try {
    const live = scope.get() as Partial<GroupModeConfig> | undefined
    if (live === undefined || typeof live !== 'object') return base
    return {
      ...base,
      ...live,
      primary: { ...base.primary, ...(live.primary ?? {}) },
      secondaries:
        Array.isArray(live.secondaries) && live.secondaries.length > 0
          ? live.secondaries.map((spec, index) => ({ ...(base.secondaries[index] ?? {}), ...spec }))
          : base.secondaries,
      discussionBudget: typeof live.discussionBudget === 'number' ? live.discussionBudget : base.discussionBudget,
      conflictPolicy: live.conflictPolicy === 'primary-decides' ? 'primary-decides' : base.conflictPolicy,
      surfaceWorkerActivity: typeof live.surfaceWorkerActivity === 'boolean' ? live.surfaceWorkerActivity : base.surfaceWorkerActivity,
      channelContextWindow: typeof live.channelContextWindow === 'number' ? live.channelContextWindow : base.channelContextWindow,
      promptSectionOrder: typeof live.promptSectionOrder === 'number' ? live.promptSectionOrder : base.promptSectionOrder,
    }
  } catch (error) {
    ctx.logger.warn(`[group-mode] live config read failed, using composition base: ${String(error)}`)
    return base
  }
}
