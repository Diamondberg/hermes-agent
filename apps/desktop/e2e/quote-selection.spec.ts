/**
 * E2E acceptance for the selection-quote flow: a DOM-Range selection scoped
 * to an assistant reply raises the popover; "Add to chat" opens the
 * optional comment field, which must survive the selection collapse the
 * field's own focus causes; the blue checkmark is the only confirmation; a
 * new selection before confirming cancels the draft and adds nothing; two
 * confirmed fragments produce two source markers; and one final send from an
 * EMPTY editor carries both quotes — comment glued to its quote — as the
 * EXACT payload the mock backend captured, with Send enabled by the quotes
 * alone. A second run repeats the flow WITH typed editor text and asserts the
 * exact composed payload (quotes, comments, then the request), the Copy
 * action's presence beside "Add to chat", the confirmed highlight markers,
 * and the tray's annotation count.
 *
 * Prerequisite: `pnpm run build` must have been run so dist/ exists.
 */

import { type Page } from '@playwright/test'

import { MOCK_REPLY } from '../../../tests-js/scripts/mock-server'

import { type MockBackendFixture, setupMockBackend, waitForAppReady } from './fixtures'
import { expect, test } from './test'

const ASSISTANT_MESSAGE = '[data-slot="aui_assistant-message-root"]'
const POPOVER = '[data-slot="quote-selection-popover"]'
const COMMENT_FIELD = '[data-slot="quote-selection-comment"]'
const CONFIRM_BUTTON = '[data-slot="quote-selection-confirm"]'
const MARKERS = '[data-quote-marker-number]'

// The app boots under the host locale (Russian on this machine) and these
// two controls carry no data-slot, so their locators must match either
// language: t.quote.addToChat / t.composer.send.
const ADD_TO_CHAT = /Add to chat|Добавить в чат/
const COPY_BUTTON = /^(Copy|Копировать)$/
const SEND_BUTTON_NAME = /^(Send|Отправить)$/
const TRAY_COUNT = '[data-slot="quote-tray-count"]'

let fixture: MockBackendFixture | null = null

test.beforeAll(async () => {
  // Booting the isolated backend + app can exceed the config's 90s global
  // timeout; give the hook (and the test) a wider budget.
  test.setTimeout(300_000)
  fixture = await setupMockBackend()
  await waitForAppReady(fixture!, 240_000)
})

test.afterAll(async () => {
  await fixture?.cleanup()
  fixture = null
})

/**
 * DOM-Range selection of `fragment` scoped to the last assistant reply —
 * the same selection a real drag leaves behind, without depending on
 * synthetic mouse events landing inside the window. The range becomes the
 * document selection and the `selectionchange` event the quote popover
 * consumes is dispatched. Returns the text the browser actually selected,
 * so assertions match reality even if the message markup splits the
 * fragment across text nodes.
 */
async function selectFragment(page: Page, fragment: string): Promise<string> {
  const reply = page.locator(ASSISTANT_MESSAGE).last()
  await reply.scrollIntoViewIfNeeded()
  const selected = await page.evaluate(
    ([selector, text]: [string, string]) => {
      const root = document.querySelector(selector)

      if (!(root instanceof HTMLElement)) {
        return null
      }

      const full = root.textContent ?? ''
      const start = full.indexOf(text)

      if (start < 0) {
        return null
      }

      const end = start + text.length
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let pos = 0
      let startNode: Text | null = null
      let startOff = 0
      let endNode: Text | null = null
      let endOff = 0

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!(node instanceof Text)) {
          continue
        }

        const len = node.data.length

        if (!startNode && pos + len > start) {
          startNode = node
          startOff = start - pos
        }

        if (pos + len >= end) {
          endNode = node
          endOff = end - pos
          break
        }

        pos += len
      }

      if (!startNode || !endNode) {
        return null
      }

      const range = document.createRange()
      range.setStart(startNode, startOff)
      range.setEnd(endNode, endOff)

      const selection = window.getSelection()

      if (!selection) {
        return null
      }

      selection.removeAllRanges()
      selection.addRange(range)
      // The popover consumes document `selectionchange`. addRange queues the
      // native event, but dispatching keeps the capture synchronous with the
      // next assertion instead of racing it.
      document.dispatchEvent(new Event('selectionchange'))

      return selection.toString().trim()
    },
    [ASSISTANT_MESSAGE, fragment],
  )

  if (selected === null) {
    throw new Error(`selectFragment: fragment not found in the reply: ${JSON.stringify(fragment)}`)
  }

  if (!selected) {
    throw new Error(`selectFragment: the range selected nothing for ${JSON.stringify(fragment)}`)
  }

  return selected
}

