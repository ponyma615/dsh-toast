window.__ModuleLoader__.load({
  id: '@local/dsh-win-toast',
  factory() {
    // Kept in sync with shared/bridge-constants.js (tools/gen-bridge-token.mjs rewrites both).
    const TOKEN = '8d6b412deab84af082b2fb20bee256db'
    const TOKEN_HEADER = 'x-dsh-win-toast-token'
    const PORT_MIN = 43117
    const PORT_MAX = 43127
    const POLL_MS = 400
    const REGISTER_RETRY_MS = [600, 1500, 3000, 6000, 10000]
    const COPY = {
      zh: {
        title: '需要审批：{tool}',
        fallback: '工具请求继续执行。',
        allow: '允许一次',
        reject: '拒绝',
      },
      en: {
        title: 'Approval needed: {tool}',
        fallback: 'A tool is asking to continue.',
        allow: 'Allow once',
        reject: 'Reject',
      },
    }

    const lang = String(globalThis.navigator?.language ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
    const copy = COPY[lang]
    let basePromise = null

    function randomToken() {
      const bytes = new Uint8Array(16)
      globalThis.crypto.getRandomValues(bytes)
      return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
    }

    function isApproval(pending) {
      return pending !== null
        && typeof pending === 'object'
        && pending.kind === 'approval'
        && typeof pending.key === 'string'
        && typeof pending.answer === 'function'
        && typeof pending.answerable === 'boolean'
    }

    function describe(pending) {
      const tool = typeof pending.toolName === 'string' && pending.toolName.trim().length > 0 ? pending.toolName.trim() : 'tool'
      let detail = ''
      const localized = pending.displayReason
      if (localized !== null && typeof localized === 'object') {
        const direct = localized[lang] ?? localized.zh ?? localized.en
        if (typeof direct === 'string') detail = direct
        if (detail.length === 0) {
          for (const value of Object.values(localized)) {
            if (typeof value === 'string' && value.trim().length > 0) { detail = value; break }
          }
        }
      }
      if (detail.length === 0 && typeof pending.reason === 'string') detail = pending.reason
      if (detail.length === 0) detail = copy.fallback
      return {
        title: copy.title.replace('{tool}', tool).slice(0, 120),
        body: detail.trim().slice(0, 500),
      }
    }

    async function probe() {
      for (let port = PORT_MIN; port <= PORT_MAX; port++) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 700)
        try {
          const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
            method: 'GET',
            headers: { [TOKEN_HEADER]: TOKEN },
            cache: 'no-store',
            signal: controller.signal,
          })
          if (response.ok) {
            const body = await response.json()
            if (body !== null && typeof body === 'object' && body.ok === true) return `http://127.0.0.1:${port}`
          }
        } catch {
          // Port not ours or not listening; try the next one.
        } finally {
          clearTimeout(timer)
        }
      }
      return null
    }

    function ensureBase() {
      if (basePromise === null) {
        basePromise = probe().then((base) => {
          if (base === null) basePromise = null
          return base
        }, () => {
          basePromise = null
          return null
        })
      }
      return basePromise
    }

    async function requestJson(url, options = {}) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      try {
        const response = await fetch(url, {
          ...options,
          headers: { ...(options.headers ?? {}), [TOKEN_HEADER]: TOKEN },
          cache: 'no-store',
          signal: controller.signal,
        })
        let data = null
        try { data = await response.json() } catch {}
        return { ok: response.ok, status: response.status, data }
      } finally {
        clearTimeout(timer)
      }
    }

    function dismissRemote(entry) {
      if (entry.base === null || entry.token === null) return
      try {
        void fetch(`${entry.base}/v1/approval/${entry.token}`, {
          method: 'DELETE',
          headers: { [TOKEN_HEADER]: TOKEN },
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }

    return {
      inject: ['uiSession'],
      apply(ctx) {
        const interactions = ctx.uiSession?.pendingInteractions
        if (interactions === null || interactions === undefined
          || typeof interactions.subscribe !== 'function'
          || typeof interactions.getSnapshot !== 'function') {
          return
        }

        const entries = new Map()
        let disposed = false

        function schedule(entry, delay, fn) {
          if (disposed) return
          if (entry.timer !== null) clearTimeout(entry.timer)
          entry.timer = setTimeout(() => {
            entry.timer = null
            if (!disposed && entries.get(entry.sessionId) === entry) fn()
          }, delay)
        }

        function reRegister(entry, delay) {
          if (disposed || entries.get(entry.sessionId) !== entry) return
          if (!entry.pending.answerable) {
            entry.state = 'inactive'
            return
          }
          // A fresh token gets a fresh registration/toast; the previous one is gone or lost.
          entry.state = 'registering'
          entry.token = null
          schedule(entry, delay, () => register(entry, 0))
        }

        function poll(entry) {
          if (entry.state !== 'polling' || entries.get(entry.sessionId) !== entry) return
          void requestJson(`${entry.base}/v1/approval/${entry.token}`).then(async (result) => {
            if (disposed || entries.get(entry.sessionId) !== entry || entry.state !== 'polling') return
            if (result.status === 404) {
              // Host restarted or the toast vanished (e.g. show failure): register again while pending.
              reRegister(entry, 800)
              return
            }
            if (!result.ok) {
              schedule(entry, 1000, () => poll(entry))
              return
            }
            const state = result.data?.state
            if (state === 'allowed-once' || state === 'rejected') {
              entry.state = 'answered'
              const pending = entry.pending
              try {
                if (pending.answerable) await pending.answer(state)
              } catch {
                // The in-app presentation may have settled this request first.
              }
              return
            }
            if (state === 'dismissed' || state === 'expired' || state === 'unavailable') {
              entry.state = 'inactive'
              return
            }
            if (state === 'lost') {
              reRegister(entry, 800)
              return
            }
            schedule(entry, POLL_MS, () => poll(entry))
          }, () => {
            if (entries.get(entry.sessionId) === entry && entry.state === 'polling') {
              schedule(entry, 1000, () => poll(entry))
            }
          })
        }

        function register(entry, attempt) {
          if (disposed || entries.get(entry.sessionId) !== entry || entry.state !== 'registering') return
          if (!entry.pending.answerable) {
            entry.state = 'inactive'
            return
          }
          void ensureBase().then(async (base) => {
            if (disposed || entries.get(entry.sessionId) !== entry || entry.state !== 'registering') return
            const retry = () => {
              const delay = REGISTER_RETRY_MS[attempt] ?? 15_000
              schedule(entry, delay, () => register(entry, attempt + 1))
            }
            if (base === null) { retry(); return }
            entry.base = base
            if (entry.token === null) entry.token = randomToken()
            const text = describe(entry.pending)
            let result
            try {
              result = await requestJson(`${base}/v1/approval`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  token: entry.token,
                  sessionId: entry.sessionId,
                  title: text.title,
                  body: text.body,
                  allowLabel: copy.allow,
                  rejectLabel: copy.reject,
                }),
              })
            } catch {
              if (disposed || entries.get(entry.sessionId) !== entry) {
                // The pending request vanished while the failed POST was in flight: clear anything
                // the Host may still have created for this token.
                dismissRemote(entry)
                return
              }
              retry()
              return
            }
            if (disposed || entries.get(entry.sessionId) !== entry) {
              // The pending request vanished while the POST was in flight: remove any toast we just created.
              dismissRemote(entry)
              return
            }
            if (!result.ok) {
              if (result.status === 400 || result.status === 401 || result.status === 403) {
                entry.state = 'inactive'
                return
              }
              retry()
              return
            }
            entry.state = 'polling'
            poll(entry)
          }, () => {
            if (entries.get(entry.sessionId) === entry && entry.state === 'registering') {
              schedule(entry, REGISTER_RETRY_MS[attempt] ?? 15_000, () => register(entry, attempt + 1))
            }
          })
        }

        function sync() {
          if (disposed) return
          let snapshot
          try { snapshot = interactions.getSnapshot() } catch { return }
          if (snapshot === null || typeof snapshot !== 'object') return

          for (const [sessionId, entry] of [...entries]) {
            if (snapshot.get(sessionId) === entry.pending) continue
            if (entry.timer !== null) clearTimeout(entry.timer)
            if (entry.state === 'polling' || entry.state === 'registering') dismissRemote(entry)
            entries.delete(sessionId)
          }

          for (const [sessionId, pending] of snapshot) {
            if (entries.has(sessionId) || !isApproval(pending)) continue
            const entry = {
              sessionId,
              pending,
              key: pending.key,
              token: null,
              base: null,
              timer: null,
              state: 'registering',
            }
            entries.set(sessionId, entry)
            register(entry, 0)
          }
        }

        function onPageHide() {
          for (const entry of entries.values()) {
            if (entry.state === 'polling' || entry.state === 'registering') dismissRemote(entry)
          }
        }

        ctx.effect(() => {
          const unsubscribe = interactions.subscribe(sync)
          if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('pagehide', onPageHide)
          sync()
          return () => {
            disposed = true
            if (typeof unsubscribe === 'function') {
              try { unsubscribe() } catch {}
            }
            if (typeof globalThis.removeEventListener === 'function') globalThis.removeEventListener('pagehide', onPageHide)
            for (const entry of entries.values()) {
              if (entry.timer !== null) clearTimeout(entry.timer)
              if (entry.state === 'polling' || entry.state === 'registering') dismissRemote(entry)
            }
            entries.clear()
          }
        }, 'win-toast: approval toast observer')
      },
    }
  },
})
