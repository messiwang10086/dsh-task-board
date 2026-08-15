/**
 * Example task type: `research`. Registers one kind into the task-type
 * registry, which is the whole plugin — the board's `run` composition picks it
 * up by id, so this package is a self-contained demonstration of the
 * "one plugin = one task kind" seam.
 *
 * @module @deepseek-ai/dsh-task-type-research
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { TaskTypeId } from '@deepseek-ai/dsh-task-type'
import type { TaskType } from '@deepseek-ai/dsh-task-type'

/** The kind this package contributes. */
const RESEARCH_TYPE: TaskType = {
  id: TaskTypeId('research'),
  label: '研究',
  description: '围绕主题调研并输出结构化结论',
  buildPrompt: ({ title, detail }) => {
    const background = detail === undefined ? '' : `\n\n背景：${detail}`
    return `请围绕下面的主题进行调研，并输出结构化的结论（现状、关键点、建议）：\n\n${title}${background}`
  },
}

/** Register the `research` kind into the shared registry. */
export class ResearchTaskType extends Service {
  static inject = ['taskTypes']

  constructor(ctx: Context) {
    super(ctx, 'task-type-research')
    ctx.taskTypes.register(RESEARCH_TYPE)
  }
}

export default ResearchTaskType