test.describe('selection quote flow', () => {
  test('add, comment, confirm, cancel, second fragment, and one final send', async (): Promise<void> => {
    const page = fixture!.page

    // Seed the transcript: one send, one canned assistant reply to quote from.
    const composer = page.locator('[contenteditable="true"]').first()
    await composer.click()
    await composer.pressSequentially('quote acceptance run')
    await page.keyboard.press('Enter')
    await expect(page.locator(ASSISTANT_MESSAGE).last()).toContainText(MOCK_REPLY, { timeout: 60_000 })

    // First fragment: a DOM-Range selection raises the popover.
    const popover = page.locator(POPOVER)
    const firstFragment = await selectFragment(page, 'mock inference server')
    await expect(popover).toBeVisible()

    // A real click on "Add to chat" opens the comment field — and the field
    // stays visible and focusable through the selection collapse its own
    // focus causes.
    await popover.getByRole('button', { name: ADD_TO_CHAT }).click()
    const commentField = page.locator(COMMENT_FIELD)
    await expect(commentField).toBeVisible()
    await commentField.focus()
    await expect(commentField).toBeFocused()

    // Type without adding: Enter never confirms, nothing lands on the stack.
    await commentField.pressSequentially('my comment')
    await page.keyboard.press('Enter')
    await expect(commentField).toBeVisible()
    await expect(commentField).toHaveValue('my comment')
    await expect(page.locator(MARKERS)).toHaveCount(0)

    // The blue checkmark is the only confirmation: marker 1 lands.
    await page.locator(CONFIRM_BUTTON).click()
    await expect(popover).toBeHidden()
    await expect(page.locator('[data-quote-marker-number="1"]')).toBeVisible()

    // Next-selection cancellation: re-selecting the fragment replaces the
    // popover in place and the unconfirmed draft dies — nothing is added.
    await selectFragment(page, 'full boot chain')
    await expect(popover).toBeVisible()
    await popover.getByRole('button', { name: ADD_TO_CHAT }).click()
    await expect(commentField).toBeVisible()
    await commentField.pressSequentially('unconfirmed draft')
    await selectFragment(page, 'full boot chain')
    await expect(commentField).toBeHidden()
    await expect(page.locator(MARKERS)).toHaveCount(1)

    // The second fragment carries its own comment too: two confirmed
    // fragments yield two markers, and both comments reach the payload.
    await popover.getByRole('button', { name: ADD_TO_CHAT }).click()
    await page.locator(COMMENT_FIELD).fill('second note')
    await page.locator(CONFIRM_BUTTON).click()
    await expect(page.locator('[data-quote-marker-number="2"]')).toBeVisible()
    await expect(page.locator(MARKERS)).toHaveCount(2)

    // One final send from an EMPTY editor: the quote-only draft is what goes
    // out, and the confirmed quotes alone make Send submittable — no typed
    // request. (Talk-beside-Send placement is covered by the composer unit
    // tests in src/app/chat/composer/controls.test.tsx.)
    const sendButton = page.getByRole('button', { name: SEND_BUTTON_NAME })
    await expect(sendButton).toBeVisible()
    await expect(sendButton).toBeEnabled()
    await sendButton.click()

    const quotedFirst = `> ${firstFragment}`
    // Exact payload: both quotes with their comments glued in, in stack
    // order, and nothing else — the empty editor contributes no request.
    const expectedSent = `${quotedFirst}\n\nmy comment\n\n> full boot chain\n\nsecond note`
    await expect
      .poll(() => fixture!.mock.receivedPrompts.some(prompt => prompt === expectedSent), { timeout: 60_000 })
      .toBe(true)
  })

  test('typed editor text composes the exact payload; Copy, markers, and tray count hold', async (): Promise<void> => {
    const page = fixture!.page

    // Seed a fresh reply to quote from. The previous test's send may still be
    // settling (its message can even queue behind the active turn), so wait
    // for one more assistant message to land rather than assuming idle.
    const replies = page.locator(ASSISTANT_MESSAGE)
    const before = await replies.count()
    const composer = page.locator('[contenteditable="true"]').first()
    await composer.click()
    await composer.pressSequentially('second acceptance run')
    await page.keyboard.press('Enter')
    await expect.poll(() => replies.count(), { timeout: 60_000 }).toBe(before + 1)
    await expect(replies.last()).toContainText(MOCK_REPLY, { timeout: 60_000 })

    const popover = page.locator(POPOVER)

    // First fragment: the popover offers Copy beside "Add to chat".
    const firstFragment = await selectFragment(page, 'mock inference server')
    await expect(popover).toBeVisible()
    await expect(popover.getByRole('button', { name: ADD_TO_CHAT })).toBeVisible()
    await expect(popover.getByRole('button', { name: COPY_BUTTON })).toBeVisible()

    await popover.getByRole('button', { name: ADD_TO_CHAT }).click()
    await page.locator(COMMENT_FIELD).fill('first note')
    await page.locator(CONFIRM_BUTTON).click()
    // Confirmed highlight: marker 1 lands and the tray counts one annotation.
    await expect(page.locator('[data-quote-marker-number="1"]')).toBeVisible()
    await expect(page.locator(TRAY_COUNT)).toHaveText(/1 (annotation|аннотация)/)

    // Second fragment with its own comment: two confirmed markers, two rows.
    await selectFragment(page, 'full boot chain')
    await popover.getByRole('button', { name: ADD_TO_CHAT }).click()
    await page.locator(COMMENT_FIELD).fill('second note')
    await page.locator(CONFIRM_BUTTON).click()
    await expect(page.locator('[data-quote-marker-number="2"]')).toBeVisible()
    await expect(page.locator(MARKERS)).toHaveCount(2)
    await expect(page.locator(TRAY_COUNT)).toHaveText(/2 (annotations|аннотации)/)

    // Typed editor text rides along: the exact composed payload is the
    // quotes with their comments, then the request last.
    await composer.click()
    await composer.pressSequentially('please summarize the boot chain')
    const sendButton = page.getByRole('button', { name: SEND_BUTTON_NAME })
    await expect(sendButton).toBeEnabled()
    await sendButton.click()

    const expectedSent = `> ${firstFragment}\n\nfirst note\n\n> full boot chain\n\nsecond note\n\nplease summarize the boot chain`
    await expect
      .poll(() => fixture!.mock.receivedPrompts.some(prompt => prompt === expectedSent), { timeout: 60_000 })
      .toBe(true)
  })
})