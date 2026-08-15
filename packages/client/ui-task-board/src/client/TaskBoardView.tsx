/**
 * The board surface: one column per {@link TaskStatus}, cards dragged between
 * them, a per-column composer that also picks a task type, and a card's run
 * button that turns it into an agent run.
 *
 * The visual language follows the multica board: a tinted column per status, a
 * status marker + count pill in each header, a "+" that composes straight into
 * that column, and a card that leads with an identifier line before its title
 * (the dsh card carries no priority/assignee/date fields, so those multica
 * rows are deliberately absent rather than faked).
 *
 * Dragging uses the platform's own drag-and-drop rather than a pointer-event
 * library, because the board needs exactly one gesture (move a card onto a
 * column, optionally above a sibling) and that is what HTML5 DnD already
 * models. The browser's default drag ghost is replaced with a card-shaped
 * image so the dragged card reads as a floating card instead of a raw snapshot.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useSyncExternalStore } from 'react'
import clsx from 'clsx'
import { Button, Input, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  TaskCard, TaskRunOutcome, TaskStatus,
} from '@deepseek-ai/dsh-api-remotes/client'
import { BOARD_COLUMNS, groupByColumn } from './controller.ts'
import type { TaskBoardActionResult, TaskBoardController } from './controller.ts'
import { NS } from './locales.ts'
import css from './TaskBoardView.module.css'

/** The drag payload's MIME type; a board card is only ever dropped on a column. */
const CARD_MIME = 'application/x-dsh-task-card'

/** Injected business face of the board overlay entry. */
export interface TaskBoardInjected {
  /** The board's object layer (state store + verbs). */
  board: TaskBoardController
  /** Whether the board surface is currently shown. */
  isOpen: () => boolean
  /** Open the session a card is linked to. */
  openSession: (sessionId: string) => void
  /** Close the board and return to the conversation. */
  close: () => void
  /** Subscribe to board visibility changes. */
  subscribeOpen: (listener: () => void) => () => void
}

/** Full props: the runtime share for a root-scope overlay entry plus the face. */
export type TaskBoardViewProps =
  PropsRuntime<'shell.overlay'> & TaskBoardInjected & PropsLocale<typeof NS>

/**
 * Column status marker. `running` is the only live column; the neutral
 * `backlog`/`todo` columns render a muted dot so every column leads with the
 * same shape, and `review` reads as needing attention.
 */
function dotState(status: TaskStatus): StateDotState | 'muted' {
  switch (status) {
    case 'running': return 'ongoing'
    case 'review': return 'warning'
    case 'done': return 'done'
    case 'backlog':
    case 'todo': return 'muted'
  }
}

/** Column background tint, following multica's per-status columnBg. */
function columnTone(status: TaskStatus): string | undefined {
  switch (status) {
    case 'running': return css.columnToneRunning
    case 'review': return css.columnToneReview
    case 'done': return css.columnToneDone
    case 'backlog':
    case 'todo': return css.columnToneNeutral
  }
}

/** Tone class for the outcome chip carried on an automatically-settled card. */
function outcomeTone(outcome: TaskRunOutcome): string | undefined {
  switch (outcome) {
    case 'completed': return css.outcomeCompleted
    case 'failed': return css.outcomeFailed
    case 'cancelled': return css.outcomeCancelled
  }
}

/**
 * Render the board.
 * @param props - injected face; `t` rides the standard locale seat.
 * @returns the board surface while open; null while closed.
 */
