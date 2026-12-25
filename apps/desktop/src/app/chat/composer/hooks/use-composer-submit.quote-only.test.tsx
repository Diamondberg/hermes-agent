import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { clearSessionDraft, mainComposerScope } from '@/store/composer'

import { createQuoteStack, QuoteStackContext } from '../../quote/quote-stack'
import { type QueueEditState } from '../composer-utils'
import { RICH_INPUT_SLOT } from '../rich-editor'

import { useComposerDraft } from './use-composer-draft'
import { useComposerSubmit } from './use-composer-submit'
import { useMiddlewareSubmit } from './use-middleware-submit'

// The real send chain end to end: submitDraft → dispatchSubmit →
// useMiddlewareSubmit (quote composition) → the wire. Only the assistant-ui
// adapter is substituted; the draft, submit and quote hooks are the real ones.
const runtime = vi.hoisted(() => {
  let text = ''
  const listeners = new Set<() => void>()

  const setText = vi.fn((next: string) => {
    text = next
    listeners.forEach(listener => listener())
  })

  return {
    composer: { setText },
    getState: () => ({ text }),
    reset: () => {
      text = ''
      listeners.clear()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)

      return () => listeners.delete(listener)
    }
  }
})

vi.mock('@assistant-ui/react', () => ({
  useAui: () => ({ composer: () => runtime.composer }),
  useAuiState: (selector: (state: { composer: { text: string } }) => unknown) =>
    selector({ composer: runtime.getState() }),
  useComposerRuntime: () => runtime
}))

const SCOPE = 'quote-only-session'
const queueEditRef = { current: null as QueueEditState | null }
const send = vi.fn()
let submitDraft: () => void

function Harness() {
  const draft = useComposerDraft({
    activeQueueSessionKey: SCOPE,
    focusKey: null,
    inputDisabled: false,
    queueEditRef,
    sessionId: SCOPE
  })

  const middleware = useMiddlewareSubmit(send)

  const submit = useComposerSubmit({
    ...draft,
    activeQueueSessionKey: SCOPE,
    attachments: [],
    busy: false,
    disabled: false,
    drainNextQueued: async () => false,
    exitQueuedEdit: () => false,
    inputDisabled: false,
    onCancel: () => {},
    onSteer: async () => true,
    onSteerHidden: async () => true,
    onSubmit: middleware.onSubmit,
    queueCurrentDraft: () => false,
    queueEdit: null,
    queuedPrompts: [],
    sessionId: SCOPE
  })

  submitDraft = submit.submitDraft

  return (
    <div
      contentEditable
      data-slot={RICH_INPUT_SLOT}
      data-testid="editor"
      ref={draft.editorRef}
      suppressContentEditableWarning
    />
  )
}

beforeEach(() => {
  runtime.reset()
  send.mockReset()
})

afterEach(() => {
  cleanup()
  mainComposerScope.clear()
  clearSessionDraft(SCOPE)
})

it('sends a quote-only draft through the real submit handler and keeps the quotes on rejection', async () => {
  const stack = createQuoteStack()
  const first = stack.addQuote('first', 'first excerpt')
  stack.setQuoteComment(first.id, 'first comment')
  stack.addQuote('second', 'second excerpt')
  // The wire rejects the first attempt, then accepts the retry.
  send.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

  const { getByTestId } = render(
    <QuoteStackContext.Provider value={stack}>
      <Harness />
    </QuoteStackContext.Provider>
  )
  // Nothing typed: the editor is empty, only the two confirmed quotes exist.
  expect(getByTestId('editor').textContent ?? '').toBe('')

  const composed = '> first excerpt\n\nfirst comment\n\n> second excerpt'

  // Rejected send: the payload still went out composed from the quotes alone,
  // and the user's quotes survive for the retry.
  act(() => submitDraft())
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0][0]).toBe(composed)
  expect(stack.$quoteStack.get()).toHaveLength(2)

  // Accepted send: the same quote-only payload goes out and the tray empties.
  act(() => submitDraft())
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(send.mock.calls[1][0]).toBe(composed)
  expect(stack.$quoteStack.get()).toEqual([])
})