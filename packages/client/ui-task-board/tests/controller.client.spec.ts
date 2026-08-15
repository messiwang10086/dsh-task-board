/**
 * TaskBoardController: the browser-local object layer over the durable board.
 * These specs pin the two-envelope contract (a carrier failure is not a
 * business failure), the reconciliation rules a refused mutation triggers, and
 * the live-change path an ending agent run arrives on.
 */
import { describe, expect, it, vi } from 'vitest'
import type { TaskCard, TaskId, TaskStatus } from '@deepseek-ai/dsh-api-remotes/client'
import { groupByColumn, TaskBoardController, type TaskBoardRemote } from '../src/client/controller.ts'

const id = (raw: string): TaskId => raw as TaskId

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

/** A carrier success wrapping a business success. */
const carried = <T>(value: T) => ({ ok: true as const, value: { ok: true as const, value } })

/** A carrier success wrapping a business rejection. */
const refused = (error: unknown) => ({ ok: true as const, value: { ok: false as const, error } })

/** A carrier failure: the call never reached the board's decision. */
const broken = (code = 'unreachable', message = 'host is gone') =>
  ({ ok: false as const, error: { code, message, details: {} } })

function remote(overrides: Partial<TaskBoardRemote> = {}): TaskBoardRemote {
  return {
    list: vi.fn().mockResolvedValue({ ok: true, value: { cards: [] } }),
    types: vi.fn().mockResolvedValue({ ok: true, value: { types: [] } }),
    create: vi.fn().mockResolvedValue(carried(card())),
    edit: vi.fn().mockResolvedValue(carried(card())),
    move: vi.fn().mockResolvedValue(carried(card())),
    run: vi.fn().mockResolvedValue(carried(card())),
    delete: vi.fn().mockResolvedValue(carried({ absent: true })),
    ...overrides,
  }
}

