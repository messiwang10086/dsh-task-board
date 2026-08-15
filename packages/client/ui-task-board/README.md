# @deepseek-ai/dsh-client-ui-task-board

English | [中文](README.zh.md)

Task board surface: a full-surface card board in the frame-wide overlay layer, the sidebar-foot trigger that shows it, and the subscription that keeps both current. The durable board lives in [`@deepseek-ai/dsh-task-board`](../../board/task-board/README.md); this package only renders it.

## Why the overlay layer

The board takes `shell.overlay`, not `conversation`. That seat is a list slot, so the board is **added** beside the shipped entries instead of replacing anything: the conversation surface, its composer, and every seat inside it stay registered and mounted underneath. Closing the board therefore returns to a session that never went away, and a card that opens a session hands over to a surface that is already live.

Taking `conversation` instead would mean re-implementing the chat view to get a board, and taking `root` would shadow the whole app frame — the runtime's own slot documentation says as much at both seats.

The overlay layer is click-through until an entry opts back in; the board is a full surface, so it takes pointer events for its whole area.

## Visibility is page-local

Which surface a window is looking at is not a durable fact about the board, so nothing about it is persisted or shared. Persisting it would decide for every other window too. The state lives in the plugin closure, and the entry exposes `isOpen`/`subscribeOpen` so the component re-renders through the same `useSyncExternalStore` path it uses for board data.

Opening a card's session **is** leaving the board: the point of the click is the conversation, and a board left covering it would hide the very surface the card pointed at.

## Two envelopes

The generated Remote face wraps everything in `RemoteResult`, whose `ok: false` branch is a **carrier** failure — an unreachable host, an unmounted method — delivered as a value rather than a rejection. Inside a carried value sits the board's own `{ ok, error }` branch, which is a **business** failure with a stable code: a lost revision race, a rejected title.

The controller unwraps both instead of flattening them, because only the second kind is worth reconciling against:

- **`revision-conflict`** carries the authoritative card, so that one card is replaced from the reply itself and no second read is issued.
- **`task-not-found`** cannot be reconciled that way, so the whole board re-reads rather than leaving a ghost the user can keep dragging.
- A carrier failure changes no card at all: the board keeps its last good picture, because a transport fault is not evidence that anything moved.

`list` is the exception with one envelope only — a plain read has no business failure to report, so it carries the snapshot directly.

## Live changes, not polling

The plugin subscribes to the Host's forwarded `taskBoard/changed` and hands each change to the controller. That subscription is the whole reason an ending agent run appears on an open board: the event carries the entire post-mutation card, so the board applies one value and never re-reads. A change arriving while the controller is still cold is dropped, because the pending list read is the authority and will carry that card anyway.

A reconnect refreshes only a board that was already read; one nobody has opened stays cold.

## Dragging

Dragging uses the platform's own drag-and-drop rather than a pointer-event library, because the board needs exactly one gesture — move a card onto a column, optionally above a sibling — and that is what HTML5 DnD already models. Dropping **on** a card means "insert above it", so the card's handler stops the event from reaching the column's, which would append instead.

A drop that would change nothing is not sent: re-sending it would burn a revision and wake every other window for no reason. A refused mutation surfaces its reason in the notice strip — the board reconciles the card silently, and without that line a user would see their drag snap back with no explanation.

## The badge

The sidebar trigger counts only the `review` column, because that is the only number on the board a person must act on; a running card needs nobody. The trigger warms the board on hover and focus, so the count is right before the first open rather than after it.

## Model Experience

None, as this package renders Host-owned board state for a human and touches no prompt, message, schema, stream, or tool result.

#### KV Cache effect

None; the package never assembles or sends provider requests.

## Known Limitations and Deferred Work

- **Dragging is pointer-only** — the columns and cards carry no keyboard move affordance, so a card is reordered with a mouse or not at all. A keyboard path needs a per-card menu that names the destination columns, which is deliberately not built rather than half-built.
- **A card's title and detail are read-only here** — the `edit` verb exists on the controller and is exercised, but the surface offers no editor, so a title is fixed once created. The card opens nothing; only its session link is clickable.
- **The composer creates into `backlog` only** — a new card cannot be opened directly into another column or linked to a session at creation, though the Remote accepts both.
- **One notice at a time** — the strip shows the load error, or the last refusal, whichever is present; a refusal is not addressed to the card that caused it, so two rapid failures leave only the second visible.
- **No optimistic move** — a dragged card commits only when the Host replies, so a slow link shows the card in its old column until then. The alternative is a card that visibly jumps back on a refusal.
