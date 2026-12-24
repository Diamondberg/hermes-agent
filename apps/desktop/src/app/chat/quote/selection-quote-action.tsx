/**
 * The floating selection popover for text annotations.
 *
 * When the user selects PART of an assistant reply (the whole selection must
 * live inside ONE assistant message), an opaque popover appears just above
 * the selection with two actions. "Add to chat" opens a focused inline
 * comment editor anchored at the same spot: an optional comment (Enter or the
 * Quote button commits, Escape cancels). "Copy" copies the selected plain
 * text to the clipboard. Committing pushes excerpt + comment onto the chat's
 * scoped quote stack — the composer tray — and clears the selection. A
 * collapsed caret, a selection in the composer, or a cross-message selection
 * shows nothing.
 *
 * Each chat surface mounts one of these, scoped through `scopeRef`, so tiled
 * surfaces never double the button on the same selection. The excerpt is
 * captured when the button appears. While the comment editor is open, a
 * genuinely new selection inside this chat retires the stale draft — dropped,
 * never committed — and re-anchors the trigger on the new fragment; a
 * selection made in another chat, or inside the editor itself, never touches
 * the draft, so a stale excerpt can never cross chats into the wrong stack.
 *
 * The popup clamps itself inside the viewport: it flips below the selection
 * when the top edge leaves no room above, and never overflows the sides. On
 * scroll the trigger closes; the open editor re-anchors to the captured
 * fragment's live viewport rect and closes only when the fragment leaves the
 * DOM.
 *
 * A draft belongs to the chat that captured it. The chat surface swaps the
 * scoped quote stack on chat switch WITHOUT remounting this component, so the
 * component drops any open draft when the stack identity changes — a stale
 * excerpt can never be confirmed into a different chat's stack.
 */
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'

import { useI18n } from '@/i18n'
import { writeClipboardText } from '@/lib/clipboard'
import { CopyIcon, QuoteIcon } from '@/lib/icons'

import { QuoteStackContext, selectionQuoteText } from './quote-stack'

const ASSISTANT_MESSAGE_SELECTOR = '[data-slot="aui_assistant-message-root"]'

/** Gap between a popup and its selection anchor, and the minimum distance a
 * popup keeps from the viewport edge. */
const POPUP_GAP = 6
const POPUP_MARGIN = 8

interface FloatingQuote {
  messageId: string
  text: string
  /** The captured fragment's anchor: the assistant message owning it and the
   * fragment's range. The open editor re-anchors to the range on scroll and
   * closes once the anchor leaves the DOM. */
  messageEl: HTMLElement
  range: Range
  /** Viewport coords of the selection: `x` the midpoint, `y` the top,
   * `bottom` the fragment's lower edge — a popup that flips below anchors to
   * `bottom` so it never covers the selected fragment. */
  x: number
  y: number
  bottom: number
}

interface QuoteCommentDraft extends FloatingQuote {
  comment: string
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

/** The current selection as a floating-quote anchor, or null when it is not
 * a quotable excerpt inside `scope`: collapsed, spanning messages, or made
 * outside the chat surface — including inside this component's portaled
 * editor. Pure over the DOM; tests drive it with a real selection. */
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
    messageEl: anchorMessage,
    messageId,
    range,
    text,
    x: rect.left + rect.width / 2,
    y: rect.top
  }
}

/** Whether two ranges name the same fragment — same containers and offsets.
 * The draft's captured range and the live selection are separate objects;
 * endpoint identity is what makes a re-selection "the draft's own fragment"
 * rather than a new excerpt. */
function sameFragment(a: Range, b: Range): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  )
}

