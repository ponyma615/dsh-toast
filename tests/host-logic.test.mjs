import test from 'node:test'
import assert from 'node:assert/strict'
import { CompletionTracker, buildCompletionToast, compactText } from '../host/completion.js'
import { normalizeConfig } from '../host/config.js'
import { dispatchReply } from '../host/reply.js'

function event(type, data) {
  return { type, data }
}

test('config defaults and invalid values fall back safely', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.enabled, true)
  assert.deepEqual(config.completion.notifyOn, ['completed', 'error', 'max-tokens'])
  assert.equal(config.reply.mode, 'queue')
  assert.equal(config.helper.aumid, 'Local.DshWinToast')
  assert.equal(config.helper.targetBundleId, 'com.deepseek.dsh')
  assert.equal(config.completion.suppressWhenForeground, true)
  assert.equal(config.approval.suppressWhenForeground, false)
  const custom = normalizeConfig({
    reply: { mode: 'steer', maxChars: 5 },
    completion: { notifyOn: ['bogus', 'interrupted'] },
    helper: { targetBundleId: 'example.dsh-preview' },
  })
  assert.equal(custom.reply.mode, 'steer')
  assert.equal(custom.reply.maxChars, 5)
  assert.deepEqual(custom.completion.notifyOn, ['interrupted'])
  assert.equal(custom.helper.targetBundleId, 'example.dsh-preview')
  assert.equal(custom.helper.aumid, 'Local.DshWinToast')
})

