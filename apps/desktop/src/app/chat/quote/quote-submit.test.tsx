
import { act, renderHook } from '@testing-library/react'
import { type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

import { useMiddlewareSubmit } from '../composer/hooks/use-middleware-submit'
import { createQuoteStack, QuoteStackContext } from './quote-stack'

it('sends quotes from the submitting chat in order and retains them on rejection', async () => {
  const stack = createQuoteStack()
  const other = createQuoteStack()
  other.addQuote('other', 'unrelated chat')
  const first = stack.addQuote('first', 'first excerpt')
  stack.setQuoteComment(first.id, 'first comment')
  stack.addQuote('second', 'second excerpt')
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const { result } = renderHook(() => useMiddlewareSubmit(send), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QuoteStackContext.Provider value={stack}>{children}</QuoteStackContext.Provider>
    )
  })
  const options = { composerScope: 'test-chat' }
  await act(async () => {
    expect(await result.current.onSubmit('shared task', options)).toBe(false)
    expect(stack.$quoteStack.get()).toHaveLength(2)
    expect(await result.current.onSubmit('shared task', options)).toBe(true)
  })
  expect(send.mock.calls.map(([text]) => text)).toEqual(Array(2).fill(
    '> first excerpt\n\nfirst comment\n\n> second excerpt\n\nshared task'
  ))
  expect(stack.$quoteStack.get()).toEqual([])
  expect(other.$quoteStack.get()).toHaveLength(1)
})
