/**
 * Package-owned invariant companion for `@deepseek-ai/dsh-client-ui-task-board`.
 * @module @deepseek-ai/dsh-client-ui-task-board/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-task-board'

/** Cordis companion plugin name. */
export const name = 'client-ui-task-board-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: this package is a projection of the Host-owned board
 * onto two slot entries. Every durable rule — the card schema, the revision
 * compare-and-set, the column vocabulary — is enforced by the owning
 * `@deepseek-ai/dsh-task-board` service at its own boundary, so a rule stated
 * again here would be a second copy that could drift. This half emits no
 * cordis events, and its controller, visibility listeners, and both slot
 * registrations hang on `ctx.effect` disposers per the HMR-safety spec.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
