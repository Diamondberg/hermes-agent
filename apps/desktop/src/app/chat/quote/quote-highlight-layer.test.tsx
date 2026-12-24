// @vitest-environment jsdom
/**
 * The inline source highlight pins three things: the mark follows the draft
 * stack (added → painted, removed → cleared), it is scoped to one chat
 * surface (switching chats clears the previous chat's mark, switching back
 * restores it from the restored stack), and a message remount under a stable
 * stack re-resolves the stored offsets instead of painting a stale Range.
 * Legacy quotes without offsets paint nothing, and a missing Custom Highlight
 * API degrades to no mark instead of crashing the chat surface.
 */
import { act, cleanup, render } from '@testing-library/react'
import { type RefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { QuoteHighlightLayer } from './quote-highlight-layer'
import { createQuoteStack, QuoteStackContext } from './quote-stack'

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

function renderLayer(stack: ReturnType<typeof createQuoteStack>, messageElement: HTMLElement) {
  const scope = globalThis.document.createElement('div')
  scope.append(messageElement)
  globalThis.document.body.append(scope)
  const scopeRef: RefObject<null | HTMLElement> = { current: scope }
  const tree = (
    <QuoteStackContext.Provider value={stack}>
      <QuoteHighlightLayer scopeRef={scopeRef} />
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