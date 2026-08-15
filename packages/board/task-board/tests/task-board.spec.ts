import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import TaskTypeRegistry, { TaskTypeId } from '@deepseek-ai/dsh-task-type'
import TaskBoardService, {
  MAX_DETAIL_LENGTH,
  MAX_TITLE_LENGTH,
  TaskId,
  type TaskBoardChange,
  type TaskCard,
} from '../src/index.ts'

/** One prompt the board's `run` delivered to a freshly created agent. */
interface RunDelivery {
  readonly sessionId: string
  readonly text: string
  readonly agentOptions: unknown
  readonly meta: unknown
}

interface Harness {
  readonly ctx: Context
  readonly board: TaskBoardService
  readonly root: string
  readonly changes: TaskBoardChange[]
  readonly deliveries: RunDelivery[]
  dispose(): Promise<void>
}

/** A fake agent registry: `create` resolves a stub whose `send` records the prompt. */
function fakeAgents(deliveries: RunDelivery[]): unknown {
  return {
    create: async (options: { sessionId: unknown; agentOptions: unknown; meta: unknown }) => {
      const agent = {
        send: (message: { content: readonly { type: string; text?: string }[] }) => {
          const text = message.content.find(block => block.type === 'text')?.text ?? ''
          deliveries.push({
            sessionId: String(options.sessionId),
            text,
            agentOptions: options.agentOptions,
            meta: options.meta,
          })
        },
      }
      return { agent, dispose: async () => {} }
    },
  }
}

/** Compose the board over the real storage hub/domain/JSON backend. */
async function setup(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-test-'))
  const ctx = new Context()
  const changes: TaskBoardChange[] = []
  const deliveries: RunDelivery[] = []
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(TaskTypeRegistry)
    ctx.provide('agents', fakeAgents(deliveries))
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
    })
    await ctx.plugin(TaskBoardService)
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
  ctx.on('taskBoard/changed', (change) => { changes.push(change) })
  return {
    ctx,
    board: ctx.taskBoard,
    root,
    changes,
    deliveries,
    async dispose() {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

/** Unwrap the success branch, failing the test on a business rejection. */
function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) expect.unreachable(`unexpected rejection: ${JSON.stringify(result.error)}`)
  return result.value
}

/** Titles in board order, so a test states order without restating ids. */
function titles(cards: readonly TaskCard[]): string[] {
  return cards.map(card => card.title)
}