test('tracker collects last assistant text of the ending turn only', () => {
  const tracker = new CompletionTracker()
  const session = { id: 's1' }
  assert.equal(tracker.onEvent(session, event('turn/start', { turn: 1 })), null)
  tracker.onEvent(session, event('assistant/message', {
    turn: 1, message: { content: [{ type: 'text', text: 'first answer' }, { type: 'tool-call', id: 'c' }] },
  }))
  tracker.onEvent(session, event('assistant/message', {
    turn: 1, message: { content: [{ type: 'text', text: '**final** answer' }] },
  }))
  const ended = tracker.onEvent(session, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.equal(ended.reasonKind, 'completed')
  assert.equal(ended.turn, 1)
  assert.equal(ended.text, '**final** answer')
  assert.equal(tracker.onEvent(session, event('turn/end', { turn: 1, reason: { kind: 'completed' } })).text, '')
})

test('tracker starts from assistant messages when turn/start was missed', () => {
  const tracker = new CompletionTracker()
  const session = { id: 's2' }
  tracker.onEvent(session, event('assistant/message', {
    turn: 3, message: { content: [{ type: 'text', text: 'late attach' }] },
  }))
  const ended = tracker.onEvent(session, event('turn/end', { turn: 3, reason: { kind: 'completed' } }))
  assert.equal(ended.text, 'late attach')
})

test('a final non-text assistant message clears earlier narration', () => {
  const tracker = new CompletionTracker()
  const session = { id: 's3' }
  tracker.onEvent(session, event('turn/start', { turn: 1 }))
  tracker.onEvent(session, event('assistant/message', {
    turn: 1, message: { content: [{ type: 'text', text: 'intermediate narration' }] },
  }))
  tracker.onEvent(session, event('assistant/message', {
    turn: 1, message: { content: [{ type: 'tool-call', id: 'c1' }] },
  }))
  const ended = tracker.onEvent(session, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  assert.equal(ended.text, '')
  const toast = buildCompletionToast({
    title: 't', text: ended.text, reasonKind: ended.reasonKind, reason: ended.reason, config: normalizeConfig({}),
  })
  assert.equal(toast.body, '已完成')
})

test('completion toast keeps title, condenses markdown and carries reply controls', () => {
  const config = normalizeConfig({})
  const toast = buildCompletionToast({
    title: '规划 Marking',
    text: '# 结论\n\n- **A** 方案\n[详情](https://example.invalid)\n```js\nconst a = 1\n```',
    reasonKind: 'completed',
    reason: { kind: 'completed' },
    config,
  })
  assert.equal(toast.kind, 'completion')
  assert.equal(toast.title, '规划 Marking')
  assert.match(toast.body, /结论/)
  assert.ok(!toast.body.includes('**'))
  assert.ok(!toast.body.includes('```'))
  assert.match(toast.body, /详情/)
  assert.equal(toast.suppressWhenForeground, true)
  assert.deepEqual(toast.input, { id: 'reply', placeholder: 'Reply to DSH' })
  assert.deepEqual(toast.buttons, [{ id: 'reply', label: 'Reply', inputId: 'reply' }])
})

test('completion toast without reply drops input and buttons', () => {
  const config = normalizeConfig({ reply: { enabled: false } })
  const toast = buildCompletionToast({
    title: 'x', text: '', reasonKind: 'completed', reason: { kind: 'completed' }, config,
  })
  assert.equal(toast.kind, 'notice')
  assert.equal('input' in toast, false)
  assert.equal('buttons' in toast, false)
  assert.equal(toast.body, '已完成')
})

test('error completions surface the failure message and are truncated', () => {
  const config = normalizeConfig({ completion: { maxBodyChars: 60 } })
  const toast = buildCompletionToast({
    title: 't', text: 'ignored', reasonKind: 'error',
    reason: { kind: 'error', error: { message: 'model unavailable '.repeat(20), code: 'E' } }, config,
  })
  assert.match(toast.body, /^运行出错：/)
  assert.ok(Array.from(toast.body).length <= 61)
  assert.ok(toast.body.endsWith('…'))
  assert.equal(compactText('a\n\nb', 40), 'a b')
})

test('interrupted and forked turns use readable fallback copy when allowed', () => {
  const config = normalizeConfig({ completion: { notifyOn: ['interrupted', 'forked'] } })
  for (const [reasonKind, expected] of [['interrupted', '已中断'], ['forked', '已分叉']]) {
    const toast = buildCompletionToast({
      title: 't', text: '', reasonKind, reason: { kind: reasonKind }, config,
    })
    assert.equal(toast.body, expected)
  }
})

test('reply is delivered through sessionController.prompt with a fresh request id', async () => {
  const config = normalizeConfig({})
  const calls = []
  const ctx = { sessionController: { prompt: async (request, signal) => { calls.push({ request, signal }); return { accepted: true } } } }
  const notices = []
  const result = await dispatchReply({
    ctx, config, sessionId: 'session-1', input: ' 继续，加上自动校正 ', signal: new AbortController().signal,
    log: { info() {}, warn() {} }, showNotice: (title, body) => notices.push({ title, body }),
  })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].request.sessionId, 'session-1')
  assert.equal(calls[0].request.mode, 'queue')
  assert.deepEqual(calls[0].request.content, [{ type: 'text', text: '继续，加上自动校正' }])
  assert.match(calls[0].request.requestId, /^[0-9a-f-]{36}$/)
  assert.equal(notices.length, 0)
})

test('empty and over-long replies never reach prompt', async () => {
  const config = normalizeConfig({ reply: { maxChars: 10 } })
  let calls = 0
  const ctx = { sessionController: { prompt: async () => { calls++; return { accepted: true } } } }
  const notices = []
  const log = { info() {}, warn() {} }
  const showNotice = (title, body) => notices.push({ title, body })
  const signal = new AbortController().signal
  assert.deepEqual(await dispatchReply({ ctx, config, sessionId: 's', input: '   ', signal, log, showNotice }), { ok: false, reason: 'empty' })
  const tooLong = await dispatchReply({ ctx, config, sessionId: 's', input: 'x'.repeat(11), signal, log, showNotice })
  assert.equal(tooLong.reason, 'too-long')
  assert.equal(calls, 0)
  assert.equal(notices.length, 2)
  assert.equal(notices[0].title, '回复未发送')
  assert.match(notices[1].body, /超过 10/)
})

test('prompt failures become a notice and do not throw', async () => {
  const config = normalizeConfig({})
  const ctx = { sessionController: { prompt: async () => { throw new Error('session gone') } } }
  const notices = []
  const result = await dispatchReply({
    ctx, config, sessionId: 's', input: 'hi', signal: new AbortController().signal,
    log: { info() {}, warn() {} }, showNotice: (title, body) => notices.push({ title, body }),
  })
  assert.equal(result.ok, false)
  assert.equal(notices[0].body, 'session gone')
})