describe('TaskBoardController', () => {
  it('starts cold and holds no cards', () => {
    const controller = new TaskBoardController(remote())
    expect(controller.getSnapshot()).toMatchObject({ status: 'cold', cards: [], error: null })
  })

  it('publishes the board in column order after one read', async () => {
    const cards = [
      card({ id: id('a'), title: 'done', status: 'done' }),
      card({ id: id('b'), title: 'backlog', status: 'backlog' }),
      card({ id: id('c'), title: 'second', status: 'backlog', order: 2000 }),
    ]
    const controller = new TaskBoardController(remote({
      list: vi.fn().mockResolvedValue({ ok: true, value: { cards } }),
    }))

    expect(await controller.ensure()).toEqual({ ok: true })
    expect(controller.getSnapshot().cards.map(entry => entry.title))
      .toEqual(['backlog', 'second', 'done'])
    expect(controller.getSnapshot().status).toBe('ready')
  })

  it('reads once for concurrent callers', async () => {
    const list = vi.fn().mockResolvedValue({ ok: true, value: { cards: [] } })
    const controller = new TaskBoardController(remote({ list }))
    await Promise.all([controller.ensure(), controller.ensure(), controller.refresh()])
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('keeps the last good board when a reload fails, and stays retryable', async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { cards: [card()] } })
      .mockResolvedValueOnce(broken())
      .mockResolvedValueOnce({ ok: true, value: { cards: [card({ title: 'again' })] } })
    const controller = new TaskBoardController(remote({ list }))

    await controller.ensure()
    const failed = await controller.refresh()
    expect(failed).toMatchObject({ ok: false })
    expect(controller.getSnapshot().status).toBe('error')
    // The cards survive: a transport fault is not evidence the board emptied.
    expect(controller.getSnapshot().cards).toHaveLength(1)

    expect(await controller.refresh()).toEqual({ ok: true })
    expect(controller.getSnapshot().cards[0]?.title).toBe('again')
    expect(controller.getSnapshot().error).toBeNull()
  })

  it('notifies subscribers on every view replacement', async () => {
    const listener = vi.fn()
    const controller = new TaskBoardController(remote())
    controller.subscribe(listener)
    await controller.ensure()
    expect(listener).toHaveBeenCalled()
  })

  describe('the two envelopes', () => {
    it('reports a business rejection with its own stable code', async () => {
      const controller = new TaskBoardController(remote({
        create: vi.fn().mockResolvedValue(refused({ code: 'invalid-title', maxLength: 200 })),
      }))
      const result = await controller.create({ title: '  ' })
      expect(result).toEqual({
        ok: false,
        error: { code: 'invalid-title', message: 'a card needs a title of at most 200 characters' },
      })
    })

    it('reports a carrier failure with the carrier code, not a business one', async () => {
      const controller = new TaskBoardController(remote({
        create: vi.fn().mockResolvedValue(broken('internal', 'gateway exploded')),
      }))
      expect(await controller.create({ title: 'x' }))
        .toEqual({ ok: false, error: { code: 'internal', message: 'gateway exploded' } })
    })

    it('reports a rejected promise as unreachable without touching the view', async () => {
      const controller = new TaskBoardController(remote({
        move: vi.fn().mockRejectedValue(new Error('offline')),
      }))
      await controller.ensure()
      const before = controller.getSnapshot()
      expect(await controller.move({ id: id('c-1'), revision: 1, status: 'todo' }))
        .toEqual({ ok: false, error: { code: 'unreachable', message: 'offline' } })
      expect(controller.getSnapshot()).toBe(before)
    })
  })

  describe('reconciliation', () => {
    it('adopts the authoritative card from a revision conflict without refetching', async () => {
      const list = vi.fn().mockResolvedValue({ ok: true, value: { cards: [card()] } })
      const authoritative = card({ status: 'review', revision: 7 })
      const controller = new TaskBoardController(remote({
        list,
        move: vi.fn().mockResolvedValue(
          refused({ code: 'revision-conflict', current: authoritative }),
        ),
      }))
      await controller.ensure()

      const result = await controller.move({ id: id('c-1'), revision: 1, status: 'todo' })
      expect(result).toMatchObject({ ok: false, error: { code: 'revision-conflict' } })
      // The reply carried the truth, so one card is replaced and no second read
      // is issued.
      expect(controller.getSnapshot().cards[0]).toMatchObject({ status: 'review', revision: 7 })
      expect(list).toHaveBeenCalledTimes(1)
    })

    it('re-reads the whole board when a card has vanished', async () => {
      const list = vi.fn()
        .mockResolvedValueOnce({ ok: true, value: { cards: [card()] } })
        .mockResolvedValueOnce({ ok: true, value: { cards: [] } })
      const controller = new TaskBoardController(remote({
        list,
        move: vi.fn().mockResolvedValue(refused({ code: 'task-not-found', id: id('c-1') })),
      }))
      await controller.ensure()

      await controller.move({ id: id('c-1'), revision: 1, status: 'todo' })
      await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
      expect(controller.getSnapshot().cards).toEqual([])
    })
  })

  describe('live changes', () => {
    it('inserts an upserted card in board order', async () => {
      const controller = new TaskBoardController(remote({
        list: vi.fn().mockResolvedValue({ ok: true, value: { cards: [card({ id: id('a') })] } }),
      }))
      await controller.ensure()

      controller.applyChange({
        kind: 'upsert',
        card: card({ id: id('b'), title: 'review', status: 'review' }),
      })
      expect(controller.getSnapshot().cards.map(entry => entry.status)).toEqual(['backlog', 'review'])
    })

    it('replaces a card the host moved by itself', async () => {
      const controller = new TaskBoardController(remote({
        list: vi.fn().mockResolvedValue({
          ok: true,
          value: { cards: [card({ status: 'running' })] },
        }),
      }))
      await controller.ensure()

      // This is the shape an ending agent run produces.
      controller.applyChange({
        kind: 'upsert',
        card: card({ status: 'review', revision: 2, lastOutcome: 'completed' }),
      })
      expect(controller.getSnapshot().cards).toHaveLength(1)
      expect(controller.getSnapshot().cards[0])
        .toMatchObject({ status: 'review', revision: 2, lastOutcome: 'completed' })
    })

    it('drops a removed card', async () => {
      const controller = new TaskBoardController(remote({
        list: vi.fn().mockResolvedValue({ ok: true, value: { cards: [card()] } }),
      }))
      await controller.ensure()
      controller.applyChange({ kind: 'remove', id: 'c-1' })
      expect(controller.getSnapshot().cards).toEqual([])
    })

    it('ignores a change while cold, because the pending read is the authority', () => {
      const controller = new TaskBoardController(remote())
      controller.applyChange({ kind: 'upsert', card: card() })
      expect(controller.getSnapshot()).toMatchObject({ status: 'cold', cards: [] })
    })

    it('ignores a removal of a card it does not hold', async () => {
      const controller = new TaskBoardController(remote({
        list: vi.fn().mockResolvedValue({ ok: true, value: { cards: [card()] } }),
      }))
      await controller.ensure()
      const before = controller.getSnapshot()
      controller.applyChange({ kind: 'remove', id: 'other' })
      expect(controller.getSnapshot()).toBe(before)
    })
  })

  describe('remove', () => {
    it('drops the card on the idempotent absent postcondition', async () => {
      const controller = new TaskBoardController(remote({
        list: vi.fn().mockResolvedValue({ ok: true, value: { cards: [card()] } }),
      }))
      await controller.ensure()
      expect(await controller.remove({ id: id('c-1'), revision: 1 })).toEqual({ ok: true })
      expect(controller.getSnapshot().cards).toEqual([])
    })

    it('keeps the card when the revision is refused', async () => {
      const controller = new TaskBoardController(remote({
        list: vi.fn().mockResolvedValue({ ok: true, value: { cards: [card()] } }),
        delete: vi.fn().mockResolvedValue(
          refused({ code: 'revision-conflict', current: card({ revision: 4 }) }),
        ),
      }))
      await controller.ensure()
      expect(await controller.remove({ id: id('c-1'), revision: 1 }))
        .toMatchObject({ ok: false, error: { code: 'revision-conflict' } })
      expect(controller.getSnapshot().cards[0]?.revision).toBe(4)
    })
  })

  describe('task kinds', () => {
    it('loads the kind roster once and caches it', async () => {
      const types = vi.fn().mockResolvedValue({
        ok: true, value: { types: [{ id: 'generic', label: '通用', description: 'd' }] },
      })
      const controller = new TaskBoardController(remote({ types }))
      expect(await controller.listTypes()).toEqual({ ok: true })
      expect(await controller.listTypes()).toEqual({ ok: true })
      expect(types).toHaveBeenCalledTimes(1)
      expect(controller.getSnapshot().types.map(type => String(type.id))).toEqual(['generic'])
    })
  })

  describe('run', () => {
    it('forwards the request and folds the committed card into the view', async () => {
      const run = vi.fn().mockResolvedValue(carried(card({ status: 'running', revision: 2 })))
      const controller = new TaskBoardController(remote({ run }))
      await controller.ensure()

      expect(await controller.run({ id: id('c-1'), revision: 1 })).toEqual({ ok: true })
      expect(run).toHaveBeenCalledWith({ id: 'c-1', revision: 1 })
      expect(controller.getSnapshot().cards[0]?.status).toBe('running')
    })
  })

  describe('disposal', () => {
    it('refuses later work and stops publishing', async () => {
      const listener = vi.fn()
      const controller = new TaskBoardController(remote())
      controller.subscribe(listener)
      controller.dispose()
      listener.mockClear()

      expect(await controller.create({ title: 'x' }))
        .toEqual({ ok: false, error: { code: 'disposed', message: 'the task board is disposed' } })
      expect(await controller.refresh()).toMatchObject({ ok: false, error: { code: 'disposed' } })
      expect(listener).not.toHaveBeenCalled()
    })
  })
})

describe('groupByColumn', () => {
  it('declares every column, including the empty ones', () => {
    const columns = groupByColumn([])
    expect([...columns.keys()]).toEqual(['backlog', 'todo', 'running', 'review', 'done'])
    expect([...columns.values()].every(column => column.length === 0)).toBe(true)
  })

  it('preserves the given order within a column', () => {
    const columns = groupByColumn([
      card({ id: id('a'), title: 'first' }),
      card({ id: id('b'), title: 'second', order: 2000 }),
    ])
    expect(columns.get('backlog')?.map(entry => entry.title)).toEqual(['first', 'second'])
  })

  it('keeps a card of an unknown column visible rather than dropping it', () => {
    const columns = groupByColumn([card({ status: 'archived' as TaskStatus })])
    // Misfiling is recoverable; a card that vanishes from every column is not.
    expect(columns.get('backlog')).toHaveLength(1)
  })
})