export function SelectionQuoteAction({ scopeRef }: { scopeRef: RefObject<null | HTMLElement> }) {
  const { t } = useI18n()
  const stack = useContext(QuoteStackContext)
  const [floating, setFloating] = useState<FloatingQuote | null>(null)
  const [editor, setEditor] = useState<QuoteCommentDraft | null>(null)

  // A draft belongs to the chat that owns the current stack. The surface
  // swaps stacks on chat switch without remounting this component, so when
  // the stack identity changes any open draft is orphaned — drop it before it
  // can be confirmed into the new chat's stack.
  const [draftStack, setDraftStack] = useState(stack)
  if (draftStack !== stack) {
    setDraftStack(stack)
    setEditor(null)
    setFloating(null)
  }

  const triggerRef = useRef<null | HTMLDivElement>(null)
  const editorRef = useRef<null | HTMLDivElement>(null)
  // The captured fragment's anchor, kept in a ref so the editor's scroll
  // handler can read it without depending on draft state (refreshed on every
  // open; stable for the draft's lifetime).
  const draftAnchorRef = useRef<null | { messageEl: HTMLElement; range: Range }>(null)
  useViewportClampedPlacement(floating ? { bottom: floating.bottom, x: floating.x, y: floating.y } : null, triggerRef)
  useViewportClampedPlacement(editor ? { bottom: editor.bottom, x: editor.x, y: editor.y } : null, editorRef)

  useEffect(() => {
    const onSelectionChange = (): void => {
      const next = captureQuotableSelection(scopeRef.current)
      if (editor) {
        // The draft keeps its own excerpt while the editor is open. A click
        // or focus inside the editor yields no quotable selection (collapsed,
        // or portaled outside this chat's scope), and re-selecting the
        // draft's own fragment is not a new excerpt either — both are
        // ignored. Only a genuinely different selection in this chat retires
        // the stale draft: dropped without ever being committed, with the
        // trigger re-anchored on the new fragment.
        if (!next) {
          return
        }
        if (sameFragment(editor.range, next.range)) {
          return
        }
        setEditor(null)
        setFloating(next)
        return
      }
      setFloating(next)
    }

    document.addEventListener('selectionchange', onSelectionChange)

    // The open editor owns scroll (re-anchoring) and Escape (cancel) itself,
    // so the trigger's close-on-scroll and close-on-Escape apply only while
    // it is closed.
    if (editor) {
      return () => document.removeEventListener('selectionchange', onSelectionChange)
    }

    // The popover is positioned against the selection's viewport rect; a
    // scroll would leave it floating over unrelated text.
    const onScroll = (): void => setFloating(null)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setFloating(null)
      }
    }

    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [scopeRef, editor])

  // While the editor is open the selection effect above only watches for a
  // replacement selection; the editor owns scroll itself: it re-anchors to
  // the captured fragment's live viewport rect (the excerpt and draft comment
  // survive) and closes when the fragment leaves the DOM and the anchor is
  // gone.
  const editorOpen = editor !== null
  useEffect(() => {
    if (!editorOpen) {
      return
    }

    const onScroll = (): void => {
      const anchor = draftAnchorRef.current
      // The message element is the durable anchor: when the fragment's DOM
      // goes away (removal, or a streaming re-render replacing its text
      // nodes) the range's container can end up outside it — or, in jsdom,
      // relocated to a connected ancestor entirely.
      if (!anchor || !anchor.messageEl.isConnected || !anchor.messageEl.contains(anchor.range.startContainer)) {
        setEditor(null)
        return
      }

      const rect = anchor.range.getBoundingClientRect()
      setEditor(current =>
        current ? { ...current, bottom: rect.bottom, x: rect.left + rect.width / 2, y: rect.top } : current
      )
    }

    document.addEventListener('scroll', onScroll, true)
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [editorOpen])

  /** Opens the comment editor in place of the popover, capturing the excerpt. */
  const openEditor = (): void => {
    if (!floating || !stack) {
      return
    }
    draftAnchorRef.current = { messageEl: floating.messageEl, range: floating.range }
    setEditor({ ...floating, comment: '' })
    setFloating(null)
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

  /** Commits the excerpt + comment to this chat's scoped quote stack. */
  const commitComment = (): void => {
    if (!editor || !stack) {
      return
    }
    const comment = editor.comment.trim()
    const quote = stack.addQuote(editor.messageId, editor.text)
    if (comment) {
      stack.setQuoteComment(quote.id, comment)
    }
    window.getSelection()?.removeAllRanges()
    setEditor(null)
  }

  const onEditorKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // Keyboard ownership follows focus: inside the editor, Escape cancels the
    // editor only — never a dialog or surface behind it.
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      commitComment()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setEditor(null)
    }
  }

  if (editor) {
    return createPortal(
      <div
        className="fixed z-50 flex w-72 flex-col gap-1 rounded-md border border-(--ui-stroke-secondary) bg-(--ui-bg-elevated) p-2 text-xs text-(--ui-text-primary) shadow-md"
        data-slot="quote-comment-editor"
        ref={editorRef}
        style={{ left: editor.x, top: editor.y - POPUP_GAP }}
      >
        <div className="line-clamp-2 border-l-2 border-(--ui-stroke-secondary) pl-2 text-(--ui-text-secondary)">
          {editor.text}
        </div>
        <input
          aria-label={t.quote.commentPlaceholder}
          autoFocus
          className="rounded border border-(--ui-stroke-tertiary) bg-transparent px-1.5 py-0.5 text-(--ui-text-primary) outline-hidden placeholder:text-(--ui-text-tertiary) focus:border-(--ui-stroke-secondary)"
          onChange={event => setEditor(current => (current ? { ...current, comment: event.target.value } : current))}
          onKeyDown={onEditorKeyDown}
          placeholder={t.quote.commentPlaceholder}
          value={editor.comment}
        />
        <button
          className="self-end rounded px-2 py-0.5 text-(--ui-text-primary) hover:bg-(--ui-control-hover-background)"
          onClick={commitComment}
          type="button"
        >
          <QuoteIcon className="mr-1 inline size-3 align-[-2px]" />
          {t.assistant.thread.quote}
        </button>
      </div>,
      document.body
    )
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
      <button
        className="flex items-center gap-1 rounded px-2 py-1 hover:bg-[color-mix(in_srgb,var(--ui-accent)_var(--theme-control-hover-accent-mix),var(--ui-bg-elevated))]"
        onClick={openEditor}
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
    </div>,
    document.body
  )
}