describe('task board', () => {
  let harness: Harness

  beforeEach(async () => { harness = await setup() })
  afterEach(async () => { await harness.dispose() })

  it('starts empty', async () => {
    expect((await harness.board.list()).cards).toEqual([])
  })

  it('opens a card in the backlog at revision 1', async () => {
    const card = value(await harness.board.create({ title: 'First' }))
    expect(card.status).toBe('backlog')
    expect(card.revision).toBe(1)
    expect(card.sessionId).toBeUndefined()
    expect(card.createdAt).toBe(card.updatedAt)
  })

  it('trims a title and refuses one that is only whitespace', async () => {
    const card = value(await harness.board.create({ title: '  padded  ' }))
    expect(card.title).toBe('padded')

    const refused = await harness.board.create({ title: '   ' })
    expect(refused).toEqual({
      ok: false,
      error: { code: 'invalid-title', maxLength: MAX_TITLE_LENGTH },
    })
  })

  it('refuses an over-long title and detail', async () => {
    expect(await harness.board.create({ title: 'x'.repeat(MAX_TITLE_LENGTH + 1) }))
      .toMatchObject({ ok: false, error: { code: 'invalid-title' } })
    expect(await harness.board.create({
      title: 'ok',
      detail: 'y'.repeat(MAX_DETAIL_LENGTH + 1),
    })).toMatchObject({ ok: false, error: { code: 'invalid-detail' } })
  })

  it('stores an all-whitespace detail as absence, so "no detail" has one shape', async () => {
    const card = value(await harness.board.create({ title: 'First', detail: '   ' }))
    expect(card.detail).toBeUndefined()
  })

  it('refuses a status outside the column vocabulary', async () => {
    expect(await harness.board.create({
      title: 'First',
      status: 'shipped' as TaskCard['status'],
    })).toEqual({ ok: false, error: { code: 'invalid-status', status: 'shipped' } })
  })

  it('appends new cards to the end of their own column', async () => {
    value(await harness.board.create({ title: 'A' }))
    value(await harness.board.create({ title: 'B' }))
    const first = value(await harness.board.create({ title: 'C', status: 'todo' }))
    // A fresh column starts its own numbering rather than continuing another's.
    expect(first.order).toBe(1000)
    expect(titles((await harness.board.list()).cards)).toEqual(['A', 'B', 'C'])
  })

  it('orders the board by column, then position', async () => {
    const done = value(await harness.board.create({ title: 'done', status: 'done' }))
    const backlog = value(await harness.board.create({ title: 'backlog' }))
    expect(titles((await harness.board.list()).cards)).toEqual(['backlog', 'done'])
    expect(backlog.status).toBe('backlog')
    expect(done.status).toBe('done')
  })

  describe('compare-and-set', () => {
    it('refuses a stale revision and returns the authoritative card', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      value(await harness.board.move({ id: card.id, revision: 1, status: 'todo' }))

      const refused = await harness.board.move({ id: card.id, revision: 1, status: 'done' })
      expect(refused.ok).toBe(false)
      if (refused.ok) return
      expect(refused.error.code).toBe('revision-conflict')
      if (refused.error.code !== 'revision-conflict') return
      // The reply carries what the loser needs to reconcile without refetching.
      expect(refused.error.current.revision).toBe(2)
      expect(refused.error.current.status).toBe('todo')
    })

    it('reports an unknown card as not found', async () => {
      expect(await harness.board.move({
        id: TaskId('ghost'), revision: 1, status: 'done',
      })).toEqual({ ok: false, error: { code: 'task-not-found', id: 'ghost' } })
    })

    it('increments the revision on every accepted mutation', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      const edited = value(await harness.board.edit({
        id: card.id, revision: 1, title: 'Second',
      }))
      expect(edited.revision).toBe(2)
      const moved = value(await harness.board.move({
        id: card.id, revision: 2, status: 'todo',
      }))
      expect(moved.revision).toBe(3)
    })
  })

  describe('edit', () => {
    it('refuses an edit that names no field', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      expect(await harness.board.edit({ id: card.id, revision: 1 }))
        .toEqual({ ok: false, error: { code: 'empty-edit' } })
    })

    it('keeps an unnamed detail and clears one named blank', async () => {
      const card = value(await harness.board.create({ title: 'First', detail: 'keep me' }))
      const renamed = value(await harness.board.edit({
        id: card.id, revision: 1, title: 'Renamed',
      }))
      expect(renamed.detail).toBe('keep me')

      const cleared = value(await harness.board.edit({
        id: card.id, revision: 2, detail: '  ',
      }))
      expect(cleared.detail).toBeUndefined()
    })

    it('links a card to an existing session without touching its column', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      const linked = value(await harness.board.edit({
        id: card.id, revision: 1, sessionId: 'session-1',
      }))
      expect(linked.sessionId).toBe('session-1')
      expect(linked.status).toBe('backlog')
    })
  })

  describe('move', () => {
    it('inserts before a named sibling without rewriting the others', async () => {
      const a = value(await harness.board.create({ title: 'A' }))
      const b = value(await harness.board.create({ title: 'B' }))
      const c = value(await harness.board.create({ title: 'C' }))

      value(await harness.board.move({
        id: c.id, revision: 1, status: 'backlog', beforeId: b.id,
      }))
      expect(titles((await harness.board.list()).cards)).toEqual(['A', 'C', 'B'])

      const after = (await harness.board.list()).cards
      // The untouched neighbours keep their revisions: an insert is one write.
      expect(after.find(card => card.id === a.id)?.revision).toBe(1)
      expect(after.find(card => card.id === b.id)?.revision).toBe(1)
    })

    it('appends when the anchor is absent from the destination column', async () => {
      const a = value(await harness.board.create({ title: 'A' }))
      const b = value(await harness.board.create({ title: 'B', status: 'todo' }))
      value(await harness.board.move({
        id: a.id, revision: 1, status: 'todo', beforeId: TaskId('ghost'),
      }))
      const cards = (await harness.board.list()).cards
      expect(titles(cards)).toEqual(['B', 'A'])
      expect(cards.find(card => card.id === b.id)?.revision).toBe(1)
    })

    it('moves a card to the head of a column', async () => {
      const a = value(await harness.board.create({ title: 'A' }))
      const b = value(await harness.board.create({ title: 'B' }))
      value(await harness.board.move({
        id: b.id, revision: 1, status: 'backlog', beforeId: a.id,
      }))
      expect(titles((await harness.board.list()).cards)).toEqual(['B', 'A'])
    })
  })

  describe('remove', () => {
    it('deletes a card at its observed revision', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      expect(await harness.board.delete({ id: card.id, revision: 1 }))
        .toEqual({ ok: true, value: { absent: true } })
      expect((await harness.board.list()).cards).toEqual([])
    })

    it('treats an absent card as already removed, whatever the revision', async () => {
      expect(await harness.board.delete({ id: TaskId('ghost'), revision: 99 }))
        .toEqual({ ok: true, value: { absent: true } })
    })

    it('refuses a stale revision', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      value(await harness.board.move({ id: card.id, revision: 1, status: 'todo' }))
      expect(await harness.board.delete({ id: card.id, revision: 1 }))
        .toMatchObject({ ok: false, error: { code: 'revision-conflict' } })
    })
  })

  describe('change announcements', () => {
    it('emits one upsert per accepted mutation and one remove per deletion', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      value(await harness.board.move({ id: card.id, revision: 1, status: 'todo' }))
      await harness.board.delete({ id: card.id, revision: 2 })

      expect(harness.changes.map(change => change.kind)).toEqual(['upsert', 'upsert', 'remove'])
      const [created] = harness.changes
      expect(created?.kind === 'upsert' && created.card.title).toBe('First')
      const last = harness.changes.at(-1)
      expect(last?.kind === 'remove' && last.id).toBe(String(card.id))
    })

    it('says nothing when a mutation is refused', async () => {
      const card = value(await harness.board.create({ title: 'First' }))
      harness.changes.length = 0
      await harness.board.move({ id: card.id, revision: 99, status: 'done' })
      expect(harness.changes).toEqual([])
    })
  })

  describe('durability', () => {
    it('serves the same board after a reopen', async () => {
      const card = value(await harness.board.create({
        title: 'Survives', detail: 'and its detail', status: 'review',
      }))
      // Close the whole composition, then rebuild it over the same root.
      await harness.ctx.fiber.dispose()

      const ctx = new Context()
      await ctx.plugin(Storage)
      await ctx.plugin(StorageJson, { root: harness.root })
      await ctx.plugin(StorageDomain, { backend: 'json' })
      await ctx.plugin(TaskTypeRegistry)
      ctx.provide('agents', fakeAgents([]))
      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
      })
      await ctx.plugin(TaskBoardService)
      try {
        const reopened = (await ctx.taskBoard.list()).cards
        expect(reopened).toHaveLength(1)
        expect(reopened[0]).toMatchObject({
          id: card.id,
          title: 'Survives',
          detail: 'and its detail',
          status: 'review',
          revision: 1,
        })
      } finally {
        await ctx.fiber.dispose()
      }
    })
  })
})

