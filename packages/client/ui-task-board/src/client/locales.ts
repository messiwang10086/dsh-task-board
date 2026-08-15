/** `taskBoard` namespace dictionaries. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'taskBoard'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'title': '任务看板',
  'count.one': '{count} 张卡片',
  'count.other': '{count} 张卡片',
  'action.open': '任务看板',
  'action.close': '返回会话',
  'action.refresh': '刷新',
  'compose.placeholder': '新任务标题，回车创建',
  'compose.add': '创建',
  'compose.type': '任务类型',
  'column.add': '在此列新建任务',
  'column.backlog': '待办池',
  'column.todo': '待开始',
  'column.running': '进行中',
  'column.review': '待验收',
  'column.done': '已完成',
  'column.empty': '暂无卡片',
  'card.session': '会话 {id}',
  'card.unlinked': '未关联会话',
  'card.open': '打开关联会话',
  'card.remove': '删除卡片',
  'card.run': '运行任务',
  'card.running': '运行中',
  'card.outcome.completed': '运行完成',
  'card.outcome.cancelled': '运行取消',
  'card.outcome.failed': '运行失败',
} as const

/** Key domain of the `taskBoard` namespace (zh is the source of truth). */
export type TaskBoardKey = keyof typeof zh

/** English dictionary, key-identical to the Chinese source of truth. */
export const en: Record<TaskBoardKey, string> = {
  'title': 'Task board',
  'count.one': '{count} card',
  'count.other': '{count} cards',
  'action.open': 'Task board',
  'action.close': 'Back to session',
  'action.refresh': 'Refresh',
  'compose.placeholder': 'New task title, Enter to create',
  'compose.add': 'Create',
  'compose.type': 'Task type',
  'column.add': 'Add a task to this column',
  'column.backlog': 'Backlog',
  'column.todo': 'To do',
  'column.running': 'Running',
  'column.review': 'Review',
  'column.done': 'Done',
  'column.empty': 'No cards',
  'card.session': 'Session {id}',
  'card.unlinked': 'No session linked',
  'card.open': 'Open the linked session',
  'card.remove': 'Delete card',
  'card.run': 'Run task',
  'card.running': 'Running',
  'card.outcome.completed': 'Run finished',
  'card.outcome.cancelled': 'Run cancelled',
  'card.outcome.failed': 'Run failed',
}
