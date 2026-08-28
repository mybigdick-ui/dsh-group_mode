/**
 * Group-mode durable state: group record + transcript + secondary mailbox.
 *
 * State lives on disk under `<workspace>/<stateDir>/<groupId>/`:
 * - `group.json` — the durable {@link GroupState} record
 * - `transcript.jsonl` — append-only group-chat log (contract §5.1 / §13.3)
 * - `inbox/<key>.jsonl` — one JSONL mailbox per agent (primary / secondary)
 *
 * All mutations serialize through an in-process per-group queue so
 * read-modify-write stays atomic. `node:fs/promises` is used directly because
 * the plugin owns this bookkeeping (the abstract `fs` service offers no
 * directory deletion and we want byte-stable atomic writes).
 *
 * @module dsh-group-mode/state
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GroupMessage } from './event-types.ts'
import type { GroupState, SecondaryState } from './types.ts'

/** In-process per-group mutation queues (promise chains). */
const locks = new Map<string, Promise<unknown>>()

/**
 * Serialize mutations of one group across the whole process.
 * @param key - the group lock scope (typically `transcript:<root>:<groupId>`).
 * @param fn - the mutation to run exclusively.
 */
export async function withGroupLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  locks.set(key, previous.then(() => gate))
  await previous
  try {
    return await fn()
  } finally {
    release()
  }
}

/** Stable model identity key. */
export function modelKey(ref: { provider: string; model: string }): string {
  return `${ref.provider}/${ref.model}`
}

/** Fold a free-form name into a safe path/key segment (Unicode-aware). */
export function sanitizeKey(name: string): string {
  const cleaned = name.normalize('NFC').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  if (cleaned === '') return `k-${randomUUID().slice(0, 8)}`
  const points = [...cleaned]
  if (points.length > 48) return `${points.slice(0, 48).join('')}-${randomUUID().slice(0, 8)}`
  return cleaned
}

// ── atomic write (Windows EPERM retry, mirrors dsh-agent-teams) ──

const ATOMIC_RENAME_RETRIES = 3
const ATOMIC_RENAME_RETRY_DELAY_MS = 50
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST', 'ENOTEMPTY'])

function isRetryableRenameError(error: unknown): boolean {
  return error instanceof Error
    && 'code' in error
    && RETRYABLE_RENAME_CODES.has((error as NodeJS.ErrnoException).code ?? '')
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error
    && 'code' in error
    && (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function stripLeadingBom(value: string): string {
  return value.charCodeAt(0) === 0xFEFF ? value.slice(1) : value
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function replaceFileAtomicOrDirect(
  temporary: string,
  file: string,
  content: string,
  primitives: { rename: (a: string, b: string) => Promise<void>; writeFile: (p: string, c: string) => Promise<void>; remove: (p: string) => Promise<void> },
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await primitives.rename(temporary, file)
      return
    } catch (error: unknown) {
      if (isRetryableRenameError(error) && attempt < ATOMIC_RENAME_RETRIES) {
        await sleep(ATOMIC_RENAME_RETRY_DELAY_MS)
        continue
      }
      let fallbackError: unknown
      try {
        await primitives.writeFile(file, content)
      } catch (writeError: unknown) {
        fallbackError = writeError
      }
      await primitives.remove(temporary).catch(() => undefined)
      if (fallbackError !== undefined) {
        throw new AggregateError(
          [error, fallbackError],
          `failed to replace "${file}" atomically (${String(error)}) or by direct write (${String(fallbackError)})`,
        )
      }
      return
    }
  }
}

async function atomicWriteText(file: string, content: string): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' })
  } catch (error: unknown) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await replaceFileAtomicOrDirect(temporary, file, content, {
    rename: (from, to) => rename(from, to),
    writeFile: (target, payload) => writeFile(target, payload, 'utf8'),
    remove: (path) => rm(path, { force: true }),
  })
}

// ── group record ──

/** Create the group directory and write the initial group.json. */
export async function createGroupDir(stateRoot: string, state: GroupState): Promise<void> {
  const dir = join(stateRoot, state.id)
  await mkdir(join(dir, 'inbox'), { recursive: true })
  await atomicWriteText(join(dir, 'group.json'), JSON.stringify(state, null, 2))
}

/** Read one group record; undefined when absent or structurally invalid. */
export async function readGroup(stateRoot: string, groupId: string): Promise<GroupState | undefined> {
  try {
    const raw = await readFile(join(stateRoot, groupId, 'group.json'), 'utf8')
    const value: unknown = JSON.parse(stripLeadingBom(raw))
    if (!isGroupState(value, groupId)) return undefined
    // Backward-compat: groups created before the status machine lack primaryStatus.
    // Mutate in-place (safe: caller is the sole writer) so downstream code reads a
    // valid GroupState without special-casing undefined.
    const rec = value as unknown as Record<string, unknown>
    if (rec['primaryStatus'] === undefined) {
      rec['primaryStatus'] = 'idle'
    }
    // Phase 2.5: groups created before working memory existed lack the field.
    // Default to an empty memory so downstream code reads a valid shape.
    if (rec['workingMemory'] === undefined) {
      rec['workingMemory'] = { summary: '', log: [] }
    }
    return value as GroupState
  } catch (error: unknown) {
    if (isEnoent(error)) return undefined
    throw error
  }
}

