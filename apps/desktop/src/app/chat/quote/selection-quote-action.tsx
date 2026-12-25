/**
 * The floating selection popover for text annotations.
 *
 * When the user selects PART of an assistant reply (the whole selection must
 * live inside ONE assistant message), an opaque popover appears just above
 * the selection with two actions. "Add to chat" opens an optional inline
 * comment field beside the fragment; the field's blue checkmark button is
 * the only confirmation — Enter in the field never confirms — and it adds
 * exactly one annotation to the chat's scoped quote stack — the
 * composer tray — with the entered comment, or an empty one when the field
 * is left blank, and clears the selection. Escape, dismissal, or changing
 * the selection before confirming adds nothing; the selection collapse the
 * field's own focus causes keeps the field and its capture instead. "Copy"
 * copies the selected plain text to the clipboard and creates nothing. A
 * collapsed caret, a selection in the composer, or a cross-message selection
 * shows nothing.
 *
 * Each chat surface mounts one of these, scoped through `scopeRef`, so tiled
 * surfaces never double the button on the same selection. A new selection
 * replaces the stale popover in place, and Escape dismisses it without
 * touching the stack.
 *
 * The popup clamps itself inside the viewport: it flips below the selection
 * when the top edge leaves no room above, and never overflows the sides. On
 * scroll the trigger closes.
 *
 * A capture belongs to the chat that owns the current stack. The chat surface
 * swaps the scoped quote stack on chat switch WITHOUT remounting this
 * component, so the component drops the shown popover when the stack identity
 * changes — a stale excerpt can never be added to a different chat's stack.
 */
import { type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useI18n } from '@/i18n'
import { writeClipboardText } from '@/lib/clipboard'
import { CheckIcon, CopyIcon, QuoteIcon } from '@/lib/icons'

import { type QuoteSourceOffsets, QuoteStackContext, selectionQuoteText } from './quote-stack'

/** The assistant message root `MessagePrimitive.Root` renders; quote capture
 *  and the inline source highlight share this contract. */
export const ASSISTANT_MESSAGE_SELECTOR = '[data-slot="aui_assistant-message-root"]'

/** Gap between a popup and its selection anchor, and the minimum distance a
 * popup keeps from the viewport edge. */
const POPUP_GAP = 6
const POPUP_MARGIN = 8

interface FloatingQuote {
  messageId: string
  /** UTF-16 offsets of the fragment inside the message's rendered text. */
  source: QuoteSourceOffsets
  text: string
  /** Viewport coords of the selection: `x` the midpoint, `y` the top,
   * `bottom` the fragment's lower edge — a popup that flips below anchors to
   * `bottom` so it never covers the selected fragment. */
  x: number
  y: number
  bottom: number
}

/** The viewport rect of the selection a popup anchors to. */
interface PopupAnchor {
  bottom: number
  x: number
  y: number
}

interface PopupPlacement {
  below: boolean
  left: number
  top: number
}

/**
 * Where to put a popup that prefers to sit above its anchor: centered on
 * `anchor.x`, flipped below the selection when the top edge leaves no room
 * above, and clamped so it never overflows the viewport. Pure — the component
 * feeds it the measured popup size and the live viewport.
 */
export function placePopup(
  anchor: PopupAnchor,
  size: { height: number; width: number },
  viewport: { height: number; width: number }
): PopupPlacement {
  const clamp = (value: number, low: number, high: number): number =>
    Math.min(Math.max(value, low), Math.max(low, high))
  // Horizontal: center on the anchor, then keep the popup on screen.
  const left = clamp(anchor.x - size.width / 2, POPUP_MARGIN, viewport.width - size.width - POPUP_MARGIN)
  // Vertical: prefer above; flip below only when there is genuinely no room.
  const aboveTop = anchor.y - POPUP_GAP - size.height
  const belowTop = anchor.bottom + POPUP_GAP
  if (aboveTop >= POPUP_MARGIN) {
    return { below: false, left, top: aboveTop }
  }
  if (belowTop + size.height <= viewport.height - POPUP_MARGIN) {
    return { below: true, left, top: belowTop }
  }
  // Neither side fits (very short viewport): keep the popup on screen anyway.
  return { below: false, left, top: clamp(aboveTop, POPUP_MARGIN, viewport.height - size.height - POPUP_MARGIN) }
}

/** Measures the rendered popup and clamps its position inside the viewport.
 * A layout effect so the correction lands before the browser paints; it runs
 * on every commit because the anchor, the viewport and the measured size can
 * all move between commits. */
