import http from 'node:http'
import {
  BRIDGE_TOKEN, BRIDGE_TOKEN_HEADER, BRIDGE_PORT_MIN, BRIDGE_PORT_MAX, PROTOCOL_VERSION,
} from '../shared/bridge-constants.js'

const MAX_BODY = 16 * 1024

/** Loopback HTTP channel used by the browser half to register approval toasts and poll their outcome. */
export class ApprovalBridge {
  #server = null
  #closing = false
  #port = null

  constructor({ log, onRegister, onPoll, onCancel, getHelperStatus, token = BRIDGE_TOKEN }) {
    this.log = log
    this.onRegister = onRegister
    this.onPoll = onPoll
    this.onCancel = onCancel
    this.getHelperStatus = getHelperStatus
    this.token = token
  }

  get port() { return this.#port }

  start() {
    return new Promise((resolve) => {
      const tryPort = (port) => {
        if (this.#closing) { resolve(false); return }
        const server = http.createServer((request, response) => {
          this.#handle(request, response).catch((error) => {
            this.log.warn(`bridge request failed: ${String(error?.message ?? error).slice(0, 200)}`)
            try { this.#json(response, 500, { ok: false, error: 'internal' }) } catch {}
          })
        })
        server.on('error', (error) => {
          if (error.code === 'EADDRINUSE' && port < BRIDGE_PORT_MAX) {
            try { server.close() } catch {}
            tryPort(port + 1)
            return
          }
          this.log.error(`bridge listen failed on 127.0.0.1:${port}: ${error.message}`)
          resolve(false)
        })
        server.listen(port, '127.0.0.1', () => {
          if (this.#closing) {
            try { server.close() } catch {}
            resolve(false)
            return
          }
          this.#server = server
          this.#port = port
          this.log.info(`bridge listening on 127.0.0.1:${port}`)
          resolve(true)
        })
      }
      tryPort(BRIDGE_PORT_MIN)
    })
  }

  close() {
    this.#closing = true
    const server = this.#server
    this.#server = null
    if (server === null) return
    try { server.close() } catch {}
    try { server.closeAllConnections?.() } catch {}
  }

  async #handle(request, response) {
    this.#cors(response)
    const origin = request.headers.origin
    if (origin !== undefined && origin !== 'null' && origin !== 'dsh-app://app'
      && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      this.#json(response, 403, { ok: false, error: 'forbidden-origin' })
      return
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204)
      response.end()
      return
    }
    if (request.headers[BRIDGE_TOKEN_HEADER] !== this.token) {
      this.#json(response, 401, { ok: false, error: 'unauthorized' })
      return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname
    if (request.method === 'GET' && pathname === '/v1/health') {
      this.#json(response, 200, {
        ok: true,
        protocol: PROTOCOL_VERSION,
        helper: this.getHelperStatus(),
      })
      return
    }
    if (request.method === 'POST' && pathname === '/v1/approval') {
      let body
      try {
        body = await this.#readJson(request)
      } catch (error) {
        this.#json(response, 400, { ok: false, error: String(error?.message ?? 'bad-body') })
        return
      }
      const result = this.onRegister(body)
      this.#json(response, result?.status ?? 200, result?.body ?? { ok: true })
      return
    }
    const match = /^\/v1\/approval\/([^/]+)$/.exec(pathname)
    if (match !== null) {
      let token
      try { token = decodeURIComponent(match[1]) } catch { this.#json(response, 400, { ok: false, error: 'bad-token' }); return }
      if (request.method === 'GET') {
        const state = this.onPoll(token)
        if (state === null || state === undefined) this.#json(response, 404, { ok: false, error: 'unknown-approval' })
        else this.#json(response, 200, { state })
        return
      }
      if (request.method === 'DELETE') {
        this.onCancel(token)
        this.#json(response, 200, { ok: true })
        return
      }
    }
    this.#json(response, 404, { ok: false, error: 'not-found' })
  }

  #readJson(request) {
    return new Promise((resolve, reject) => {
      let size = 0
      let tooLarge = false
      const chunks = []
      request.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY) {
          // Keep draining so the HTTP client still receives the 400 response.
          tooLarge = true
          chunks.length = 0
          return
        }
        if (!tooLarge) chunks.push(chunk)
      })
      request.on('end', () => {
        if (tooLarge) { reject(new Error('body-too-large')); return }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (error) { reject(error) }
      })
      request.on('error', reject)
    })
  }

  #cors(response) {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Headers', `content-type, ${BRIDGE_TOKEN_HEADER}`)
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
    // Chromium Private Network Access preflight (custom-scheme page -> 127.0.0.1).
    response.setHeader('Access-Control-Allow-Private-Network', 'true')
    response.setHeader('Access-Control-Max-Age', '600')
    response.setHeader('Vary', 'Origin')
  }

  #json(response, status, body) {
    if (response.headersSent) return
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    response.end(JSON.stringify(body))
  }
}
