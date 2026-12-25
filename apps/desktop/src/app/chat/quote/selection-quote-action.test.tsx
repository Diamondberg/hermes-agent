// @vitest-environment jsdom
/**
 * The floating selection popover for annotations: "Add to chat" opens an
 * optional inline comment field beside the fragment, and confirming it
 * (the field's blue checkmark button — Enter in the field never confirms)
 * adds exactly one annotation to the chat's scoped quote stack — with the
 * entered comment, or empty when left blank — while
 * "Copy" writes only the selected plain text to the clipboard and creates
 * nothing. Plus the invariants the popover must hold: accidental selections
 * show nothing and never enter the stack, a new selection replaces the
 * unconfirmed popover or field, the selection collapse the field's own focus
 * causes keeps both, Escape dismisses either without touching the stack, a
 * capture never crosses chats (swapping the scoped stack drops
 * it), and the popup clamps itself inside the viewport (flip below near the
 * top edge, edge clamping, close on scroll).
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
  if (this instanceof HTMLButtonElement || this.matches('[data-slot="quote-selection-popover"]')) {
    return toDomRect(POPUP_TEST_SIZE)
  }
  return realElementRect.call(this)
}

const FRAGMENT_TEXT = 'the selected fragment'

/** Scopes created by tests; removed after each one. */
const mountedScopes: HTMLElement[] = []

function createMountedScope(messageHtml = `<p>${FRAGMENT_TEXT}</p>`): HTMLElement {
  const scope = window.document.createElement('div')
  scope.innerHTML = `<div data-slot="aui_assistant-message-root" data-message-id="m1">${messageHtml}</div>`
  window.document.body.appendChild(scope)
  mountedScopes.push(scope)
  return scope
}

interface MountedAction {
  scope: HTMLElement
  scopeRef: { current: null | HTMLElement }
}

