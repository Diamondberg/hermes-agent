// @vitest-environment jsdom
/**
 * The inline source highlight pins three things: the mark follows the draft
 * stack (added → painted, removed → cleared), it is scoped to one chat
 * surface (switching chats clears the previous chat's mark, switching back
 * restores it from the restored stack), and a message remount under a stable
 * stack re-resolves the stored offsets instead of painting a stale Range.
 * Legacy quotes without offsets paint nothing, and a missing Custom Highlight
 * API degrades to no mark instead of crashing the chat surface.
 *
 * The numbered markers are keyboard-accessible buttons: activating one opens
 * the optional comment editor beside it, edits write through the stack to
 * that quote alone (the tray reflects them), and Escape, quote removal, a
 * fresh selection, or a chat switch closes the editor.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { type RefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { QuoteHighlightLayer } from './quote-highlight-layer'
import { createQuoteStack, QuoteStackContext } from './quote-stack'
import { QuoteTray } from './quote-tray'

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      quote: {
        annotationCount: (count: number) => `${count} annotations`,
        commentPlaceholder: 'Add a comment…'
      }
    }
  })
}))

class FakeHighlight extends Set<Range> {}

const registry = new Map<string, FakeHighlight>()

function paintedRanges(): Range[] {
  return [...registry.values()].flatMap(highlight => [...highlight])
}

function painted(): string[] {
  return paintedRanges().map(range => range.toString())
}

/** The numbered markers portalled to the body, in DOM order. */
function markers(): HTMLElement[] {
  return [...globalThis.document.querySelectorAll<HTMLElement>('[data-quote-marker]')]
}

/** The inline comment editor portalled with the markers, when open. */
function editor(): HTMLElement | null {
  return globalThis.document.querySelector('[data-slot="quote-comment-editor"]')
}

function editorInput(): HTMLInputElement | null {
  return editor()?.querySelector('input') ?? null
}

/** An assistant message root the way `MessagePrimitive.Root` renders it. */
function message(id: string, paragraphs: string[]): HTMLElement {
  const element = globalThis.document.createElement('div')
  element.setAttribute('data-message-id', id)
  element.setAttribute('data-slot', 'aui_assistant-message-root')
  for (const paragraph of paragraphs) {
    const p = globalThis.document.createElement('p')
    p.textContent = paragraph
    element.append(p)
  }
  return element
}

function renderLayer(
  stack: ReturnType<typeof createQuoteStack>,
  messageElement: HTMLElement,
  withTray = false
) {
  const scope = globalThis.document.createElement('div')
  scope.append(messageElement)
  globalThis.document.body.append(scope)
  const scopeRef: RefObject<null | HTMLElement> = { current: scope }
  const tree = (
    <QuoteStackContext.Provider value={stack}>
      <QuoteHighlightLayer scopeRef={scopeRef} />
      {withTray ? <QuoteTray /> : null}
    </QuoteStackContext.Provider>
  )
  return { scopeRef, view: render(tree) }
}

beforeEach(() => {
  registry.clear()
  vi.stubGlobal('Highlight', FakeHighlight)
  vi.stubGlobal('CSS', { highlights: registry })
})

