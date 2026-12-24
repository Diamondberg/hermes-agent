// @vitest-environment jsdom
/**
 * The floating selection popover for annotations: it offers "Add to chat" —
 * which opens a focused optional comment next to the selection; Enter (or the
 * Quote button) commits excerpt + comment to the chat's scoped quote stack,
 * Escape cancels without touching the stack — and "Copy", which writes only
 * the selected plain text to the clipboard. Plus the invariants the popover
 * must hold: accidental selections show nothing and never enter the draft, a
 * new selection replaces the unsaved popover, a draft never crosses chats
 * (swapping the scoped stack drops it), and the popup clamps itself inside
 * the viewport (flip below near the top edge, edge clamping, follow/close on
 * scroll).
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { writeClipboardText } from '@/lib/clipboard'

import { createQuoteStack, QuoteStackContext } from './quote-stack'
import { placePopup, SelectionQuoteAction } from './selection-quote-action'

vi.mock('@/lib/clipboard', () => ({ writeClipboardText: vi.fn(async () => undefined) }))

const stack = createQuoteStack()

// --- jsdom has no layout: drive the rects the component reads ---------------

interface TestRect {
  bottom: number
  height: number
  left: number
  top: number
  width: number
}

const ZERO_RECT: TestRect = { bottom: 0, height: 0, left: 0, top: 0, width: 0 }

/** The selection's viewport rect; tests set it before dispatching events. */
let selectionRect: TestRect = { ...ZERO_RECT }

function toDomRect({ bottom, height, left, top, width }: TestRect): DOMRect {
  return { x: left, y: top, left, width, height, top, right: left + width, bottom, toJSON: () => ({}) } as DOMRect
}

Range.prototype.getBoundingClientRect = (): DOMRect => toDomRect(selectionRect)

// The portal popups have no layout either; give them a fixed size so the
// viewport clamp has a width/height to work against.
const POPUP_TEST_SIZE: TestRect = { ...ZERO_RECT, height: 28, width: 120 }
const realElementRect = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
  if (
    this instanceof HTMLButtonElement ||
    this.matches('[data-slot="quote-comment-editor"], [data-slot="quote-selection-popover"]')
  ) {
    return toDomRect(POPUP_TEST_SIZE)
  }
  return realElementRect.call(this)
}

const FRAGMENT_TEXT = 'the selected fragment'

/** Scopes created by tests; removed after each one. */
const mountedScopes: HTMLElement[] = []

function createMountedScope(): HTMLElement {
  const scope = window.document.createElement('div')
  scope.innerHTML = `<div data-slot="aui_assistant-message-root" data-message-id="m1"><p>${FRAGMENT_TEXT}</p></div>`
  window.document.body.appendChild(scope)
  mountedScopes.push(scope)
  return scope
}

interface MountedAction {
  scope: HTMLElement
  scopeRef: { current: null | HTMLElement }
}

function renderAction(): MountedAction {
  const scope = createMountedScope()
  const scopeRef = { current: scope as null | HTMLElement }

  render(
    <I18nProvider configClient={null} initialLocale="en">
      <QuoteStackContext.Provider value={stack}>
        <SelectionQuoteAction scopeRef={scopeRef} />
      </QuoteStackContext.Provider>
    </I18nProvider>
  )

  return { scope, scopeRef }
}

/** Selects the fragment inside the mounted assistant message and fires
 * selectionchange, the way the component observes it. */
function selectFragment(): void {
  const paragraph = window.document.querySelector('[data-slot="aui_assistant-message-root"] p')!
  const range = window.document.createRange()
  range.selectNodeContents(paragraph)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  // The component reacts to selectionchange; act() flushes the state update.
  act(() => {
    window.document.dispatchEvent(new Event('selectionchange'))
  })
}

/** Selects a sub-range of the mounted fragment and fires selectionchange,
 * the way the component observes it. */