export function TaskBoardView({
  board, isOpen, subscribeOpen, openSession, close, t,
}: TaskBoardViewProps) {
  const open = useSyncExternalStore(subscribeOpen, isOpen)
  const view = useSyncExternalStore(board.subscribe, board.getSnapshot)
  const [draft, setDraft] = useState('')
  // The task kind the composer will create; '' means "the first registered
  // kind", so the picker follows the roster without hardcoding an id.
  const [typeDraft, setTypeDraft] = useState('')
  // Which column's composer is open; `null` means no composer is shown, the
  // multica board's resting state (creation is always column-first).
  const [composing, setComposing] = useState<TaskStatus | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<TaskStatus | null>(null)
  // A refused mutation has to say so: the board reconciles the card silently,
  // and without this line the user would see their drag snap back with no
  // reason given.
  const [refusal, setRefusal] = useState<string | null>(null)
  // The drag image the browser copies at dragstart; kept off-screen so its
  // styling survives the snapshot without participating in layout.
  const ghostRef = useRef<HTMLDivElement | null>(null)

  // Load the registered task kinds once for the type picker.
  useEffect(() => { void board.listTypes() }, [board])

  const run = useCallback((action: Promise<TaskBoardActionResult>) => {
    void action.then((result) => {
      setRefusal(result.ok ? null : result.error.message)
    })
  }, [])

  const columns = useMemo(() => groupByColumn(view.cards), [view.cards])

  /** The label of one card's kind, falling back to its raw id when unknown. */
  const typeLabel = useCallback((card: TaskCard): string | undefined => {
    if (card.type === undefined) return undefined
    return view.types.find(type => type.id === card.type)?.label ?? card.type
  }, [view.types])

  /** Commit the composer's draft into one column, as the chosen kind. */
  const submit = useCallback((status: TaskStatus) => {
    const title = draft.trim()
    if (title.length === 0) return
    const type = typeDraft || view.types[0]?.id
    setDraft('')
    setComposing(null)
    run(board.create({ title, status, ...(type === undefined ? {} : { type }) }))
  }, [board, draft, run, typeDraft, view.types])

  const onDrop = useCallback((status: TaskStatus, beforeId?: string) => {
    setOver(null)
    setDragging(null)
    const id = dragging
    if (id === null) return
    const card = view.cards.find(candidate => String(candidate.id) === id)
    if (card === undefined) return
    // A drop that changes nothing is not a mutation: re-sending it would burn a
    // revision and make every other window re-render for no reason.
    if (card.status === status && beforeId === undefined) {
      const column = columns.get(status) ?? []
      if (column[column.length - 1]?.id === card.id) return
    }
    if (beforeId === String(card.id)) return
    run(board.move({
      id: card.id,
      revision: card.revision,
      status,
      ...(beforeId === undefined ? {} : { beforeId: beforeId as TaskCard['id'] }),
    }))
  }, [board, columns, dragging, run, view.cards])

  if (!open) return null

  return (
    <div className={css.scrim} role="region" aria-label={t('title')}>
      <div className={css.header}>
        <h2 className={css.title}>{t('title')}</h2>
        <span className={css.count}>
          {t(view.cards.length === 1 ? 'count.one' : 'count.other', { count: view.cards.length })}
        </span>
        <span className={css.headerSpacer} />
        <Button size="sm" onClick={() => { void board.refresh() }}>{t('action.refresh')}</Button>
        <Button size="sm" variant="outline" onClick={close}>{t('action.close')}</Button>
      </div>

      {(view.error ?? refusal) !== null && (
        <div className={css.notice} role="status">{view.error ?? refusal}</div>
      )}

      <div className={css.columns}>
        {BOARD_COLUMNS.map((status) => {
          const cards = columns.get(status) ?? []
          const marker = dotState(status)
          return (
            <section
              key={status}
              className={clsx(css.column, columnTone(status), over === status && css.columnOver)}
              onDragOver={(event: DragEvent) => {
                if (!event.dataTransfer.types.includes(CARD_MIME)) return
                // Preventing default is what marks this column a drop target;
                // without it the browser refuses the drop entirely.
                event.preventDefault()
                setOver(status)
              }}
              onDragLeave={() => { setOver(current => (current === status ? null : current)) }}
              onDrop={(event: DragEvent) => {
                event.preventDefault()
                onDrop(status)
              }}
            >
              <header className={css.columnHead}>
                <span className={css.columnTitle}>
                  {marker === 'muted'
                    ? <span className={css.mutedDot} aria-hidden="true" />
                    : <StateDot state={marker} />}
                  <span>{t(`column.${status}`)}</span>
                  <span className={css.columnCount}>{cards.length}</span>
                </span>
                <button
                  type="button"
                  className={css.columnAdd}
                  aria-label={t('column.add')}
                  title={t('column.add')}
                  onClick={() => {
                    setComposing(current => (current === status ? null : status))
                    setDraft('')
                  }}
                >
                  ＋
                </button>
              </header>
              <div className={css.cards}>
                {composing === status && (
                  <div className={css.compose}>
                    <select
                      className={clsx(css.typeSelect)}
                      value={typeDraft || (view.types[0]?.id ?? '')}
                      aria-label={t('compose.type')}
                      onChange={(event) => { setTypeDraft(event.target.value) }}
                    >
                      {view.types.map(type => (
                        <option key={type.id} value={type.id} title={type.description}>
                          {type.label}
                        </option>
                      ))}
                    </select>
                    <Input
                      className={clsx(css.composeInput)}
                      value={draft}
                      placeholder={t('compose.placeholder')}
                      aria-label={t('compose.placeholder')}
                      autoFocus
                      onChange={(event) => { setDraft(event.target.value) }}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') { setComposing(null); setDraft(''); return }
                        if (event.key !== 'Enter') return
                        event.preventDefault()
                        submit(status)
                      }}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => { submit(status) }}
                      disabled={draft.trim().length === 0}
                    >
                      {t('compose.add')}
                    </Button>
                  </div>
                )}
                {cards.length === 0 && <p className={css.empty}>{t('column.empty')}</p>}
                {cards.map((card) => {
                  const label = typeLabel(card)
                  return (
                    <article
                      key={String(card.id)}
                      className={clsx(css.card, dragging === String(card.id) && css.cardDragging)}
                      draggable
                      onDragStart={(event: DragEvent) => {
                        event.dataTransfer.setData(CARD_MIME, String(card.id))
                        event.dataTransfer.effectAllowed = 'move'
                        const ghost = ghostRef.current
                        if (ghost !== null) {
                          ghost.textContent = card.title
                          event.dataTransfer.setDragImage(ghost, 16, 16)
                        }
                        setDragging(String(card.id))
                      }}
                      onDragEnd={() => { setDragging(null); setOver(null) }}
                      onDragOver={(event: DragEvent) => {
                        if (!event.dataTransfer.types.includes(CARD_MIME)) return
                        event.preventDefault()
                        setOver(status)
                      }}
                      onDrop={(event: DragEvent) => {
                        // Dropping ON a card means "insert above it"; the column's
                        // own handler would append instead, so this stops there.
                        event.preventDefault()
                        event.stopPropagation()
                        onDrop(status, String(card.id))
                      }}
                    >
                      <span className={css.cardIdRow}>
                        <span className={css.cardIdGroup}>
                          <span className={css.cardId}>{String(card.id).slice(0, 8)}</span>
                          {label !== undefined && <span className={css.cardType}>{label}</span>}
                        </span>
                        {card.lastOutcome !== undefined && (
                          <span className={clsx(css.outcome, outcomeTone(card.lastOutcome))}>
                            {t(`card.outcome.${card.lastOutcome}`)}
                          </span>
                        )}
                      </span>
                      <span className={css.cardTitle}>{card.title}</span>
                      {card.detail !== undefined && (
                        <span className={css.cardDetail}>{card.detail}</span>
                      )}
                      <div className={css.cardFoot}>
                        {card.sessionId === undefined
                          ? <span className={css.cardUnlinked}>{t('card.unlinked')}</span>
                          : (
                            <button
                              type="button"
                              className={css.cardSession}
                              title={t('card.open')}
                              onClick={() => { openSession(card.sessionId as string) }}
                            >
                              {t('card.session', { id: card.sessionId.slice(0, 8) })}
                            </button>
                          )}
                        {card.status === 'running'
                          ? <span className={css.cardRunning}>{t('card.running')}</span>
                          : (
                            <button
                              type="button"
                              className={css.cardRun}
                              aria-label={t('card.run')}
                              title={t('card.run')}
                              onClick={() => {
                                run(board.run({ id: card.id, revision: card.revision }))
                              }}
                            >
                              ▶
                            </button>
                          )}
                        <button
                          type="button"
                          className={css.cardRemove}
                          aria-label={t('card.remove')}
                          title={t('card.remove')}
                          onClick={() => {
                            run(board.remove({ id: card.id, revision: card.revision }))
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>

      {/* Off-screen drag image: the browser snapshots this element at dragstart
          instead of its default ghost, so the dragged card reads as a card. */}
      <div ref={ghostRef} className={css.dragGhost} aria-hidden="true" />
    </div>
  )
}
