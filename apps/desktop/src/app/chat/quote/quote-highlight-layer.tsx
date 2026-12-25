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
 * so repainting markers never feeds the MutationObserver. Markers are buttons
 * anchored to the quote's last measurable Range rect; activating one opens an
 * opaque comment editor beside it, writing through the same stack the tray
 * reads. Markers render even where the Custom Highlight API is unavailable.
 */
import './quote-highlight.css'

import { useStore } from '@nanostores/react'
import { type CSSProperties, type RefObject, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useI18n } from '@/i18n'

import { release, sharedHighlight } from '../overlay/highlights'

import { quoteRange } from './quote-highlight'
import { type createQuoteStack, QuoteStackContext } from './quote-stack'

const HIGHLIGHT_NAME = 'hermes-quote'
const REMOUNT_RECOMPUTE_MS = 150
/** Id of the single inline comment editor (the open marker's `aria-controls` target). */
const COMMENT_EDITOR_ID = 'quote-comment-editor'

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
  cursor: 'pointer',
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
  const { t } = useI18n()
  // Ranges this surface currently paints. Released wholesale on every
  // recompute, so stale Ranges (e.g. from a remounted message) never linger.
  const paintedRef = useRef<Set<Range>>(new Set())
  const [markers, setMarkers] = useState<QuoteMarker[]>([])
  // Which quote's comment editor is open, by quote id; null when closed.
  const [openQuoteId, setOpenQuoteId] = useState<null | string>(null)
  const markerRefs = useRef(new Map<string, HTMLButtonElement>())
  // Chat switch swaps the stack without remounting this layer; an editor open
  // on the previous chat's quote must not linger over the new chat. Reset
  // during render (the "adjust state when props change" pattern), not via an
  // effect — a ref mirrored from the prop would lag one render.
  const [editorStack, setEditorStack] = useState(stack)
  if (editorStack !== stack) {
    setEditorStack(stack)
    setOpenQuoteId(null)
  }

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

  const closeEditor = useCallback((markerId: string) => {
    setOpenQuoteId(null)
    markerRefs.current.get(markerId)?.focus()
  }, [])

  // The editor dies with its quote: removing the quote (or losing its marker
  // to a remount) closes it instead of leaving an editor with nothing to edit.
  useEffect(() => {
    if (openQuoteId !== null && !markers.some(marker => marker.id === openQuoteId)) {
      setOpenQuoteId(null)
    }
  }, [markers, openQuoteId])

  // A fresh text selection means the user is quoting something new: an open
  // editor must not linger over it. Closing dismisses only the editor — the
  // quote, its number and its comment stay in the stack. The editor's own
  // autoFocus collapses the selection (isCollapsed), so opening it never
  // trips this listener.
  useEffect(() => {
    if (openQuoteId === null) {
      return
    }
    const onSelectionChange = (): void => {
      const selection = document.getSelection()
      if (selection && !selection.isCollapsed && selection.toString().trim() !== '') {
        setOpenQuoteId(null)
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [openQuoteId])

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

  const openMarker = openQuoteId === null ? undefined : markers.find(marker => marker.id === openQuoteId)
  const openQuote = openMarker === undefined ? undefined : quotes.find(quote => quote.id === openMarker.id)

  if (markers.length === 0) {
    return null
  }
  return createPortal(
    <div data-slot="quote-markers">
      {markers.map(marker => (
        <button
          aria-controls={openQuoteId === marker.id ? COMMENT_EDITOR_ID : undefined}
          aria-expanded={openQuoteId === marker.id}
          aria-label={`${marker.number}. ${t.quote.commentPlaceholder}`}
          data-quote-marker={marker.id}
          data-quote-marker-number={marker.number}
          key={marker.id}
          onClick={() => setOpenQuoteId(current => (current === marker.id ? null : marker.id))}
          ref={element => {
            if (element) {
              markerRefs.current.set(marker.id, element)
            } else {
              markerRefs.current.delete(marker.id)
            }
          }}
          style={{ ...MARKER_STYLE, left: marker.left ?? undefined, top: marker.top ?? undefined }}
          type="button"
        >
          {marker.number}
        </button>
      ))}
      {openMarker !== undefined && openQuote !== undefined && (
        <div
          className="absolute w-64 rounded-md border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) p-1.5 shadow-lg"
          data-slot="quote-comment-editor"
          id={COMMENT_EDITOR_ID}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault()
              closeEditor(openQuote.id)
            }
          }}
          // Directly below the marker: the marker's box ends at its anchor
          // `top` and is inset 2px like the marker's own translate.
          style={{
            left: openMarker.left === null ? undefined : openMarker.left + 2,
            top: openMarker.top === null ? undefined : openMarker.top + 4
          }}
        >
          <input
            aria-label={t.quote.commentPlaceholder}
            autoFocus
            className="w-full rounded border border-(--ui-stroke-tertiary) bg-transparent px-1.5 py-0.5 text-xs text-(--ui-text-primary) outline-hidden placeholder:text-(--ui-text-tertiary) focus:border-(--ui-stroke-secondary)"
            key={openQuote.id}
            onChange={event => stack.setQuoteComment(openQuote.id, event.target.value)}
            placeholder={t.quote.commentPlaceholder}
            value={openQuote.comment}
          />
        </div>
      )}
    </div>,
    document.body
  )
}