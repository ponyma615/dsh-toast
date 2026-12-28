import crypto from 'node:crypto'

/** Deliver a toast-typed reply as an ordinary user prompt through the official Session controller. */
export async function dispatchReply({ ctx, config, sessionId, input, signal, log, showNotice }) {
  const text = String(input ?? '').trim()
  if (text.length === 0) {
    showNotice('回复未发送', '没有输入内容。')
    return { ok: false, reason: 'empty' }
  }
  if (Array.from(text).length > config.reply.maxChars) {
    showNotice('回复未发送', `内容超过 ${config.reply.maxChars} 个字符，未发送。`)
    log.warn(`reply rejected: too long session=${sessionId}`)
    return { ok: false, reason: 'too-long' }
  }
  if (typeof sessionId !== 'string' || sessionId.length === 0) return { ok: false, reason: 'no-session' }
  try {
    await ctx.sessionController.prompt({
      requestId: crypto.randomUUID(),
      sessionId,
      mode: config.reply.mode,
      content: [{ type: 'text', text }],
    }, signal)
    log.info(`reply accepted session=${sessionId} mode=${config.reply.mode}`)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.warn(`reply rejected session=${sessionId}: ${message.slice(0, 200)}`)
    showNotice('回复未发送', message.slice(0, 240) || '无法把回复发送到该会话。')
    return { ok: false, reason: 'error', error }
  }
}