function renderAction(scope: HTMLElement = createMountedScope()): MountedAction {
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

/** The optional inline comment field "Add to chat" opens beside the fragment. */
function commentField(): HTMLInputElement {
  const input = window.document.querySelector<HTMLInputElement>('[data-slot="quote-selection-comment"]')
  expect(input, 'inline comment field').toBeTruthy()
  return input!
}

/** The field's only confirmation: the blue checkmark button. */
function confirmButton(): HTMLButtonElement {
  const button = window.document.querySelector<HTMLButtonElement>('[data-slot="quote-selection-confirm"]')
  expect(button, 'confirmation checkmark').toBeTruthy()
  return button!
}

/** Confirms the open comment field the way a user does: the checkmark. */
function confirmWithCheckmark(): void {
  fireEvent.click(confirmButton())
}

afterEach(() => {
  cleanup()
  vi.mocked(writeClipboardText).mockClear()
  window.getSelection()?.removeAllRanges()
  stack.$quoteStack.set([])
  window.document.querySelectorAll('[data-slot="quote-selection-popover"], body > button').forEach(el => el.remove())
  mountedScopes.splice(0).forEach(scope => scope.remove())
  selectionRect = { ...ZERO_RECT }
})

describe('SelectionQuoteAction add to chat', () => {
  it('confirms the comment field into exactly one stack annotation', () => {
    renderAction()
    selectFragment()

    // "Add to chat" opens the optional field beside the fragment — nothing
    // reaches the stack until the field is confirmed.
    fireEvent.click(popoverAction('Add to chat'))
    expect(commentField()).toBeTruthy()
    expect(stack.$quoteStack.get()).toEqual([])

    fireEvent.change(commentField(), { target: { value: 'why this part' } })
    confirmWithCheckmark()

    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ comment: 'why this part', messageId: 'm1', text: FRAGMENT_TEXT })

    // The field is gone and the highlight is cleared with it.
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
    expect(window.getSelection()?.isCollapsed).toBe(true)

    // A second selection commits a second annotation — never a double-fire.
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    confirmWithCheckmark()
    expect(stack.$quoteStack.get()).toHaveLength(2)
  })

  it('commits a field left blank as one annotation with an empty comment', () => {
    renderAction()
    selectFragment()

    // The checkmark — not Enter, not typing — commits a field left blank.
    fireEvent.click(popoverAction('Add to chat'))
    confirmWithCheckmark()

    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ comment: '', messageId: 'm1', text: FRAGMENT_TEXT })
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
  })

  it('does not confirm on Enter in the field', () => {
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(commentField(), { target: { value: 'draft' } })

    fireEvent.keyDown(commentField(), { key: 'Enter' })

    // Enter in the field is not a confirmation: nothing entered the stack
    // and the field stays open with the draft intact.
    expect(stack.$quoteStack.get()).toEqual([])
    expect(commentField().value).toBe('draft')
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeTruthy()
  })

  it('offers the confirmation as a focusable blue checkmark button', () => {
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(commentField(), { target: { value: 'the comment' } })

    const button = confirmButton()
    // A real <button>: the platform's keyboard activation (Enter/Space on
    // the focused button fires click) applies to it. jsdom does not
    // simulate that, so the contract pinned here is the button semantics
    // themselves — focusable, labelled, and blue.
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('aria-label')).toBe('Confirm quote')
    expect(button.className).toContain('text-(--ui-blue)')

    // Moving focus to the button (the Tab half of the keyboard path) keeps
    // the typed draft; activating the focused button confirms with it —
    // equivalent to the click path.
    button.focus()
    expect(window.document.activeElement).toBe(button)
    expect(commentField().value).toBe('the comment')
    fireEvent.click(button)

    expect(stack.$quoteStack.get()).toHaveLength(1)
    expect(stack.$quoteStack.get()[0]).toMatchObject({ comment: 'the comment', messageId: 'm1', text: FRAGMENT_TEXT })
  })

  it('records offsets of the selected occurrence when the excerpt repeats', () => {
    // "alpha" occurs twice — at 6 and at 19. Each selection must record its
    // own occurrence: searching the message text for the fragment would
    // report 6 both times, so the offsets come from the DOM Range itself.
    const scope = createMountedScope('<p>first alpha second alpha</p>')
    renderAction(scope)

    selectSubRange(6, 11)
    fireEvent.click(popoverAction('Add to chat'))
    confirmWithCheckmark()
    selectSubRange(19, 24)
    fireEvent.click(popoverAction('Add to chat'))
    confirmWithCheckmark()

    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(2)
    expect(quotes[0]).toMatchObject({ messageId: 'm1', sourceEnd: 11, sourceStart: 6, text: 'alpha' })
    expect(quotes[1]).toMatchObject({ messageId: 'm1', sourceEnd: 24, sourceStart: 19, text: 'alpha' })

    // The offsets locate the fragment inside the message's rendered text.
    const messageText = scope.querySelector('[data-slot="aui_assistant-message-root"]')!.textContent ?? ''
    expect(messageText.slice(quotes[1].sourceStart, quotes[1].sourceEnd)).toBe('alpha')
  })

  it('dismisses the popover on Escape without touching the stack', () => {
    renderAction()
    selectFragment()
    expect(popover()).toBeTruthy()

    act(() => {
      window.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })

    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
    expect(stack.$quoteStack.get()).toEqual([])
  })

  it('Escape inside the open comment field dismisses it and adds nothing', () => {
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(commentField(), { target: { value: 'draft' } })

    act(() => {
      window.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })

    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
    expect(stack.$quoteStack.get()).toEqual([])
  })

  it('changing the selection while the comment field is open adds nothing', () => {
    renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(commentField(), { target: { value: 'draft' } })

    // A new selection replaces the unconfirmed field in place — one surface,
    // never two — and the abandoned draft never reaches the stack.
    selectSubRange(0, 10)
    expect(window.document.querySelectorAll('[data-slot="quote-selection-popover"]')).toHaveLength(1)
    expect(window.document.querySelector('[data-slot="quote-selection-comment"]')).toBeNull()
    expect(stack.$quoteStack.get()).toEqual([])

    // The fresh selection commits only itself.
    fireEvent.click(popoverAction('Add to chat'))
    confirmWithCheckmark()
    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ comment: '', text: 'the select' })
  })

  it('keeps the open comment field through the selection collapse its focus causes', () => {
    const { scope } = renderAction()
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(commentField(), { target: { value: 'draft' } })

    // Focusing the field collapses the native selection in real Chromium —
    // the selection anchor moves into the field and a selectionchange fires
    // (verified against Electron). That editor-triggered cancellation must
    // not dismiss the field or drop the captured fragment.
    act(() => {
      window.getSelection()?.removeAllRanges()
      window.document.dispatchEvent(new Event('selectionchange'))
    })

    expect(commentField().value).toBe('draft')
    expect(stack.$quoteStack.get()).toEqual([])

    // Confirming still commits exactly the originally captured fragment —
    // with the offsets the inline highlight and the numbered marker resolve
    // against.
    confirmWithCheckmark()
    const quotes = stack.$quoteStack.get()
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ comment: 'draft', messageId: 'm1', text: FRAGMENT_TEXT })
    const messageText = scope.querySelector('[data-slot="aui_assistant-message-root"]')!.textContent ?? ''
    expect(messageText.slice(quotes[0].sourceStart, quotes[0].sourceEnd)).toBe(FRAGMENT_TEXT)
  })

  it('drops the shown popover when the scoped stack changes (chat switch)', () => {
    // The chat surface keys its quote stacks per chat and swaps the context
    // value on switch WITHOUT remounting this component — the capture must not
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

    // Show the popover in chat A…
    selectFragment()
    expect(popover()).toBeTruthy()

    // …then switch chats: the scoped stack changes under the same mount.
    view.rerender(tree(stackB))

    // The orphaned popover is dropped; nothing was committed to either stack.
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
    expect(stackA.$quoteStack.get()).toEqual([])
    expect(stackB.$quoteStack.get()).toEqual([])

    // The new chat's flow works from a clean state.
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    confirmWithCheckmark()

    expect(stackB.$quoteStack.get()).toHaveLength(1)
    expect(stackB.$quoteStack.get()[0]).toMatchObject({ comment: '', messageId: 'm1', text: FRAGMENT_TEXT })
    expect(stackA.$quoteStack.get()).toEqual([])
  })

  it('drops an open comment field when the scoped stack changes (chat switch)', () => {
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

    // Open the comment field with a draft in chat A…
    selectFragment()
    fireEvent.click(popoverAction('Add to chat'))
    fireEvent.change(commentField(), { target: { value: 'draft' } })
    expect(commentField()).toBeTruthy()

    // …then switch chats: the orphaned field must not linger over the new
    // chat, and its draft must not reach either stack.
    view.rerender(tree(stackB))

    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
    expect(stackA.$quoteStack.get()).toEqual([])
    expect(stackB.$quoteStack.get()).toEqual([])
  })

  it('is a no-op without a quote stack provider (legacy no-provider)', () => {
    const scope = createMountedScope()
    const scopeRef = { current: scope as null | HTMLElement }
    render(
      <I18nProvider configClient={null} initialLocale="en">
        <SelectionQuoteAction scopeRef={scopeRef} />
      </I18nProvider>
    )
    selectFragment()
    expect(popover()).toBeTruthy()

    // Without a stack there is nowhere to quote: the action does nothing and
    // the popover simply stays — no crash, nothing created, no field opened.
    fireEvent.click(popoverAction('Add to chat'))
    expect(popover()).toBeTruthy()
    expect(window.document.querySelector('[data-slot="quote-selection-comment"]')).toBeNull()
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
    // never two — and nothing entered the stack along the way.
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

  it('clamps the popover inside the viewport (flip below + left edge)', () => {
    // Anchor at the top-left corner: no room above, and centering overflows left.
    selectionRect = { bottom: 6, height: 6, left: 4, top: 0, width: 30 }
    renderAction()
    selectFragment()

    const surface = popover()
    expect(surface.style.top).toBe('12px') // selection bottom 6 + gap 6
    expect(surface.style.left).toBe('8px') // 19 - 60 = -41 → margin 8
  })

  it('closes the popover on scroll so it never floats over unrelated text', () => {
    selectionRect = { bottom: 110, height: 10, left: 100, top: 100, width: 50 }
    renderAction()
    selectFragment()
    expect(popover()).toBeTruthy()

    act(() => {
      window.document.dispatchEvent(new Event('scroll'))
    })
    expect(window.document.querySelector('[data-slot="quote-selection-popover"]')).toBeNull()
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