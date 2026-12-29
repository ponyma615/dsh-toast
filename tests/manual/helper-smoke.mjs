// Manual smoke test for the native Swift helper. It sends a real macOS notification.
// Usage: node tests/manual/helper-smoke.mjs ["title"] ["body"] [--no-input]
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import readline from 'node:readline'

const root = fileURLToPath(new URL('../..', import.meta.url))
const executable = `${root}/helper-mac/bin/DshMacToast.app/Contents/MacOS/DshMacToast`
const args = process.argv.slice(2)
const noInput = args.includes('--no-input')
const positional = args.filter(arg => arg !== '--no-input')
const title = positional[0] ?? 'DSH Mac Toast 测试'
const body = positional[1] ?? '这是一条测试通知。'
const helperVersion = JSON.parse(readFileSync(`${root}/package.json`, 'utf8')).version

const child = spawn(executable, ['--target-bundle-id', 'com.deepseek.dsh'], {
  stdio: ['pipe', 'pipe', 'pipe'],
})
let ready = false
let testId = null
let finished = false

function send(message) {
  child.stdin.write(`${JSON.stringify(message)}\n`)
}

function finish(code, note) {
  if (finished) return
  finished = true
  if (note) console.log(note)
  try { child.stdin.end() } catch {}
  setTimeout(() => { try { child.kill() } catch {}; process.exit(code) }, 500)
}

const timer = setTimeout(() => {
  finish(2, 'Timed out. If macOS is showing a notification permission prompt, allow it and run this again.')
}, 180_000)
timer.unref()

child.stderr.setEncoding('utf8')
child.stderr.on('data', chunk => process.stderr.write(chunk))

const lines = readline.createInterface({ input: child.stdout })
lines.on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { console.log('helper stdout:', line); return }
  console.log('helper:', JSON.stringify(message))
  if (message.type === 'ready' && !ready) {
    ready = true
    testId = randomUUID()
    const toast = {
      kind: noInput ? 'notice' : 'completion',
      group: 'dshmt',
      title,
      body,
      suppressWhenForeground: false,
    }
    if (!noInput) {
      toast.input = { id: 'reply', placeholder: 'Reply to DSH' }
      toast.buttons = [{ id: 'reply', label: 'Reply', inputId: 'reply' }]
    }
    send({ v: 1, type: 'show', id: testId, toast })
  } else if (message.type === 'shown' && message.id === testId) {
    setTimeout(() => {
      send({ v: 1, type: 'list-delivered' })
      console.log('Notification accepted by Notification Center. Check the screen / Notification Center, then Ctrl+C to close the smoke helper or wait for it to exit.')
    }, 1200)
  } else if (message.type === 'delivered') {
    const found = message.items?.find(item => item.id === testId)
    console.log(found ? 'VERIFIED: delivered notification is present in macOS Notification Center.' : 'WARNING: test notification was not found in delivered notifications.')
    setTimeout(() => finish(found ? 0 : 1), 300)
  } else if (message.type === 'error' && message.id === testId) {
    finish(1, `Notification was rejected: ${message.code} ${message.message ?? ''}`)
  }
})
child.on('exit', (code) => finish(code ?? 1))
void helperVersion