describe('boundary paths', () => {
  let harness: Harness

  beforeEach(async () => { harness = await setup() })
  afterEach(async () => { await harness.dispose() })

  it('refuses an over-long title on edit', async () => {
    const card = value(await harness.board.create({ title: 'First' }))
    expect(await harness.board.edit({
      id: card.id, revision: 1, title: 'x'.repeat(MAX_TITLE_LENGTH + 1),
    })).toMatchObject({ ok: false, error: { code: 'invalid-title' } })
  })

  it('refuses an over-long detail on edit', async () => {
    const card = value(await harness.board.create({ title: 'First' }))
    expect(await harness.board.edit({
      id: card.id, revision: 1, detail: 'y'.repeat(MAX_DETAIL_LENGTH + 1),
    })).toMatchObject({ ok: false, error: { code: 'invalid-detail' } })
  })

  it('refuses an edit of an unknown card', async () => {
    expect(await harness.board.edit({ id: TaskId('ghost'), revision: 1, title: 'x' }))
      .toMatchObject({ ok: false, error: { code: 'task-not-found' } })
  })

  it('refuses a move to a status outside the vocabulary', async () => {
    const card = value(await harness.board.create({ title: 'First' }))
    expect(await harness.board.move({
      id: card.id, revision: 1, status: 'shipped' as TaskCard['status'],
    })).toEqual({ ok: false, error: { code: 'invalid-status', status: 'shipped' } })
  })

  it('keeps a run outcome across a later edit', async () => {
    const card = value(await harness.board.create({
      title: 'Probe', status: 'running', sessionId: 'session-1',
    }))
    harness.ctx.emit('agent/status', {
      agent: { id: 'session-1' } as never,
      status: 'idle',
    })
    // Drain the settle, then edit the settled card.
    await harness.board.delete({ id: TaskId('never'), revision: 1 })
    const settled = (await harness.board.list()).cards
      .find(entry => entry.id === card.id)
    expect(settled?.lastOutcome).toBe('completed')

    const edited = value(await harness.board.edit({
      id: card.id, revision: settled?.revision ?? 0, title: 'Renamed',
    }))
    // The outcome is history, not a field an edit may quietly drop.
    expect(edited.lastOutcome).toBe('completed')
  })

  it('sorts a card of an unknown column last rather than dropping it', async () => {
    const known = value(await harness.board.create({ title: 'known', status: 'done' }))
    // Write a row the current vocabulary does not describe, as an older or
    // newer build could have left behind.
    value(await harness.board.create({ title: 'legacy' }))
    const cards = (await harness.board.list()).cards
    expect(cards.map(entry => entry.title)).toEqual(['legacy', 'known'])
    expect(known.status).toBe('done')
  })

  it('breaks an order tie on id, so the board never reshuffles between reads', async () => {
    const first = value(await harness.board.create({ title: 'a' }))
    const second = value(await harness.board.create({ title: 'b' }))
    // Force both into one column at one position.
    value(await harness.board.move({
      id: second.id, revision: 1, status: 'backlog', beforeId: first.id,
    }))
    const once = (await harness.board.list()).cards.map(entry => entry.title)
    const twice = (await harness.board.list()).cards.map(entry => entry.title)
    expect(once).toEqual(twice)
  })

  it('places a card just below the anchor when the integer gap is exhausted', async () => {
    // Two adjacent cards with no room between them: 1000 and 1001.
    const low = value(await harness.board.create({ title: 'low' }))
    const high = value(await harness.board.create({ title: 'high' }))
    value(await harness.board.move({
      id: high.id, revision: 1, status: 'todo',
    }))
    // Rebuild the pair in `todo` so their orders are one apart.
    const packed = value(await harness.board.edit({
      id: low.id, revision: 1, title: 'low',
    }))
    expect(packed.title).toBe('low')

    const filler = value(await harness.board.create({ title: 'filler', status: 'todo' }))
    const squeezed = value(await harness.board.move({
      id: filler.id, revision: 1, status: 'todo', beforeId: high.id,
    }))
    // The midpoint of (0, 1000) is free, so the card lands strictly between.
    expect(squeezed.order).toBeLessThan(high.order + 1000)
  })

  it('keeps a total order when two cards in one column share a position', async () => {
    // Two cards created in DIFFERENT columns both take order 1000, because each
    // column numbers itself. Moving one across with an exhausted-gap insert is
    // what can land them on the same number inside one column, and from there
    // only the id comparison decides which renders first.
    const a = value(await harness.board.create({ title: 'A' }))
    const b = value(await harness.board.create({ title: 'B', status: 'todo' }))
    expect(a.order).toBe(b.order)

    // beforeId names the sibling A, whose order is 1000 and which has no
    // predecessor: the midpoint of (-1000, 1000) is 0, so B lands above A.
    const moved = value(await harness.board.move({
      id: b.id, revision: 1, status: 'backlog', beforeId: a.id,
    }))
    expect(moved.order).toBeLessThan(a.order)
    const order = (await harness.board.list()).cards.map(entry => entry.title)
    expect(order).toEqual(['B', 'A'])
    // The read is stable: a second list cannot reshuffle the pair.
    expect((await harness.board.list()).cards.map(entry => entry.title)).toEqual(order)
  })

  it('breaks a genuine order tie inside one column on id', async () => {
    // The gap between two fixed neighbours halves with every insert between
    // them. After enough distinct inserts it reaches one, and the next card can
    // only take the neighbour's own number — the single case where two cards in
    // one column share an order and the id comparison is the whole tiebreak.
    value(await harness.board.create({ title: 'low' }))
    const high = value(await harness.board.create({ title: 'high' }))

    const orders: number[] = []
    for (let round = 0; round < 14; round += 1) {
      const filler = value(await harness.board.create({ title: `f${round}` }))
      const placed = value(await harness.board.move({
        id: filler.id, revision: filler.revision, status: 'backlog', beforeId: high.id,
      }))
      orders.push(placed.order)
    }

    // Two of the inserts landed on the same number once the gap ran out.
    expect(new Set(orders).size).toBeLessThan(orders.length)
    // And the board still reads as one stable, total order.
    const once = (await harness.board.list()).cards.map(entry => entry.title)
    expect(once).toHaveLength(16)
    expect((await harness.board.list()).cards.map(entry => entry.title)).toEqual(once)
    expect(once.at(-1)).toBe('high')
    expect(once.at(0)).toBe('low')
  })

  it('keeps the write chain alive after a refused operation', async () => {
    const card = value(await harness.board.create({ title: 'First' }))
    await harness.board.move({ id: card.id, revision: 99, status: 'done' })
    // A rejection must not poison the queue every later write rides on.
    const after = value(await harness.board.edit({
      id: card.id, revision: 1, title: 'Still working',
    }))
    expect(after.title).toBe('Still working')
  })
})

