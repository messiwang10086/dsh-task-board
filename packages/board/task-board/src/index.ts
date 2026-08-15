/**
 * The task board (`ctx.taskBoard`): durable cards, their column order, and the
 * automatic column move an ending agent run causes.
 *
 * The board links cards to sessions that ALREADY EXIST; it never creates one.
 * That is the whole reason it can be a passive observer: it holds no agent, so
 * a card cannot start work, and every automatic transition it makes is a
 * reaction to a run someone else drove.
 *
 * Business rejections are RETURNED as `{ ok: false, error }` values rather than
 * thrown. A thrown error reaches the wire as the gateway's generic `internal`
 * code with its own code erased, which would leave a client unable to tell a
 * lost revision race from an unreachable host — the one distinction the board's
 * reconciliation depends on.
 *
 * @module @deepseek-ai/dsh-task-board
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
// Type-only: brings the `agent/status` event declaration into this program
// without making the board depend on an agent at runtime.
import type {} from '@deepseek-ai/dsh-agent'
// Type-only: brings the `agentDefaultModel` context accessor declaration into
// this program so `run` can apply the deployment default model.
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { DEFAULT_TASK_TYPE } from '@deepseek-ai/dsh-task-type'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import { taskBoardDomainSpec } from './spec.ts'
import { TASK_STATUSES } from './types.ts'
import type {
  CreateTaskRequest,
  CreateTaskResult,
  DeleteTaskRequest,
  DeleteTaskResult,
  DeleteTaskValue,
  EditTaskRequest,
  EditTaskResult,
  MoveTaskRequest,
  MoveTaskResult,
  RunTaskRequest,
  RunTaskResult,
  TaskBoardFailure,
  TaskBoardRejected,
  TaskNotFound,
  TaskRevisionConflict,
  TaskBoardSnapshot,
  TaskBoardSuccess,
  TaskCard,
  TaskId,
  TaskRunOutcome,
  TaskStatus,
  TaskTypeSnapshot,
} from './types.ts'

export type * from './types.ts'
export { taskBoardDomainSpec, taskCardRecord } from './spec.ts'

/** Column gap, so an insert between two cards needs no sibling rewrite. */
const ORDER_STEP = 1000

/** Longest accepted title; a board card is a line of intent, not a document. */
export const MAX_TITLE_LENGTH = 200

/** Longest accepted detail. */
export const MAX_DETAIL_LENGTH = 8000

declare module '@deepseek-ai/cordis' {
  interface Context {
    taskBoard: TaskBoardService
  }
}

const ABSENT: DeleteTaskValue = Object.freeze({ absent: true })

/**
 * Brand a string as a {@link TaskId}.
 * @param id - raw card identifier.
 * @returns the same string, branded at compile time.
 */
export function TaskId(id: string): TaskId {
  return id as TaskId
}

/** Wrap one value in the success branch. */
function success<T>(value: T): TaskBoardSuccess<T> {
  return Object.freeze({ ok: true, value })
}

/** Wrap one business failure in the rejected branch. */
function rejected<E extends TaskBoardFailure>(error: E): TaskBoardRejected<E> {
  return Object.freeze({ ok: false, error: Object.freeze(error) })
}

/** Freeze one card before it crosses the service boundary. */
function snapshot(card: TaskCard): TaskCard {
  return Object.freeze({ ...card })
}

/** Column index for sorting; an unknown status sorts last rather than throwing. */
function columnIndex(status: TaskStatus): number {
  const index = TASK_STATUSES.indexOf(status)
  // Every stored status is validated at the durable boundary; the fallback
  // exists so a row written by another build sorts last instead of throwing.
  /* v8 ignore next */
  return index === -1 ? TASK_STATUSES.length : index
}

/** Board order: column left to right, then `order`, then id for a stable tie. */
function compareCards(left: TaskCard, right: TaskCard): number {
  return columnIndex(left.status) - columnIndex(right.status)
    || left.order - right.order
    || String(left.id).localeCompare(String(right.id))
}

