/**
 * Locale dictionaries for the group-mode client (zh / en).
 *
 * @module dsh-group-mode/client/locales
 */
export const GROUP_MODE_LOCALE_NAMESPACE = 'groupMode'

/** All copy keys the client surface can render (namespace-scoped by `t`). */
export type GroupModeLocaleKey = 'title' | 'empty'

export const zh: Record<GroupModeLocaleKey, string> = {
  title: '小组模式',
  empty: '暂无小组活动',
}

export const en: Record<GroupModeLocaleKey, string> = {
  title: 'Group Mode',
  empty: 'No group activity yet',
}
