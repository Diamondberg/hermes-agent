// @vitest-environment jsdom
/**
 * The highlight resolves pending quotes to Ranges by their stored UTF-16
 * offsets — never by searching the message text. These tests pin the contract
 * the capture in `selection-quote-action.tsx` promises: a repeated excerpt
 * resolves to the occurrence the user selected, offsets that no longer read as
 * the quoted text (content remounted/edited) resolve to nothing instead of
 * mis-painting, and legacy quotes without offsets simply paint nothing.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { quoteRange, quoteRanges, textOffsetRange } from './quote-highlight'
import { type PendingQuote } from './quote-stack'

/** An assistant message root the way `MessagePrimitive.Root` renders it. */
function message(id: string, paragraphs: string[]): HTMLElement {
  const element = document.createElement('div')
  element.setAttribute('data-message-id', id)
  element.setAttribute('data-slot', 'aui_assistant-message-root')
  for (const paragraph of paragraphs) {
    const p = document.createElement('p')
    p.textContent = paragraph
    element.append(p)
  }
  return element
}

/** The thread-scope container the resolver searches, like the chat surface's
 *  thread bounds div. Messages live INSIDE it, never as the scope itself. */
function surface(...messages: HTMLElement[]): HTMLElement {
  const scope = document.createElement('div')
  for (const element of messages) {
    scope.append(element)
  }
  document.body.append(scope)
  return scope
}

function quote(overrides: Partial<PendingQuote>): PendingQuote {
  return { comment: '', id: 'q1', messageId: 'm1', text: '', ...overrides }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('textOffsetRange', () => {
  it('resolves a fragment inside one text node', () => {
    const element = message('m1', ['The quick brown fox'])
    expect(textOffsetRange(element, 10, 19)?.toString()).toBe('brown fox')
  })

  it('spans element boundaries in document order', () => {
    const element = message('m1', ['alpha ', 'beta'])
    // textContent is "alpha beta"; the fragment crosses the <p> boundary.
    expect(textOffsetRange(element, 2, 9)?.toString()).toBe('pha bet')
  })

  it('returns null when the offsets fall outside the text', () => {
    const element = message('m1', ['short'])
    expect(textOffsetRange(element, 0, 99)).toBeNull()
    expect(textOffsetRange(element, 3, 3)).toBeNull()
    expect(textOffsetRange(element, -1, 3)).toBeNull()
  })
})

describe('quoteRange', () => {
  it('resolves the occurrence the user selected, not the first text match', () => {
    const element = message('m1', ['same words', 'same words'])
    const scope = surface(element)
    // textContent is "same wordssame words"; the SECOND occurrence starts at
    // offset 10, and the range must live in the second paragraph's text node.
    const range = quoteRange(
      scope,
      quote({ messageId: 'm1', sourceEnd: 20, sourceStart: 10, text: 'same words' })
    )
    expect(range?.toString()).toBe('same words')
    expect(range?.startContainer).toBe(element.querySelectorAll('p')[1].firstChild)
  })

  it('ignores legacy quotes without offsets', () => {
    const scope = surface(message('m1', ['legacy fragment']))
    expect(quoteRange(scope, quote({ messageId: 'm1', text: 'legacy fragment' }))).toBeNull()
  })

  it('ignores quotes without a source message', () => {
    const scope = surface(message('m1', ['orphan']))
    expect(
      quoteRange(scope, quote({ messageId: null, sourceEnd: 3, sourceStart: 0, text: 'orp' }))
    ).toBeNull()
  })

  it('refuses offsets that no longer read as the quoted text', () => {
    // Captured "brown fox" at [10,19); the message remounted with new content.
    const scope = surface(message('m1', ['The very lazy dog here']))
    expect(
      quoteRange(scope, quote({ messageId: 'm1', sourceEnd: 19, sourceStart: 10, text: 'brown fox' }))
    ).toBeNull()
  })

  it('accepts a selection whose stored text was trimmed', () => {
    const scope = surface(message('m1', ['the brown fox jumps']))
    // The selection included the trailing space; the stored text is trimmed,
    // but the offsets still cover the raw fragment.
    const range = quoteRange(
      scope,
      quote({ messageId: 'm1', sourceEnd: 14, sourceStart: 4, text: 'brown fox' })
    )
    expect(range?.toString()).toBe('brown fox ')
  })
})

describe('quoteRanges', () => {
  it('resolves highlightable quotes in stack order and skips the rest', () => {
    const scope = surface(message('m1', ['one two three']))
    const legacy = quote({ id: 'legacy', messageId: 'm1', text: 'one' })
    const first = quote({ id: 'a', messageId: 'm1', sourceEnd: 3, sourceStart: 0, text: 'one' })
    const missing = quote({ id: 'b', messageId: 'nope', sourceEnd: 3, sourceStart: 0, text: 'one' })
    const ranges = quoteRanges(scope, [legacy, first, missing])
    expect(ranges).toHaveLength(1)
    expect(ranges[0].toString()).toBe('one')
  })

  it('returns nothing without a scope', () => {
    expect(quoteRanges(null, [quote({ text: 'x' })])).toEqual([])
  })
})