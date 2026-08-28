/**
 * Browser-side group-mode settings card.
 *
 * Renders one settings.section entry for the group-mode namespace: a PRIMARY
 * model slot plus up to 2 SECONDARY model slots. Every slot selects a model
 * DIRECTLY from the DeepSeek Harness model directory already configured in
 * DSH (provider + model, fetched from the host route
 * `/plugins/dsh-group-mode/models`) — there is NO baseUrl/apiKey editing here:
 * credentials are owned by DSH's own adapters, so every model is a genuinely
 * independent model already routed by the harness.
 *
 * Provider / model pickers use the dsh-native <Menu> primitive (not native
 * <select>): native <option> elements are unstyleable across browsers, which
 * causes the option text to be invisible on dark/high-contrast themes.
 *
 * Actions:
 *   - 💾 保存配置: writes `primary` / `secondaries` into the settings scope
 *     (user layer) via scope.set.
 *   - 🚀 启动小组模式: POSTs to /plugins/dsh-group-mode/start?session=<id>.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type { SettingsScope, SettingsScopeSpec } from '@deepseek-ai/dsh-client-runtime/client'
import type { GroupModeConfig } from '../config.ts'
import { Menu, Input } from '@deepseek-ai/dsh-client-ui-primitives'

// Must match the HOST-side GROUP_SETTINGS_NS value ('group-mode').
const CARD_NS: string = 'group-mode'

/** Stable label for the settings nav row. */
export const CARD_ID = 'group-mode'
export const CARD_ORDER = 90
export const CARD_LABEL = '小组模式 (Group Mode)'

/** Host route serving the DSH model directory. */
const MODELS_ROUTE = '/plugins/dsh-group-mode/models'

/** One provider group from the DSH model directory. */
interface ProviderGroup {
  provider: string
  name: string
  models: Array<{ id: string; name: string }>
}

/** One editable model slot (provider + model + capability label). */
interface ModelSlot {
  key: string
  label: string
  provider: string
  model: string
  capability: string
}

/** Current session id resolved from the shell; enables the START button. */
function currentSessionOf(ctx: ClientContext): string | undefined {
  const sessions = ctx.get('sessions')
  if (sessions === undefined) return undefined
  const current = (sessions as { list?: { getSnapshot: () => { current?: string } } }).list?.getSnapshot()?.current
  return typeof current === 'string' && current !== '' ? current : undefined
}

/** Fetch the DSH model directory from our own host route. */
async function fetchModelDirectory(): Promise<ProviderGroup[]> {
  try {
    const response = await fetch(MODELS_ROUTE, { method: 'GET' })
    if (!response.ok) return []
    const body = (await response.json()) as { groups?: ProviderGroup[] }
    return Array.isArray(body.groups) ? body.groups : []
  } catch {
    return []
  }
}

/**
 * A reusable dropdown picker backed by the dsh-native Menu primitive.
 *
 * Using <Menu> instead of a native <select> avoids the browser limitation
 * where <option> elements cannot be styled (causing invisible text on some
 * themes). The anchor renders as a styled button-like row; the dropdown
 * opens below it with selectable items.
 */