function selectSubRange(start: number, end: number): void {
  const paragraph = window.document.querySelector('[data-slot="aui_assistant-message-root"] p')!
  const range = window.document.createRange()
  range.setStart(paragraph.firstChild!, start)
  range.setEnd(paragraph.firstChild!, end)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  act(() => {
    window.document.dispatchEvent(new Event('selectionchange'))
  })
}

/** The opaque selection popover, however it is anchored. */
function popover(): HTMLElement {
  const element = window.document.querySelector<HTMLElement>('[data-slot="quote-selection-popover"]')
  expect(element, 'selection popover').toBeTruthy()
  return element!
}

function popoverAction(label: string): HTMLButtonElement {
  const button = [...window.document.querySelectorAll('button')].find(b => b.textContent?.includes(label))
  expect(button, `floating ${label} button`).toBeTruthy()
  return button!
}

function editorInput(): HTMLInputElement {
  const input = window.document.querySelector('[data-slot="quote-comment-editor"] input') as null | HTMLInputElement
  expect(input, 'comment editor input').toBeTruthy()
  return input!
}

afterEach(() => {
  cleanup()
  vi.mocked(writeClipboardText).mockClear()
  window.getSelection()?.removeAllRanges()
  stack.$quoteStack.set([])
  window.document
    .querySelectorAll('[data-slot="quote-comment-editor"], [data-slot="quote-selection-popover"], body > button')
    .forEach(el => el.remove())
  mountedScopes.splice(0).forEach(scope => scope.remove())
  selectionRect = { ...ZERO_RECT }
})

describe('SelectionQuoteAction inline comment', () => {
  it('opens a focused comment on click, commits excerpt+comment on Enter, and cancels on Escape', () => {
    renderAction()
    selectFragment()

    // --- open + confirm ---------------------------------------------------
    fireEvent.click(popoverAction('Add to chat'))

    const input = editorInput()
    expect(input.placeholder).toBe('Add a comment…')
    fireEvent.change(input, { target: { value: 'explain this' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // The comment editor is gone and the stack holds the quote WITH its comment.
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).toBeNull()
    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ messageId: 'm1', text: FRAGMENT_TEXT, comment: 'explain this' })

    // --- open + cancel ----------------------------------------------------
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))

    const secondInput = editorInput()
    fireEvent.change(secondInput, { target: { value: 'never committed' } })
    fireEvent.keyDown(secondInput, { key: 'Escape' })

    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).toBeNull()
    // Escape changed nothing: still exactly the one confirmed quote.
    expect(stack.$quoteStack.get()).toEqual(quotes)
  })

  it('replaces an open draft when a new selection arrives in the same chat, committing nothing from the stale one', () => {
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(editorInput(), { target: { value: 'stale comment' } })

    // A different, still-valid selection inside the same chat: the stale
    // editor closes and the trigger re-anchors on the new fragment. The
    // draft is dropped — never committed — and its comment does not follow.
    selectSubRange(0, 10)
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).toBeNull()
    expect(stack.$quoteStack.get()).toEqual([])

    fireEvent.click(popoverAction('Add to chat'))
    expect(editorInput().value).toBe('')
    fireEvent.change(editorInput(), { target: { value: 'fresh comment' } })
    fireEvent.keyDown(editorInput(), { key: 'Enter' })

    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ comment: 'fresh comment', messageId: 'm1', text: 'the select' })
  })

  it('keeps the open draft when the selection collapses or lands inside the editor, and commits nothing', () => {
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(editorInput(), { target: { value: 'keep me' } })

    // A click into the input collapses the document selection onto the
    // editor: no new excerpt, the draft survives untouched.
    act(() => {
      window.getSelection()?.removeAllRanges()
      window.document.dispatchEvent(new Event('selectionchange'))
    })
    expect(editorInput().value).toBe('keep me')
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).not.toBeNull()

    // A selection anchored inside the editor's own excerpt (portaled outside
    // the chat scope) is not a new excerpt either.
    const excerpt = window.document.querySelector('[data-slot="quote-comment-editor"] > div')!
    act(() => {
      const selection = window.getSelection()!
      const range = window.document.createRange()
      range.setStart(excerpt.firstChild!, 0)
      range.setEnd(excerpt.firstChild!, 5)
      selection.removeAllRanges()
      selection.addRange(range)
      window.document.dispatchEvent(new Event('selectionchange'))
    })
    expect(editorInput().value).toBe('keep me')
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).not.toBeNull()

    // Cancelling with Escape commits nothing at all.
    fireEvent.keyDown(editorInput(), { key: 'Escape' })
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).toBeNull()
    expect(stack.$quoteStack.get()).toEqual([])
  })

  it('drops an open draft when the scoped stack changes (chat switch)', () => {
    // The chat surface keys its quote stacks per chat and swaps the context
    // value on switch WITHOUT remounting this component — the draft must not
    // survive the swap into the new chat's stack.
    const scope = createMountedScope()
    const scopeRef = { current: scope as null | HTMLElement }
    const stackA = createQuoteStack()
    const stackB = createQuoteStack()
    const tree = (value: ReturnType<typeof createQuoteStack>) => (
      <I18nProvider configClient={null} initialLocale="en">
        <QuoteStackContext.Provider value={value}>
          <SelectionQuoteAction scopeRef={scopeRef} />
        </QuoteStackContext.Provider>
      </I18nProvider>
    )
    const view = render(tree(stackA))

    // Open a draft in chat A…
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).not.toBeNull()
    fireEvent.change(editorInput(), { target: { value: 'leaked?' } })

    // …then switch chats: the scoped stack changes under the same mount.
    view.rerender(tree(stackB))

    // The orphaned draft is dropped; nothing was committed to either stack.
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).toBeNull()
    expect(stackA.$quoteStack.get()).toEqual([])
    expect(stackB.$quoteStack.get()).toEqual([])

    // The new chat's flow works from a clean state.
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(editorInput(), { target: { value: 'chat B' } })
    fireEvent.keyDown(editorInput(), { key: 'Enter' })

    expect(stackB.$quoteStack.get()).toHaveLength(1)
    expect(stackB.$quoteStack.get()[0]).toMatchObject({ comment: 'chat B', messageId: 'm1', text: FRAGMENT_TEXT })
    expect(stackA.$quoteStack.get()).toEqual([])
  })
})

