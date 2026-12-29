// End-to-end manual test of the completion notification + text-input Reply path.
// Disable the installed `mac-toast` row first so only this harness owns a helper.
// It uses a fake DSH ctx and the production Application Support helper path (macOS only
// presents notifications reliably for that LaunchServices-visible app bundle); no real session is touched.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const work = process.env.DSH_MAC_TOAST_E2E_DIR || '/tmp/dsh-mac-toast-e2e'
const logDir = path.join(work, 'logs')
const promptFile = path.join(work, 'prompt.json')
const logFile = path.join(logDir, 'toast.log')

fs.rmSync(work, { recursive: true, force: true })
fs.mkdirSync(work, { recursive: true })
process.env.DSH_TOAST_LOG_DIR = logDir

const { applyHost } = await import('../../host/plugin.js')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function readLog() {
  try { return fs.readFileSync(logFile, 'utf8') } catch { return '' }
}

const listeners = new Set()
let cleanup = null
let promptRequests = 0
const ctx = {
  on(event, callback) {
    if (event === 'session/event') listeners.add(callback)
    return () => listeners.delete(callback)
  },
  effect(setup) {
    cleanup = setup()
    return () => cleanup?.()
  },
  sessionController: {
    async prompt(request) {
      promptRequests++
      fs.writeFileSync(promptFile, JSON.stringify(request, null, 2))
      console.log(`PROMPT_CALLED: session=${request.sessionId} mode=${request.mode}`)
      return { accepted: true }
    },
  },
  sessionTitle: { get: () => ({ title: 'DSH Mac Toast 端到端测试' }) },
  sessions: { get: () => undefined },
}

function emit(session, event) {
  for (const listener of [...listeners]) listener(session, event)
}

console.log(`E2E_DIR: ${work}`)
applyHost(ctx, {
  enabled: true,
  approval: { enabled: false },
  completion: { suppressWhenForeground: false, notifyOn: ['completed'] },
  reply: { enabled: true, mode: 'queue', maxChars: 4000, placeholder: 'Reply to DSH', buttonLabel: 'Reply' },
})

try {
  await waitFor(() => /helper ready .*authorization=authorized/.test(readLog()), 15_000, 'helper authorization')
  console.log('HELPER_READY')
  const session = { id: 'e2e-session', header: { cwd: '/tmp/dsh-mac-toast-e2e' } }
  emit(session, { type: 'turn/start', data: { turn: 901 } })
  emit(session, {
    type: 'assistant/message',
    data: {
      turn: 901,
      message: {
        content: [{ type: 'text', text: '端到端测试回复摘要。请在通知上点 Reply，并发送：合并版回复成功' }],
      },
    },
  })
  emit(session, { type: 'turn/end', data: { turn: 901, reason: { kind: 'completed' } } })
  await waitFor(() => /native notification accepted kind=completion/.test(readLog()), 10_000, 'completion notification')
  console.log('NOTIFICATION_READY: click Reply on the notification, type 合并版回复成功, and send it.')
  await waitFor(() => fs.existsSync(promptFile), 600_000, 'notification reply')
  const request = JSON.parse(fs.readFileSync(promptFile, 'utf8'))
  console.log('REPLY_RECEIVED: ' + JSON.stringify(request))
  console.log(request.content?.[0]?.text === '合并版回复成功' ? 'REPLY_TEXT_MATCHES' : 'REPLY_TEXT_DIFFERS')
} catch (error) {
  console.error(`E2E_ERROR: ${error.message}`)
  process.exitCode = 1
} finally {
  try { cleanup?.() } catch {}
  console.log(`E2E_LOGS: ${logFile}`)
  console.log(`PROMPT_CALLS: ${promptRequests}`)
  await sleep(1200)
  process.exit(process.exitCode ?? 0)
}
