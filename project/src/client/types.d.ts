/**
 * Global type augmentations for dsh-group-mode client.
 *
 * These extend the Cordis Context and dsh-client-ui-slots SlotMap with types
 * that the harness plugins declare via module re-export but that are not
 * present in the base client-runtime declarations.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsScope, SettingsScopeSpec } from '@deepseek-ai/dsh-client-runtime/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { GroupModeLocaleKey } from './locales.ts'

/** settings.section slot is declared by the BASE client runtime (per dsh Q-B, NOT dsh-client-ui-settings); augment here so our code can reference it. */
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'settings.section': {
      kind: 'list'
      scope: 'root'
      owner: { close: () => void }
    }
  }
}

/** Our locale namespace. */
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    groupMode: GroupModeLocaleKey
  }
}
