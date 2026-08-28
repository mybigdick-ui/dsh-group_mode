/**
 * Shared, demand-driven transcript state for the group-mode browser monitor.
 *
 * Mirrors the external-store shape of dsh-agent-teams' activity-monitor: a
 * module-level snapshot + listener set, fed by a single ~1s polling loop
 * against the host `/plugins/dsh-group-mode/transcript` route (contract
 * §13.3). The GroupChat component reads it via `useSyncExternalStore`.
 *
 * @module dsh-group-mode/client/activity-monitor
 */
import type { GroupSnapshot } from '../event-types.ts'

const listeners = new Set<() => void>()
let snapshot: GroupSnapshot = { groups: [] }

/** Subscribe to the shared group-transcript snapshot (React external store). */
export function subscribeGroupSnapshots(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Read the stable shared snapshot. */
export function getGroupSnapshotsSnapshot(): GroupSnapshot {
  return snapshot
}

/** Replace the shared snapshot and notify subscribers. */
export function updateGroupSnapshots(next: GroupSnapshot): void {
  snapshot = next
  for (const listener of listeners) listener()
}

/** Host route serving the group-chat transcript (package name without scope). */
export const TRANSCRIPT_ROUTE = '/plugins/dsh-group-mode/transcript'

/** POST target of the forced-terminate button (contract §8). */
export const TERMINATE_ROUTE = '/plugins/dsh-group-mode/terminate'

/** POST target of the one-click mode START button (工作模式语义). */
export const START_ROUTE = '/plugins/dsh-group-mode/start'

/** Poll cadence for the live transcript route. */
export const TRANSCRIPT_POLL_MS = 1000

/** Injectable browser primitives (kept injectable for offline testing). */
export interface TranscriptPollingRuntime {
  readonly fetchState?: (
    url: string,
    init: { readonly cache: 'no-store'; readonly signal: AbortSignal },
  ) => Promise<{ ok: boolean; json(): Promise<unknown> }>
  readonly schedule?: (callback: () => void, intervalMs: number) => unknown
  readonly cancel?: (timer: unknown) => void
}

/** Handle returned by one polling loop. */
export interface TranscriptPollingController {
  /** The immediate first pass, exposed so verification can await it. */
  readonly firstTick: Promise<void>
  /** Idempotently stop the timer and abort the current request. */
  stop(): void
}

/**
 * Start the single polling loop for the group transcript.
 *
 * Uses `fetch` against {@link TRANSCRIPT_ROUTE} at {@link TRANSCRIPT_POLL_MS};
 * transient errors are swallowed so the loop keeps running.
 */
export function startTranscriptPolling(runtime: TranscriptPollingRuntime = {}): TranscriptPollingController {
  const fetchState = runtime.fetchState ?? ((url, init) => fetch(url, init))
  const schedule = runtime.schedule ?? ((callback, intervalMs) => setInterval(callback, intervalMs))
  const cancel = runtime.cancel ?? ((timer) => { clearInterval(timer as ReturnType<typeof setInterval>) })
  let cancelled = false
  let controller: AbortController | undefined
  let timer: unknown

  const tick = async (): Promise<void> => {
    if (cancelled) return
    controller = new AbortController()
    try {
      const response = await fetchState(TRANSCRIPT_ROUTE, { cache: 'no-store', signal: controller.signal })
      if (!response.ok) return
      const body = (await response.json()) as GroupSnapshot
      if (cancelled) return
      updateGroupSnapshots(body)
    } catch {
      // transient network/host error — keep polling
    }
  }

  const reschedule = (): void => {
    cancel(timer)
    timer = schedule(() => { void tick() }, TRANSCRIPT_POLL_MS)
  }

  const firstTick = tick()
  reschedule()

  return {
    firstTick,
    stop: () => {
      cancelled = true
      cancel(timer)
      controller?.abort()
    },
  }
}