/** Synchronous read (used during continuable child setup, which must be sync). */
export function readGroupSync(stateRoot: string, groupId: string): GroupState | undefined {
  try {
    const raw = readFileSync(join(stateRoot, groupId, 'group.json'), 'utf8')
    const value: unknown = JSON.parse(stripLeadingBom(raw))
    if (!isGroupState(value, groupId)) return undefined
    const rec = value as unknown as Record<string, unknown>
    if (rec['primaryStatus'] === undefined) {
      rec['primaryStatus'] = 'idle'
    }
    // Phase 2.5: groups created before working memory existed lack the field.
    // Default to an empty memory so downstream code reads a valid shape.
    if (rec['workingMemory'] === undefined) {
      rec['workingMemory'] = { summary: '', log: [] }
    }
    return value as GroupState
  } catch (error: unknown) {
    if (isEnoent(error)) return undefined
    throw error
  }
}

/** Persist one group record (inside the caller's lock). */
export async function writeGroup(stateRoot: string, state: GroupState): Promise<void> {
  await atomicWriteText(join(stateRoot, state.id, 'group.json'), JSON.stringify(state, null, 2))
}

// ── transcript (the group-chat log, contract §13.3) ──

/** Append one group-chat record to `transcript.jsonl`. */
export async function appendTranscript(stateRoot: string, groupId: string, message: GroupMessage): Promise<void> {
  const file = join(stateRoot, groupId, 'transcript.jsonl')
  await mkdir(join(stateRoot, groupId), { recursive: true })
  let existing = ''
  try {
    existing = await readFile(file, 'utf8')
  } catch (error: unknown) {
    if (!isEnoent(error)) throw error
  }
  const separator = existing !== '' && !existing.endsWith('\n') ? '\n' : ''
  await atomicWriteText(file, `${existing}${separator}${JSON.stringify(message)}\n`)
}

/** Read transcript records, optionally filtered by `after` ts and capped by `limit`. */
export async function readTranscript(stateRoot: string, groupId: string, opts: { after?: number; limit?: number } = {}): Promise<GroupMessage[]> {
  const file = join(stateRoot, groupId, 'transcript.jsonl')
  try {
    const raw = await readFile(file, 'utf8')
    const out: GroupMessage[] = []
    for (const rawLine of raw.split('\n')) {
      const line = stripLeadingBom(rawLine)
      if (line.trim() === '') continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      if (!isGroupMessage(value)) continue
      if (opts.after !== undefined && value.ts <= opts.after) continue
      out.push(value)
    }
    if (opts.limit !== undefined && out.length > opts.limit) return out.slice(out.length - opts.limit)
    return out
  } catch (error: unknown) {
    if (isEnoent(error)) return []
    throw error
  }
}

// ── group listing (for session→speaker attribution on cold resume) ──

/** List every live group id under a state root (skips `archive/`). */
export async function listGroupIds(stateRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(stateRoot, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'archive')
      .map((entry) => entry.name)
  } catch (error: unknown) {
    if (isEnoent(error)) return []
    throw error
  }
}

// ── secondary mailbox (durable cross-agent delegate/discuss) ──

/** A durable cross-agent message. */
export interface GroupMailboxMessage {
  id: string
  from: GroupMessage['speaker']
  to: GroupMessage['speaker'] | 'all'
  content: string
  ts: number
  readAt?: number
}

/** Append one message to an agent's mailbox (JSONL). */
export async function appendMailbox(
  stateRoot: string,
  groupId: string,
  agentKey: string,
  message: GroupMailboxMessage,
): Promise<void> {
  const file = join(stateRoot, groupId, 'inbox', `${sanitizeKey(agentKey)}.jsonl`)
  await mkdir(join(stateRoot, groupId, 'inbox'), { recursive: true })
  let existing = ''
  try {
    existing = await readFile(file, 'utf8')
  } catch (error: unknown) {
    if (!isEnoent(error)) throw error
  }
  const separator = existing !== '' && !existing.endsWith('\n') ? '\n' : ''
  await atomicWriteText(file, `${existing}${separator}${JSON.stringify(message)}\n`)
}

