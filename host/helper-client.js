import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'

/** Owns the helper child process and the newline-delimited JSON protocol over its stdio. */
export class HelperClient extends EventEmitter {
  #child = null
  #buffer = ''
  #stopping = false
  #status = 'stopped'
  #readyInfo = null

  constructor({ executablePath, args = [], log }) {
    super()
    this.executablePath = executablePath
    this.args = Array.isArray(args) ? args.map(String) : []
    this.log = log
  }

  get status() { return this.#status }
  get readyInfo() { return this.#readyInfo }

  start() {
    if (this.#child !== null) return
    this.#stopping = false
    this.#buffer = ''
    this.#readyInfo = null
    if (!fs.existsSync(this.executablePath)) {
      this.#status = 'missing'
      this.log.error(`helper executable missing: ${this.executablePath}`)
      this.emit('unavailable', 'missing')
      return
    }
    let child
    try {
      child = spawn(this.executablePath, this.args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      this.#status = 'failed'
      this.log.error(`helper spawn failed: ${error.message}`)
      this.emit('unavailable', 'spawn-failed')
      return
    }
    this.#child = child
    this.#status = 'starting'
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    let stderrBuffer = ''
    child.stdout.on('data', chunk => this.#consume(chunk, child))
    child.stderr.on('data', chunk => {
      stderrBuffer += chunk
      let index
      while ((index = stderrBuffer.indexOf('\n')) >= 0) {
        const line = stderrBuffer.slice(0, index).trim()
        stderrBuffer = stderrBuffer.slice(index + 1)
        if (line.length > 0) this.log.warn(`helper: ${line.slice(0, 400)}`)
      }
      if (stderrBuffer.length > 8000) stderrBuffer = ''
    })
    child.on('error', error => {
      if (this.#child !== child) return
      this.log.error(`helper process error: ${error.message}`)
      this.#child = null
      this.#status = 'failed'
      this.emit('unavailable', 'process-error')
    })
    child.on('exit', (code, signal) => {
      if (this.#child !== child) return
      const expected = this.#stopping
      this.#child = null
      this.#stopping = false
      this.#status = expected ? 'stopped' : 'exited'
      this.emit('exit', { code, signal, expected })
    })
  }

  #consume(chunk, child) {
    if (this.#child !== child) return
    this.#buffer += chunk
    let index
    while ((index = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, index).trim()
      this.#buffer = this.#buffer.slice(index + 1)
      if (line.length === 0) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        this.log.warn('helper sent invalid JSON')
        continue
      }
      if (message === null || typeof message !== 'object') continue
      if (message.type === 'ready') {
        this.#status = 'ready'
        this.#readyInfo = message
        this.emit('ready', message)
      }
      this.emit('message', message)
    }
    if (this.#buffer.length > 65536) this.#buffer = ''
  }

  #write(message) {
    const child = this.#child
    if (child === null || child.stdin === null || child.stdin.destroyed || child.stdin.writableEnded) return false
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`)
      return true
    } catch (error) {
      this.log.warn(`helper write failed: ${error.message}`)
      return false
    }
  }

  show(id, toast) { return this.#write({ v: 1, type: 'show', id, toast }) }
  remove(id) { return this.#write({ v: 1, type: 'remove', id }) }
  clear() { return this.#write({ v: 1, type: 'clear' }) }

  /** Close stdin (helper clears its toasts and exits) with a bounded kill fallback. */
  dispose() {
    this.#stopping = true
    const child = this.#child
    if (child === null) return
    try {
      if (child.stdin !== null && !child.stdin.destroyed) child.stdin.end()
    } catch {}
    const timer = setTimeout(() => {
      if (this.#child === child) {
        try { child.kill() } catch {}
      }
    }, 2000)
    timer.unref?.()
  }
}