function Picker({
  label,
  value,
  placeholder,
  items,
  onChange,
}: {
  label: string
  value: string
  placeholder: string
  items: Array<{ id: string; name: string }>
  onChange(nextValue: string): void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const selectedName = items.find((i) => i.id === value)?.name ?? value
  const displayText = value === '' ? placeholder : selectedName

  const menuItems = items.map((item) => ({
    id: item.id,
    label: item.name || item.id,
  }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' }}>
        {label}
      </span>
      <Menu
        open={open}
        anchor={
          <button
            ref={triggerRef}
            type="button"
            onClick={() => !open && setOpen(true)}
            style={{
              width: '100%',
              textAlign: 'left',
              padding: '6px 10px',
              borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-primary)',
              background: 'var(--dsw-alias-bg-input)',
              color: value === '' ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-primary)',
              fontSize: 13,
              cursor: 'pointer',
              outline: 'none',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {displayText}
            </span>
            <span style={{ fontSize: 10, color: 'var(--dsw-alias-label-secondary)', marginLeft: 8 }}>
              {open ? '▲' : '▼'}
            </span>
          </button>
        }
        items={menuItems}
        selectedId={value || undefined}
        onSelect={(id) => { onChange(id); setOpen(false) }}
        onClose={() => setOpen(false)}
        portal
        dense
      />
    </div>
  )
}

/** One provider+model row. */
function ModelRow({
  slot,
  groups,
  index,
  onChange,
  onRemove,
  removable,
}: {
  slot: ModelSlot
  groups: readonly ProviderGroup[]
  index: number
  onChange(next: ModelSlot): void
  onRemove(): void
  removable: boolean
}): JSX.Element {
  const { provider, model, capability } = slot

  const providerGroups = groups.map((g) => ({ id: g.provider, name: g.name || g.provider }))
  const selectedGroup = groups.find((g) => g.provider === provider)
  const modelItems = selectedGroup?.models ?? []

  return (
    <fieldset style={{ border: '1px solid var(--dsw-alias-border-primary)', borderRadius: 8, padding: 10, margin: 0 }}>
      <legend style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', padding: '0 4px' }}>
        {slot.label}
      </legend>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 10px' }}>
        <Picker
          label="Provider (DSH 已配置)"
          value={provider}
          placeholder="— 选择 Provider —"
          items={providerGroups}
          onChange={(nextProvider) => onChange({ ...slot, provider: nextProvider, model: '' })}
        />
        <Picker
          label="Model (独立模型)"
          value={model}
          placeholder="— 选择 Model —"
          items={modelItems}
          onChange={(nextModel) => onChange({ ...slot, model: nextModel })}
        />
        <div style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' }}>
            Capability 描述(可选)
          </span>
          <div style={{ width: '100%' }}>
            <Input
              value={capability}
              onChange={(e) => onChange({ ...slot, capability: e.target.value })}
              placeholder="深度推理与规划"
            />
          </div>
        </div>
      </div>
      {removable ? (
        <button
          type="button"
          style={{
            marginTop: 6,
            padding: '4px 10px',
            borderRadius: 4,
            border: '1px solid transparent',
            background: 'transparent',
            color: 'var(--dsw-alias-interactive-danger, #d64545)',
            cursor: 'pointer',
            fontSize: 12,
          }}
          onClick={onRemove}
        >
          移除次模型
        </button>
      ) : null}
      {index > 0 ? (
        <p style={{ fontSize: 11, color: 'var(--dsw-alias-label-secondary)', margin: '6px 0 0' }}>
          次模型与主模型是不同模型（以 DSH 已有 route 独立绑定，provider/model 组合不同即为独立存在）。
        </p>
      ) : null}
    </fieldset>
  )
}

/**
 * Group-mode settings card component.
 *
 * Loads the DSH model directory once, mirrors the saved lineup, and writes
 * changes back with scope.set. The lineup is applied on the next group start.
 */
export function GroupSettingsCard({ ctx }: { ctx: ClientContext }): JSX.Element {
  const binder = ctx.get('settingsScope') as { bind<T>(spec: SettingsScopeSpec<T>): SettingsScope<T> } | undefined
  if (binder === undefined) {
    return <div style={{ padding: 8, color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }}>配置服务不可用</div>
  }
  const scope = binder.bind<GroupModeConfig>({ namespace: CARD_NS })
  const snap = scope.getSnapshot()
  const config = snap.value ?? ({} as GroupModeConfig)

  const [groups, setGroups] = useState<ProviderGroup[]>([])
  useEffect(() => {
    let alive = true
    void fetchModelDirectory().then((loaded) => {
      if (alive) setGroups(loaded)
    })
    return () => { alive = false }
  }, [])

  // Initial slots from the resolved config (composition + user layers).
  const initial = useMemo<ModelSlot[]>(() => [
    {
      key: 'primary',
      label: '主模型 (Primary)',
      provider: config.primary?.provider ?? '',
      model: config.primary?.model ?? '',
      capability: config.primary?.capability ?? '',
    },
    ...(config.secondaries ?? []).map((s, i) => ({
      key: `secondary-${i}`,
      label: `次模型 ${i} (Secondary ${i})`,
      provider: s.provider ?? '',
      model: s.model ?? '',
      capability: s.capability ?? '',
    })),
  ], [config.primary, config.secondaries])

  const [slots, setSlots] = useState<ModelSlot[]>(initial)

  const updateSlot = (idx: number, next: ModelSlot): void => {
    setSlots((prev) => prev.map((slot, i) => (i === idx ? next : slot)))
  }
  const addSecondary = (): void => {
    setSlots((prev) => prev.length >= 3 ? prev : [
      ...prev,
      {
        key: `secondary-${prev.length - 1}`,
        label: `次模型 ${prev.length - 1} (Secondary ${prev.length - 1})`,
        provider: '',
        model: '',
        capability: '',
      },
    ])
  }
  const removeSecondary = (idx: number): void => {
    setSlots((prev) => prev.filter((_, i) => i !== idx))
  }

  const [saved, setSaved] = useState<boolean | null>(null)
  const handleSave = async (): Promise<void> => {
    const [primary, ...secondaries] = slots
    if (primary === undefined || primary.provider === '' || primary.model === '') {
      setSaved(false)
      return
    }
    const clean = (row: ModelSlot): { provider: string; model: string; capability?: string } => ({
      provider: row.provider,
      model: row.model,
      ...(row.capability.trim() !== '' ? { capability: row.capability.trim() } : {}),
    })
    try {
      await scope.set('primary', clean(primary))
      await scope.set('secondaries', secondaries.filter((row) => row.provider !== '' && row.model !== '').map(clean))
      setSaved(true)
    } catch {
      setSaved(false)
    }
  }

  const startSessionId = currentSessionOf(ctx)
  const [starting, setStarting] = useState(false)
  const handleStart = (): void => {
    if (starting || !startSessionId) return
    setStarting(true)
    void fetch(`/plugins/dsh-group-mode/start?session=${encodeURIComponent(startSessionId)}`, { method: 'POST' })
      .catch(() => undefined)
      .finally(() => setStarting(false))
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 0' }}>
      <p style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: 0 }}>
        直接从 DeepSeek Harness 已配置的模型中选择每个模型；每个模型使用 DSH 自身的独立路由，无需在此填写 baseUrl / API Key。
        保存后新建小组模式会话（选择「小组模式」预设）即可自动加载配置。
      </p>

      {groups.length === 0 ? (
        <p style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: 0 }}>
          正在加载模型目录…
        </p>
      ) : (
        slots.map((slot, idx) => (
          <ModelRow
            key={slot.key}
            slot={slot}
            groups={groups}
            index={idx}
            onChange={(next) => updateSlot(idx, next)}
            onRemove={() => removeSecondary(idx)}
            removable={idx > 0}
          />
        ))
      )}

      {groups.length > 0 && slots.length < 3 ? (
        <div>
          <button type="button" style={btnPrimary} onClick={addSecondary}>
            ＋ 添加次模型(最多 2 个)
          </button>
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" style={btnPrimary} onClick={handleSave}>
          💾 保存配置
        </button>
        {startSessionId ? (
          <button type="button" style={btnStart} onClick={handleStart} disabled={starting}>
            {starting ? '启动中…' : '🚀 启动小组模式'}
          </button>
        ) : null}
        {saved === true ? (
          <span style={{ fontSize: 12, color: 'var(--dsw-alias-interactive-success, #3f9d63)' }}>已保存 ✓</span>
        ) : saved === false ? (
          <span style={{ fontSize: 12, color: 'var(--dsw-alias-interactive-danger, #d64545)' }}>
            {slots[0]?.provider === '' || slots[0]?.model === '' ? '请先选择主模型' : '保存失败，请重试'}
          </span>
        ) : null}
      </div>
    </div>
  )
}

const btnPrimary: React.CSSProperties = {
  padding: '6px 14px',
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-primary)',
  background: 'var(--dsw-alias-bg-elevated)',
  color: 'var(--dsw-alias-label-primary)',
  cursor: 'pointer',
  fontSize: 13,
}
const btnStart: React.CSSProperties = {
  ...btnPrimary,
  background: 'var(--dsw-alias-interactive-bg-active)',
  color: 'var(--dsw-alias-label-on-filled)',
  fontWeight: 600,
}