function useViewportClampedPlacement(anchor: PopupAnchor | null, popupRef: RefObject<null | HTMLElement>): void {
  useLayoutEffect(() => {
    const element = popupRef.current
    if (!element || !anchor) {
      return
    }
    const rect = element.getBoundingClientRect()
    const placement = placePopup(
      anchor,
      { height: rect.height, width: rect.width },
      { height: window.innerHeight, width: window.innerWidth }
    )
    element.style.left = `${placement.left}px`
    element.style.top = `${placement.top}px`
  })
}

/** Walks up from `node` to the assistant message element owning it, or null.
 * `MessagePrimitive.Root` renders `data-message-id` on that element. */
function assistantMessageElement(node: null | Node): HTMLElement | null {
  let element = node instanceof HTMLElement ? node : node?.parentElement ?? null

  while (element) {
    if (element.matches(ASSISTANT_MESSAGE_SELECTOR)) {
      return element
    }
    element = element.parentElement
  }

  return null
}

/**
 * UTF-16 offsets of `range` inside the message's rendered text: serialize the
 * message start to each selection edge and measure the prefix lengths. Both
 * prefixes use the same text-node serialization as the message's textContent,
 * so `messageText.slice(start, end)` is exactly the selected fragment — and a
 * repeated excerpt resolves to the occurrence the user selected, not the
 * first text match.
 */
function selectionSourceOffsets(message: HTMLElement, range: Range): QuoteSourceOffsets {
  const toStart = range.cloneRange()
  toStart.selectNodeContents(message)
  toStart.setEnd(range.startContainer, range.startOffset)
  const toEnd = range.cloneRange()
  toEnd.selectNodeContents(message)
  toEnd.setEnd(range.endContainer, range.endOffset)
  return { end: toEnd.toString().length, start: toStart.toString().length }
}

/** The current selection as a floating-quote anchor, or null when it is not
 * a quotable excerpt inside `scope`: collapsed, spanning messages, or made
 * outside the chat surface. Pure over the DOM; tests drive it with a real
 * selection. */
function captureQuotableSelection(scope: null | HTMLElement): FloatingQuote | null {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }
  // Scope to this chat surface: only the surface owning the selected
  // message shows the button.
  if (!scope?.contains(selection.anchorNode)) {
    return null
  }

  const anchorMessage = assistantMessageElement(selection.anchorNode)
  const focusMessage = assistantMessageElement(selection.focusNode)
  if (!anchorMessage || anchorMessage !== focusMessage) {
    return null
  }

  const messageId = anchorMessage.getAttribute('data-message-id')
  const text = selectionQuoteText(() => selection)
  if (!messageId || !text) {
    return null
  }

  const range = selection.getRangeAt(0)
  const rect = range.getBoundingClientRect()
  return {
    bottom: rect.bottom,
    messageId,
    source: selectionSourceOffsets(anchorMessage, range),
    text,
    x: rect.left + rect.width / 2,
    y: rect.top
  }
}