afterEach(() => {
  cleanup()
  globalThis.document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('QuoteHighlightLayer', () => {
  it('paints the quoted fragment while it is in the draft stack', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)
    expect(painted()).toEqual([])

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    expect(painted()).toEqual(['brown fox'])
  })

  it('highlights the selected occurrence when two excerpts are identical', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['same words', 'same words'])
    renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'same words', { start: 10, end: 20 })
    })
    const [range] = paintedRanges()
    expect(range.toString()).toBe('same words')
    expect(range.startContainer).toBe(element.querySelectorAll('p')[1].firstChild)
  })

  it('clears the mark when the quote is removed', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    const [quoted] = stack.$quoteStack.get()
    act(() => {
      stack.removeQuote(quoted.id)
    })
    expect(painted()).toEqual([])
    expect(registry.has('hermes-quote')).toBe(false)
  })

  it('clears on chat switch and restores when switching back', () => {
    const stackA = createQuoteStack()
    const stackB = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    const { scopeRef, view } = renderLayer(stackA, element)

    act(() => {
      stackA.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    expect(painted()).toEqual(['brown fox'])

    // The surface swaps stacks on chat switch WITHOUT remounting the layer;
    // the empty stack of the other chat must clear this surface's marks.
    view.rerender(
      <QuoteStackContext.Provider value={stackB}>
        <QuoteHighlightLayer scopeRef={scopeRef} />
      </QuoteStackContext.Provider>
    )
    expect(painted()).toEqual([])

    // Switching back restores the draft stack (the app caches stacks per
    // chat), and the mark comes back re-resolved against the same message.
    view.rerender(
      <QuoteStackContext.Provider value={stackA}>
        <QuoteHighlightLayer scopeRef={scopeRef} />
      </QuoteStackContext.Provider>
    )
    expect(painted()).toEqual(['brown fox'])
  })

  it('re-resolves stored offsets after the message content remounts', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    // Simulate a remount: the text nodes are replaced with identical content,
    // leaving the painted Range pointing at detached nodes.
    const replacement = globalThis.document.createElement('p')
    replacement.textContent = 'the brown fox jumps'
    element.replaceChild(replacement, element.querySelector('p') as Node)

    // A stack change recomputes; the mark must land on the NEW text node.
    act(() => {
      stack.addQuote('m1', 'fox', { start: 10, end: 13 })
    })
    expect(painted()).toEqual(['brown fox', 'fox'])
    expect(paintedRanges()[0].startContainer).toBe(replacement.firstChild)
  })

  it('re-resolves when content remounts under a stable stack', async () => {
    vi.useFakeTimers()
    try {
      const stack = createQuoteStack()
      const element = message('m1', ['the brown fox jumps'])
      renderLayer(stack, element)

      act(() => {
        stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
      })
      const replacement = globalThis.document.createElement('p')
      replacement.textContent = 'the brown fox jumps'
      element.replaceChild(replacement, element.querySelector('p') as Node)

      // The debounced MutationObserver re-resolves without any stack change.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200)
      })
      expect(paintedRanges()[0].startContainer).toBe(replacement.firstChild)
    } finally {
      vi.useRealTimers()
    }
  })

  it('paints nothing for legacy quotes without offsets', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['a legacy fragment'])
    renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'a legacy fragment')
    })
    expect(painted()).toEqual([])
    expect(markers()).toEqual([])
  })

  it('degrades to no mark when the Custom Highlight API is missing', () => {
    vi.stubGlobal('CSS', {})
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    const { view } = renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    expect(registry.size).toBe(0)
    // Markers are plain DOM, so they survive the missing API.
    expect(markers().map(marker => marker.textContent)).toEqual(['1'])
    // Unmounting must not crash on the missing API either.
    view.unmount()
  })

  it('numbers markers by draft order and renumbers on removal', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps over the lazy dog'])
    renderLayer(stack, element)
    expect(markers()).toEqual([])

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
      stack.addQuote('m1', 'lazy dog', { start: 29, end: 37 })
    })
    expect(markers().map(marker => marker.textContent)).toEqual(['1', '2'])

    // Removing the first quote renumbers the survivor: markers follow the
    // current draft order, not ids frozen at add time.
    const [first] = stack.$quoteStack.get()
    act(() => {
      stack.removeQuote(first.id)
    })
    expect(markers().map(marker => marker.textContent)).toEqual(['1'])
  })
})

