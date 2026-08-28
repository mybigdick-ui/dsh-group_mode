/**
 * Browser plugin for dsh-group-mode: mounts the group-chat card into the
 * conversation flow and wires the transcript polling loop.
 *
 * Configuration UI lives ONLY in the DSH native settings panel (settings.section).
 * No header actions, no floating panels — just a standard in-conversation card.
 *
 * @module dsh-group-mode/client
 */

import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
// Type-only: pulls the official browser locale service into ClientContext.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Module-loading import: the card registers into the conversation chat-node
// slot, whose keyed renderer map lives in the ui-conversation contract.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// settings.section slot is declared by the base client runtime (dsh Q-B).
// (src/client/types.d.ts is auto-included by tsconfig.client.json — no JS import needed.)

import { GroupCard } from './GroupCard.tsx'
import { groupCardDefinition } from './group-card-definition.ts'
import { startTranscriptPolling } from './activity-monitor.ts'
import { GROUP_MODE_LOCALE_NAMESPACE, en, zh, type GroupModeLocaleKey } from './locales.ts'
import { GroupSettingsCard, CARD_ID, CARD_ORDER, CARD_LABEL } from './settings-card.tsx'

/** Required services: conversation events, slots, sessions navigation, locale, settings scope. */
export const inject = ['conversationEvents', 'slots', 'sessions', 'locale', 'settingsScope']

/**
 * Register the group-chat surface in the conversation.
 *
 * Design: group messages render as in-conversation cards via the GroupCard
 * component (conversation.chat.node slot). Configuration lives in the DSH
 * native settings panel via settings.section. No header overlay, no floating
 * panel — follows the standard dsh agent preset pattern.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(GROUP_MODE_LOCALE_NAMESPACE, { zh, en }),
    'group-mode: dictionaries',
  )

  // One polling loop for the transcript; cleaned up when the plugin unloads.
  ctx.effect(() => {
    const controller = startTranscriptPolling()
    return () => controller.stop()
  }, 'group-mode: transcript polling')

  // In-conversation group card: folded from the durable `group_create`
  // tool/call + tool/result records; renders the live lineup + transcript tail.
  ctx.conversationEvents.register(groupCardDefinition)
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'group-mode',
    locale: GROUP_MODE_LOCALE_NAMESPACE,
  }, GroupCard))

  // Settings card: one section entry in the harness native settings panel.
  // This is the ONLY place the group-mode configuration UI appears.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: CARD_ID,
    order: CARD_ORDER,
    label: CARD_LABEL,
  }, ({ close }: { close: () => void }) => (
    <div>
      <p style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: '0 0 8px' }}>
        配置主模型与次模型。每个模型从 DSH 已配置的模型目录中选择（Provider + Model），
        无需填写 baseUrl 或 API Key。配置保存到设置面板后，在新建的小组模式会话中自动生效。
      </p>
      <GroupSettingsCard ctx={ctx} />
    </div>
  )))
}
