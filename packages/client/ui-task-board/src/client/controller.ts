/**
 * Browser-local object layer over the durable task board. One instance backs
 * the whole board surface, so a single list read seeds every column.
 *
 * The Host owns per-card compare-and-set: every mutation carries the revision
 * this controller last observed, and the forwarded `taskBoard/changed` event
 * carries the whole post-mutation card — so a card another window moved, or one
 * an ending agent run moved by itself, reconciles from the event rather than
 * from a refetch.
 *
 * @module @deepseek-ai/dsh-client-ui-task-board/client/controller
 */

import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  CreateTaskRequest,
  CreateTaskResult,
  DeleteTaskRequest,
  DeleteTaskResult,
  EditTaskRequest,
  EditTaskResult,
  MoveTaskRequest,
  MoveTaskResult,
  RunTaskRequest,
  RunTaskResult,
  TaskBoardChange,
  TaskBoardFailure,
  TaskBoardSnapshot,
  TaskCard,
  TaskId,
  TaskStatus,
  TaskTypeInfo,
  TaskTypeSnapshot,
} from '@deepseek-ai/dsh-api-remotes/client'

/**
 * The five Remote calls the board needs.
 *
 * There are two nested envelopes and they mean different things. The generated
 * face wraps everything in {@link RemoteResult}: its `ok: false` branch is a
 * CARRIER failure (unreachable host, an unmounted method), which arrives as a
 * value rather than a rejection. Inside a carried value sits the board's own
 * `{ ok, error }` branch, which is a BUSINESS failure with a stable code — a
 * lost revision race, a rejected title. Only the second kind is worth
 * reconciling against, which is why the controller unwraps both instead of
 * flattening them into one error path.
 */
export interface TaskBoardRemote {
  list: () => Promise<RemoteResult<TaskBoardSnapshot>>
  types: () => Promise<RemoteResult<TaskTypeSnapshot>>
  create: (request: CreateTaskRequest) => Promise<RemoteResult<CreateTaskResult>>
  edit: (request: EditTaskRequest) => Promise<RemoteResult<EditTaskResult>>
  move: (request: MoveTaskRequest) => Promise<RemoteResult<MoveTaskResult>>
  run: (request: RunTaskRequest) => Promise<RemoteResult<RunTaskResult>>
  delete: (request: DeleteTaskRequest) => Promise<RemoteResult<DeleteTaskResult>>
}

/** Load state of the one list read that seeds the board. */
export type TaskBoardStatus = 'cold' | 'loading' | 'ready' | 'error'

/** Immutable view published to the board surface. */
export interface TaskBoardView {
  status: TaskBoardStatus
  /** Every card in board order (column, then position). */
  cards: readonly TaskCard[]
  /** The registered task kinds the type picker offers. */
  types: readonly TaskTypeInfo[]
  /** Reason the last load failed, cleared by the next successful load. */
  error: string | null
}

/** Settled action shape the board surface renders. */
export type TaskBoardActionResult =
  | { ok: true }
  | { ok: false; error: { code: string; message: string } }

/** Column order as the board renders it, left to right. */
export const BOARD_COLUMNS: readonly TaskStatus[] = [
  'backlog', 'todo', 'running', 'review', 'done',
]

const NO_CARDS: readonly TaskCard[] = Object.freeze([])
const NO_TYPES: readonly TaskTypeInfo[] = Object.freeze([])

const INITIAL_VIEW: TaskBoardView = Object.freeze({
  status: 'cold',
  cards: NO_CARDS,
  types: NO_TYPES,
  error: null,
})

const OK: TaskBoardActionResult = Object.freeze({ ok: true })

const DISPOSED: TaskBoardActionResult = Object.freeze({
  ok: false,
  error: Object.freeze({ code: 'disposed', message: 'the task board is disposed' }),
})

/** Human-readable text for one business failure code. */
function describe(failure: TaskBoardFailure): string {
  switch (failure.code) {
    case 'task-not-found': return 'this card no longer exists'
    case 'revision-conflict': return 'this card changed elsewhere'
    case 'invalid-title': return `a card needs a title of at most ${failure.maxLength} characters`
    case 'invalid-detail': return `the detail must be at most ${failure.maxLength} characters`
    case 'invalid-status': return `unknown column '${failure.status}'`
    case 'empty-edit': return 'that edit changes nothing'
    case 'unknown-type': return `no plugin provides the task type '${failure.type}'`
    case 'already-running': return 'that card is already running'
    case 'run-unavailable': return `the run could not start: ${failure.reason}`
    /* v8 ignore next -- closed business failure union */
    default: return 'the board refused that change'
  }
}

/** Carrier failure: the call never reached the board's own decision. */
function carrierFailure(error: { code: string; message: string }): TaskBoardActionResult {
  return { ok: false, error: { code: error.code, message: error.message } }
}

