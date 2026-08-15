/**
 * ui-task-board browser half on a real cordis Context with fake slots/remote
 * faces: the plugin registers the board surface in the frame-wide overlay layer
 * and its trigger at the sidebar foot, forwards Host board changes into the
 * controller, opens a card's session through the sessions service, and rides
 * every registration on the plugin fiber (HMR safety). The node half and the
 * invariant companion are exercised over the same Context.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import InvariantRegistry from '@deepseek-ai/dsh-invariants'
import { SlotRegistry } from '@deepseek-ai/dsh-client-runtime/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { TaskBoardChange, TaskCard, TaskId } from '@deepseek-ai/dsh-api-remotes/client'
import { apply, inject } from '../src/client/index.ts'
import { apply as nodeApply } from '../src/index.ts'
import * as BoardInvariant from '../src/invariant.ts'
import type { TaskBoardInjected } from '../src/client/TaskBoardView.tsx'
import type { BoardLaunchInjected } from '../src/client/BoardLaunchAction.tsx'
import { en, NS, zh } from '../src/client/locales.ts'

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

/** Boot the plugin over fake faces; the Remote namespace records every call. */
async function bench() {
  const ctx = new Context()
  const calls: { method: string; request?: unknown }[] = []
  const opened: string[] = []
  const listeners = new Set<(change: TaskBoardChange) => void>()
  let cards: readonly TaskCard[] = [card()]

  // The generated face wraps every business result in the carrier envelope.
  const carried = <T>(value: T) => Promise.resolve({ ok: true as const, value })
  const taskBoard = {
    // `list` is a plain read: it has no business failure to report, so it
    // carries the snapshot itself rather than a second envelope.
    list: () => {
      calls.push({ method: 'list' })
      return carried({ cards })
    },
    types: () => {
      calls.push({ method: 'types' })
      return carried({ types: [] })
    },
    create: (request: unknown) => {
      calls.push({ method: 'create', request })
      return carried({ ok: true as const, value: card({ id: id('c-2'), title: 'Made' }) })
    },
    edit: (request: unknown) => {
      calls.push({ method: 'edit', request })
      return carried({ ok: true as const, value: card() })
    },
    move: (request: unknown) => {
      calls.push({ method: 'move', request })
      return carried({ ok: true as const, value: card({ status: 'todo', revision: 2 }) })
    },
    run: (request: unknown) => {
      calls.push({ method: 'run', request })
      return carried({ ok: true as const, value: card({ status: 'running', revision: 2 }) })
    },
    delete: (request: unknown) => {
      calls.push({ method: 'delete', request })
      return carried({ ok: true as const, value: { absent: true as const } })
    },
  }

  class RemoteService extends Service {
    constructor(serviceCtx: Context) {
      super(serviceCtx, 'remote')
    }

    $on(_event: string, listener: (change: TaskBoardChange) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }
  new RemoteService(ctx)
  ctx.provide('remote.taskBoard', taskBoard)
  ctx.provide('sessions', { open: (session: string) => { opened.push(session) } })
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: {
      'shell.overlay': { kind: 'list', scope: 'root' },
      'sidebar.footer.action': { kind: 'list', scope: 'root' },
    },
  } as never, (() => null) as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()

  const face = (slot: string): Record<string, unknown> => {
    const entry = ctx.slots.entries(slot as never)
      .find(candidate => candidate.options.id === 'task-board')
    if (entry === undefined) throw new Error(`no task-board entry in ${slot}`)
    const inject_ = entry.inject
    if (inject_ === undefined) throw new Error(`task-board entry in ${slot} injects nothing`)
    return inject_()
  }

  return {
    ctx,
    fiber,
    calls,
    opened,
    entryIds: (slot: string) => ctx.slots.entries(slot as never).map(entry => entry.options.id),
    board: () => face('shell.overlay') as unknown as TaskBoardInjected,
    launcher: () => face('sidebar.footer.action') as unknown as BoardLaunchInjected,
    emitChange: (change: TaskBoardChange) => { for (const listener of listeners) listener(change) },
    setCards: (next: readonly TaskCard[]) => { cards = next },
  }
}