describe('SelectionQuoteAction popover actions', () => {
  it('offers an opaque Add to chat / Copy popover; Copy writes only the selected plain text', async () => {
    renderAction()
    selectFragment()

    const surface = popover()
    // Opaque elevated surface — chat text never shows through the popover.
    expect(surface.className).toContain('bg-(--ui-bg-elevated)')
    expect(popoverAction('Add to chat').textContent).toContain('Add to chat')
    expect(popoverAction('Copy').textContent).toContain('Copy')

    fireEvent.click(popoverAction('Copy'))
    await act(async () => {})

    // Only the selected plain text reaches the clipboard layer, the popover
    // dismisses, and copying never touches the pending collection.
    expect(writeClipboardText).toHaveBeenCalledWith(FRAGMENT_TEXT)
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
    expect(stack.$quoteStack.get()).toEqual([])
  })

  it('shows nothing for accidental selections and replaces the popover on a new one', () => {
    renderAction()
    selectFragment()
    expect(popover()).toBeTruthy()

    // A collapsed caret — a stray click while reading — is not an excerpt.
    act(() => {
      window.getSelection()?.removeAllRanges()
      window.document.dispatchEvent(new Event('selectionchange'))
    })
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()

    // A whitespace-only selection carries no text either.
    selectSubRange(3, 4)
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()

    // A new selection replaces the unsaved popover in place — one surface,
    // never two — and nothing entered the draft along the way.
    selectFragment()
    expect(popover()).toBeTruthy()
    selectSubRange(0, 10)
    expect(window.document.querySelectorAll('[data-slot="quote-selection-popover"]')).toHaveLength(1)
    expect(stack.$quoteStack.get()).toEqual([])
  })
})

