import test from 'node:test'
import assert from 'node:assert/strict'
import { ApprovalBridge } from '../host/approval-bridge.js'
import { BRIDGE_TOKEN, BRIDGE_TOKEN_HEADER } from '../shared/bridge-constants.js'

test('approval bridge authenticates, registers, polls and cancels', async () => {
  const log = { info() {}, warn() {}, error() {} }
  const approvals = new Map()
  const events = []
  const bridge = new ApprovalBridge({
    log,
    getHelperStatus: () => 'ready',
    onRegister: (body) => {
      events.push(['register', body.token])
      approvals.set(body.token, 'pending')
      return { status: 200, body: { ok: true } }
    },
    onPoll: token => approvals.get(token) ?? null,
    onCancel: (token) => {
      events.push(['cancel', token])
      approvals.delete(token)
    },
  })
  assert.equal(await bridge.start(), true)
  const base = `http://127.0.0.1:${bridge.port}`
  try {
    let response = await fetch(`${base}/v1/health`)
    assert.equal(response.status, 401)

    const auth = { [BRIDGE_TOKEN_HEADER]: BRIDGE_TOKEN }
    response = await fetch(`${base}/v1/health`, { headers: auth })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, protocol: 1, helper: 'ready' })

    response = await fetch(`${base}/v1/approval/deadbeefdeadbeef`, { headers: auth })
    assert.equal(response.status, 404)

    response = await fetch(`${base}/v1/approval`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'deadbeefdeadbeef', sessionId: 's1', title: 't', body: 'b' }),
    })
    assert.equal(response.status, 200)

    response = await fetch(`${base}/v1/approval/deadbeefdeadbeef`, { headers: auth })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { state: 'pending' })

    approvals.set('deadbeefdeadbeef', 'allowed-once')
    response = await fetch(`${base}/v1/approval/deadbeefdeadbeef`, { headers: auth })
    assert.deepEqual(await response.json(), { state: 'allowed-once' })

    response = await fetch(`${base}/v1/approval/deadbeefdeadbeef`, { method: 'DELETE', headers: auth })
    assert.equal(response.status, 200)
    assert.equal(approvals.has('deadbeefdeadbeef'), false)
    assert.deepEqual(events, [['register', 'deadbeefdeadbeef'], ['cancel', 'deadbeefdeadbeef']])

    // Reject bodies over the bound.
    response = await fetch(`${base}/v1/approval`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'x'.repeat(20 * 1024) }),
    })
    assert.equal(response.status, 400)
  } finally {
    bridge.close()
  }
})
