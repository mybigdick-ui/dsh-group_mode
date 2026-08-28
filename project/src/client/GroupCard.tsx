/**
 * Group conversation card renderer. Shows the group name, the MODEL-IDENTITY
 * lineup (主 · model / 次N · model), the latest transcript lines, and a
 * terminate button. Live state is resolved from the shared polling snapshot
 * (activity-monitor) by group id, so the card stays current and survives cold
 * resume (the node data itself is just the durable fold anchor).
 *
 * Phase 2.0: renders colored status badges beside the primary and each
 * secondary model in the lineup.
 *
 * @module dsh-group-mode/client/GroupCard
 */
import React, { useMemo, useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { speakerLabelFromActivity, PRIMARY_STATUS_LABEL, SECONDARY_STATUS_LABEL } from '../event-types.ts'
import {
  getGroupSnapshotsSnapshot,
  subscribeGroupSnapshots,
  TERMINATE_ROUTE,
} from './activity-monitor.ts'
import { GROUP_MODE_LOCALE_NAMESPACE } from './locales.ts'
import type { GroupCardData } from './group-card-definition.ts'

/** Complete keyed Chat renderer props. */
export type GroupCardProps =
  PropsRuntime<'conversation.chat.node', 'group-mode'>
  & PropsLocale<typeof GROUP_MODE_LOCALE_NAMESPACE>

// ── status badge ──────────────────────────────────────────────────────────────

/** Status-to-inline-style map (cross-theme, no framework CSS dependency). */
const BADGE_STYLE: Record<string, React.CSSProperties> = {
  idle:              { background: '#e6f4e6', color: '#1a7f37', border: '1px solid #b7e4c7' },
  listening_user:    { background: '#e8f0fe', color: '#1a73e8', border: '1px solid #a8c7fd' },
  executing:         { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
  listening_secondary: { background: '#f3e8fd', color: '#7c3aed', border: '1px solid #d4b5ff' },
  discussing:        { background: '#ffe8e8', color: '#dc2626', border: '1px solid #fca5a5' },
  working:           { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
  listening:         { background: '#e8f0fe', color: '#1a73e8', border: '1px solid #a8c7fd' },
  reporting:         { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
  blocked:           { background: '#ffe8e8', color: '#dc2626', border: '1px solid #fca5a5' },
  removed:           { background: '#f0f0f0', color: '#888',    border: '1px solid #ccc' },
}

function badgeStyle(status: string | undefined): React.CSSProperties {
  return BADGE_STYLE[status ?? ''] ?? (BADGE_STYLE['idle'] as React.CSSProperties)
}

function StatusBadge({ status, label }: { status?: string; label: string }): JSX.Element {
  return (
    <span
      style={{
        ...badgeStyle(status),
        marginLeft: 6,
        padding: '1px 6px',
        borderRadius: 4,
        fontSize: 11,
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        verticalAlign: 'middle',
      }}
    >
      {label}
    </span>
  )
}

/** Render one model entry with an optional status badge. */
function ModelEntry({
  label,
  status,
  statusLabel,
}: {
  label: string
  status?: string
  statusLabel?: string
}): JSX.Element {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
      {label}
      {statusLabel !== undefined ? <StatusBadge status={status} label={statusLabel} /> : null}
    </span>
  )
}

// ── card ──────────────────────────────────────────────────────────────────────

/** Render one durable group as a compact conversation card. */
export function GroupCard({ node, sessionId, t }: GroupCardProps): JSX.Element {
  const data = node.data as GroupCardData
  // `conversation.chat.node` is session-scoped, so the session id is a stable
  // owner even while another conversation becomes current.
  const owner = data.primarySessionId || sessionId
  const snapshot = useSyncExternalStore(subscribeGroupSnapshots, getGroupSnapshotsSnapshot)
  const group = snapshot.groups.find(
    (candidate) => candidate.id === data.groupId && (owner === '' || candidate.primarySessionId === owner),
  )
  const resolved = useMemo(() => ({
    groupId: group?.id ?? data.groupId,
    primarySessionId: group?.primarySessionId ?? data.primarySessionId,
    groupName: group?.name ?? data.groupName,
    secondaries: group?.secondaries.map((s) => ({ index: s.index, model: s.ref.model, capability: s.ref.capability }))
      ?? data.secondaries,
  }), [group, data])

  const handleTerminate = (): void => {
    if (resolved.primarySessionId === '') return
    void fetch(`${TERMINATE_ROUTE}?session=${encodeURIComponent(resolved.primarySessionId)}`, { method: 'POST' })
      .catch(() => undefined)
  }

  // Build the model lineup with status badges.
  const primaryStatusLabel = group !== undefined
    ? PRIMARY_STATUS_LABEL[group.primaryStatus ?? 'idle'] ?? group.primaryStatus ?? '闲'
    : undefined
  const secondaryEntries = group !== undefined
    ? group.secondaries.map((s) => ({
        index: s.index,
        label: `次${s.index}:${s.ref.model}`,
        status: s.status,
        statusLabel: SECONDARY_STATUS_LABEL[s.status ?? 'idle'] ?? s.status,
      }))
    : []
  const lineupText = secondaryEntries.length > 0
    ? secondaryEntries.map((s) => s.label).join(' / ')
    : '—'

  return (
    <section className="gm-card" data-group-mode-card data-group-id={resolved.groupId}>
      <header className="gm-card-head">
        <span className="gm-card-name">{resolved.groupName}</span>
        <button type="button" className="gm-card-terminate" onClick={handleTerminate}>终止</button>
      </header>
      <div className="gm-card-models">
        {group !== undefined ? (
          <>
            <ModelEntry
              label={`主 ${group.primary.model}`}
              status={group.primaryStatus}
              statusLabel={primaryStatusLabel}
            />
            {' · '}
            {lineupText}
          </>
        ) : (
          t('empty')
        )}
      </div>
      {group !== undefined && group.transcriptTail.length > 0 && (
        <ul className="gm-card-tail">
          {group.transcriptTail.slice(-3).map((message, index) => {
            const label = speakerLabelFromActivity(group, message.speaker)
            const snippet = message.content.length > 120
              ? `${message.content.slice(0, 120)}…`
              : message.content
            return (
              <li key={index} className={`gm-card-msg gm-role-${label.role}`}>
                <span className="gm-card-speaker">{label.title}</span>
                <span className="gm-card-content">{snippet}</span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
