import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ApprovalBridge } from '../host/approval-bridge.js'
import { BRIDGE_TOKEN, BRIDGE_TOKEN_HEADER } from '../shared/bridge-constants.js'

// Load the browser-format module exactly as the DSH client loader would.
const clientPath = fileURLToPath(new URL('../client.js', import.meta.url))
const testToken = randomBytes(16).toString('hex')
const source = (await readFile(clientPath, 'utf8')).replace(/const TOKEN = '[^']*'/, `const TOKEN = '${testToken}'`)
let definition
globalThis.window = { __ModuleLoader__: { load(def) { definition = def } } }
new Function(source)()

function makeUiSession() {
  let snapshot = new Map()
  const listeners = new Set()
  return {
    pendingInteractions: {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    set(next) {
      snapshot = new Map(next)
      for (const listener of [...listeners]) listener()
    },
  }
}

function waitFor(check, timeoutMs = 5000) {
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (check()) { resolve(); return }
      } catch {}
      if (Date.now() - started > timeoutMs) { reject(new Error('timed out')); return }
      setTimeout(tick, 25)
    }
    tick()
  })
}

test('client registers an approval toast and answers through PendingApproval.answer()', async () => {
  const states = new Map()
  const log = { info() {}, warn() {}, error() {} }
  const bridge = new ApprovalBridge({
    log,
    token: testToken,
    getHelperStatus: () => 'ready',
    onRegister: (body) => {
      states.set(body.token, 'pending')
      return { status: 200, body: { ok: true } }
    },
    onPoll: token => states.get(token) ?? null,
    onCancel: token => { states.delete(token) },
  })
  assert.equal(await bridge.start(), true)
  try {
    // The test bridge owns the first free bridge port; make sure the client finds it.
    const ui = makeUiSession()
    let disposer = () => {}
    const plugin = definition.factory()
    plugin.apply({ uiSession: ui, effect: (fn) => { disposer = fn(); } })

    const answers = []
    const pending = {
      kind: 'approval',
      key: 'approval:1',
      answerable: true,
      toolName: 'Bash',
      displayReason: { zh: '需要提升权限后重试命令', en: 'Retry the command with elevated permissions' },
      sessionId: 'session-1',
      async answer(outcome) { answers.push(outcome); this.answerable = false },
    }
    ui.set([[ 'session-1', pending ]])
    await waitFor(() => [...states.values()].includes('pending'))
    assert.equal(states.size, 1)
    const [[token]] = [...states]
    states.set(token, 'allowed-once')
    await waitFor(() => answers.length === 1)
    assert.deepEqual(answers, ['allowed-once'])

    // Pending disappears: the observer must cancel any still-pending registration and release resources.
    states.clear()
    const pending2 = {
      kind: 'approval', key: 'approval:2', answerable: true, toolName: 'Bash', sessionId: 'session-2',
      async answer() { throw new Error('must not answer') },
    }
    ui.set([[ 'session-2', pending2 ]])
    await waitFor(() => states.size === 1)
    ui.set([])
    await waitFor(() => states.size === 0)
    disposer()
  } finally {
    bridge.close()
  }
})

test('non-approval pending interactions are ignored', async () => {
  const ui = makeUiSession()
  let disposer = () => {}
  const plugin = definition.factory()
  plugin.apply({ uiSession: ui, effect: (fn) => { disposer = fn(); } })
  ui.set([['session-x', { kind: 'question', key: 'question:1' }]])
  await new Promise(resolve => setTimeout(resolve, 150))
  disposer()
  assert.equal(BRIDGE_TOKEN.length, 32)
  assert.equal(typeof BRIDGE_TOKEN_HEADER, 'string')
})

test('client stops polling when the Host reports notifications are unavailable', async () => {
  const states = new Map()
  const log = { info() {}, warn() {}, error() {} }
  const bridge = new ApprovalBridge({
    log,
    token: testToken,
    getHelperStatus: () => 'ready',
    onRegister: (body) => {
      states.set(body.token, 'unavailable')
      return { status: 200, body: { ok: true } }
    },
    onPoll: token => states.get(token) ?? null,
    onCancel: token => { states.delete(token) },
  })
  assert.equal(await bridge.start(), true)
  try {
    const ui = makeUiSession()
    let disposer = () => {}
    const plugin = definition.factory()
    plugin.apply({ uiSession: ui, effect: (fn) => { disposer = fn() } })
    const pending = {
      kind: 'approval', key: 'approval:3', answerable: true, toolName: 'Bash', sessionId: 'session-3',
      async answer() { throw new Error('must not answer') },
    }
    ui.set([['session-3', pending]])
    await waitFor(() => states.size === 1)
    await new Promise(resolve => setTimeout(resolve, 900))
    assert.equal(states.size, 1)
    assert.equal(pending.answerable, true)
    disposer()
  } finally {
    bridge.close()
  }
})
