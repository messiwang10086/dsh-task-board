/**
 * Client-safe type surface of the task board: the durable card shape, its
 * column vocabulary, the request/result payloads the Remote namespace carries,
 * and the board's own Cordis event declaration. Types only — nothing here
 * reaches a host-only symbol, so a client compilation face reads exactly the
 * signature the host emits.
 *
 * @module @deepseek-ai/dsh-task-board/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identifies one board card across its durable revisions. */
export type TaskId = Branded<'TaskId'>

/**
 * The board's column vocabulary — the one axis a card moves along.
 *
 * `review` is deliberately terminal-adjacent rather than terminal: an agent
 * run that finishes lands work THERE, never in `done`, because "the agent
 * stopped" and "a human accepted it" are different facts and only the second
 * one may close a card. `done` is reachable only by a human move.
 */
export type TaskStatus = 'backlog' | 'todo' | 'running' | 'review' | 'done'

/** Column order as the board renders it, left to right. */
export const TASK_STATUSES: readonly TaskStatus[] = [
  'backlog', 'todo', 'running', 'review', 'done',
]

/**
 * Why a card left `running`. Retained because "finished on its own" and
 * "someone stopped it" read identically once the card sits in `review`, and
 * only this field distinguishes them after the fact.
 */
export type TaskRunOutcome = 'completed' | 'cancelled' | 'failed'

/** One durable board card. */
export interface TaskCard {
  readonly id: TaskId
  /** Single-line human intent; the card's whole title. */
  readonly title: string
  /** Optional longer intent shown when the card is opened. */
  readonly detail?: string
  /** Current column. */
  readonly status: TaskStatus
  /**
   * The task kind this card runs as — which registered task-type plugin turns
   * it into work. A plain id string rather than a cross-package brand, the
   * same way `sessionId` names a session without importing its brand: the
   * board's payload vocabulary stays self-contained, and the registry resolves
   * the id at run time. Absent on a card written before task types existed.
   */
  readonly type?: string
  /**
   * The session this card's work lives in. A card is linked to an EXISTING
   * session — this package never creates one — so absence means "not yet
   * assigned to any conversation", which is what keeps `backlog` honest.
   */
  readonly sessionId?: string
  /** Display order within the card's column; lower sorts first. */
  readonly order: number
  /** Outcome of the most recent agent run, when one has ended. */
  readonly lastOutcome?: TaskRunOutcome
  /** Epoch ms of creation. */
  readonly createdAt: number
  /** Epoch ms of the latest mutation, including an automatic one. */
  readonly updatedAt: number
  /**
   * Positive revision incremented by every durable mutation; the
   * compare-and-set token a client echoes back on a move.
   */
  readonly revision: number
}

/** The addressed card does not exist. */
export interface TaskNotFound {
  readonly code: 'task-not-found'
  readonly id: TaskId
}

/**
 * A mutation did not match the addressed card's current revision. Carries the
 * authoritative card so a losing racer reconciles from this reply instead of
 * refetching the whole board.
 */
export interface TaskRevisionConflict {
  readonly code: 'revision-conflict'
  readonly current: TaskCard
}

/** A supplied title contains no non-whitespace character, or is too long. */
export interface TaskInvalidTitle {
  readonly code: 'invalid-title'
  readonly maxLength: number
}

/** A supplied detail exceeds the accepted length. */
export interface TaskInvalidDetail {
  readonly code: 'invalid-detail'
  readonly maxLength: number
}

/** A supplied status is outside the closed column vocabulary. */
export interface TaskInvalidStatus {
  readonly code: 'invalid-status'
  readonly status: string
}

/** An edit named no changeable field. */
export interface TaskEmptyEdit {
  readonly code: 'empty-edit'
}

/** The card's task kind has no registered task-type plugin. */
export interface TaskUnknownType {
  readonly code: 'unknown-type'
  readonly type: string
}

/** The card is already being run; re-running would orphan the live agent. */
export interface TaskAlreadyRunning {
  readonly code: 'already-running'
}

/** A run could not start — no agent factory, or prompt delivery failed. */
export interface TaskRunUnavailable {
  readonly code: 'run-unavailable'
  readonly reason: string
}

/** Failures shared by the public board operations. */
export type TaskBoardFailure =
  | TaskNotFound
  | TaskRevisionConflict
  | TaskInvalidTitle
  | TaskInvalidDetail
  | TaskInvalidStatus
  | TaskEmptyEdit
  | TaskUnknownType
  | TaskAlreadyRunning
  | TaskRunUnavailable