/** Business failure, rendered from its stable code. */
function businessFailure(failure: TaskBoardFailure): TaskBoardActionResult {
  return { ok: false, error: { code: failure.code, message: describe(failure) } }
}

/** Column index for sorting; an unknown status sorts last rather than throwing. */
function columnIndex(status: TaskStatus): number {
  const index = BOARD_COLUMNS.indexOf(status)
  return index === -1 ? BOARD_COLUMNS.length : index
}

/** Board order: column left to right, then `order`, then id for a stable tie. */
function compareCards(left: TaskCard, right: TaskCard): number {
  return columnIndex(left.status) - columnIndex(right.status)
    || left.order - right.order
    || String(left.id).localeCompare(String(right.id))
}

/**
 * The board's object layer. Reads are served from the cached view; every
 * mutation both applies the Host's reply and stays open to the forwarded
 * change event, so two windows on one board converge.
 */
export class TaskBoardController implements HostObservable<TaskBoardView> {
  private view = INITIAL_VIEW
  private readonly listeners = new Set<() => void>()
  private loadPromise: Promise<TaskBoardActionResult> | null = null
  private typesLoaded = false
  private disposed = false

  /**
   * @param remote - the taskBoard Remote namespace.
   */
  constructor(private readonly remote: TaskBoardRemote) {}

  /** Return the cached immutable view. */
  getSnapshot = (): TaskBoardView => this.view

  /** Subscribe to view replacement. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Load once; a failed load stays retryable.
   * @returns the settled load result, shared by concurrent callers.
   */
  ensure(): Promise<TaskBoardActionResult> {
    if (this.view.status === 'ready') return Promise.resolve(OK)
    return this.refresh()
  }

  /**
   * Re-read the authoritative board, collapsing concurrent callers onto one
   * in-flight request.
   * @returns the settled load result.
   */
  refresh(): Promise<TaskBoardActionResult> {
    if (this.disposed) return Promise.resolve(DISPOSED)
    const inflight = this.loadPromise
    if (inflight !== null) return inflight
    this.publish({ status: 'loading', cards: this.view.cards, types: this.view.types, error: null })
    const load = this.remote.list().then((reply): TaskBoardActionResult => {
      if (this.disposed) return DISPOSED
      if (!reply.ok) {
        this.publish({
          status: 'error',
          cards: this.view.cards,
          types: this.view.types,
          error: reply.error.message,
        })
        return carrierFailure(reply.error)
      }
      this.publish({
        status: 'ready',
        cards: Object.freeze([...reply.value.cards].sort(compareCards)),
        types: this.view.types,
        error: null,
      })
      return OK
    }, (cause: unknown): TaskBoardActionResult => {
      if (this.disposed) return DISPOSED
      const message = cause instanceof Error ? cause.message : String(cause)
      this.publish({ status: 'error', cards: this.view.cards, types: this.view.types, error: message })
      return { ok: false, error: { code: 'unreachable', message } }
    })
    this.loadPromise = load
    void load.finally(() => {
      if (this.loadPromise === load) this.loadPromise = null
    })
    return load
  }

  /**
   * Load the registered task kinds once. The roster is fixed at boot, so a
   * successful load is cached and never refetched.
   * @returns the settled load result.
   */
  listTypes(): Promise<TaskBoardActionResult> {
    if (this.disposed) return Promise.resolve(DISPOSED)
    if (this.typesLoaded) return Promise.resolve(OK)
    return this.remote.types().then((reply): TaskBoardActionResult => {
      if (this.disposed) return DISPOSED
      if (!reply.ok) return carrierFailure(reply.error)
      this.typesLoaded = true
      this.publish({ ...this.view, types: Object.freeze(reply.value.types) })
      return OK
    }, (cause: unknown) => this.unreachable(cause))
  }

  /**
   * Apply one forwarded board change. This is the whole reason the surface
   * stays current without polling: the automatic move an ending agent run
   * causes arrives here exactly like a human's move.
   * @param change - the post-mutation card, or the removed card's id.
   */
  applyChange(change: TaskBoardChange): void {
    if (this.disposed) return
    // A change arriving before the first successful read has nothing to merge
    // into: the pending list read is the authority and will carry this card.
    if (this.view.status === 'cold') return
    if (change.kind === 'remove') {
      const next = this.view.cards.filter(card => String(card.id) !== change.id)
      if (next.length === this.view.cards.length) return
      this.publish({ ...this.view, cards: Object.freeze(next) })
      return
    }
    this.publish({ ...this.view, cards: this.merge(change.card) })
  }

  /**
   * Create one card.
   * @param request - title, optional detail, opening column, and session link.
   * @returns the settled action result.
   */
  create(request: CreateTaskRequest): Promise<TaskBoardActionResult> {
    return this.mutate(() => this.remote.create(request))
  }