describe('SelectionQuoteAction viewport clamping', () => {
  it('flips the trigger below the selection when the top edge leaves no room above', () => {
    // Anchor y=2: above would start at 2 - 6 - 28 = -32 (off-screen) → below.
    selectionRect = { bottom: 12, height: 10, left: 100, top: 2, width: 50 }
    renderAction()
    selectFragment()

    const surface = popover()
    expect(surface.style.top).toBe('18px') // selection bottom 12 + gap 6
    expect(surface.style.left).toBe('65px') // midpoint 125 centered on the 120px popup
  })

  it('clamps the trigger inside the viewport at the right edge', () => {
    // Midpoint 10px from the right edge: a centered 120px button would overflow.
    selectionRect = {
      bottom: 110,
      height: 10,
      left: window.innerWidth - 15,
      top: 100,
      width: 10
    }
    renderAction()
    selectFragment()

    const surface = popover()
    expect(surface.style.left).toBe(`${window.innerWidth - POPUP_TEST_SIZE.width - 8}px`)
    expect(surface.style.top).toBe('66px') // room above: 100 - 6 - 28
  })

  it('clamps the comment editor inside the viewport (flip below + left edge)', () => {
    // Anchor at the top-left corner: no room above, and centering overflows left.
    selectionRect = { bottom: 6, height: 6, left: 4, top: 0, width: 30 }
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))

    const editor = window.document.querySelector('[data-slot="quote-comment-editor"]') as HTMLElement
    expect(editor.style.top).toBe('12px') // selection bottom 6 + gap 6
    expect(editor.style.left).toBe('8px') // 19 - 60 = -41 → margin 8
  })

  it('re-anchors the open editor on scroll and closes it when the fragment leaves the DOM', () => {
    selectionRect = { bottom: 110, height: 10, left: 100, top: 100, width: 50 }
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(editorInput(), { target: { value: 'draft survives' } })

    // Scrolling moves the fragment's viewport rect; the editor follows it and
    // keeps the draft.
    selectionRect = { bottom: 310, height: 10, left: 100, top: 300, width: 50 }
    act(() => {
      window.document.dispatchEvent(new Event('scroll'))
    })

    const editor = window.document.querySelector('[data-slot="quote-comment-editor"]') as null | HTMLElement
    expect(editor).not.toBeNull()
    expect(editor!.style.top).toBe('266px') // 300 - 6 - 28
    expect(editorInput().value).toBe('draft survives')

    // The captured fragment leaving the DOM removes the anchor: the editor closes.
    window.document.querySelector('[data-slot="aui_assistant-message-root"]')!.remove()
    act(() => {
      window.document.dispatchEvent(new Event('scroll'))
    })
    expect(window.document.querySelector('[data-slot="quote-comment-editor"]')).toBeNull()
  })
})

describe('placePopup', () => {
  const size = { height: 28, width: 120 }
  const viewport = { height: 768, width: 1024 }

  it('centers above the anchor when there is room', () => {
    expect(placePopup({ bottom: 112, x: 300, y: 100 }, size, viewport)).toEqual({ below: false, left: 240, top: 66 })
  })

  it('flips below when the top edge leaves no room above', () => {
    // Above would need top = 2 - 6 - 28 = -32; below fits at 12 + 6 = 18.
    expect(placePopup({ bottom: 12, x: 125, y: 2 }, size, viewport)).toEqual({ below: true, left: 65, top: 18 })
  })

  it('clamps horizontally at both viewport edges', () => {
    expect(placePopup({ bottom: 112, x: 1014, y: 100 }, size, viewport).left).toBe(896) // 1024 - 120 - 8
    expect(placePopup({ bottom: 12, x: 4, y: 2 }, size, viewport).left).toBe(8) // 4 - 60 = -56 → margin
  })

  it('stays on screen when neither side of the anchor fits', () => {
    // 24px-tall viewport: above needs -32, below needs 18 + 28 = 46 > 24 - 8.
    expect(placePopup({ bottom: 12, x: 125, y: 2 }, size, { height: 24, width: 400 })).toEqual({
      below: false,
      left: 65,
      top: 8
    })
  })
})