/**
 * The board's one automatic behavior: a card sitting in `running` leaves that
 * column by itself when its session's agent goes idle.
 *
 * The agent is a stub. What the board actually consumes from `agent/status` is
 * two fields — the agent's id (which IS its session id) and the status it just
 * entered — so a stub that carries those exercises the real join without
 * standing up a provider, a loop, or a session log.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import TaskTypeRegistry from '@deepseek-ai/dsh-task-type'
import TaskBoardService, { type TaskCard, type TaskStatus } from '../src/index.ts'

interface Harness {
  readonly ctx: Context
  readonly board: TaskBoardService
  dispose(): Promise<void>
}

async function setup(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-task-board-settle-'))
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(TaskTypeRegistry)
    // The board injects `agents` but this suite never runs a card, so a stub
    // that fails loudly if ever reached is enough to satisfy the injection.
    ctx.provide('agents', { create: async () => { throw new Error('unused agent factory') } })
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }),
    })
    await ctx.plugin(TaskBoardService)
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
    throw error
  }
  return {
    ctx,
    board: ctx.taskBoard,
    async dispose() {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) expect.unreachable(`unexpected rejection: ${JSON.stringify(result.error)}`)
  return result.value
}

/**
 * Announce one agent status transition. Only `id` is read by the board, so the
 * stub states that and nothing it does not use.
 */
function announceIdle(ctx: Context, sessionId: string, status: 'idle' | 'running' = 'idle'): void {
  const agent = { id: sessionId } as unknown as Agent
  ctx.emit('agent/status', { agent, status })
}

/**
 * The board settles inside its own write chain, so the assertion has to wait
 * for that chain rather than for a timer. Draining a no-op mutation through the
 * same queue is what orders the read after the settle.
 */
async function drain(board: TaskBoardService): Promise<readonly TaskCard[]> {
  await board.delete({ id: 'never-existed' as TaskCard['id'], revision: 1 })
  return (await board.list()).cards
}

describe('automatic settle on agent idle', () => {
  let harness: Harness

  beforeEach(async () => { harness = await setup() })
  afterEach(async () => { await harness.dispose() })

  it('moves a running card of that session to review', async () => {
    const card = value(await harness.board.create({
      title: 'Probe', status: 'running', sessionId: 'session-1',
    }))

    announceIdle(harness.ctx, 'session-1')
    const [settled] = await drain(harness.board)

    expect(settled).toMatchObject({
      id: card.id,
      status: 'review',
      lastOutcome: 'completed',
      revision: 2,
    })
  })

  it('does not close the card, because stopping is not accepting', async () => {
    value(await harness.board.create({ title: 'Probe', status: 'running', sessionId: 'session-1' }))
    announceIdle(harness.ctx, 'session-1')
    const [settled] = await drain(harness.board)
    // `done` is reachable only by a human move; an agent may not reach it.
    expect(settled?.status).not.toBe('done')
    expect(settled?.status).toBe('review')
  })

  it('leaves a card a human already moved out of running alone', async () => {
    const columns: TaskStatus[] = ['backlog', 'todo', 'review', 'done']
    for (const status of columns) {
      value(await harness.board.create({ title: status, status, sessionId: 'session-1' }))
    }

    announceIdle(harness.ctx, 'session-1')
    const cards = await drain(harness.board)

    for (const card of cards) {
      // Revision 1 is the proof: the settle never wrote these rows at all.
      expect(card.revision).toBe(1)
      expect(card.status).toBe(card.title)
    }
  })

  it('leaves cards of every other session alone', async () => {
    value(await harness.board.create({ title: 'mine', status: 'running', sessionId: 'session-1' }))
    value(await harness.board.create({ title: 'theirs', status: 'running', sessionId: 'session-2' }))

    announceIdle(harness.ctx, 'session-1')
    const cards = await drain(harness.board)

    expect(cards.find(card => card.title === 'mine')?.status).toBe('review')
    expect(cards.find(card => card.title === 'theirs')?.status).toBe('running')
    expect(cards.find(card => card.title === 'theirs')?.revision).toBe(1)
  })

  it('ignores a running card that is linked to no session', async () => {
    value(await harness.board.create({ title: 'unlinked', status: 'running' }))
    announceIdle(harness.ctx, 'session-1')
    const [card] = await drain(harness.board)
    expect(card?.status).toBe('running')
    expect(card?.revision).toBe(1)
  })

  it('ignores the transition INTO running', async () => {
    value(await harness.board.create({ title: 'Probe', status: 'running', sessionId: 'session-1' }))
    announceIdle(harness.ctx, 'session-1', 'running')
    const [card] = await drain(harness.board)
    expect(card?.status).toBe('running')
    expect(card?.revision).toBe(1)
  })

  it('settles every running card of the session, not just the first', async () => {
    value(await harness.board.create({ title: 'one', status: 'running', sessionId: 'session-1' }))
    value(await harness.board.create({ title: 'two', status: 'running', sessionId: 'session-1' }))

    announceIdle(harness.ctx, 'session-1')
    const cards = await drain(harness.board)

    expect(cards.map(card => card.status)).toEqual(['review', 'review'])
    // Two settles into one column still produce two distinct positions.
    expect(new Set(cards.map(card => card.order)).size).toBe(2)
  })

  it('is idempotent across repeated idle announcements', async () => {
    value(await harness.board.create({ title: 'Probe', status: 'running', sessionId: 'session-1' }))

    announceIdle(harness.ctx, 'session-1')
    await drain(harness.board)
    announceIdle(harness.ctx, 'session-1')
    const [card] = await drain(harness.board)

    // The second announcement finds nothing in `running` and writes nothing.
    expect(card?.revision).toBe(2)
  })

  it('announces each automatic move like any other change', async () => {
    const changes: string[] = []
    harness.ctx.on('taskBoard/changed', (change) => {
      if (change.kind === 'upsert') changes.push(change.card.status)
    })
    value(await harness.board.create({ title: 'Probe', status: 'running', sessionId: 'session-1' }))

    announceIdle(harness.ctx, 'session-1')
    await drain(harness.board)

    // create, then the automatic move — the browser needs the second one to
    // update without polling.
    expect(changes).toEqual(['running', 'review'])
  })
})
