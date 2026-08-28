/**
 * Group snapshot collection for the HTTP `/transcript` route (contract §13.3).
 *
 * Walks every workspace's state root, reads each group record + its transcript
 * tail, and returns a {@link GroupSnapshot} the client polls at ~1s. Mirrors
 * the `collectTeamsActivity` pattern from dsh-agent-teams.
 *
 * @module dsh-group-mode/snapshot
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-workspace'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { GroupActivity, GroupSnapshot } from './event-types.ts'
import type { WorkspaceRoot } from './types.ts'
import { readGroup, readTranscript } from './state.ts'

/** Resolve every workspace's group state root for the configured stateDir. */
export function resolveStateRoots(ctx: Context, stateDir: string): WorkspaceRoot[] {
  const registry = ctx.get('workspaceRegistry') as
    | { list: () => Array<{ title: string; path: string }> }
    | undefined
  if (registry === undefined) return []
  return registry.list().map((workspace) => ({
    workspace: workspace.title,
    stateRoot: join(workspace.path, stateDir),
  }))
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error
    && 'code' in error
    && (error as NodeJS.ErrnoException).code === 'ENOENT'
}

/** Collect every active group across all workspaces into a snapshot. */
export async function collectGroupsActivity(roots: WorkspaceRoot[]): Promise<GroupSnapshot> {
  const groups: GroupActivity[] = []
  for (const root of roots) {
    let entries
    try {
      entries = await readdir(root.stateRoot, { withFileTypes: true })
    } catch (error: unknown) {
      if (isEnoent(error)) continue
      throw error
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const state = await readGroup(root.stateRoot, entry.name)
      if (state === undefined) continue
      const tail = await readTranscript(root.stateRoot, entry.name, { limit: 200 })
      groups.push({
        id: state.id,
        name: state.name,
        primarySessionId: state.primarySessionId,
        primary: state.primaryRef,
        primaryStatus: state.primaryStatus,
        secondaries: state.secondaries.map((s) => ({ index: s.index, ref: s.ref, status: s.status })),
        discussionTurn: state.discussionTurn,
        transcriptTail: tail,
      })
    }
  }
  return { groups }
}