/** Read one agent's whole mailbox, oldest first. */
export async function readMailbox(stateRoot: string, groupId: string, agentKey: string): Promise<GroupMailboxMessage[]> {
  const file = join(stateRoot, groupId, 'inbox', `${sanitizeKey(agentKey)}.jsonl`)
  try {
    const raw = await readFile(file, 'utf8')
    const out: GroupMailboxMessage[] = []
    for (const rawLine of raw.split('\n')) {
      const line = stripLeadingBom(rawLine)
      if (line.trim() === '') continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      if (isGroupMailboxMessage(value)) out.push(value)
    }
    return out
  } catch (error: unknown) {
    if (isEnoent(error)) return []
    throw error
  }
}

// ── lifecycle ──

/** Remove a group's whole directory (interrupt secondaries first). */
export async function removeGroupDir(stateRoot: string, groupId: string): Promise<void> {
  await rm(join(stateRoot, groupId), { recursive: true, force: true })
}

/** Find the group owned by one primary session (at most one per primary). */
export async function findGroupByPrimary(stateRoot: string, primarySessionId: string): Promise<GroupState | undefined> {
  let entries
  try {
    entries = await readdir(stateRoot, { withFileTypes: true })
  } catch (error: unknown) {
    if (isEnoent(error)) return undefined
    throw error
  }
  let found: GroupState | undefined
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const group = await readGroup(stateRoot, entry.name)
    if (group?.primarySessionId === primarySessionId) {
      if (found !== undefined && found.id !== group.id) {
        throw new Error('primary session leads multiple active groups; archive one before continuing')
      }
      found = group
    }
  }
  return found
}

// ── JSON boundary validators ──

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isGroupMessage(value: unknown): value is GroupMessage {
  if (!isRecord(value)) return false
  const speaker = value['speaker']
  const kind = value['kind']
  const validSpeaker = speaker === 'user' || speaker === 'primary' || speaker === 'system'
    || (typeof speaker === 'string' && speaker.startsWith('secondary:'))
  const validKind = typeof kind === 'string'
    && ['reasoning', 'text', 'delegate', 'report', 'discuss', 'final', 'system'].includes(kind)
  return validSpeaker
    && validKind
    && typeof value['content'] === 'string'
    && typeof value['ts'] === 'number'
}

function isGroupMailboxMessage(value: unknown): value is GroupMailboxMessage {
  if (!isRecord(value)) return false
  const speaker = value['from']
  const validSpeaker = speaker === 'user' || speaker === 'primary' || (typeof speaker === 'string' && speaker.startsWith('secondary:'))
  return typeof value['id'] === 'string'
    && validSpeaker
    && (value['to'] === 'all' || typeof value['to'] === 'string')
    && typeof value['content'] === 'string'
    && typeof value['ts'] === 'number'
}

const VALID_SECONDARY_STATUSES = new Set(['idle', 'working', 'listening', 'reporting', 'blocked', 'removed'])
const VALID_PRIMARY_STATUSES = new Set(['idle', 'listening_user', 'executing', 'listening_secondary', 'discussing'])

function isWorkingMemory(value: unknown): value is { summary: string; log: string[] } {
  if (!isRecord(value)) return false
  return typeof value['summary'] === 'string'
    && Array.isArray(value['log'])
    && value['log'].every((l: unknown) => typeof l === 'string')
}

function isSecondaryState(value: unknown): value is SecondaryState {
  if (!isRecord(value)) return false
  const status = value['status']
  return typeof value['childId'] === 'string'
    && typeof value['index'] === 'number'
    && isOptionalString(value['capability'])
    && typeof status === 'string' && VALID_SECONDARY_STATUSES.has(status)
    && typeof value['joinedAt'] === 'number'
}

function isGroupState(value: unknown, expectedId: string): value is GroupState {
  if (!isRecord(value)) return false
  const validShape = value['id'] === expectedId
    && typeof value['name'] === 'string'
    && typeof value['primarySessionId'] === 'string'
    && value['primarySessionId'] !== ''
    // primaryStatus may be absent in groups created before the status machine was added;
    // treat missing as 'idle' for backward compatibility rather than crashing on startup.
    && (typeof value['primaryStatus'] === 'string' && VALID_PRIMARY_STATUSES.has(value['primaryStatus'] as string)
        || value['primaryStatus'] === undefined)
    && isRecord(value['primaryRef'])
    && typeof (value['primaryRef'] as Record<string, unknown>)['provider'] === 'string'
    && typeof (value['primaryRef'] as Record<string, unknown>)['model'] === 'string'
    && typeof value['createdAt'] === 'number'
    && typeof value['discussionTurn'] === 'number'
    && (value['workingMemory'] === undefined || isWorkingMemory(value['workingMemory']))
    && Array.isArray(value['secondaries'])
    && value['secondaries'].every(isSecondaryState)
  if (!validShape) return false
  const secondaries = value['secondaries'] as SecondaryState[]
  const ids = new Set<string>()
  for (const secondary of secondaries) {
    if (secondary.childId === '' || ids.has(secondary.childId)) return false
    ids.add(secondary.childId)
  }
  return true
}
