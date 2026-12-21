// Project context handoff: when a new chat is created inside a Hermes project, prepend the
// project's bounded "Project context" note (the row's `description`, edited explicitly in the
// project dialog) to the user's first prompt, so the fresh session continues from the durable
// project state — goal, constraints, decisions, status — without copying an old transcript.
//
// The note is user-authored reference data: injected verbatim inside labelled tags, never
// auto-summarized, never silently overwritten, and the user's own prompt text is untouched.

import { resolveFreshDraftCwd } from '@/store/fresh-draft-cwd'
import { $pendingPortalProjectForNewChat } from '@/store/portal-projects'
import { projectForCwd } from '@/store/project-cwd-match'
import { $projectTree } from '@/store/project-tree'
import { $projects } from '@/store/projects'

export const PROJECT_CONTEXT_TAG = 'project-context'

// A pasted transcript must not balloon every future prompt of the project.
export const PROJECT_CONTEXT_MAX_CHARS = 8_000

/** Format a note for injection. Empty or whitespace-only notes inject nothing. */
export function formatProjectContextInjection(note: null | string | undefined): string {
  const trimmed = (note ?? '').trim()
  if (!trimmed) {
    return ''
  }
  const bounded =
    trimmed.length > PROJECT_CONTEXT_MAX_CHARS
      ? `${trimmed.slice(0, PROJECT_CONTEXT_MAX_CHARS).trimEnd()}\n…[truncated]`
      : trimmed
  return `<${PROJECT_CONTEXT_TAG}>\n${bounded}\n</${PROJECT_CONTEXT_TAG}>`
}

/** The project note a draft's first send should carry, or '' when no note applies.
 *  Resolution ladder: a portal-armed new chat on a projects.db-backed project resolves by
 *  project id; everything else (classic project drafts, portal drafts without a db row)
 *  resolves through the fresh-draft cwd against the declared project folders. */
export function resolveProjectContextInjection(): string {
  const pending = $pendingPortalProjectForNewChat.get()
  let note: null | string | undefined
  if (pending?.backend) {
    note = $projects.get().find(project => project.id === pending.projectId)?.description
  }
  if (note === undefined || note === null) {
    const cwd = resolveFreshDraftCwd()
    const project = cwd ? projectForCwd($projectTree.get(), cwd) : null
    if (project?.id) {
      note = $projects.get().find(candidate => candidate.id === project.id)?.description
    }
  }
  return formatProjectContextInjection(note)
}

/** Prepend the project note block to the first message of a new chat, keeping the user's
 *  text exactly as typed. No note → the text unchanged. */
export function withProjectContext(text: string, noteBlock: string): string {
  return noteBlock ? `${noteBlock}\n\n${text}` : text
}