  /**
   * Change one card's title, detail, or session link.
   * @param request - target, observed revision, and the fields to change.
   * @returns the settled action result.
   */
  edit(request: EditTaskRequest): Promise<TaskBoardActionResult> {
    return this.mutate(() => this.remote.edit(request))
  }

  /**
   * Move one card to a column and position.
   * @param request - target, observed revision, destination, and anchor.
   * @returns the settled action result.
   */
  move(request: MoveTaskRequest): Promise<TaskBoardActionResult> {
    return this.mutate(() => this.remote.move(request))
  }

  /**
   * Run one card: create an agent for its task kind and deliver the prompt.
   * @param request - target and observed revision.
   * @returns the settled action result.
   */
  run(request: RunTaskRequest): Promise<TaskBoardActionResult> {
    return this.mutate(() => this.remote.run(request))
  }

  /**
   * Remove one card.
   * @param request - target and observed revision.
   * @returns the settled action result.
   */
  remove(request: DeleteTaskRequest): Promise<TaskBoardActionResult> {
    if (this.disposed) return Promise.resolve(DISPOSED)
    return this.remote.delete(request).then((reply): TaskBoardActionResult => {
      if (this.disposed) return DISPOSED
      if (!reply.ok) return carrierFailure(reply.error)
      if (!reply.value.ok) return this.reconcile(reply.value.error)
      const next = this.view.cards.filter(card => card.id !== request.id)
      this.publish({ ...this.view, cards: Object.freeze(next) })
      return OK
    }, (cause: unknown) => this.unreachable(cause))
  }

  /** Drop every listener and refuse later work. */
  dispose(): void {
    this.disposed = true
    this.listeners.clear()
  }

  /**
   * Run one card-returning mutation and fold its reply into the view. Both
   * envelopes are unwrapped here: the carrier's, then the board's own.
   */
  private mutate(
    call: () => Promise<RemoteResult<
      CreateTaskResult | EditTaskResult | MoveTaskResult | RunTaskResult
    >>,
  ): Promise<TaskBoardActionResult> {
    if (this.disposed) return Promise.resolve(DISPOSED)
    return call().then((reply): TaskBoardActionResult => {
      if (this.disposed) return DISPOSED
      if (!reply.ok) return carrierFailure(reply.error)
      if (!reply.value.ok) return this.reconcile(reply.value.error)
      this.publish({ ...this.view, cards: this.merge(reply.value.value) })
      return OK
    }, (cause: unknown) => this.unreachable(cause))
  }

  /**
   * A refused mutation can mean this window's picture of the board is behind.
   *
   * A revision conflict carries the authoritative card, so that one card is
   * reconciled from the reply itself — no refetch. A card that has vanished
   * cannot be reconciled that way, so the whole board re-reads rather than
   * leaving a ghost the user can keep dragging.
   */
  private reconcile(failure: TaskBoardFailure): TaskBoardActionResult {
    if (failure.code === 'revision-conflict') {
      this.publish({ ...this.view, cards: this.merge(failure.current) })
    } else if (failure.code === 'task-not-found') {
      void this.refresh()
    }
    return businessFailure(failure)
  }

  /** Transport failure: the board keeps its last good picture. */
  private unreachable(cause: unknown): TaskBoardActionResult {
    if (this.disposed) return DISPOSED
    const message = cause instanceof Error ? cause.message : String(cause)
    return { ok: false, error: { code: 'unreachable', message } }
  }

  /** Insert or replace one card, keeping board order. */
  private merge(card: TaskCard): readonly TaskCard[] {
    const next = this.view.cards.filter(existing => existing.id !== card.id)
    next.push(card)
    return Object.freeze(next.sort(compareCards))
  }

  /** Replace the view and notify. */
  private publish(view: TaskBoardView): void {
    this.view = Object.freeze(view)
    for (const listener of this.listeners) listener()
  }
}

/**
 * Group cards into the board's columns, preserving order within each.
 * @param cards - the board's cards, already in board order.
 * @returns one entry per declared column, empty ones included.
 */
export function groupByColumn(
  cards: readonly TaskCard[],
): ReadonlyMap<TaskStatus, readonly TaskCard[]> {
  const columns = new Map<TaskStatus, TaskCard[]>()
  for (const status of BOARD_COLUMNS) columns.set(status, [])
  for (const card of cards) {
    const column = columns.get(card.status)
    // A card whose column this build does not know stays visible in the first
    // column rather than vanishing: losing work is worse than misfiling it.
    if (column === undefined) columns.get('backlog')?.push(card)
    else column.push(card)
  }
  return columns
}

export type { TaskCard, TaskId, TaskStatus }
