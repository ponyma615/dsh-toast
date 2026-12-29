/** Derive completion toast content from live Session events; never retains message text after turn/end. */
const STATUS = {
  completed: '已完成',
  error: '运行出错',
  'max-tokens': '已达到输出上限',
  aborted: '已取消',
  blocked: '已阻塞',
  interrupted: '已中断',
  forked: '已分叉',
}

function extractText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export class CompletionTracker {
  #turns = new Map()

  /**
   * Feed one live `session/event`.
   * @returns the ended turn summary when the event closes a turn, otherwise null.
   */
  onEvent(session, event) {
    const id = session.id
    const data = event?.data ?? {}
    switch (event?.type) {
      case 'turn/start':
        this.#turns.set(id, { turn: data.turn, text: '' })
        return null
      case 'assistant/message': {
        const text = extractText(data.message)
        const record = this.#turns.get(id)
        if (!record || record.turn !== data.turn) {
          this.#turns.set(id, { turn: data.turn, text })
        } else {
          // The last assistant message of the turn is authoritative even when it carries
          // only tool calls/reasoning: earlier narration must not be reported as the final answer.
          record.text = text
        }
        return null
      }
      case 'turn/end': {
        const record = this.#turns.get(id)
        const text = record && record.turn === data.turn ? record.text : ''
        this.#turns.delete(id)
        return {
          turn: data.turn,
          reasonKind: typeof data.reason?.kind === 'string' ? data.reason.kind : 'completed',
          reason: data.reason,
          text,
        }
      }
      default:
        return null
    }
  }

  /** Drop a session's in-progress accumulation (plugin teardown or explicit reset). */
  forget(sessionId) {
    this.#turns.delete(sessionId)
  }
}

export function compactText(value, maxChars) {
  let text = String(value ?? '')
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length === 0) return ''
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  return chars.slice(0, Math.max(1, maxChars - 1)).join('') + '…'
}

function errorText(reason) {
  const error = reason?.error
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const message = typeof error.message === 'string' ? error.message : ''
    const code = typeof error.code === 'string' ? error.code : ''
    if (message && code) return `${message} (${code})`
    if (message) return message
    if (code) return code
  }
  return ''
}

/** Build the helper's `toast` payload for a completed turn. */
export function buildCompletionToast({ title, text, reasonKind, reason, config }) {
  const status = STATUS[reasonKind] ?? reasonKind
  let body = compactText(text, config.completion.maxBodyChars)
  if (reasonKind === 'error') {
    const detail = compactText(errorText(reason), config.completion.maxBodyChars)
    body = detail.length > 0 ? `运行出错：${detail}` : (body.length > 0 ? body : '运行出错')
  }
  if (body.length === 0) body = status
  body = compactText(body, config.completion.maxBodyChars)

  const toast = {
    kind: config.reply.enabled ? 'completion' : 'notice',
    tag: '',
    group: 'dshwt',
    title: compactText(title, config.completion.maxTitleChars) || 'DSH 会话',
    body,
    suppressWhenForeground: config.completion.suppressWhenForeground,
  }
  if (config.reply.enabled) {
    toast.input = { id: 'reply', placeholder: config.reply.placeholder }
    toast.buttons = [{ id: 'reply', label: config.reply.buttonLabel, inputId: 'reply' }]
  }
  return toast
}
