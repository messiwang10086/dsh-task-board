/**
 * Task board plugin, node half. Pure UI plugin: the empty apply exists so the
 * plugin appears in the host cordis.yml / Loader; the browser half ships via
 * exports["./client"], discovered through the package.json `dsh.client`
 * declaration. The board's durable state and its Remote live in
 * `@deepseek-ai/dsh-task-board`, which this surface only renders.
 */

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(): void {}