describe('QuoteHighlightLayer comment editor', () => {
  it('renders each marker as a keyboard-accessible button', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    const [marker] = markers()
    expect(marker.tagName).toBe('BUTTON')
    expect(marker.hasAttribute('aria-hidden')).toBe(false)
    expect(marker.getAttribute('aria-label')).toBe('1. Add a comment…')
    marker.focus()
    expect(globalThis.document.activeElement).toBe(marker)
  })

  it('opens the editor beside the marker, populated with the existing comment', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    const [quote] = stack.$quoteStack.get()
    act(() => {
      stack.setQuoteComment(quote.id, 'explain this')
    })
    expect(editor()).toBeNull()

    fireEvent.click(markers()[0])
    const input = editorInput()
    expect(input?.value).toBe('explain this')
    expect(input?.getAttribute('placeholder')).toBe('Add a comment…')
    // The editor takes focus immediately and announces its trigger.
    expect(globalThis.document.activeElement).toBe(input)
    expect(markers()[0].getAttribute('aria-expanded')).toBe('true')
    // It lives in the marker portal, beside the marker it opened from.
    expect(globalThis.document.querySelector('[data-slot="quote-markers"]')?.contains(editor())).toBe(true)
  })

  it('positions the editor immediately below the opened marker', () => {
    // jsdom has no Range.getClientRects; feed markerAnchor a fake rect so the
    // marker and its editor carry real page coordinates.
    const rect = { bottom: 40, height: 16, right: 120, width: 50 }
    const rectList = Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) })
    Object.defineProperty(globalThis.Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => rectList
    })
    try {
      const stack = createQuoteStack()
      const element = message('m1', ['the brown fox jumps'])
      renderLayer(stack, element)
      act(() => {
        stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
      })
      expect(markers()[0].style.left).toBe('120px')
      expect(markers()[0].style.top).toBe('40px')

      fireEvent.click(markers()[0])
      // The marker's box ends at its anchor top and is inset 2px; the editor
      // opens 4px below that, aligned with the marker's left edge.
      expect(editor()?.style.left).toBe('122px')
      expect(editor()?.style.top).toBe('44px')
    } finally {
      delete (globalThis.Range.prototype as unknown as Record<string, unknown>).getClientRects
    }
  })

  it('edits update only the opened quote and the tray reflects them', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps over the lazy dog'])
    renderLayer(stack, element, true)

    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
      stack.addQuote('m1', 'lazy dog', { start: 29, end: 37 })
    })
    const [first, second] = stack.$quoteStack.get()
    act(() => {
      stack.setQuoteComment(first.id, 'existing note')
    })

    fireEvent.click(markers()[0])
    fireEvent.change(editorInput() as HTMLInputElement, { target: { value: 'edited note' } })

    const edited = stack.$quoteStack.get()
    expect(edited.find(quote => quote.id === first.id)?.comment).toBe('edited note')
    // Isolation: the other quote's comment is untouched.
    expect(edited.find(quote => quote.id === second.id)?.comment).toBe('')
    // The composer-side tray reads the same stack and shows the edit.
    const trayInput = globalThis.document.querySelector<HTMLInputElement>(`[data-quote-entry="${first.id}"] input`)
    expect(trayInput?.value).toBe('edited note')
  })

  it('Escape closes the editor and restores focus to the marker', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)
    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })

    fireEvent.click(markers()[0])
    fireEvent.keyDown(editorInput() as HTMLInputElement, { key: 'Escape' })
    expect(editor()).toBeNull()
    expect(globalThis.document.activeElement).toBe(markers()[0])
  })

  it('clicking the open marker again closes the editor', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)
    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })

    fireEvent.click(markers()[0])
    expect(editor()).not.toBeNull()
    fireEvent.click(markers()[0])
    expect(editor()).toBeNull()
    expect(markers()[0].getAttribute('aria-expanded')).toBe('false')
  })

  it('a fresh selection closes the open editor and keeps the annotation', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    renderLayer(stack, element)
    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    const [quote] = stack.$quoteStack.get()
    act(() => {
      stack.setQuoteComment(quote.id, 'explain this')
    })

    fireEvent.click(markers()[0])
    expect(editor()).not.toBeNull()

    // A new selection means the user is quoting something new: the open
    // editor must not linger over it — while the confirmed annotation, its
    // number and its comment all stay.
    const paragraph = element.querySelector('p')!
    const range = globalThis.document.createRange()
    range.selectNodeContents(paragraph)
    const selection = globalThis.window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    act(() => {
      globalThis.document.dispatchEvent(new Event('selectionchange'))
    })

    expect(editor()).toBeNull()
    expect(stack.$quoteStack.get()).toHaveLength(1)
    expect(stack.$quoteStack.get()[0].comment).toBe('explain this')
    expect(markers().map(marker => marker.textContent)).toEqual(['1'])

    selection.removeAllRanges()
  })

  it('removing the opened quote closes the editor', () => {
    const stack = createQuoteStack()
    const element = message('m1', ['the brown fox jumps over the lazy dog'])
    renderLayer(stack, element)
    act(() => {
      stack.addQuote('m1', 'brown fox', { start: 4, end: 13 })
      stack.addQuote('m1', 'lazy dog', { start: 29, end: 37 })
    })
    const [first] = stack.$quoteStack.get()

    fireEvent.click(markers()[0])
    expect(editor()).not.toBeNull()

    act(() => {
      stack.removeQuote(first.id)
    })
    expect(editor()).toBeNull()
    // The surviving quote keeps its (renumbered) marker.
    expect(markers().map(marker => marker.textContent)).toEqual(['1'])
  })

  it('switching chat closes the editor', () => {
    const stackA = createQuoteStack()
    const stackB = createQuoteStack()
    const element = message('m1', ['the brown fox jumps'])
    const { scopeRef, view } = renderLayer(stackA, element)

    act(() => {
      stackA.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    fireEvent.click(markers()[0])
    expect(editor()).not.toBeNull()

    // Chat switch swaps stacks without remounting the layer; chat B has its
    // own quoted fragment (so markers exist), but the editor from chat A must
    // not follow into the new chat.
    act(() => {
      stackB.addQuote('m1', 'brown fox', { start: 4, end: 13 })
    })
    view.rerender(
      <QuoteStackContext.Provider value={stackB}>
        <QuoteHighlightLayer scopeRef={scopeRef} />
      </QuoteStackContext.Provider>
    )
    expect(markers()).toHaveLength(1)
    expect(editor()).toBeNull()
  })
})