describe('ui-task-board browser half', () => {
  it('declares the services it binds', () => {
    expect(inject).toEqual(['slots', 'remote', 'remote.taskBoard', 'sessions', 'locale'])
  })

  it('registers the board surface, and fiber teardown removes it (HMR safety)', async () => {
    const world = await bench()
    expect(world.entryIds('shell.overlay')).toContain('task-board')
    await world.fiber.dispose()
    expect(world.entryIds('shell.overlay')).not.toContain('task-board')
  })

  it('registers the sidebar trigger, and fiber teardown removes it', async () => {
    const world = await bench()
    expect(world.entryIds('sidebar.footer.action')).toContain('task-board')
    await world.fiber.dispose()
    expect(world.entryIds('sidebar.footer.action')).not.toContain('task-board')
  })

  it('starts hidden, so the board never covers a conversation unasked', async () => {
    const world = await bench()
    expect(world.board().isOpen()).toBe(false)
  })

  it('opens from the sidebar trigger and closes from the board', async () => {
    const world = await bench()
    world.launcher().open()
    expect(world.board().isOpen()).toBe(true)
    world.board().close()
    expect(world.board().isOpen()).toBe(false)
  })

  it('notifies visibility subscribers only on a real change', async () => {
    const world = await bench()
    let notifications = 0
    world.board().subscribeOpen(() => { notifications += 1 })
    world.launcher().open()
    world.launcher().open()
    expect(notifications).toBe(1)
  })

  it('shares one controller between the surface and the trigger', async () => {
    const world = await bench()
    expect(world.board().board).toBe(world.launcher().board)
  })

  it('loads the board once for repeated ensure calls', async () => {
    const world = await bench()
    world.launcher().ensure()
    world.launcher().ensure()
    await vi_flush()
    expect(world.calls.filter(call => call.method === 'list')).toHaveLength(1)
  })

  it('applies a forwarded Host change without polling', async () => {
    const world = await bench()
    world.launcher().ensure()
    await vi_flush()

    // The shape an ending agent run produces on the Host.
    world.emitChange({
      kind: 'upsert',
      card: card({ status: 'review', revision: 2, lastOutcome: 'completed' }),
    })
    expect(world.board().board.getSnapshot().cards[0])
      .toMatchObject({ status: 'review', lastOutcome: 'completed' })
    // Nothing was re-read: the event carried the whole card.
    expect(world.calls.filter(call => call.method === 'list')).toHaveLength(1)
  })

  it('stops applying changes once the fiber is gone', async () => {
    const world = await bench()
    world.launcher().ensure()
    await vi_flush()
    const board = world.board().board
    await world.fiber.dispose()

    world.emitChange({ kind: 'remove', id: 'c-1' })
    // The subscription is released with the fiber, and the controller is
    // disposed, so a late frame changes nothing.
    expect(board.getSnapshot().cards).toHaveLength(1)
  })

  it('opens a card session through the sessions service and leaves the board', async () => {
    const world = await bench()
    world.launcher().open()
    world.board().openSession('session-7')
    expect(world.opened).toEqual(['session-7'])
    // The point of the click is the conversation; a board left open would hide it.
    expect(world.board().isOpen()).toBe(false)
  })

  it('registers both dictionaries under its own namespace and releases them with the fiber', async () => {
    const world = await bench()
    const translate = world.ctx.locale.bind(NS)
    expect(translate('title')).toBe(zh.title)
    world.ctx.locale.setLocale('en')
    expect(translate('title')).toBe(en.title)

    await world.fiber.dispose()
    expect(translate('title')).not.toBe(en.title)
  })

  it('keeps the English dictionary key-identical to the Chinese source of truth', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })

  it('re-reads a warm board on reconnect and leaves a cold one alone', async () => {
    const cold = await bench()
    cold.ctx.emit('connection/reset')
    await vi_flush()
    expect(cold.calls.filter(call => call.method === 'list')).toHaveLength(0)

    const warm = await bench()
    warm.launcher().ensure()
    await vi_flush()
    warm.ctx.emit('connection/reset')
    await vi_flush()
    expect(warm.calls.filter(call => call.method === 'list')).toHaveLength(2)
  })
})

describe('ui-task-board node half', () => {
  it('contributes no host behavior', () => {
    // The node half exists only so the plugin appears in the Loader tree.
    expect(nodeApply).not.toThrow()
  })
})

describe('ui-task-board invariant companion', () => {
  it('reserves package ownership under its declared companion name', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry, { enabled: true })
    const fiber = ctx.plugin(BoardInvariant)
    await fiber.await()
    expect(BoardInvariant.name).toBe('client-ui-task-board-invariant')
    expect(BoardInvariant.inject).toEqual(['invariants'])
    await fiber.dispose()
  })
})

/** Let queued microtasks settle: every board call resolves immediately. */
async function vi_flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}
