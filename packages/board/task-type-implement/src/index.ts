/**
 * Example task type: `implement`. Registers one kind into the task-type
 * registry — a second, distinct plugin contributing a second kind, to show
 * that "different plugins = different task kinds" without the board knowing
 * either of them.
 *
 * @module @deepseek-ai/dsh-task-type-implement
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { TaskTypeId } from '@deepseek-ai/dsh-task-type'
import type { TaskType } from '@deepseek-ai/dsh-task-type'

/** The kind this package contributes. */
const IMPLEMENT_TYPE: TaskType = {
  id: TaskTypeId('implement'),
  label: '实现',
  description: '把需求描述实现为可工作的代码/功能',
  buildPrompt: ({ title, detail }) => {
    const spec = detail === undefined ? '' : `\n\n需求详情：${detail}`
    return `请把下面的需求实现为可工作的代码，先给出方案再落地实现：\n\n${title}${spec}`
  },
}

/** Register the `implement` kind into the shared registry. */
export class ImplementTaskType extends Service {
  static inject = ['taskTypes']

  constructor(ctx: Context) {
    super(ctx, 'task-type-implement')
    ctx.taskTypes.register(IMPLEMENT_TYPE)
  }
}

export default ImplementTaskType