/**
 * Validate one title. Trimmed, because trailing whitespace is never intent and
 * a title of only spaces is not a card.
 */
function resolveTitle(raw: string): string | undefined {
  const title = raw.trim()
  if (title.length === 0 || title.length > MAX_TITLE_LENGTH) return undefined
  return title
}

/**
 * Validate one detail. An all-whitespace detail resolves to `null` — meaning
 * "explicitly empty" — rather than to a stored blank: "no detail" has exactly
 * one representation. `undefined` marks the value as too long.
 */
function resolveDetail(raw: string): string | null | undefined {
  const detail = raw.trim()
  if (detail.length === 0) return null
  if (detail.length > MAX_DETAIL_LENGTH) return undefined
  return detail
}

/**
 * Durable task board. Reads are synchronous from the domain's authoritative
 * memory; writes serialize on one chain so two concurrent moves cannot
 * interleave into a duplicated `order`.
 */
export class TaskBoardService extends TypertRemoteService {
  static inject = ['storageDomain', 'taskTypes', 'agents', 'agentDefaultModel']

  private table?: KvTable<TaskId, TaskCard>
  private operationTail: Promise<void> = Promise.resolve()
  private admissionOpen = true

  /**
   * @param ctx - host context carrying the storage-domain form.
   */
  constructor(ctx: Context) {
    super(ctx, 'taskBoard')

    // The automatic transition. `agent/status` is the only signal that means
    // "this session's work stopped moving", and the agent's id IS its session
    // id, which is what lets a passive observer join a run to a card without
    // holding an agent of its own.
    ctx.on('agent/status', ({ agent, status }) => {
      if (status !== 'idle') return
      void this.settleSession(String(agent.id))
    })
  }

  /** Open and own the board's domain. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(taskBoardDomainSpec)
    this.ctx.effect(() => async () => {
      // Close admission first, then drain: a write admitted after this point
      // would reach a closed domain and fail as corruption rather than as the
      // shutdown it actually is.
      this.admissionOpen = false
      await this.operationTail
      await domain.close()
    }, 'task-board.domainClose')
    this.table = domain.table('cards')
  }

  /**
   * The whole board, pre-sorted.
   * @returns every card in render order.
   */
  @Remote('list')
  list(): Promise<TaskBoardSnapshot> {
    const cards = [...this.requireTable().entries()]
      .map(([, card]) => snapshot(card))
      .sort(compareCards)
    return Promise.resolve(Object.freeze({ cards: Object.freeze(cards) }))
  }

  /**
   * The registered task kinds, for the client's type picker.
   * @returns every kind's displayable facts.
   */
  @Remote('types')
  types(): Promise<TaskTypeSnapshot> {
    const types = this.ctx.taskTypes.list().map(type => ({
      id: String(type.id),
      label: type.label,
      description: type.description,
    }))
    return Promise.resolve(Object.freeze({ types: Object.freeze(types) }))
  }

  /**
   * Create one card at the end of its column.
   * @param request - title, optional detail, opening column, task kind, and session link.
   * @returns the committed card, or an explicit business failure.
   */
  @Remote('create')
  create(request: CreateTaskRequest): Promise<CreateTaskResult> {
    const title = resolveTitle(request.title)
    if (title === undefined) {
      return Promise.resolve(rejected({ code: 'invalid-title', maxLength: MAX_TITLE_LENGTH }))
    }
    let detail: string | null = null
    if (request.detail !== undefined) {
      const resolved = resolveDetail(request.detail)
      if (resolved === undefined) {
        return Promise.resolve(rejected({ code: 'invalid-detail', maxLength: MAX_DETAIL_LENGTH }))
      }
      detail = resolved
    }
    const status = request.status ?? 'backlog'
    if (!TASK_STATUSES.includes(status)) {
      return Promise.resolve(rejected({ code: 'invalid-status', status }))
    }
    return this.enqueue(async () => {
      const now = Date.now()
      const card: TaskCard = {
        id: TaskId(randomUUID()),
        title,
        ...(detail === null ? {} : { detail }),
        status,
        type: request.type ?? DEFAULT_TASK_TYPE,
        ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
        order: this.nextOrder(status),
        createdAt: now,
        updatedAt: now,
        revision: 1,
      }
      return success(await this.commit(card))
    })
  }

