/**
 * Host-side wiring for the group-mode settings card (§13.4).
 *
 * Registers the group-mode namespace against the dsh settings service using the
 * NATIVE `ctx.settings.register` API — no `@deepseek-ai/dsh-settings` runtime
 * wrapper. The `Context['settings']` type augmentation still ships from
 * `@deepseek-ai/dsh-settings`, so we keep a *type-only* import to preserve the
 * `ctx.settings` surface while dropping the runtime `installSettingsSection` /
 * `settingsNamespace` helpers (per dsh dsh2wkb_3 §一 / §四).
 *
 * The settings service is an optional peer dep: when a profile has no provider
 * mounted, `ctx.settings` is absent and we degrade gracefully — the WebUI card
 * simply will not appear, and the plugin falls back to the composition config.
 *
 * @module dsh-group-mode/settings
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsNamespace, SettingsProvider } from '@deepseek-ai/dsh-settings'
import { Config, validateGroupConfig, type GroupModeConfig } from './config.ts'
import { setGroupSettingsScope } from './live-config.ts'

/**
 * Namespace key used by both host and client sides — must stay in sync with the
 * client's `CARD_NS` ('group-mode'). Branded at the type level (SettingsNamespace);
 * the runtime value is just the kebab-case string, so we brand it directly
 * instead of calling the removed `settingsNamespace()` runtime helper.
 */
export const GROUP_SETTINGS_NS = 'group-mode' as unknown as SettingsNamespace

/**
 * Install the group-mode settings section into the harness settings surface via
 * the native `ctx.settings.register`. Captures the returned scope so
 * `resolveLiveConfig` (live-config.ts) can read the merged value (schema
 * defaults < composition `base` < user layer) at runtime — this fixes the prior
 * bug where `setGroupSettingsScope` was never called and the live config always
 * fell back to the composition base.
 *
 * No-op (degrade) when the settings service is not mounted in this profile.
 */
export function installGroupSettings(ctx: Context, config: GroupModeConfig): void {
  const settings = (ctx as unknown as { settings?: SettingsProvider }).settings
  if (settings === undefined) return
  const scope = settings.register(GROUP_SETTINGS_NS, Config, {
    base: config,
    validate: (value: GroupModeConfig) => {
      validateGroupConfig(value)
    },
  })
  setGroupSettingsScope(scope)
}
