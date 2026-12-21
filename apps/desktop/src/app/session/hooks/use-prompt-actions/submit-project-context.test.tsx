// The project context note rides the FIRST send of a new project chat and nothing else: the wire
// text carries the `<project-context>` block before the user's words, the optimistic bubble keeps
// the user's words untouched, and an existing chat or a projectless draft is sent byte-identical.
// The note resolves from the same draft state the session create reads (portal arm, project
// scope, workspace target, both through `resolveFreshDraftCwd`), so the note always names the
// project the destination session is actually created in.

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { NO_PROJECT_ID, type SidebarProjectTree } from '@/app/chat/sidebar/projects/workspace-groups'
import { en } from '@/i18n/en'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $pendingPortalProjectForNewChat, armPortalProjectNewChat } from '@/store/portal-projects'
import { $activeGatewayProfile } from '@/store/profile'
import { $projectScope, ALL_PROJECTS } from '@/store/project-scope'
import { $projectTree } from '@/store/project-tree'
import { $projects } from '@/store/projects'
import { $connection, $currentCwd, $newChatWorkspaceTarget, $sessions, $turnStartedAt } from '@/store/session'
import { $sessionStates } from '@/store/session-states'
import type { ProjectInfo } from '@/types/hermes'

import type { SessionCreateOverrides } from '../use-session-actions/create-overrides'

import {
  formatProjectContextInjection,
  resolveProjectContextInjection,
  withProjectContext
} from './project-context-injection'
import { useSubmitPrompt } from './submit'
import type { GatewayRequest } from './utils'

vi.mock('@/store/gateway', async original => ({
  ...(await original<Record<string, unknown>>()),
  retainGatewayForSessionTurn: vi.fn(async () => () => undefined)
}))

const OWNER = { connectionId: 'local', profile: 'default' }
const ENTER = 1_000_000

function projectRow(id: string, description: null | string): ProjectInfo {
  return {
    archived: false,
    board_slug: null,
    color: null,
    created_at: 0,
    description,
    folders: [],
    icon: null,
    id,
    name: id,
    primary_path: null,
    slug: id
  }
}

function treeProject(id: string, folders: string[]): SidebarProjectTree {
  return { folders, id, label: id, path: folders[0] ?? null, repos: [], sessionCount: 0 }
}

function noteBlock(text: string): string {
  return `<project-context>\n${text}\n</project-context>`
}

beforeEach(() => {
  window.localStorage.clear()
  $projects.set([])
  $projectTree.set([])
  $pendingPortalProjectForNewChat.set(null)
  $newChatWorkspaceTarget.set(undefined)
  $currentCwd.set('')
  $projectScope.set(ALL_PROJECTS)
  $sessions.set([])
  $sessionStates.set({})
  $connection.set(null)
  $activeGatewayProfile.set('default')
  $turnStartedAt.set(null)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// --- resolution ladder (unit) ---

it('resolves each of two project drafts to its own note', () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules'), projectRow('proj-beta', 'Beta rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha']), treeProject('proj-beta', ['/work/beta'])])

  $newChatWorkspaceTarget.set('/work/alpha')
  expect(resolveProjectContextInjection()).toBe(noteBlock('Alpha rules'))

  $newChatWorkspaceTarget.set('/work/beta')
  expect(resolveProjectContextInjection()).toBe(noteBlock('Beta rules'))

  // A cwd below a declared folder still belongs to that project.
  $newChatWorkspaceTarget.set('/work/alpha/nested')
  expect(resolveProjectContextInjection()).toBe(noteBlock('Alpha rules'))
})

it('resolves a portal-armed backend draft by project id', () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules')])
  armPortalProjectNewChat(OWNER, 'proj-alpha', [], null, { backend: true })

  expect(resolveProjectContextInjection()).toBe(noteBlock('Alpha rules'))
})

it('falls back to the draft cwd when the portal project has no note row', () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  armPortalProjectNewChat(OWNER, 'proj-alpha', [], null, { backend: true })
  $newChatWorkspaceTarget.set('/work/alpha')

  expect(resolveProjectContextInjection()).toBe(noteBlock('Alpha rules'))
})

it('resolves a portal draft without a db row through the cwd', () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  armPortalProjectNewChat(OWNER, 'portal-x', [], null, { backend: false })
  $newChatWorkspaceTarget.set('/work/alpha')

  expect(resolveProjectContextInjection()).toBe(noteBlock('Alpha rules'))
})

