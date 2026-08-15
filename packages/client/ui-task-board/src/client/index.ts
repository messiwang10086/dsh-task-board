/**
 * Task board plugin, browser half: a full-surface board in the frame-wide
 * overlay layer plus the sidebar-foot trigger that shows it.
 *
 * The board takes `shell.overlay` rather than `conversation`, which is what
 * keeps it additive: the conversation surface, its composer, and every seat
 * inside it stay registered and mounted underneath, so closing the board
 * returns to a session that never went away — and a card that opens a session
 * hands over to a surface that is already live.
 *
 * Mutations go through the generated `taskBoard` Remote; the Host owns per-card
 * compare-and-set and emits `taskBoard/changed`, which this plugin forwards
 * into the controller so an ending agent run moves its card here with no
 * polling.
 *
 * @module @deepseek-ai/dsh-client-ui-task-board/client
 */

import type { ClientContext, SessionId } from '@deepseek-ai/dsh-client-runtime/client'
// Type-only: pulls the generated Remote API, the forwarded-event key face, and
// the board's payload vocabulary through the Client assembly boundary.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls ui-sidebar's SlotMap merge (the footer-action seat).
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: pulls ui-layout's SlotMap merge (the shell.overlay seat).
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { TaskBoardController } from './controller.ts'
import { TaskBoardView } from './TaskBoardView.tsx'
import { BoardLaunchAction } from './BoardLaunchAction.tsx'
import { en, NS, zh, type TaskBoardKey } from './locales.ts'

export type {
  TaskBoardActionResult, TaskBoardRemote, TaskBoardStatus, TaskBoardView as TaskBoardViewState,
} from './controller.ts'
export { BOARD_COLUMNS, groupByColumn, TaskBoardController } from './controller.ts'
export type { TaskBoardInjected, TaskBoardViewProps } from './TaskBoardView.tsx'
export type { BoardLaunchActionProps, BoardLaunchInjected } from './BoardLaunchAction.tsx'
export type { TaskBoardKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Task board copy. */
    'taskBoard': TaskBoardKey
  }
}

/** Required services: the slot registry, the Remote namespace, navigation, copy. */
export const inject = ['slots', 'remote', 'remote.taskBoard', 'sessions', 'locale']

/**
 * Client plugin body: the board surface, its sidebar trigger, and the live
 * change subscription that keeps both current.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-task-board: dictionaries')

  const board = new TaskBoardController(ctx.remote.taskBoard)
  ctx.effect(() => () => { board.dispose() }, 'ui-task-board: controller')

  // Visibility is page-local on purpose: which surface a window is looking at
  // is not a durable fact about the board, and persisting it would decide for
  // every other window too.
  let open = false
  const openListeners = new Set<() => void>()
  const announce = (): void => { for (const listener of openListeners) listener() }
  const setOpen = (next: boolean): void => {
    if (open === next) return
    open = next
    announce()
  }
  ctx.effect(() => () => { openListeners.clear() }, 'ui-task-board: visibility listeners')

  // The Host's own announcement. Without it a card an agent run moved would sit
  // stale until someone pressed refresh.
  ctx.effect(
    () => ctx.remote.$on('taskBoard/changed', (change) => { board.applyChange(change) }),
    'ui-task-board: change subscription',
  )

  // A reconnect can only invalidate what was already read; a board nobody has
  // opened stays cold.
  ctx.on('connection/reset', () => {
    if (board.getSnapshot().status !== 'cold') void board.refresh()
  })

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'task-board',
    locale: NS,
    inject: () => ({
      board,
      isOpen: () => open,
      subscribeOpen: (listener: () => void) => {
        openListeners.add(listener)
        return () => { openListeners.delete(listener) }
      },
      close: () => { setOpen(false) },
      openSession: (sessionId: string) => {
        // Opening the session IS leaving the board: the point of the click is
        // the conversation, and a board left covering it would hide the very
        // surface the card pointed at.
        setOpen(false)
        ctx.sessions.open(sessionId as SessionId)
      },
    }),
  }, TaskBoardView))

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'task-board',
    order: 10,
    locale: NS,
    inject: () => ({
      board,
      open: () => { setOpen(true) },
      ensure: () => { void board.ensure() },
    }),
  }, BoardLaunchAction))
}
