# @deepseek-ai/dsh-task-board

English | [中文](README.zh.md)

Durable task board (`ctx.taskBoard`): cards, their column order, the session each card's work lives in, and the one column move an ending agent run makes by itself.

The board links cards to sessions that **already exist**; it never creates one. That is what lets it be a passive observer: it holds no agent, so a card cannot start work, and every automatic transition it makes is a reaction to a run someone else drove. Removing this plugin removes the cards and the `taskBoard` Remote together and leaves every session untouched.

## Columns

`backlog → todo → running → review → done`, and a card's `order` positions it inside its own column. Column numbering is per column, so a card entering an empty one starts at the base step rather than continuing another column's count.

`review` is deliberately terminal-*adjacent* rather than terminal. An agent run that ends lands its cards **there**, never in `done`, because "the agent stopped" and "a human accepted the result" are different facts and only the second may close a card; collapsing them would close cards nobody read. `done` is reachable only by a human move.

## The automatic transition

`agent/status` is the only signal that means "this session's work stopped moving", and an agent's id **is** its session id — that identity is the whole join, and it is why a board holding no agent can still follow every run.

On the `idle` edge, every `running` card of that session moves to `review` and records `lastOutcome`. Three rules bound it:

- A card in any **other** column is left alone. A human who moved it during the run outranks this observation, and the untouched card keeps its revision as proof that no write happened.
- A card linked to **no** session is never touched, whichever agent goes idle.
- The whole settle is **one** queue entry, not one per card. A run ending with three cards open is a single observation, so an unrelated mutation cannot land between the first card's move and the last's — an observer would otherwise see a board that was never true.

`lastOutcome` is `completed` because the agent registry reports quiescence, not success. A richer outcome needs a signal this package does not yet compose, which is why the classification sits in one method instead of being guessed per call site.

## Failures are values, not throws

Every business rejection is **returned** as `{ ok: false, error }` with a stable code. A thrown error reaches the wire as the gateway's generic `internal` code with its own code erased, which would leave a client unable to tell a lost revision race from an unreachable host — the one distinction the board's reconciliation depends on.

| code | meaning |
| --- | --- |
| `task-not-found` | the addressed card does not exist |
| `revision-conflict` | the observed revision is stale; carries the authoritative card |
| `invalid-title` | the title is blank after trimming, or too long |
| `invalid-detail` | the detail is too long |
| `invalid-status` | the status is outside the column vocabulary |
| `empty-edit` | the edit named no changeable field |

`revision-conflict` carries `current` so a losing racer reconciles that one card from the reply itself rather than refetching the whole board.

## Compare-and-set

Every card carries a positive `revision` that each durable mutation increments, and every mutation must echo the revision the caller observed. Revisions start at 1 because zero would be indistinguishable from an absent field in a compare-and-set check.

`delete` is the deliberate exception: an absent card is **successful** regardless of the supplied revision, because the caller's intent is "this card is gone" and a retry after a delivered delete must not read as a failure. The verb is `delete` rather than `remove` because the browser's Remote namespace service owns a `remove()` of its own, and a colliding wire name is refused at mount.

## Ordering

Inserting before a sibling takes the midpoint of the gap above it, so no other card is rewritten and the untouched neighbours keep their revisions — an insert is one write. When the integer gap between two neighbours is exhausted the card lands just below the anchor, which can put two cards in one column on the same number; the board order then breaks that tie on card id, so two successive reads can never reshuffle the pair.

## Durability

One `task_board` domain with a single `cards` table keyed by card id. There is no global singleton: column order lives on each card's own `order`, so the board has no state a card does not carry and a lost global could not corrupt an ordering the rows already describe. The zod record schema is the validator at the durable boundary — a row that cannot be decoded fails the open rather than reaching the board half-shaped.

Reads are synchronous from the domain's authoritative memory. Writes serialize on one chain so two concurrent moves cannot interleave into a duplicated `order`, and the chain follows each operation's *settled* result so a rejection cannot poison every later write.

## Live changes

Every committed mutation emits `taskBoard/changed` carrying the whole post-mutation card, or the removed card's id. The event is what keeps an open board current: a browser never polls, and the automatic move an ending run causes arrives exactly like a human's move. Emission happens **after** the write reaches the medium, so a listener that reads the board sees the same value the payload carries. Listener failures are contained and cannot veto a mutation that already committed.

## Model Experience

### Durable board state

#### What the model sees

Nothing. The board registers no tools, injects no prompt sections, and appends no session events; it stores non-session data behind `ctx.taskBoard` and emits only the in-process `taskBoard/changed` event, which reaches a model only if a Consumer package renders it through its own documented surface.

#### Token effect

Zero. No text from this package enters any model request.

#### KV Cache effect

Independent: board reads and writes never touch request prefixes, so nothing here can invalidate provider cache reuse.

## Known Limitations and Deferred Work

- **A card cannot start its own work** — the board links to existing sessions and never creates one, so "assign this card and run it" is a composition another package owns. That boundary is what keeps this package a passive observer with no agent of its own.
- **`lastOutcome` is always `completed`** — `agent/status` reports quiescence, not success, so a failed or cancelled run is currently indistinguishable here. Recording the real outcome needs a signal that carries the turn's terminal state.
- **One session per card, one card set per session** — a card names at most one session and the settle scans every card of that session. Neither is indexed, which is fine at board sizes and would need a secondary index if a session ever owned thousands of cards.
- **Single-process change visibility** — `taskBoard/changed` is an in-process event, so a second host process observes nothing until the storage layer's cross-process revision pattern lands. Two browsers on **one** host converge normally.
- **No cross-card transaction** — each write touches one card. The automatic settle moves several cards inside one queue entry, so no unrelated mutation interleaves, but a crash midway through leaves the already-committed moves in place.
