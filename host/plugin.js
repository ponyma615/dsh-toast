import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HelperClient } from './helper-client.js'
import { createLogger } from './logger.js'
import { normalizeConfig } from './config.js'
import { CompletionTracker, buildCompletionToast } from './completion.js'
import { dispatchReply } from './reply.js'
import { ApprovalBridge } from './approval-bridge.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.resolve(HERE, '..')
const HELPER_SOURCE = path.join(PACKAGE_ROOT, 'helper', 'bin', 'dsh-toast-helper.exe')
const ICON_SOURCE = path.join(PACKAGE_ROOT, 'icon.png')
const DATA_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'dsh-win-toast')
const RUNTIME_HELPER = path.join(DATA_DIR, 'bin', 'dsh-toast-helper.exe')
const RUNTIME_ICON = path.join(DATA_DIR, 'icon.png')
const RESTART_DELAYS = [1000, 3000, 10000, 30000, 60000, 60000, 120000, 300000]
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,80}$/

function shortTag() {
  return crypto.randomBytes(8).toString('hex')
}

function capped(value, max) {
  const chars = Array.from(typeof value === 'string' ? value : String(value ?? ''))
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join('')}…` : chars.join('')
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {}
}

/**
 * Run the helper from LOCALAPPDATA instead of the package path. In this environment executables
 * living under the workspace receive a restricted token (registry and Start Menu writes fail),
 * while a copy under LOCALAPPDATA runs with the normal user token.
 */
function deployRuntime(log) {
  try {
    fs.mkdirSync(path.join(DATA_DIR, 'bin'), { recursive: true })
    const source = fs.readFileSync(HELPER_SOURCE)
    let same = false
    try { same = fs.readFileSync(RUNTIME_HELPER).equals(source) } catch {}
    if (!same) {
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          fs.writeFileSync(RUNTIME_HELPER, source)
          same = true
          break
        } catch (error) {
          if (attempt === 9) log.warn(`helper deploy failed: ${String(error?.message ?? error).slice(0, 160)}`)
          else sleepSync(200)
        }
      }
    }
    try {
      const icon = fs.readFileSync(ICON_SOURCE)
      let iconSame = false
      try { iconSame = fs.readFileSync(RUNTIME_ICON).equals(icon) } catch {}
      if (!iconSame) fs.writeFileSync(RUNTIME_ICON, icon)
    } catch (error) {
      log.warn(`icon deploy failed: ${String(error?.message ?? error).slice(0, 160)}`)
    }
    if (same) return RUNTIME_HELPER
    if (fs.existsSync(RUNTIME_HELPER)) return RUNTIME_HELPER
  } catch (error) {
    log.warn(`helper deploy failed: ${String(error?.message ?? error).slice(0, 160)}`)
  }
  return HELPER_SOURCE
}

/**
 * Host half: observe completed turns, forward completion/approval toasts to the helper,
 * deliver replies through `ctx.sessionController.prompt`, and serve the loopback approval bridge.
 */
export function applyHost(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  if (!config.enabled) return
  const log = createLogger('host')
  const tracker = new CompletionTracker()
  const replyAbort = new AbortController()
  const state = { toasts: new Map(), bySession: new Map(), approvals: new Map() }
  let helper = null
  let helperStatus = 'stopped'
  let restartAttempt = 0
  let restartTimer = null
  let disposed = false
  let bridge = null
  const helperPath = deployRuntime(log)

  function showNotice(title, body) {
    if (disposed || helper === null) return
    const id = crypto.randomUUID()
    const shown = helper.show(id, {
      kind: 'notice',
      tag: shortTag(),
      group: 'dshwt',
      title: capped(title, 80),
      body: capped(body, 400),
      expiresAt: Date.now() + 60_000,
    })
    if (shown) state.toasts.set(id, { kind: 'notice', createdAt: Date.now() })
  }

  function titleFor(session) {
    try {
      const snapshot = ctx.sessionTitle.get(session)
      if (snapshot !== undefined && typeof snapshot.title === 'string' && snapshot.title.trim().length > 0) {
        return snapshot.title
      }
    } catch (error) {
      log.warn(`session title unavailable: ${String(error?.message ?? error).slice(0, 160)}`)
    }
    const cwd = session.header?.cwd
    if (typeof cwd === 'string' && cwd.length > 0) {
      const base = path.basename(cwd.replace(/[\\/]+$/, ''))
      if (base.length > 0) return base
    }
    return 'DSH 会话'
  }

  function onSessionEvent(session, event) {
    if (disposed) return
    const ended = tracker.onEvent(session, event)
    if (ended === null || !config.completion.enabled) return
    if (!config.completion.notifyOn.includes(ended.reasonKind)) return
    const origin = session.header?.origin
    if (origin === 'subagent' && !config.completion.includeSubagents) return
    if ((origin === 'side' || origin === 'rewind') && !config.completion.includeSide) return

    const toast = buildCompletionToast({
      title: titleFor(session),
      text: ended.text,
      reasonKind: ended.reasonKind,
      reason: ended.reason,
      config,
    })
    toast.tag = shortTag()

    if (config.completion.coalescePerSession && config.reply.enabled) {
      const previous = state.bySession.get(session.id)
      if (previous !== undefined) {
        helper?.remove(previous)
        state.toasts.delete(previous)
        state.bySession.delete(session.id)
      }
    }

    const id = crypto.randomUUID()
    const shown = helper?.show(id, toast) ?? false
    if (!shown) {
      log.warn(`completion toast skipped: helper ${helperStatus}`)
      return
    }
    state.toasts.set(id, { kind: toast.kind, sessionId: session.id, createdAt: Date.now() })
    if (config.reply.enabled) state.bySession.set(session.id, id)
    log.info(`completion turn ended session=${session.id} turn=${ended.turn} reason=${ended.reasonKind}; toast requested`)
  }

  function setApprovalTerminal(token, nextState) {
    const approval = state.approvals.get(token)
    if (approval === undefined || approval.state !== 'pending') return
    approval.state = nextState
    if (approval.timer !== null) {
      clearTimeout(approval.timer)
      approval.timer = null
    }
    approval.cleanupTimer = setTimeout(() => {
      if (state.approvals.get(token) === approval) state.approvals.delete(token)
    }, 60_000)
    approval.cleanupTimer.unref?.()
  }

  function expireApproval(token) {
    const approval = state.approvals.get(token)
    if (approval === undefined || approval.state !== 'pending') return
    helper?.remove(approval.id)
    state.toasts.delete(approval.id)
    setApprovalTerminal(token, 'expired')
  }

  function cancelApproval(token) {
    const approval = state.approvals.get(token)
    if (approval === undefined) return
    if (approval.timer !== null) clearTimeout(approval.timer)
    if (approval.cleanupTimer !== null) clearTimeout(approval.cleanupTimer)
    if (approval.state === 'pending') {
      helper?.remove(approval.id)
      state.toasts.delete(approval.id)
    }
    state.approvals.delete(token)
  }

  function registerApproval(body) {
    if (!config.approval.enabled) return { status: 403, body: { ok: false, error: 'approval-disabled' } }
    if (body === null || typeof body !== 'object' || typeof body.token !== 'string' || !TOKEN_PATTERN.test(body.token)) {
      return { status: 400, body: { ok: false, error: 'invalid-token' } }
    }
    const existing = state.approvals.get(body.token)
    if (existing !== undefined) return { status: 200, body: { ok: true, state: existing.state } }
    if (helper === null || (helper.status !== 'ready' && helper.status !== 'starting')) {
      return { status: 503, body: { ok: false, error: 'helper-unavailable' } }
    }
    let pending = 0
    for (const approval of state.approvals.values()) if (approval.state === 'pending') pending++
    if (pending >= config.approval.maxPending) return { status: 429, body: { ok: false, error: 'too-many-pending' } }

    const id = crypto.randomUUID()
    const deadline = Date.now() + config.approval.timeoutMs
    let description = typeof body.body === 'string' && body.body.trim().length > 0 ? body.body.trim() : '工具请求继续执行。'
    try {
      const session = ctx.sessions?.get(body.sessionId)
      if (session !== undefined) {
        const label = titleFor(session)
        if (label && label !== 'DSH 会话') description = `${label}\n${description}`
      }
    } catch {}
    const toast = {
      kind: 'approval',
      tag: shortTag(),
      group: 'dshwt',
      title: capped(typeof body.title === 'string' && body.title.trim().length > 0 ? body.title : '需要审批', 120),
      body: capped(description, 500),
      buttons: [
        { id: 'allow', label: capped(config.approval.allowLabel, 24) },
        { id: 'reject', label: capped(config.approval.rejectLabel, 24) },
      ],
      expiresAt: deadline,
      suppressWhenForeground: config.approval.suppressWhenForeground,
    }
    const shown = helper.show(id, toast)
    if (!shown) return { status: 503, body: { ok: false, error: 'helper-not-writable' } }

    state.toasts.set(id, {
      kind: 'approval',
      approvalToken: body.token,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
      createdAt: Date.now(),
    })
    const timer = setTimeout(() => expireApproval(body.token), config.approval.timeoutMs)
    timer.unref?.()
    state.approvals.set(body.token, {
      id,
      state: 'pending',
      timer,
      cleanupTimer: null,
      toast,
      deadline,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
    })
    return { status: 200, body: { ok: true } }
  }

  function pollApproval(token) {
    const approval = state.approvals.get(token)
    return approval === undefined ? null : approval.state
  }

  function handleActivated(entry, message) {
    const action = typeof message.action === 'string' ? message.action : 'default'
    if (entry.kind === 'approval') {
      if (action === 'allow') setApprovalTerminal(entry.approvalToken, 'allowed-once')
      else if (action === 'reject') setApprovalTerminal(entry.approvalToken, 'rejected')
      else setApprovalTerminal(entry.approvalToken, 'dismissed')
      return
    }
    if (entry.kind === 'completion' && action === 'reply') {
      if (!config.reply.enabled) return
      void dispatchReply({
        ctx,
        config,
        sessionId: entry.sessionId,
        input: typeof message.input === 'string' ? message.input : '',
        signal: replyAbort.signal,
        log,
        showNotice,
      })
    }
  }

  function onHelperMessage(message) {
    if (message === null || typeof message !== 'object') return
    if (message.type === 'activated') {
      const id = typeof message.id === 'string' ? message.id : ''
      const entry = state.toasts.get(id)
      if (entry === undefined) return
      state.toasts.delete(id)
      if (entry.kind === 'completion' && state.bySession.get(entry.sessionId) === id) state.bySession.delete(entry.sessionId)
      handleActivated(entry, message)
      return
    }
    if (message.type === 'dismissed') {
      const id = typeof message.id === 'string' ? message.id : ''
      const entry = state.toasts.get(id)
      if (entry === undefined) return
      state.toasts.delete(id)
      if (entry.kind === 'completion' && state.bySession.get(entry.sessionId) === id) state.bySession.delete(entry.sessionId)
      if (entry.kind === 'approval') setApprovalTerminal(entry.approvalToken, 'dismissed')
      return
    }
    if (message.type === 'suppressed') {
      const id = typeof message.id === 'string' ? message.id : ''
      const entry = state.toasts.get(id)
      if (entry === undefined) return
      state.toasts.delete(id)
      if (entry.kind === 'completion' && state.bySession.get(entry.sessionId) === id) state.bySession.delete(entry.sessionId)
      if (entry.kind === 'approval') setApprovalTerminal(entry.approvalToken, 'dismissed')
      log.info(`toast suppressed because DSH is in the foreground (kind=${entry.kind})`)
      return
    }
    if (message.type === 'error') {
      log.warn(`helper error code=${String(message.code ?? 'unknown')} message=${String(message.message ?? '').slice(0, 200)}`)
      const id = typeof message.id === 'string' ? message.id : ''
      if (id.length === 0) return
      const entry = state.toasts.get(id)
      if (entry === undefined) return
      state.toasts.delete(id)
      if (entry.kind === 'completion' && state.bySession.get(entry.sessionId) === id) state.bySession.delete(entry.sessionId)
      if (entry.kind === 'approval') {
        const approval = state.approvals.get(entry.approvalToken)
        if (approval !== undefined && approval.state === 'pending') {
          approval.state = 'lost'
          if (approval.timer !== null) {
            clearTimeout(approval.timer)
            approval.timer = null
          }
          approval.cleanupTimer = setTimeout(() => {
            if (state.approvals.get(entry.approvalToken) === approval) state.approvals.delete(entry.approvalToken)
          }, 60_000)
          approval.cleanupTimer.unref?.()
        }
      }
    }
  }

  function loseToasts() {
    // Helper loss drops the visible toasts but keeps pending approvals answerable; they are
    // re-shown when a replacement helper becomes ready.
    state.toasts.clear()
    state.bySession.clear()
  }

  function scheduleRestart() {
    if (disposed || restartTimer !== null) return
    if (restartAttempt >= RESTART_DELAYS.length) {
      log.error('helper restart limit reached')
      return
    }
    const delay = RESTART_DELAYS[restartAttempt]
    restartAttempt++
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (!disposed) startHelper()
    }, delay)
    restartTimer.unref?.()
  }

  function startHelper() {
    if (disposed) return
    helperStatus = 'starting'
    const client = new HelperClient({ exePath: helperPath, aumid: config.helper.aumid, log })
    helper = client
    client.on('ready', (info) => {
      if (helper !== client) return
      helperStatus = 'ready'
      restartAttempt = 0
      log.info(`helper ready pid=${info.pid} aumid=${info.aumid}`)
      for (const [token, approval] of state.approvals) {
        if (approval.state !== 'pending' || state.toasts.has(approval.id) || approval.deadline <= Date.now()) continue
        const shown = client.show(approval.id, { ...approval.toast, expiresAt: approval.deadline })
        if (shown) {
          state.toasts.set(approval.id, {
            kind: 'approval',
            approvalToken: token,
            sessionId: approval.sessionId,
            createdAt: Date.now(),
          })
        }
      }
    })
    client.on('message', (message) => {
      if (helper === client) onHelperMessage(message)
    })
    client.on('unavailable', (reason) => {
      if (helper !== client) return
      helper = null
      helperStatus = 'unavailable'
      log.error(`helper unavailable: ${reason}`)
      loseToasts()
      if (reason !== 'missing') scheduleRestart()
    })
    client.on('exit', (info) => {
      if (helper !== client) return
      helper = null
      helperStatus = 'stopped'
      if (disposed || info.expected) return
      log.warn(`helper exited unexpectedly code=${info.code} signal=${info.signal}`)
      loseToasts()
      scheduleRestart()
    })
    client.start()
  }

  ctx.effect(() => {
    const offSession = ctx.on('session/event', onSessionEvent)
    bridge = new ApprovalBridge({
      log,
      getHelperStatus: () => helperStatus,
      onRegister: registerApproval,
      onPoll: pollApproval,
      onCancel: cancelApproval,
    })
    void bridge.start().then((ok) => {
      if (!ok) log.warn('approval bridge unavailable; completion toasts still work')
    })
    if (config.helper.autoStart) startHelper()

    return () => {
      disposed = true
      offSession()
      if (restartTimer !== null) clearTimeout(restartTimer)
      for (const approval of state.approvals.values()) {
        if (approval.timer !== null) clearTimeout(approval.timer)
        if (approval.cleanupTimer !== null) clearTimeout(approval.cleanupTimer)
      }
      replyAbort.abort()
      bridge?.close()
      helper?.dispose()
      state.toasts.clear()
      state.bySession.clear()
      state.approvals.clear()
    }
  }, 'win-toast: native toast service')
}
