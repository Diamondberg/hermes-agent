/**
 * The inline source highlight — paints the persistent warm-gold mark on
 * fragments quoted into this chat's draft stack.
 *
 * Follows the overlay convention (`overlay/text-effect.css` +
 * `overlay/highlights.ts`): a static `::highlight(hermes-quote)` rule and the
 * shared registry entry, so the message DOM and Markdown are never rewritten.
 * Each chat surface tracks only its own Ranges, which is what gives the
 * per-chat cleanup: removing a quote, switching chat (the surface swaps stacks
 * without remounting this layer), or unmounting clears exactly this surface's
 * marks.
 *
 * The mark is re-resolved from the stored offsets whenever the stack changes,
 * and a debounced MutationObserver re-resolves it when message content
 * remounts underneath a stable stack. Resolution is by offset, never by text
 * search — see `quote-highlight.ts`.
 */
import './quote-highlight.css'

import { useStore } from '@nanostores/react'
import { type RefObject, useCallback, useContext, useEffect, useRef } from 'react'

import { release, sharedHighlight } from '../overlay/highlights'

import { quoteRanges } from './quote-highlight'
import { type createQuoteStack, QuoteStackContext } from './quote-stack'

const HIGHLIGHT_NAME = 'hermes-quote'
const REMOUNT_RECOMPUTE_MS = 150

/** The Custom Highlight API ships with the app's Electron (Chromium 122+);
 * guard anyway so an exotic embed degrades to no highlight, never a crash. */
function highlightApiAvailable(): boolean {
  return typeof CSS !== 'undefined' && Boolean(CSS.highlights)
}

export function QuoteHighlightLayer({ scopeRef }: { scopeRef: RefObject<null | HTMLElement> }) {
  const stack = useContext(QuoteStackContext)
  return stack ? <QuoteHighlightContent scopeRef={scopeRef} stack={stack} /> : null
}

function QuoteHighlightContent({
  scopeRef,
  stack
}: {
  scopeRef: RefObject<null | HTMLElement>
  stack: ReturnType<typeof createQuoteStack>
}) {
  const quotes = useStore(stack.$quoteStack)
  // Ranges this surface currently paints. Released wholesale on every
  // recompute, so stale Ranges (e.g. from a remounted message) never linger.
  const paintedRef = useRef<Set<Range>>(new Set())

  const releasePainted = useCallback(() => {
    if (!highlightApiAvailable()) {
      return
    }
    release(HIGHLIGHT_NAME, paintedRef.current)
    paintedRef.current = new Set()
  }, [])

  const repaint = useCallback(() => {
    if (!highlightApiAvailable()) {
      return
    }
    releasePainted()
    if (quotes.length === 0) {
      return
    }
    const ranges = quoteRanges(scopeRef.current, quotes)
    if (ranges.length === 0) {
      return
    }
    const highlight = sharedHighlight(HIGHLIGHT_NAME)
    for (const range of ranges) {
      highlight.add(range)
    }
    paintedRef.current = new Set(ranges)
  }, [quotes, releasePainted, scopeRef])

  useEffect(() => {
    repaint()
  }, [repaint])

  // Unmount cleanup: this surface's marks leave the shared registry with it.
  useEffect(() => releasePainted, [releasePainted])

  // Message content can remount under a stable stack (session switch-in,
  // edit/reload); the debounced observer re-resolves the offsets so the mark
  // comes back. No observation while nothing is quoted.
  useEffect(() => {
    if (quotes.length === 0) {
      return
    }
    const scope = scopeRef.current
    if (!scope) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      timer = setTimeout(repaint, REMOUNT_RECOMPUTE_MS)
    })
    observer.observe(scope, { characterData: true, childList: true, subtree: true })
    return () => {
      observer.disconnect()
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }, [quotes, repaint, scopeRef])

  return null
}