  /**
   * Change one card's title, detail, or session link.
   * @param request - target, observed revision, and the fields to change.
   * @returns the committed card, or an explicit business failure.
   */
  @Remote('edit')
  edit(request: EditTaskRequest): Promise<EditTaskResult> {
    if (request.title === undefined
      && request.detail === undefined
      && request.sessionId === undefined) {
      return Promise.resolve(rejected({ code: 'empty-edit' }))
    }
    let title: string | undefined
    if (request.title !== undefined) {
      title = resolveTitle(request.title)
      if (title === undefined) {
        return Promise.resolve(rejected({ code: 'invalid-title', maxLength: MAX_TITLE_LENGTH }))
      }
    }
    // Three outcomes, not two: a request that omits `detail` keeps the card's
    // own, one that carries a blank clears it, and one that carries text sets
    // it. `null` is the middle case.
    let detail: string | null | undefined
    if (request.detail !== undefined) {
      detail = resolveDetail(request.detail)
      if (detail === undefined) {
        return Promise.resolve(rejected({ code: 'invalid-detail', maxLength: MAX_DETAIL_LENGTH }))
      }
    }
    return this.enqueue(async () => {
      const found = this.locate(request.id, request.revision)
      if (!found.ok) return found
      const current = found.value
      const nextDetail = detail === undefined ? current.detail : (detail ?? undefined)
      const nextSessionId = request.sessionId ?? current.sessionId
      const next: TaskCard = {
        id: current.id,
        title: title ?? current.title,
        ...(nextDetail === undefined ? {} : { detail: nextDetail }),
        status: current.status,
        ...(nextSessionId === undefined ? {} : { sessionId: nextSessionId }),
        order: current.order,
        ...(current.lastOutcome === undefined ? {} : { lastOutcome: current.lastOutcome }),
        createdAt: current.createdAt,
        updatedAt: Date.now(),
        revision: current.revision + 1,
      }
      return success(await this.commit(next))
    })
  }

  /**
   * Move one card to a column and position.
   * @param request - target, observed revision, destination column, and anchor.
   * @returns the committed card, or an explicit business failure.
   */
  @Remote('move')
  move(request: MoveTaskRequest): Promise<MoveTaskResult> {
    if (!TASK_STATUSES.includes(request.status)) {
      return Promise.resolve(rejected({ code: 'invalid-status', status: request.status }))
    }
    return this.enqueue(async () => {
      const found = this.locate(request.id, request.revision)
      if (!found.ok) return found
      const current = found.value
      const next: TaskCard = {
        ...current,
        status: request.status,
        order: this.orderFor(request.status, request.beforeId, current.id),
        updatedAt: Date.now(),
        revision: current.revision + 1,
      }
      return success(await this.commit(next))
    })
  }

