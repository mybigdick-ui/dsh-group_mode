/**
 * The group-chat renderer — the core UI deliverable of group mode.
 *
 * Renders every active group's transcript tail as chat bubbles, labelled by
 * MODEL IDENTITY (e.g. "主 · deepseek-chat", "次0 · deepseek-reasoner"), with
 * the capability as a subtitle. Reasoning shards are folded by kind so the
 * full-transparency stream stays readable (contract §10 / §13.3).
 *
 * Phase 2.0: renders colored status badges beside each participant header.
 *
 * @module dsh-group-mode/client/GroupChat
 */
import React, { useState, useSyncExternalStore } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { GroupActivity } from '../event-types.ts'
import { speakerLabelFromActivity, PRIMARY_STATUS_LABEL, SECONDARY_STATUS_LABEL } from '../event-types.ts'
import {
  getGroupSnapshotsSnapshot,
  subscribeGroupSnapshots,
  START_ROUTE,
  TERMINATE_ROUTE,
} from './activity-monitor.ts'
import { GROUP_MODE_LOCALE_NAMESPACE } from './locales.ts'

/** Collapse noisy reasoning shards by default; toggle per speaker is later. */
function isCollapsible(kind: string): boolean {
  return kind === 'reasoning' || kind === 'system'
}

/** Status badge color (inline style — cross-theme, no framework CSS dependency). */
function badgeStyle(status: string | undefined): React.CSSProperties {
  const c: Record<string, React.CSSProperties> = {
    idle:          { background: '#e6f4e6', color: '#1a7f37', border: '1px solid #b7e4c7' },
    listening_user:{ background: '#e8f0fe', color: '#1a73e8', border: '1px solid #a8c7fd' },
    executing:     { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
    listening_secondary: { background: '#f3e8fd', color: '#7c3aed', border: '1px solid #d4b5ff' },
    discussing:    { background: '#ffe8e8', color: '#dc2626', border: '1px solid #fca5a5' },
    working:       { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
    listening:     { background: '#e8f0fe', color: '#1a73e8', border: '1px solid #a8c7fd' },
    reporting:     { background: '#fef7e0', color: '#b06000', border: '1px solid #f5d89a' },
    blocked:       { background: '#ffe8e8', color: '#dc2626', border: '1px solid #fca5a5' },
    removed:       { background: '#f0f0f0', color: '#888',    border: '1px solid #ccc' },
  }
  return c[status ?? ''] ?? c['idle'] as React.CSSProperties
}

/** Render a compact colored status badge next to a speaker label. */
function StatusBadge({ status, label }: { status?: string; label: string }): JSX.Element {
  return (
    <span
      style={{ ...badgeStyle(status), marginLeft: 6, padding: '1px 6px', borderRadius: 4, fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap' }}
    >
      {label}
    </span>
  )
}

/** GroupChat props: locale + optional current session id (one-click START). */
export interface GroupChatProps extends PropsLocale<typeof GROUP_MODE_LOCALE_NAMESPACE> {
  /** Current session id resolved from the shell; enables the START button. */
  startSessionId?: string
}

export function GroupChat({ t, startSessionId }: GroupChatProps): JSX.Element {
  const snapshot = useSyncExternalStore(subscribeGroupSnapshots, getGroupSnapshotsSnapshot)
  const [terminating, setTerminating] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)

  // One-click mode START: the harness spawns the group directly (no model tool
  // call) and steers the primary with the activation directive.
  const handleStart = (): void => {
    if (starting || startSessionId === undefined || startSessionId === '') return
    setStarting(true)
    void fetch(`${START_ROUTE}?session=${encodeURIComponent(startSessionId)}`, { method: 'POST' })
      .catch(() => undefined)
      .finally(() => setStarting(false))
  }

  // Forced terminate (contract §8): interrupts every secondary of the group.
  const handleTerminate = (group: GroupActivity): void => {
    if (terminating !== null) return
    setTerminating(group.id)
    void fetch(`${TERMINATE_ROUTE}?session=${encodeURIComponent(group.primarySessionId)}`, { method: 'POST' })
      .catch(() => undefined)
      .finally(() => setTerminating(null))
  }

  if (snapshot.groups.length === 0) {
    return (
      <div className="gm-empty">
        <span>{t('empty')}</span>
        {startSessionId !== undefined && startSessionId !== '' && (
          <button type="button" className="gm-start" disabled={starting} onClick={handleStart}>
            {starting ? '启动中…' : '🚀 启动小组模式'}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="gm-chat">
      {snapshot.groups.map((group) => (
        <section key={group.id} className="gm-group">
          <header className="gm-group-title">
            {group.name} · 主 {group.primary.model}
            <StatusBadge
              status={group.primaryStatus}
              label={PRIMARY_STATUS_LABEL[group.primaryStatus ?? 'idle'] ?? group.primaryStatus ?? '闲'}
            />
            <span className="gm-turn">轮次 {group.discussionTurn}</span>
            <button
              type="button"
              className="gm-terminate"
              disabled={terminating === group.id}
              onClick={() => handleTerminate(group)}
            >
              {terminating === group.id ? '终止中…' : '终止'}
            </button>
          </header>
          <div className="gm-thread">
            {group.transcriptTail.map((message, index) => {
              const label = speakerLabelFromActivity(group, message.speaker)
              // Resolve status for the badge based on speaker.
              let badgeStatus: string | undefined
              let badgeLabel: string | undefined
              if (label.role === 'primary') {
                badgeStatus = group.primaryStatus
                badgeLabel = PRIMARY_STATUS_LABEL[badgeStatus ?? 'idle'] ?? badgeStatus
              } else if (label.role === 'secondary') {
                const idx = Number(label.title.slice(1, label.title.indexOf(' ')))
                const sec = group.secondaries.find((s) => s.index === idx)
                if (sec) {
                  badgeStatus = sec.status
                  badgeLabel = SECONDARY_STATUS_LABEL[badgeStatus ?? 'idle'] ?? badgeStatus
                }
              }
              return (
                <div
                  key={index}
                  className={`gm-bubble gm-role-${label.role} gm-kind-${message.kind}${isCollapsible(message.kind) ? ' gm-collapsible' : ''}`}
                >
                  <div className="gm-speaker">
                    {label.title}
                    {badgeLabel ? <StatusBadge status={badgeStatus} label={badgeLabel} /> : null}
                    {label.subtitle ? <span className="gm-capability"> · {label.subtitle}</span> : null}
                    {message.to !== undefined && message.to !== 'all'
                      ? <span className="gm-to"> → {message.to}</span>
                      : null}
                  </div>
                  <div className="gm-content">{message.content}</div>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}
