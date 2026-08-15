/**
 * The sidebar-foot trigger that shows the board. It carries the count of cards
 * waiting for a human — the `review` column — because that is the only number
 * on the board a person must act on; a running card needs nobody.
 */

import { useSyncExternalStore } from 'react'
import clsx from 'clsx'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TaskBoardController } from './controller.ts'
import { NS } from './locales.ts'
import css from './BoardLaunchAction.module.css'

/** Injected business face of the sidebar trigger. */
export interface BoardLaunchInjected {
  /** The board's object layer, read for the review-column badge. */
  board: TaskBoardController
  /** Show the board surface. */
  open: () => void
  /** Load the board once, so the badge is populated before first open. */
  ensure: () => void
}

/** Full props: the sidebar owner share plus the injected face. */
export type BoardLaunchActionProps =
  PropsRuntime<'sidebar.footer.action'> & BoardLaunchInjected & PropsLocale<typeof NS>

/**
 * Render the sidebar trigger.
 * @param props - owner share (`wide`), injected face, and the locale seat.
 * @returns the trigger row.
 */
export function BoardLaunchAction({ wide, board, open, ensure, t }: BoardLaunchActionProps) {
  const view = useSyncExternalStore(board.subscribe, board.getSnapshot)
  const waiting = view.cards.filter(card => card.status === 'review').length

  return (
    <button
      type="button"
      className={clsx(css.trigger, !wide && css.rail)}
      title={t('action.open')}
      aria-label={t('action.open')}
      onMouseEnter={ensure}
      onFocus={ensure}
      onClick={() => { ensure(); open() }}
    >
      <span className={css.glyph} aria-hidden="true">▤</span>
      {wide && <span className={css.label}>{t('action.open')}</span>}
      {wide && waiting > 0 && <span className={css.badge}>{waiting}</span>}
    </button>
  )
}
