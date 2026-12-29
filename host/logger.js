import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Small rotating file logger; never receives reply text or approval reasons. */
export function createLogger(name) {
  const platformDirectory = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Logs', 'dsh-mac-toast')
    : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'dsh-win-toast')
  const directory = process.env.DSH_TOAST_LOG_DIR || platformDirectory
  const file = path.join(directory, 'toast.log')
  const maxBytes = 1024 * 1024

  function rotate() {
    try {
      const info = fs.statSync(file)
      if (info.size <= maxBytes) return
      const old = `${file}.1`
      try { fs.rmSync(old, { force: true }) } catch {}
      fs.renameSync(file, old)
    } catch {}
  }

  function write(level, message) {
    const line = `${new Date().toISOString()} [${level}] ${name}: ${message}\n`
    try {
      fs.mkdirSync(directory, { recursive: true })
      rotate()
      fs.appendFileSync(file, line, 'utf8')
    } catch {}
  }

  return {
    file,
    info: message => write('info', message),
    warn: message => write('warn', message),
    error: message => write('error', message),
  }
}
