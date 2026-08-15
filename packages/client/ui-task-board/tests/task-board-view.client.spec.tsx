// @vitest-environment jsdom
/**
 * TaskBoardView: the board surface. These specs pin what a person can see and
 * do — the five columns, a card's linked session, the drag that moves a card
 * between columns, and the refusal notice a rejected mutation leaves behind.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { TaskCard, TaskId, TaskTypeInfo } from '@deepseek-ai/dsh-api-remotes/client'
import { TaskBoardView, type TaskBoardViewProps } from '../src/client/TaskBoardView.tsx'
import type { TaskBoardActionResult, TaskBoardView as ViewState } from '../src/client/controller.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const id = (raw: string): TaskId => raw as TaskId
const t = makeTranslate(zh) as TaskBoardViewProps['t']

const CARD_MIME = 'application/x-dsh-task-card'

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

interface World {
  readonly props: TaskBoardViewProps
  readonly moves: unknown[]
  readonly creates: unknown[]
  readonly removes: unknown[]
  readonly runs: unknown[]
  readonly opened: string[]
  readonly closed: () => number
}

function world(options: {
  cards?: readonly TaskCard[]
  types?: readonly TaskTypeInfo[]
  open?: boolean
  error?: string | null
  result?: TaskBoardActionResult
} = {}): World {
  const state: ViewState = {
    status: 'ready',
    cards: options.cards ?? [],
    types: options.types ?? [],
    error: options.error ?? null,
  }
  const moves: unknown[] = []
  const creates: unknown[] = []
  const removes: unknown[] = []
  const runs: unknown[] = []
  const opened: string[] = []
  let closes = 0
  const result = options.result ?? { ok: true }
  const board = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    ensure: () => Promise.resolve(result),
    refresh: () => Promise.resolve(result),
    listTypes: () => Promise.resolve(result),
    create: (request: unknown) => { creates.push(request); return Promise.resolve(result) },
    edit: () => Promise.resolve(result),
    move: (request: unknown) => { moves.push(request); return Promise.resolve(result) },
    run: (request: unknown) => { runs.push(request); return Promise.resolve(result) },
    remove: (request: unknown) => { removes.push(request); return Promise.resolve(result) },
    applyChange: () => {},
    dispose: () => {},
  }
  return {
    moves,
    creates,
    removes,
    runs,
    opened,
    closed: () => closes,
    props: {
      board,
      isOpen: () => options.open ?? true,
      subscribeOpen: () => () => {},
      close: () => { closes += 1 },
      openSession: (session: string) => { opened.push(session) },
      t,
    } as unknown as TaskBoardViewProps,
  }
}

/** The section element of one column, addressed by its heading text. */
function column(name: string): HTMLElement {
  const heading = screen.getByText(name)
  const section = heading.closest('section')
  if (section === null) throw new Error(`column ${name} has no section`)
  return section
}

/** A drag payload carrying one card id, as the card's own dragstart would set. */
function transfer(cardId: string): { dataTransfer: unknown } {
  return {
    dataTransfer: {
      types: [CARD_MIME],
      getData: () => cardId,
      setData: () => {},
      setDragImage: () => {},
      effectAllowed: 'move',
    },
  }
}

describe('TaskBoardView visibility', () => {
  it('renders nothing while closed, leaving the conversation uncovered', () => {
    const { container } = render(<TaskBoardView {...world({ open: false }).props} />)
    expect(container.innerHTML).toBe('')
  })

  it('renders every column, including the empty ones', () => {
    render(<TaskBoardView {...world().props} />)
    for (const label of [
      zh['column.backlog'], zh['column.todo'], zh['column.running'],
      zh['column.review'], zh['column.done'],
    ]) {
      expect(screen.getByText(label)).toBeDefined()
    }
  })

  it('counts the cards on the board', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    expect(screen.getByText('1 张卡片')).toBeDefined()
  })

  it('says a column is empty rather than leaving it blank', () => {
    render(<TaskBoardView {...world().props} />)
    expect(screen.getAllByText(zh['column.empty'])).toHaveLength(5)
  })
})

