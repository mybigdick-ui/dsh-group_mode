/**
 * Conflict arbitration core (contract §9) — PURE, no cordis/node imports.
 *
 * The registry is the plugin's resource-lock table + open-conflict ledger:
 * secondaries acquire a lock for a file resource before mutating it; a second
 * speaker touching the same resource raises an OPEN conflict that only the
 * PRIMARY may arbitrate (who yields / who goes first). This is the contention
 * that only exists between DISTINCT models — the "multi-model collaboration"
 * differentiator over same-model avatars.
 *
 * Kept dependency-free so the state machine is unit-testable offline (see
 * smoke.mjs).
 *
 * @module dsh-group-mode/conflict
 */
import type { GroupSpeaker } from './event-types.ts'

/** One held lock: `holder` owns exclusive mutation rights to `resource`. */
export interface ResourceLock {
  resource: string
  holder: GroupSpeaker
  grantedAt: number
}

/** An open or settled contention between two speakers over one resource. */
export interface ConflictRecord {
  id: string
  resource: string
  requester: GroupSpeaker
  holder: GroupSpeaker
  detectedAt: number
  status: 'open' | 'yielded' | 'resolved'
  decision?: string
}

/** Decision input to {@link ConflictRegistry.resolve}. */
export interface ConflictDecision {
  /** Which side gives way: 'requester' (blocked speaker defers) or 'holder'. */
  whoYields: 'requester' | 'holder'
  reason?: string
}

/** Resource-lock table + conflict ledger. Not thread-safe; single process. */
export class ConflictRegistry {
  private readonly locks = new Map<string, ResourceLock>()
  private readonly conflicts = new Map<string, ConflictRecord>()

  /**
   * Try to acquire `resource` for `speaker`. Same-speaker re-entry refreshes
   * the lock (idempotent). On a foreign holder, an OPEN conflict is recorded
   * and reported back (the caller must deny the request).
   */
  tryAcquire(resource: string, speaker: GroupSpeaker): { ok: true } | { ok: false; conflict: ConflictRecord } {
    const normalized = resource.trim()
    if (normalized === '') return { ok: true }
    const existing = this.locks.get(normalized)
    if (existing === undefined || existing.holder === speaker) {
      this.locks.set(normalized, { resource: normalized, holder: speaker, grantedAt: Date.now() })
      return { ok: true }
    }
    const conflict: ConflictRecord = {
      id: `conflict-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      resource: normalized,
      requester: speaker,
      holder: existing.holder,
      detectedAt: Date.now(),
      status: 'open',
    }
    this.conflicts.set(conflict.id, conflict)
    return { ok: false, conflict }
  }

  /** Release a lock (only the holder may). */
  release(resource: string, speaker: GroupSpeaker): void {
    const normalized = resource.trim()
    const lock = this.locks.get(normalized)
    if (lock !== undefined && lock.holder === speaker) this.locks.delete(normalized)
  }

  /** Resolve an open conflict by primary decision. Returns the settled record. */
  resolve(conflictId: string, decision: ConflictDecision): ConflictRecord | undefined {
    const record = this.conflicts.get(conflictId)
    if (record === undefined || record.status !== 'open') return undefined
    if (decision.whoYields === 'holder') {
      // The lock holder yields: the lock passes to the requester.
      this.locks.set(record.resource, { resource: record.resource, holder: record.requester, grantedAt: Date.now() })
      record.status = 'resolved'
    } else {
      // The requester yields: the holder keeps the lock; requester retries later.
      record.status = 'yielded'
    }
    record.decision = decision.reason
    return record
  }

  /** Open (unsettled) conflicts, oldest first. */
  listOpen(): ConflictRecord[] {
    return [...this.conflicts.values()]
      .filter((record) => record.status === 'open')
      .sort((a, b) => a.detectedAt - b.detectedAt)
  }

  /** All held locks. */
  listLocks(): ResourceLock[] {
    return [...this.locks.values()]
  }

  /** Look up one conflict record. */
  get(conflictId: string): ConflictRecord | undefined {
    return this.conflicts.get(conflictId)
  }
}
