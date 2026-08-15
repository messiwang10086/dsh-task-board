/**
 * Task-type contract (`ctx.taskTypes`): a registry of the task kinds the task
 * board can execute, plus the built-in `generic` type.
 *
 * A task type is what turns a card into work: its `buildPrompt` maps the card's
 * title/detail onto the seed prompt a fresh agent receives, and its optional
 * `agentOptions` / `meta` / `setup` shape the agent that runs it. The board's
 * `run` composition owns the actual agent creation and prompt delivery; a type
 * only supplies the type-specific shape of both. That is the whole seam that
 * makes "one plugin = one task kind" true: adding a plugin that registers a
 * type adds a runnable kind to the board without touching the board.
 *
 * @module @deepseek-ai/dsh-task-type
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { AgentOptions, AgentSetup } from '@deepseek-ai/dsh-agent'
import { DEFAULT_TASK_TYPE, type TaskTypeInfo } from './types.ts'

export type * from './types.ts'
export { DEFAULT_TASK_TYPE, TaskTypeId } from './types.ts'

/** The card facts a type turns into a prompt. */
export interface TaskTypeRunRequest {
  readonly title: string
  readonly detail?: string
}

/** One registered task kind. */
export interface TaskType extends TaskTypeInfo {
  /**
   * Map a card onto the seed prompt delivered to a fresh agent. The returned
   * text is the entire model-facing instruction; context/persona come from the
   * agent's own composition, not from here.
   */
  buildPrompt(request: TaskTypeRunRequest): string
  /** Per-type agent creation options (provider/model/maxTokens). */
  readonly agentOptions?: AgentOptions
  /** Per-type session metadata (working directory, agent preset). */
  readonly meta?: { readonly cwd?: string; readonly agentPreset?: string }
  /** Optional composition for the fresh agent's scoped world. */
  readonly setup?: AgentSetup
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    taskTypes: TaskTypeRegistry
  }
}

/** The built-in generic type: the card's own words are the prompt. */
const GENERIC_TYPE: TaskType = {
  id: DEFAULT_TASK_TYPE,
  label: '通用',
  description: '把卡片标题与详情直接作为提示词交给一个智能体执行',
  buildPrompt: ({ title, detail }) => (detail === undefined ? title : `${title}\n\n${detail}`),
}

/**
 * Named registry of task kinds. Duplicate ids throw at registration rather
 * than silently shadowing: a board card names one exact kind, and a silent
 * replacement would change what "run this card" means behind every window.
 */
export class TaskTypeRegistry extends Service {
  private readonly types = new Map<string, TaskType>()

  constructor(ctx: Context) {
    super(ctx, 'taskTypes')
    this.register(GENERIC_TYPE)
  }

  /**
   * Register one task kind.
   * @param type - the kind; its id must not already be registered.
   * @throws if a kind with the same id is already registered.
   */
  register(type: TaskType): void {
    if (this.types.has(type.id)) {
      throw new Error(`task type "${type.id}" is already registered`)
    }
    this.types.set(type.id, type)
  }

  /**
   * Look up one registered kind.
   * @param id - the kind id to resolve.
   * @returns the registered kind, or undefined when no plugin registered it.
   */
  resolve(id: string): TaskType | undefined {
    return this.types.get(id)
  }

  /**
   * The displayable facts of every registered kind, for the client picker.
   * @returns every kind's id, label, and description.
   */
  list(): readonly TaskTypeInfo[] {
    return [...this.types.values()].map(({ id, label, description }) => ({ id, label, description }))
  }
}

export default TaskTypeRegistry