export function SelectionQuoteAction({ scopeRef }: { scopeRef: RefObject<null | HTMLElement> }) {
  const { t } = useI18n()
  const stack = useContext(QuoteStackContext)
  const [floating, setFloating] = useState<FloatingQuote | null>(null)
  // "Add to chat" opens the optional comment field instead of committing:
  // whether the field is open, and its draft text. The quote lands on the
  // stack only when the field is confirmed.
  const [commenting, setCommenting] = useState(false)
  const [comment, setComment] = useState('')

  /** Closes the popover or the open comment field and drops the draft. */
  const dismiss = useCallback((): void => {
    setFloating(null)
    setCommenting(false)
    setComment('')
  }, [])

  // A capture belongs to the chat that owns the current stack. The surface
  // swaps stacks on chat switch without remounting this component, so when
  // the stack identity changes the shown popover is orphaned — drop it during
  // render so no click can add a stale excerpt to the new chat's stack.
  const [stackAtCapture, setStackAtCapture] = useState(stack)
  if (stackAtCapture !== stack) {
    setStackAtCapture(stack)
    setFloating(null)
    setCommenting(false)
    setComment('')
  }

  const triggerRef = useRef<null | HTMLDivElement>(null)
  // The open comment field's node doubles as the synchronous "field is open"
  // signal for the selectionchange handler below, whose effect closure would
  // otherwise read stale state.
  const commentInputRef = useRef<null | HTMLInputElement>(null)
  useViewportClampedPlacement(floating ? { bottom: floating.bottom, x: floating.x, y: floating.y } : null, triggerRef)

  useEffect(() => {
    const onSelectionChange = (): void => {
      const next = captureQuotableSelection(scopeRef.current)
      // Opening the comment field focuses it, and Chromium collapses the
      // native selection on that focus: the selection anchor moves into the
      // field and a selectionchange fires. That cancellation belongs to the
      // editor opening, not to the user — while the field is open, keep the
      // captured fragment and the unsaved draft.
      if (next === null && commentInputRef.current != null) {
        return
      }
      setFloating(next)
      // A new selection replaces an unconfirmed comment field in place; the
      // draft dies with it and nothing entered the stack along the way.
      setCommenting(false)
      setComment('')
    }

    document.addEventListener('selectionchange', onSelectionChange)

    // The popover is positioned against the selection's viewport rect; a
    // scroll would leave it floating over unrelated text. Escape and scroll
    // dismiss an open comment field unconfirmed — it adds nothing.
    const onScroll = (): void => dismiss()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        dismiss()
      }
    }

    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [dismiss, scopeRef])

  /** Opens the optional comment field beside the fragment — the quote lands
   * on the stack only when the field is confirmed. */
  const openCommentField = (): void => {
    if (!floating || !stack) {
      return
    }
    setComment('')
    setCommenting(true)
  }

  /** Confirms the field: the captured excerpt lands on this chat's quote
   * stack as exactly one annotation, carrying the entered comment (empty
   * when the field was left blank). */
  const commitComment = (): void => {
    if (!floating || !stack) {
      return
    }
    const quote = stack.addQuote(floating.messageId, floating.text, floating.source)
    if (comment) {
      stack.setQuoteComment(quote.id, comment)
    }
    dismiss()
    // The excerpt is captured; the highlight goes with it.
    window.getSelection()?.removeAllRanges()
  }

  /** Copies the captured plain-text excerpt — only that text, never markup —
   * and dismisses the popover. Fire-and-forget like the context-menu copy;
   * the popover closes once the write settles either way, and the selection
   * stays, so a failed write can be retried with the platform's own copy. */
  const copySelection = (): void => {
    if (!floating) {
      return
    }
    void writeClipboardText(floating.text)
      .catch(() => undefined)
      .then(() => setFloating(null))
  }

  if (!floating) {
    return null
  }

  return createPortal(
    <div
      // Opaque elevated surface in both themes (the popover/dialog seed
      // token); each action's hover tint is the control-hover accent mix
      // carried on that same opaque base so chat text never shows through.
      className="fixed z-50 flex items-center gap-0.5 rounded-md border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) p-0.5 text-xs text-(--ui-text-primary) shadow-md"
      data-slot="quote-selection-popover"
      // Keep the selection alive: a plain mousedown would collapse it (and
      // selectionchange would unmount the popover) before the click lands.
      onMouseDown={event => event.preventDefault()}
      ref={triggerRef}
      style={{ left: floating.x, top: floating.y - POPUP_GAP }}
    >
      {commenting && stack ? (
        <>
          <input
            aria-label={t.quote.commentPlaceholder}
            autoFocus
            className="w-56 rounded border border-(--ui-stroke-tertiary) bg-transparent px-1.5 py-0.5 text-xs text-(--ui-text-primary) outline-hidden placeholder:text-(--ui-text-tertiary) focus:border-(--ui-stroke-secondary)"
            data-slot="quote-selection-comment"
            onChange={event => setComment(event.target.value)}
            // The surface's mousedown preventDefault (which keeps the
            // selection alive) also cancels the default focus move; focus the
            // field explicitly so clicking it still lands the caret.
            onMouseDown={event => event.currentTarget.focus()}
            placeholder={t.quote.commentPlaceholder}
            ref={commentInputRef}
            value={comment}
          />
          {/* The only confirmation: a blue checkmark with an accessible
              label. A real <button>, so the platform's keyboard activation
              (Enter/Space on the focused button fires click) applies — the
              field itself never confirms on Enter. */}
          <button
            aria-label={t.quote.confirmQuote}
            className="grid size-6 place-items-center rounded text-(--ui-blue) hover:bg-[color-mix(in_srgb,var(--ui-accent)_var(--theme-control-hover-accent-mix),var(--ui-bg-elevated))]"
            data-slot="quote-selection-confirm"
            onClick={commitComment}
            title={t.quote.confirmQuote}
            type="button"
          >
            <CheckIcon className="size-3.5" />
          </button>
        </>
      ) : (
        <>
          <button
            className="flex items-center gap-1 rounded px-2 py-1 hover:bg-[color-mix(in_srgb,var(--ui-accent)_var(--theme-control-hover-accent-mix),var(--ui-bg-elevated))]"
            onClick={openCommentField}
            type="button"
          >
            <QuoteIcon className="size-3.5" />
            {t.quote.addToChat}
          </button>
          <button
            className="flex items-center gap-1 rounded px-2 py-1 hover:bg-[color-mix(in_srgb,var(--ui-accent)_var(--theme-control-hover-accent-mix),var(--ui-bg-elevated))]"
            onClick={copySelection}
            type="button"
          >
            <CopyIcon className="size-3.5" />
            {t.quote.copy}
          </button>
        </>
      )}
    </div>,
    document.body
  )
}