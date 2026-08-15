// @vitest-environment jsdom
/**
 * BoardLaunchAction: the sidebar-foot trigger. Its one non-obvious job is the
 * badge — it counts only the `review` column, because that is the only number
 * on the board a human must act on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { TaskCard, TaskId } from '@deepseek-ai/dsh-api-remotes/client'
import { BoardLaunchAction, type BoardLaunchActionProps } from '../src/client/BoardLaunchAction.tsx'
import type { TaskBoardView as ViewState } from '../src/client/controller.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const id = (raw: string): TaskId => raw as TaskId
const t = makeTranslate(zh) as BoardLaunchActionProps['t']

function card(overrides: Partial<TaskCard> = {}): TaskCard {
  return {
    id: id('c-1'),
    title: 'First',
    status: 'backlog',
    order: 1000,
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
    ...overrides,
  }
}

function props(options: {
  cards?: readonly TaskCard[]
  wide?: boolean
  open?: () => void
  ensure?: () => void
} = {}): BoardLaunchActionProps {
  const state: ViewState = {
    status: 'ready',
    cards: options.cards ?? [],
    types: [],
    error: null,
  }
  return {
    wide: options.wide ?? true,
    board: { getSnapshot: () => state, subscribe: () => () => {} },
    open: options.open ?? (() => {}),
    ensure: options.ensure ?? (() => {}),
    t,
  } as unknown as BoardLaunchActionProps
}

describe('BoardLaunchAction', () => {
  it('labels itself while the sidebar is wide', () => {
    render(<BoardLaunchAction {...props()} />)
    expect(screen.getByText(zh['action.open'])).toBeDefined()
  })

  it('drops the label on the rail but keeps an accessible name', () => {
    render(<BoardLaunchAction {...props({ wide: false })} />)
    expect(screen.queryByText(zh['action.open'])).toBeNull()
    expect(screen.getByLabelText(zh['action.open'])).toBeDefined()
  })

  it('counts only the review column, the one thing a human must act on', () => {
    render(<BoardLaunchAction {...props({
      cards: [
        card({ id: id('a'), status: 'review' }),
        card({ id: id('b'), status: 'review' }),
        card({ id: id('c'), status: 'running' }),
        card({ id: id('d'), status: 'done' }),
      ],
    })} />)
    expect(screen.getByText('2')).toBeDefined()
  })

  it('shows no badge when nothing waits for review', () => {
    render(<BoardLaunchAction {...props({ cards: [card({ status: 'running' })] })} />)
    expect(screen.queryByText('0')).toBeNull()
  })

  it('hides the badge on the rail, where there is no room for it', () => {
    render(<BoardLaunchAction {...props({ cards: [card({ status: 'review' })], wide: false })} />)
    expect(screen.queryByText('1')).toBeNull()
  })

  it('opens the board and loads it on click', () => {
    const open = vi.fn()
    const ensure = vi.fn()
    render(<BoardLaunchAction {...props({ open, ensure })} />)
    fireEvent.click(screen.getByLabelText(zh['action.open']))
    expect(ensure).toHaveBeenCalled()
    expect(open).toHaveBeenCalled()
  })

  it('warms the board on hover, so the badge is right before the first open', () => {
    const ensure = vi.fn()
    render(<BoardLaunchAction {...props({ ensure })} />)
    fireEvent.mouseEnter(screen.getByLabelText(zh['action.open']))
    expect(ensure).toHaveBeenCalled()
  })

  it('warms the board on keyboard focus too', () => {
    const ensure = vi.fn()
    render(<BoardLaunchAction {...props({ ensure })} />)
    fireEvent.focus(screen.getByLabelText(zh['action.open']))
    expect(ensure).toHaveBeenCalled()
  })
})
