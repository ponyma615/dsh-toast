import { applyHost } from './host/plugin.js'

/** Services the Host half uses; the plugin stays inactive when either is absent. */
export const inject = ['sessionController', 'sessionTitle', 'sessions']

/** @param {import('@deepseek-ai/cordis').Context} ctx @param {unknown} config */
export function apply(ctx, config) {
  applyHost(ctx, config)
}
