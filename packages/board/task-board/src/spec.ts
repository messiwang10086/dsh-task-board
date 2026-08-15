/**
 * Durable domain declaration for the task board: the card record schema and
 * the `defineDomain` spec the service opens. The zod schema is the validator
 * at the durable boundary — a card that cannot be decoded fails the open
 * rather than reaching the board as a half-shaped row.
 *
 * @module @deepseek-ai/dsh-task-board/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { TaskCard, TaskId } from './types.ts'

const nonNegativeSafeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

/** Card id at the durable boundary; the brand has no runtime representation. */
const taskId = z.string().min(1).transform(value => value as TaskId)

/** The closed column vocabulary, restated for the durable decoder. */
export const taskStatusSchema = z.union([
  z.literal('backlog'),
  z.literal('todo'),
  z.literal('running'),
  z.literal('review'),
  z.literal('done'),
])

/** The closed run-outcome vocabulary. */
export const taskRunOutcomeSchema = z.union([
  z.literal('completed'),
  z.literal('cancelled'),
  z.literal('failed'),
])

/**
 * Durable shape of one card. `revision` is positive because zero would be
 * indistinguishable from "field absent" in a compare-and-set check, and
 * `updatedAt` may not precede `createdAt` — a row that violates either is
 * corrupt rather than merely old.
 */
export const taskCardRecord = z.object({
  id: taskId,
  title: z.string().refine(title => title.trim().length > 0, {
    message: 'task title must contain a non-whitespace character',
  }),
  detail: z.string().optional(),
  status: taskStatusSchema,
  type: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  order: z.number().int(),
  lastOutcome: taskRunOutcomeSchema.optional(),
  createdAt: nonNegativeSafeInteger,
  updatedAt: nonNegativeSafeInteger,
  revision: z.number().int().positive(),
}).refine(card => card.updatedAt >= card.createdAt, {
  path: ['updatedAt'],
  message: 'task updatedAt must not precede createdAt',
}) as unknown as z.ZodType<TaskCard>

/**
 * The task-board domain: one `cards` table keyed by {@link TaskId}. There is
 * no global singleton — column order lives on each card's own `order`, so the
 * board has no state a card does not carry, and a lost global could not
 * corrupt an ordering that is reconstructible from the rows themselves.
 */
export const taskBoardDomainSpec = defineDomain({
  // Underscored, not hyphenated: a domain name is a storage identifier and the
  // facility holds it to /^[a-z][a-z0-9_]*$/.
  name: 'task_board',
  version: 1,
  tables: { cards: domainTable<TaskId, TaskCard>(taskCardRecord) },
})
