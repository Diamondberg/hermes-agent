/**
 * Resolves pending quote annotations to rendered-text Ranges inside a chat
 * surface's thread scope — the pure half of the inline source highlight.
 *
 * The contract mirrors the capture in `selection-quote-action.tsx`:
 * `sourceStart`/`sourceEnd` are UTF-16 offsets into the source message's
 * rendered text (the `textContent` serialization `Range.toString()` measured
 * at capture time). Resolution is therefore by offset, never by searching the
 * message text — two identical excerpts highlight the occurrence the user
 * selected, not the first text match.
 *
 * Safety rails: a quote with no offsets or no message id (legacy annotations)
 * resolves to nothing, and offsets that no longer read as the quoted text —
 * e.g. after the message remounted with different content — resolve to
 * nothing rather than mis-painting a different fragment.
 */
import { type PendingQuote } from './quote-stack'
import { ASSISTANT_MESSAGE_SELECTOR } from './selection-quote-action'

/** The assistant message element a quote's offsets were captured against. */
function sourceMessage(scope: HTMLElement, messageId: string | null): HTMLElement | null {
  if (messageId === null) {
    return null
  }
  for (const element of scope.querySelectorAll(ASSISTANT_MESSAGE_SELECTOR)) {
    if (element.getAttribute('data-message-id') === messageId) {
      return element as HTMLElement
    }
  }
  return null
}

/**
 * UTF-16 offset range `[start, end)` inside `root`'s rendered text, or null
 * when the offsets fall outside it. Walks text nodes in document order — the
 * same serialization the capture measured prefixes with.
 */
export function textOffsetRange(root: HTMLElement, start: number, end: number): Range | null {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
    return null
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode() as Text | null
  let nodeStart = 0
  let startNode: Text | null = null
  let startAt = 0
  let endNode: Text | null = null
  let endAt = 0
  while (node) {
    const nodeEnd = nodeStart + node.length
    if (startNode === null && nodeEnd > start) {
      startNode = node
      startAt = start - nodeStart
    }
    if (nodeEnd >= end) {
      endNode = node
      endAt = end - nodeStart
      break
    }
    nodeStart = nodeEnd
    node = walker.nextNode() as Text | null
  }
  if (!startNode || !endNode) {
    return null
  }
  const range = document.createRange()
  range.setStart(startNode, startAt)
  range.setEnd(endNode, endAt)
  return range
}

/**
 * One paintable Range for a quote inside `scope`, or null when it cannot be
 * highlighted: a legacy quote without offsets, a missing source message, or
 * offsets that no longer read as the quoted text after a content remount.
 */
export function quoteRange(scope: HTMLElement, quote: PendingQuote): Range | null {
  const { messageId, sourceStart: start, sourceEnd: end } = quote
  if (start === undefined || end === undefined) {
    return null
  }
  const message = sourceMessage(scope, messageId)
  if (!message) {
    return null
  }
  // Offsets are authoritative, but the fragment must still read as the quoted
  // text: after an edit or remount the same offsets may land somewhere else,
  // and painting the wrong fragment is worse than painting none. The stored
  // text is the trimmed selection.
  const messageText = message.textContent ?? ''
  if (messageText.slice(start, end).trim() !== quote.text.trim()) {
    return null
  }
  return textOffsetRange(message, start, end)
}

/** Ranges for every highlightable quote in the stack, in stack order. */
export function quoteRanges(scope: null | HTMLElement, quotes: readonly PendingQuote[]): Range[] {
  if (!scope) {
    return []
  }
  const ranges: Range[] = []
  for (const quote of quotes) {
    const range = quoteRange(scope, quote)
    if (range) {
      ranges.push(range)
    }
  }
  return ranges
}