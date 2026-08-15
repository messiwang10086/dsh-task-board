/**
 * Client-namespace projection of the task board: a pure re-export of the
 * package's types outlet plus the live-change payload. Client code imports
 * ONLY the client namespace (repo discipline), so this projects the same
 * single-source content `./types` serves host consumers — zero duplication.
 *
 * @module @deepseek-ai/dsh-task-board/client
 */

export type * from './types.ts'