describe('TaskBoardView cards', () => {
  it('places a card in its own column', () => {
    render(<TaskBoardView {...world({
      cards: [card({ title: 'Running one', status: 'running' })],
    }).props} />)
    expect(within(column(zh['column.running'])).getByText('Running one')).toBeDefined()
  })

  it('shows a card detail when it has one', () => {
    render(<TaskBoardView {...world({ cards: [card({ detail: 'the long form' })] }).props} />)
    expect(screen.getByText('the long form')).toBeDefined()
  })

  it('names an unlinked card as such, so backlog stays honest', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    expect(screen.getByText(zh['card.unlinked'])).toBeDefined()
  })

  it('opens the linked session from the card footer', () => {
    const scene = world({ cards: [card({ sessionId: 'session-abcdef123' })] })
    render(<TaskBoardView {...scene.props} />)
    // The chip shows a short id; the click carries the whole one.
    fireEvent.click(screen.getByTitle(zh['card.open']))
    expect(scene.opened).toEqual(['session-abcdef123'])
  })

  it('removes a card at its observed revision', () => {
    const scene = world({ cards: [card({ revision: 3 })] })
    render(<TaskBoardView {...scene.props} />)
    fireEvent.click(screen.getByLabelText(zh['card.remove']))
    expect(scene.removes).toEqual([{ id: 'c-1', revision: 3 }])
  })
})

describe('TaskBoardView aligned card', () => {
  it('leads a card with its short id, like a board identifier', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    expect(screen.getByText('c-1')).toBeDefined()
  })

  it('shows the run outcome on an automatically-settled card', () => {
    render(<TaskBoardView {...world({
      cards: [card({ lastOutcome: 'completed' })],
    }).props} />)
    expect(screen.getByText(zh['card.outcome.completed'])).toBeDefined()
  })

  it('omits the outcome chip on a card that has never settled', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    expect(screen.queryByText(zh['card.outcome.completed'])).toBeNull()
  })
})

