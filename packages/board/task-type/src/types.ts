/**
 * Client-safe type surface of the task-type contract: the type identity, the
 * displayable facts a picker needs, and the built-in default. Types only —
 * nothing here reaches a host-only symbol, so a client compilation face reads
 * exactly what the `types()` Remote carries.
 *
 * @module @deepseek-ai/dsh-task-type/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identifies one task kind the board can execute. */
export type TaskTypeId = Branded<'TaskTypeId'>

/** Brand a string as a {@link TaskTypeId}. */
export function TaskTypeId(id: string): TaskTypeId {
  return id as TaskTypeId
}

/** The built-in type every composition can fall back to. */
export const DEFAULT_TASK_TYPE: TaskTypeId = TaskTypeId('generic')

/** The displayable facts the board's type picker renders. */
export interface TaskTypeInfo {
  readonly id: TaskTypeId
  /** Short human label, shown in the picker and on the card. */
  readonly label: string
  /** One line describing what an agent run of this type does. */
  readonly description: string
}