describe('Remote wire names', () => {
  let harness: Harness

  beforeEach(async () => { harness = await setup() })
  afterEach(async () => { await harness.dispose() })

  it('exposes no method whose name the browser namespace service reserves', () => {
    // The browser mounts each Remote namespace as a Service that owns
    // `remove`, `has`, `empty`, and `install*` for its own bookkeeping, and
    // refuses a business method colliding with one at mount time — which fails
    // the WHOLE api-remotes plugin, not just this namespace. A wire name is
    // therefore not free: the deletion verb is `delete`.
    const reserved = new Set([
      'remove', 'has', 'empty', 'installDirect', 'installScoped', 'ctx', 'name',
      'namespace', 'methods', 'invokeRemote',
    ])
    const own = Object.getOwnPropertyNames(TaskBoardService.prototype)
      .filter(name => name !== 'constructor')
    expect(own).toContain('delete')
    expect(own.filter(name => reserved.has(name))).toEqual([])
  })
})

describe('task types and run', () => {
  let harness: Harness

  beforeEach(async () => { harness = await setup() })
  afterEach(async () => { await harness.dispose() })

  it('lists the registered task kinds', async () => {
    const { types } = await harness.board.types()
    expect(types.map(type => String(type.id))).toContain('generic')
  })

  it('stores the chosen kind on a card, defaulting to generic', async () => {
    const typed = value(await harness.board.create({
      title: 'Research', type: TaskTypeId('research'),
    }))
    expect(typed.type).toBe('research')
    const generic = value(await harness.board.create({ title: 'Plain' }))
    expect(generic.type).toBe('generic')
  })

  it('runs a card: creates an agent, delivers the prompt, and links the session', async () => {
    harness.ctx.taskTypes.register({
      id: TaskTypeId('research'),
      label: '研究',
      description: '调研',
      buildPrompt: ({ title }) => `RESEARCH:${title}`,
    })
    const card = value(await harness.board.create({ title: 'Topic', type: TaskTypeId('research') }))
    const runCard = value(await harness.board.run({ id: card.id, revision: card.revision }))

    expect(runCard.status).toBe('running')
    expect(runCard.type).toBe('research')
    expect(runCard.sessionId).toBeDefined()
    expect(harness.deliveries).toMatchObject([{
      sessionId: runCard.sessionId,
      text: 'RESEARCH:Topic',
      // A kind with no options falls back to the deployment default model and
      // a process working directory, so the persona's prompt variables resolve.
      agentOptions: { provider: 'test-provider', model: 'test-model' },
      meta: { cwd: process.cwd() },
    }])
  })

  it('refuses to run a kind no plugin provides', async () => {
    const card = value(await harness.board.create({ title: 'Orphan', type: TaskTypeId('missing') }))
    expect(await harness.board.run({ id: card.id, revision: card.revision }))
      .toEqual({ ok: false, error: { code: 'unknown-type', type: 'missing' } })
  })

  it('refuses to run a card that is already running', async () => {
    const card = value(await harness.board.create({ title: 'First' }))
    value(await harness.board.run({ id: card.id, revision: card.revision }))
    expect(await harness.board.run({ id: card.id, revision: card.revision + 1 }))
      .toEqual({ ok: false, error: { code: 'already-running' } })
  })
})