it('carries an updated note to the next resolution', () => {
  $projects.set([projectRow('proj-alpha', 'first note')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  $newChatWorkspaceTarget.set('/work/alpha')
  expect(resolveProjectContextInjection()).toBe(noteBlock('first note'))

  $projects.set([projectRow('proj-alpha', 'updated note')])
  expect(resolveProjectContextInjection()).toBe(noteBlock('updated note'))
})

it('injects nothing for projectless drafts', () => {
  // Home target: the fresh draft stays detached by design.
  $newChatWorkspaceTarget.set(null)
  expect(resolveProjectContextInjection()).toBe('')

  // Home scope with no target resolves to no cwd at all.
  $projectScope.set(NO_PROJECT_ID)
  $newChatWorkspaceTarget.set(undefined)
  expect(resolveProjectContextInjection()).toBe('')

  // A cwd no project declares carries no note.
  $projectScope.set(ALL_PROJECTS)
  $newChatWorkspaceTarget.set('/somewhere/else')
  expect(resolveProjectContextInjection()).toBe('')
})

it('injects nothing when the matched project has no note', () => {
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  $newChatWorkspaceTarget.set('/work/alpha')

  $projects.set([projectRow('proj-alpha', null)])
  expect(resolveProjectContextInjection()).toBe('')

  $projects.set([projectRow('proj-alpha', '   ')])
  expect(resolveProjectContextInjection()).toBe('')
})

it('formats the note block, bounds it, and keeps the user text verbatim', () => {
  expect(formatProjectContextInjection(undefined)).toBe('')
  expect(formatProjectContextInjection('  \n ')).toBe('')
  expect(formatProjectContextInjection('Alpha rules')).toBe(noteBlock('Alpha rules'))

  expect(formatProjectContextInjection('x'.repeat(9_000))).toBe(
    `<project-context>\n${'x'.repeat(8_000)}\n…[truncated]\n</project-context>`
  )

  expect(withProjectContext('first message', '')).toBe('first message')
  expect(withProjectContext('first message', 'note')).toBe('note\n\nfirst message')
})

// --- submit-level matrix ---

type ClientSessionState = ReturnType<typeof createClientSessionState>

interface ChatRefs {
  activeSessionIdRef: { current: null | string }
  selectedStoredSessionIdRef: { current: null | string }
  routeToken: { current: string }
  states: Map<string, ClientSessionState>
  clock: { now: number }
}

function chatSubmit(options?: { activeSessionId?: null | string; failFirstSubmit?: boolean }) {
  const states = new Map<string, ClientSessionState>()
  const refs: ChatRefs = {
    activeSessionIdRef: { current: options?.activeSessionId ?? null },
    selectedStoredSessionIdRef: { current: null },
    routeToken: { current: 'new-route' },
    states,
    clock: { now: ENTER }
  }

  vi.spyOn(Date, 'now').mockImplementation(() => refs.clock.now)

  let promptSubmits = 0
  const requestGateway = vi.fn(async (_method: string, params?: Record<string, unknown>) => {
    if (options?.failFirstSubmit && _method === 'prompt.submit' && promptSubmits++ === 0) {
      throw new Error('connection closed')
    }

    return {
      session_id: params?.session_id,
      status: 'started',
      submission_id: params?.submission_id
    }
  }) as unknown as GatewayRequest & ReturnType<typeof vi.fn>

  // What the real create does once the runtime exists: select it, then hand the
  // caller the view publication (and its abandon path) when asked to hold it.
  const createBackendSessionForSend = vi.fn(
    async (_preview: null | string | undefined, overrides?: SessionCreateOverrides) => {
      refs.activeSessionIdRef.current = 'rt-new'
      refs.selectedStoredSessionIdRef.current = 'stored-new'
      refs.states.set('rt-new', createClientSessionState('stored-new'))

      if (overrides?.holdViewPublish) {
        overrides.holdViewPublish(() => {
          overrides.onRuntimeCreated?.('rt-new', 'stored-new')

          return true
        }, () => undefined)
      } else {
        overrides?.onRuntimeCreated?.('rt-new', 'stored-new')
      }

      return 'rt-new'
    }
  )

  const deps = {
    activeSessionIdRef: refs.activeSessionIdRef,
    selectedStoredSessionIdRef: refs.selectedStoredSessionIdRef,
    busyRef: { current: false },
    copy: en.desktop,
    createBackendSessionForSend,
    getRoutedStoredSessionId: () => null,
    getRuntimeIdForStoredSession: (id: string) => (id === 'stored-new' ? 'rt-new' : null),
    getRouteToken: () => refs.routeToken.current,
    requestGateway,
    runtimeIdByStoredSessionIdRef: { current: new Map<string, string>() },
    resumeStoredSession: vi.fn(),
    syncAttachmentsForSubmit: vi.fn(async (sessionId: string) => ({ sessionId, attachments: [] })),
    updateSessionState: vi.fn((sid: string, updater: (s: ClientSessionState) => ClientSessionState) => {
      const next = updater(states.get(sid) ?? createClientSessionState())
      states.set(sid, next)

      return next
    })
  }

  const { result } = renderHook(() => useSubmitPrompt(deps as never))

  return {
    createBackendSessionForSend,
    refs,
    send: (text = 'first message', sendOptions?: unknown) => result.current(text, sendOptions as never),
    submits: () => requestGateway.mock.calls.filter(([method]) => method === 'prompt.submit'),
    wireText: () => {
      const call = requestGateway.mock.calls.find(([method]) => method === 'prompt.submit')

      return (call?.[1] as { text?: string } | undefined)?.text
    }
  }
}

function bubbleText(state: ClientSessionState | undefined): string {
  return (state?.messages ?? [])
    .filter(message => message.role === 'user')
    .flatMap(message => message.parts.flatMap(part => (part.type === 'text' ? [part.text] : [])))
    .join('')
}

// Two projects with different notes: each project's first send carries its own note on the wire,
// and the optimistic bubble keeps the user's words (case 1 + case 5).
it('puts each project note on the wire of its own new chat, bubble keeps the user text', async () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules'), projectRow('proj-beta', 'Beta rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha']), treeProject('proj-beta', ['/work/beta'])])

  $newChatWorkspaceTarget.set('/work/alpha')
  const alpha = chatSubmit()
  await act(async () => {
    expect(await alpha.send()).toBe(true)
  })

  expect(alpha.wireText()).toBe(`${noteBlock('Alpha rules')}\n\nfirst message`)
  expect(alpha.createBackendSessionForSend).toHaveBeenCalledTimes(1)
  expect(bubbleText(alpha.refs.states.get('rt-new'))).toBe('first message')

  // A second new chat in the OTHER project carries the other note.
  $newChatWorkspaceTarget.set('/work/beta')
  const beta = chatSubmit()
  await act(async () => {
    expect(await beta.send()).toBe(true)
  })

  expect(beta.wireText()).toBe(`${noteBlock('Beta rules')}\n\nfirst message`)
  expect(bubbleText(beta.refs.states.get('rt-new'))).toBe('first message')
})

// An edited note reaches the next new chat; the chat that was already open keeps its own send.
it('carries an updated note to the next new project chat', async () => {
  $projects.set([projectRow('proj-alpha', 'first note')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  $newChatWorkspaceTarget.set('/work/alpha')

  const first = chatSubmit()
  await act(async () => {
    expect(await first.send()).toBe(true)
  })
  expect(first.wireText()).toBe(`${noteBlock('first note')}\n\nfirst message`)

  $projects.set([projectRow('proj-alpha', 'updated note')])
  const second = chatSubmit()
  await act(async () => {
    expect(await second.send()).toBe(true)
  })
  expect(second.wireText()).toBe(`${noteBlock('updated note')}\n\nfirst message`)
})

// A projectless draft (Home) is sent byte-identical: no note, no tag.
it('sends a projectless new chat byte-identical', async () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  $newChatWorkspaceTarget.set(null)

  const { send, submits, wireText } = chatSubmit()
  await act(async () => {
    expect(await send()).toBe(true)
  })

  expect(wireText()).toBe('first message')
  expect(wireText()).not.toContain('<project-context>')
  expect(submits()).toHaveLength(1)
})

// An existing chat never carries the note, and no session is created for it.
it('never injects the note into an existing chat', async () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  $newChatWorkspaceTarget.set('/work/alpha')

  const { createBackendSessionForSend, send, wireText } = chatSubmit({ activeSessionId: 'rt-existing' })
  await act(async () => {
    expect(await send()).toBe(true)
  })

  expect(createBackendSessionForSend).not.toHaveBeenCalled()
  expect(wireText()).toBe('first message')
})

// A lost first send is journaled WITH its note; the exact retry reuses the journaled text
// verbatim, so the note rides exactly once — never stacked.
it('retries a lost first send of a project chat with the note exactly once', async () => {
  $projects.set([projectRow('proj-alpha', 'Alpha rules')])
  $projectTree.set([treeProject('proj-alpha', ['/work/alpha'])])
  $newChatWorkspaceTarget.set('/work/alpha')

  const { createBackendSessionForSend, send, submits } = chatSubmit({ failFirstSubmit: true })
  const retryOptions = { attachments: [], submission_id: 'proj-retry-1' }

  await act(async () => {
    expect(await send('first message', retryOptions)).toBe(false)
  })
  await act(async () => {
    expect(await send('first message', retryOptions)).toBe(true)
  })

  const submitted = submits()
  expect(submitted).toHaveLength(2)
  // The retry adopted the journaled entry (the session it created), so no second create.
  expect(createBackendSessionForSend).toHaveBeenCalledTimes(1)

  const retryText = (submitted[1][1] as { text?: string } | undefined)?.text
  expect(retryText).toBe(`${noteBlock('Alpha rules')}\n\nfirst message`)
  expect(retryText?.match(/<project-context>/g)).toHaveLength(1)
})