  /**
   * Run one card: create an agent for the card's task kind, link the card to
   * that session, move it to `running`, then deliver the kind's prompt. The
   * existing `agent/status` transition lands it in `review` when the run ends,
   * so a run is the whole "create → execute → settle" composition the board
   * used to defer.
   *
   * The card is committed BEFORE the first prompt so the agent's idle
   * announcement (which enqueues a settle behind this operation) always sees
   * the already-linked card rather than racing the write.
   * @param request - target and observed revision.
   * @returns the committed card, or an explicit business failure.
   */
  @Remote('run')
  run(request: RunTaskRequest): Promise<RunTaskResult> {
    return this.enqueue(async () => {
      const found = this.locate(request.id, request.revision)
      if (!found.ok) return found
      const current = found.value
      // A card already running has a live agent; running again would orphan it.
      if (current.status === 'running') {
        return rejected({ code: 'already-running' })
      }
      const typeId = current.type ?? DEFAULT_TASK_TYPE
      const taskType = this.ctx.taskTypes.resolve(typeId)
      if (taskType === undefined) {
        return rejected({ code: 'unknown-type', type: typeId })
      }

      const sessionId = SessionId(`task-${String(current.id).slice(0, 8)}-${randomUUID()}`)
      // The deployment default model fills whatever the task kind leaves open,
      // so the agent's persona variables (`{{model}}`, `{{provider}}`) and the
      // `{{cwd}}` variable always resolve even for a kind with no options.
      const selection = this.ctx.agentDefaultModel.currentSelection()
      const meta = { cwd: process.cwd(), ...(taskType.meta ?? {}) }
      const agentOptions = {
        provider: selection.provider,
        model: selection.model,
        ...(taskType.agentOptions ?? {}),
      }
      let handle
      try {
        handle = await this.ctx.agents.create({
          sessionId,
          meta,
          agentOptions,
          ...(taskType.setup === undefined ? {} : { setup: taskType.setup }),
        })
      } catch (error) {
        return rejected({
          code: 'run-unavailable',
          reason: error instanceof Error ? error.message : String(error),
        })
      }

      const next: TaskCard = {
        ...current,
        type: typeId,
        sessionId: String(sessionId),
        status: 'running',
        updatedAt: Date.now(),
        revision: current.revision + 1,
      }
      const committed = await this.commit(next)
      handle.agent.send(
        createUserMessage({
          source: { kind: 'plugin', plugin: 'task-board' },
          content: [{
            type: 'text',
            text: taskType.buildPrompt({
              title: current.title,
              ...(current.detail === undefined ? {} : { detail: current.detail }),
            }),
          }],
        }),
        'next-turn',
        true,
      )
      return success(committed)
    })
  }

  /**
   * Remove one card. The linked session is untouched — the board owns the
   * card, never the conversation.
   *
   * Absence is successful regardless of the supplied revision: the caller's
   * intent is "this card is gone", and a retry after a delivered delete must
   * not read as a failure.
   * @param request - target and observed revision.
   * @returns the stable absent postcondition, or a revision conflict.
   */
  // `delete`, not `remove`: the browser's Remote namespace service owns a
  // `remove()` of its own for unmounting a method, so a Remote named `remove`
  // is refused at mount with "conflicts with its namespace service".
  @Remote('delete')
  delete(request: DeleteTaskRequest): Promise<DeleteTaskResult> {
    return this.enqueue(async () => {
      const current = this.requireTable().get(request.id)
      if (current === undefined) return success(ABSENT)
      if (current.revision !== request.revision) {
        return rejected({ code: 'revision-conflict', current: snapshot(current) })
      }
      await this.requireTable().delete(current.id)
      this.ctx.emit('taskBoard/changed', { kind: 'remove', id: String(current.id) })
      return success(ABSENT)
    })
  }

  /**
   * Move every `running` card of one session out of that column now that its
   * agent has gone idle.
   *
   * The destination is `review`, never `done`: an agent stopping is not a
   * human accepting, and collapsing the two would close cards nobody read.
   * A card in any other column is left alone — a human who already moved it
   * during the run outranks this observation.
   * @param sessionId - the session whose agent just went idle.
   */
  private settleSession(sessionId: string): Promise<void> {
    /* v8 ignore next -- an idle announcement after the domain closed; the listener outlives init only during shutdown */
    if (!this.admissionOpen || this.table === undefined) return Promise.resolve()
    // ONE queue entry for the whole settle, not one per card. A run that ends
    // with three cards open is a single observation, so an unrelated mutation
    // must not land between the first card's move and the last's — an observer
    // would otherwise see a board that was never true.
    return this.enqueue(async () => {
      const affected = [...this.requireTable().entries()]
        .map(([, card]) => card)
        .filter(card => card.sessionId === sessionId && card.status === 'running')
      for (const card of affected) {
        // Re-read per card: an earlier iteration's write is already committed,
        // and the scan above is only a candidate list.
        const current = this.requireTable().get(card.id)
        /* v8 ignore next 2 -- one queue entry covers the scan and every write, so a candidate cannot lose `running` under this loop */
        if (current === undefined || current.status !== 'running') continue
        /* v8 ignore next 2 -- likewise for the link: only an edit could change it, and none can interleave here */
        if (current.sessionId !== sessionId) continue
        await this.commit({
          ...current,
          status: 'review',
          order: this.nextOrder('review'),
          lastOutcome: this.outcomeFor(),
          updatedAt: Date.now(),
          revision: current.revision + 1,
        })
      }
    })
  }