/** Successful public operation result. */
export interface TaskBoardSuccess<T> {
  readonly ok: true
  readonly value: T
}

/** Rejected public operation result with a stable business failure. */
export interface TaskBoardRejected<E extends TaskBoardFailure> {
  readonly ok: false
  readonly error: E
}

/** Result returned by `create`. */
export type CreateTaskResult =
  | TaskBoardSuccess<TaskCard>
  | TaskBoardRejected<TaskInvalidTitle | TaskInvalidDetail | TaskInvalidStatus>

/** Result returned by `edit`. */
export type EditTaskResult =
  | TaskBoardSuccess<TaskCard>
  | TaskBoardRejected<
    TaskNotFound | TaskRevisionConflict | TaskInvalidTitle | TaskInvalidDetail | TaskEmptyEdit
  >

/** Result returned by `move`. */
export type MoveTaskResult =
  | TaskBoardSuccess<TaskCard>
  | TaskBoardRejected<TaskNotFound | TaskRevisionConflict | TaskInvalidStatus>

/** Result returned by `run`. */
export type RunTaskResult =
  | TaskBoardSuccess<TaskCard>
  | TaskBoardRejected<TaskNotFound | TaskRevisionConflict | TaskUnknownType | TaskAlreadyRunning | TaskRunUnavailable>

/** Idempotent deletion acknowledgement. */
export interface DeleteTaskValue {
  /** Stable postcondition shared by the first deletion and every retry. */
  readonly absent: true
}

/** Result returned by `remove`. */
export type DeleteTaskResult =
  | TaskBoardSuccess<DeleteTaskValue>
  | TaskBoardRejected<TaskRevisionConflict>

/** Create one card. */
export interface CreateTaskRequest {
  readonly title: string
  readonly detail?: string
  /** Column the card opens in; defaults to `backlog`. */
  readonly status?: TaskStatus
  /** Task kind; defaults to the built-in generic type. */
  readonly type?: string
  /** Existing session to link on creation. */
  readonly sessionId?: string
}

/** Fields an edit may change; at least one must be present. */
export interface EditTaskRequest {
  readonly id: TaskId
  /** Observed revision; a mismatch is rejected rather than overwritten. */
  readonly revision: number
  readonly title?: string
  readonly detail?: string
  /** Link, or relink, the card to an existing session. */
  readonly sessionId?: string
}

/** Move one card to a column and position. */
export interface MoveTaskRequest {
  readonly id: TaskId
  readonly revision: number
  readonly status: TaskStatus
  /**
   * Insert before this sibling; append to the column's end when absent.
   */
  readonly beforeId?: TaskId
}

/** Run one card: create an agent for its task kind and deliver the prompt. */
export interface RunTaskRequest {
  readonly id: TaskId
  readonly revision: number
}

/** Delete one card. */
export interface DeleteTaskRequest {
  readonly id: TaskId
  readonly revision: number
}

/** The whole board, in one snapshot. */
export interface TaskBoardSnapshot {
  /** Every card, pre-sorted by column then `order`. */
  readonly cards: readonly TaskCard[]
}

/** One task kind's displayable facts, as carried by the `types` Remote. */
export interface TaskTypeInfo {
  readonly id: string
  /** Short human label, shown in the picker and on the card. */
  readonly label: string
  /** One line describing what an agent run of this type does. */
  readonly description: string
}

/** The registered task kinds, for the client's type picker. */
export interface TaskTypeSnapshot {
  /** Every registered kind's displayable facts. */
  readonly types: readonly TaskTypeInfo[]
}

/**
 * What changed on the board, as carried by the `taskBoard/changed` event. The
 * whole card rides along on a change so a consumer applies one value rather
 * than re-reading the board per event; a removal carries only the id, because
 * there is no post-change card to send.
 *
 * Declared here rather than beside the event so a client aggregate can name
 * the payload without pulling cordis into its compilation face.
 */
export type TaskBoardChange =
  | { readonly kind: 'upsert'; readonly card: TaskCard }
  | { readonly kind: 'remove'; readonly id: string }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * One board mutation committed durably. Emitted after the write reaches
     * the medium, so a listener that reads the board sees the same value the
     * payload carries. Listener failures are contained and cannot veto the
     * mutation that already committed.
     *
     * This is the only thing that keeps an open board current: every mutation
     * — a human's and the automatic one an ending agent run causes alike —
     * emits it, so a browser never polls and never has to guess that a card
     * moved beneath it.
     * @param change - the post-mutation card, or the removed card's id.
     * @mode emit
     */
    'taskBoard/changed'(change: TaskBoardChange): void
  }
}