describe('TaskBoardView run and task type', () => {
  it('runs a card at its observed revision', () => {
    const scene = world({ cards: [card({ revision: 3 })] })
    render(<TaskBoardView {...scene.props} />)
    fireEvent.click(screen.getByLabelText(zh['card.run']))
    expect(scene.runs).toEqual([{ id: 'c-1', revision: 3 }])
  })

  it('shows a running state instead of a run button for a running card', () => {
    render(<TaskBoardView {...world({ cards: [card({ status: 'running' })] }).props} />)
    expect(screen.getByText(zh['card.running'])).toBeDefined()
    expect(screen.queryByLabelText(zh['card.run'])).toBeNull()
  })

  it('shows the card task type label', () => {
    render(<TaskBoardView {...world({
      cards: [card({ type: 'research' })],
      types: [{ id: 'research', label: '研究', description: '' }],
    }).props} />)
    expect(screen.getByText('研究')).toBeDefined()
  })

  it('creates a card with the chosen task type', () => {
    const scene = world({
      types: [
        { id: 'generic', label: '通用', description: '' },
        { id: 'research', label: '研究', description: '' },
      ],
    })
    render(<TaskBoardView {...scene.props} />)
    fireEvent.click(within(column(zh['column.backlog'])).getByLabelText(zh['column.add']))
    const select = screen.getByLabelText(zh['compose.type'])
    fireEvent.change(select, { target: { value: 'research' } })
    const input = screen.getByLabelText(zh['compose.placeholder'])
    fireEvent.change(input, { target: { value: 'Investigate' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(scene.creates).toEqual([{ title: 'Investigate', status: 'backlog', type: 'research' }])
  })
})

describe('TaskBoardView compose', () => {
  /** Open one column's inline composer and return its input. */
  function openComposer(columnName: string): HTMLInputElement {
    fireEvent.click(within(column(columnName)).getByLabelText(zh['column.add']))
    return screen.getByLabelText(zh['compose.placeholder']) as HTMLInputElement
  }

  it('creates a card in the column whose + was clicked, on Enter', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    const input = openComposer(zh['column.backlog'])
    fireEvent.change(input, { target: { value: 'New work' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(scene.creates).toEqual([{ title: 'New work', status: 'backlog' }])
  })

  it('creates a card in another column from the button', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    const input = openComposer(zh['column.running'])
    fireEvent.change(input, { target: { value: 'Button work' } })
    fireEvent.click(screen.getByText(zh['compose.add']))
    expect(scene.creates).toEqual([{ title: 'Button work', status: 'running' }])
  })

  it('refuses to create from whitespace alone', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    const input = openComposer(zh['column.backlog'])
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(scene.creates).toEqual([])
  })

  it('ignores keys other than Enter', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    const input = openComposer(zh['column.backlog'])
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.keyDown(input, { key: 'a' })
    expect(scene.creates).toEqual([])
  })

  it('closes the composer after a create', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    const input = openComposer(zh['column.backlog'])
    fireEvent.change(input, { target: { value: 'New work' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.queryByLabelText(zh['compose.placeholder'])).toBeNull()
  })

  it('closes the composer on Escape without creating', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    const input = openComposer(zh['column.backlog'])
    fireEvent.change(input, { target: { value: 'Abandoned' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText(zh['compose.placeholder'])).toBeNull()
    expect(scene.creates).toEqual([])
  })
})

describe('TaskBoardView dragging', () => {
  it('moves a card onto another column, appending it there', () => {
    const scene = world({ cards: [card({ revision: 2 })] })
    render(<TaskBoardView {...scene.props} />)

    const source = screen.getByText('First').closest('article')
    if (source === null) throw new Error('no card element')
    fireEvent.dragStart(source, transfer('c-1'))
    fireEvent.drop(column(zh['column.running']), transfer('c-1'))

    expect(scene.moves).toEqual([{ id: 'c-1', revision: 2, status: 'running' }])
  })

  it('inserts above the card it is dropped on', () => {
    const scene = world({
      cards: [
        card({ id: id('a'), title: 'A' }),
        card({ id: id('b'), title: 'B', order: 2000 }),
      ],
    })
    render(<TaskBoardView {...scene.props} />)

    const source = screen.getByText('B').closest('article')
    const target = screen.getByText('A').closest('article')
    if (source === null || target === null) throw new Error('no card element')
    fireEvent.dragStart(source, transfer('b'))
    fireEvent.drop(target, transfer('b'))

    expect(scene.moves).toEqual([
      { id: 'b', revision: 1, status: 'backlog', beforeId: 'a' },
    ])
  })

  it('does not re-send a card dropped back at the end of its own column', () => {
    const scene = world({ cards: [card()] })
    render(<TaskBoardView {...scene.props} />)
    const source = screen.getByText('First').closest('article')
    if (source === null) throw new Error('no card element')
    fireEvent.dragStart(source, transfer('c-1'))
    fireEvent.drop(column(zh['column.backlog']), transfer('c-1'))
    // The card is already last in backlog: this drop changes nothing, and
    // sending it would burn a revision and wake every other window.
    expect(scene.moves).toEqual([])
  })

  it('does not move a card onto itself', () => {
    const scene = world({ cards: [card()] })
    render(<TaskBoardView {...scene.props} />)
    const source = screen.getByText('First').closest('article')
    if (source === null) throw new Error('no card element')
    fireEvent.dragStart(source, transfer('c-1'))
    fireEvent.drop(source, transfer('c-1'))
    expect(scene.moves).toEqual([])
  })

  it('ignores a drop that carries no card', () => {
    const scene = world({ cards: [card()] })
    render(<TaskBoardView {...scene.props} />)
    fireEvent.drop(column(zh['column.running']), transfer('c-1'))
    expect(scene.moves).toEqual([])
  })

  it('ignores a drag of a card the board no longer holds', () => {
    const scene = world({ cards: [card()] })
    render(<TaskBoardView {...scene.props} />)
    const source = screen.getByText('First').closest('article')
    if (source === null) throw new Error('no card element')
    fireEvent.dragStart(source, transfer('ghost'))
    // dragStart records the element's own card, so a stale payload cannot
    // fabricate a move for a card that is gone.
    fireEvent.dragEnd(source)
    fireEvent.drop(column(zh['column.running']), transfer('ghost'))
    expect(scene.moves).toEqual([])
  })

  it('marks the hovered column and clears it on leave', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    const target = column(zh['column.running'])
    const before = target.className
    fireEvent.dragOver(target, transfer('c-1'))
    expect(target.className).not.toBe(before)
    fireEvent.dragLeave(target)
    expect(target.className).toBe(before)
  })

  it('ignores a dragOver that carries no card', () => {
    render(<TaskBoardView {...world().props} />)
    const target = column(zh['column.running'])
    const before = target.className
    fireEvent.dragOver(target, { dataTransfer: { types: ['text/plain'] } })
    expect(target.className).toBe(before)
  })

  it('marks the dragged card and unmarks it on drag end', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    const source = screen.getByText('First').closest('article')
    if (source === null) throw new Error('no card element')
    const before = source.className
    fireEvent.dragStart(source, transfer('c-1'))
    expect(source.className).not.toBe(before)
    fireEvent.dragEnd(source)
    expect(source.className).toBe(before)
  })

  it('marks the column while hovering one of its cards', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    const source = screen.getByText('First').closest('article')
    const target = column(zh['column.backlog'])
    if (source === null) throw new Error('no card element')
    const before = target.className
    fireEvent.dragOver(source, transfer('c-1'))
    expect(target.className).not.toBe(before)
  })

  it('ignores a card-level dragOver that carries no card', () => {
    render(<TaskBoardView {...world({ cards: [card()] }).props} />)
    const source = screen.getByText('First').closest('article')
    const target = column(zh['column.backlog'])
    if (source === null) throw new Error('no card element')
    const before = target.className
    fireEvent.dragOver(source, { dataTransfer: { types: ['text/plain'] } })
    expect(target.className).toBe(before)
  })
})

describe('TaskBoardView notices', () => {
  it('shows a load error', () => {
    render(<TaskBoardView {...world({ error: 'host is gone' }).props} />)
    expect(screen.getByRole('status').textContent).toBe('host is gone')
  })

  it('shows why a mutation was refused', async () => {
    const scene = world({
      cards: [card()],
      result: { ok: false, error: { code: 'revision-conflict', message: 'changed elsewhere' } },
    })
    render(<TaskBoardView {...scene.props} />)
    fireEvent.click(screen.getByLabelText(zh['card.remove']))
    // Without this the user's card would snap back with no reason given.
    expect((await screen.findByRole('status')).textContent).toBe('changed elsewhere')
  })

  it('clears the refusal after a later success', async () => {
    let result: TaskBoardActionResult = {
      ok: false, error: { code: 'invalid-title', message: 'nope' },
    }
    const scene = world({ cards: [card()] })
    const board = scene.props.board as unknown as {
      remove: () => Promise<TaskBoardActionResult>
    }
    board.remove = () => Promise.resolve(result)
    render(<TaskBoardView {...scene.props} />)

    fireEvent.click(screen.getByLabelText(zh['card.remove']))
    expect((await screen.findByRole('status')).textContent).toBe('nope')

    result = { ok: true }
    fireEvent.click(screen.getByLabelText(zh['card.remove']))
    await vi.waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })
})

describe('TaskBoardView header', () => {
  it('closes the board', () => {
    const scene = world()
    render(<TaskBoardView {...scene.props} />)
    fireEvent.click(screen.getByText(zh['action.close']))
    expect(scene.closed()).toBe(1)
  })

  it('refreshes the board', async () => {
    const scene = world()
    const board = scene.props.board as unknown as { refresh: () => Promise<TaskBoardActionResult> }
    const refresh = vi.fn().mockResolvedValue({ ok: true })
    board.refresh = refresh
    render(<TaskBoardView {...scene.props} />)
    fireEvent.click(screen.getByText(zh['action.refresh']))
    expect(refresh).toHaveBeenCalled()
  })
})