  /**
   * Classify why a run ended. The agent registry reports quiescence, not
   * success, so this is `completed` unless a richer signal is composed —
   * stated here rather than guessed per call site.
   * @returns the outcome recorded on an automatic transition.
   */
  private outcomeFor(): TaskRunOutcome {
    return 'completed'
  }

  /** Persist one card and announce it. */
  private async commit(card: TaskCard): Promise<TaskCard> {
    const stored = snapshot(card)
    await this.requireTable().put(stored.id, stored)
    this.ctx.emit('taskBoard/changed', { kind: 'upsert', card: stored })
    return stored
  }

  /**
   * Read one card, enforcing the compare-and-set token. The return type names
   * exactly the two failures this lookup can produce, so each operation's own
   * result union stays as narrow as its documentation claims.
   */
  private locate(
    id: TaskId,
    revision: number,
  ): TaskBoardSuccess<TaskCard> | TaskBoardRejected<TaskNotFound | TaskRevisionConflict> {
    const card = this.requireTable().get(id)
    if (card === undefined) return rejected({ code: 'task-not-found', id })
    if (card.revision !== revision) {
      return rejected({ code: 'revision-conflict', current: snapshot(card) })
    }
    return success(card)
  }

  /** Next free order at the end of one column. */
  private nextOrder(status: TaskStatus): number {
    let highest: number | undefined
    for (const [, card] of this.requireTable().entries()) {
      if (card.status !== status) continue
      /* v8 ignore next -- a column's first card takes the undefined path; the comparison covers the rest */
      if (highest === undefined || card.order > highest) highest = card.order
    }
    return highest === undefined ? ORDER_STEP : highest + ORDER_STEP
  }

  /**
   * Resolve the order a move lands on. Inserting before a sibling takes the
   * midpoint of the gap above it, so no other card is rewritten; a midpoint
   * that would collide with the sibling itself falls just below the anchor.
   */
  private orderFor(status: TaskStatus, beforeId: TaskId | undefined, moving: TaskId): number {
    if (beforeId === undefined) return this.nextOrder(status)
    const column = [...this.requireTable().entries()]
      .map(([, card]) => card)
      .filter(card => card.status === status && card.id !== moving)
      .sort((left, right) => left.order - right.order)
    const index = column.findIndex(card => card.id === beforeId)
    if (index === -1) return this.nextOrder(status)
    const anchor = column[index]
    /* v8 ignore next -- findIndex already proved the slot holds a card; noUncheckedIndexedAccess requires the read to be narrowed */
    if (anchor === undefined) return this.nextOrder(status)
    const previous = index === 0 ? undefined : column[index - 1]
    const floor = previous?.order ?? anchor.order - ORDER_STEP * 2
    const candidate = Math.floor((floor + anchor.order) / 2)
    if (candidate > floor && candidate < anchor.order) return candidate
    return anchor.order - 1
  }

  /** Serialize one operation onto the single write chain. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation)
    // The chain must survive a rejected operation, so it follows the settled
    // result rather than the value.
    /* v8 ignore next -- the rejection arm keeps the chain alive; its callback body is a bare discard */
    this.operationTail = result.then(() => undefined, () => undefined)
    return result
  }

  /** The opened table, or a loud failure when read before init. */
  private requireTable(): KvTable<TaskId, TaskCard> {
    // Every public path runs after Service.init opened the domain; this is the
    // loud failure if that order ever changes.
    /* v8 ignore next 3 */
    if (this.table === undefined) {
      throw new Error('the task board domain is not open yet')
    }
    return this.table
  }
}

export default TaskBoardService
