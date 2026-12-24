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
 *
 * Each resolved draft quote also carries a small numbered marker (1-based, in
 * draft order) portalled to the body — outside the observed message subtree,
 * so repainting markers never feeds the MutationObserver. Markers are plain
 * DOM anchored to the quote's last measurable Range rect; they render even
 * where the Custom Highlight API is unavailable.
 */
import './quote-highlight.css'

import { useStore } from '@nanostores/react'
import { type CSSProperties, type RefObject, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { release, sharedHighlight } from '../overlay/highlights'

import { quoteRange } from './quote-highlight'
import { type createQuoteStack, QuoteStackContext } from './quote-stack'

const HIGHLIGHT_NAME = 'hermes-quote'
const REMOUNT_RECOMPUTE_MS = 150

/** One numbered marker beside a resolved draft quote. `left`/`top` are page
 * coordinates of the anchor, null when the quote's Range has no measurable
 * rect — the marker still renders, unpositioned. */
type QuoteMarker = {
  id: string
  number: number
  left: null | number
  top: null | number
}

/** Marker appearance, inline so the layer needs no new stylesheet. */
const MARKER_STYLE: CSSProperties = {
  position: 'absolute',
  transform: 'translate(2px, -100%)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: '1rem',
  height: '1rem',
  padding: '0 0.2rem',
  borderRadius: '999px',
  backgroundColor: 'var(--ui-blue, #0053fd)',
  color: '#ffffff',
  fontSize: '0.625rem',
  fontWeight: 600,
  lineHeight: 1,
  pointerEvents: 'none',
  userSelect: 'none'
}

/** The Custom Highlight API ships with the app's Electron (Chromium 122+);
 * guard anyway so an exotic embed degrades to no highlight, never a crash. */
function highlightApiAvailable(): boolean {
  return typeof CSS !== 'undefined' && Boolean(CSS.highlights)
}

/**
 * Marker anchor for a resolved quote: the last non-empty client rect of its
 * Range, converted to page coordinates. Null when nothing is measurable.
 */
function markerAnchor(range: Range): { left: number; top: number } | null {
  // jsdom (the test environment) does not implement Range.getClientRects;
  // Chromium always does. Without a rect the marker renders unpositioned.
  if (typeof range.getClientRects !== 'function') {
    return null
  }
  const rects = range.getClientRects()
  for (let index = rects.length - 1; index >= 0; index -= 1) {
    const rect = rects.item(index)
    if (rect && rect.width > 0 && rect.height > 0) {
      return { left: rect.right + window.scrollX, top: rect.bottom + window.scrollY }
    }
  }
  return null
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
  const [markers, setMarkers] = useState<QuoteMarker[]>([])

  const releasePainted = useCallback(() => {
    if (!highlightApiAvailable()) {
      return
    }
    release(HIGHLIGHT_NAME, paintedRef.current)
    paintedRef.current = new Set()
  }, [])

  const repaint = useCallback(() => {
    // Resolve every draft quote once; the markers and the shared highlight
    // consume the same Ranges, so they can never disagree about what is painted.
    const scope = scopeRef.current
    const resolved: Array<{ id: string; index: number; range: Range }> = []
    if (scope) {
      quotes.forEach((quote, index) => {
        const range = quoteRange(scope, quote)
        if (range) {
          resolved.push({ id: quote.id, index, range })
        }
      })
    }
    setMarkers(
      resolved.map(({ id, index, range }) => {
        const anchor = markerAnchor(range)
        return { id, number: index + 1, left: anchor?.left ?? null, top: anchor?.top ?? null }
      })
    )
    if (!highlightApiAvailable()) {
      return
    }
    releasePainted()
    if (resolved.length === 0) {
      return
    }
    const highlight = sharedHighlight(HIGHLIGHT_NAME)
    for (const { range } of resolved) {
      highlight.add(range)
    }
    paintedRef.current = new Set(resolved.map(entry => entry.range))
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

  if (markers.length === 0) {
    return null
  }
  return createPortal(
    <div data-slot="quote-markers">
      {markers.map(marker => (
        <span
          key={marker.id}
          aria-hidden="true"
          data-quote-marker={marker.id}
          data-quote-marker-number={marker.number}
          style={{ ...MARKER_STYLE, left: marker.left ?? undefined, top: marker.top ?? undefined }}
        >
          {marker.number}
        </span>
      ))}
    </div>,
    document.body
  )
}