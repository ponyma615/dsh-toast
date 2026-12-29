import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Windows helper paths. The executable is copied to LOCALAPPDATA because executables under the
// workspace run with a restricted token here (registry and Start Menu writes fail there).
const WINDOWS_HELPER_SOURCE = path.join(PACKAGE_ROOT, 'helper', 'bin', 'dsh-toast-helper.exe')
const WINDOWS_ICON_SOURCE = path.join(PACKAGE_ROOT, 'icon.png')
const WINDOWS_DATA_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'dsh-win-toast',
)
const WINDOWS_RUNTIME_HELPER = path.join(WINDOWS_DATA_DIR, 'bin', 'dsh-toast-helper.exe')
const WINDOWS_RUNTIME_ICON = path.join(WINDOWS_DATA_DIR, 'icon.png')

// macOS helper paths. UserNotifications is tied to a real app bundle; Application Support gives
// it a stable path and copying removes workspace file-provider xattrs that break ad-hoc signing.
const MAC_HELPER_SOURCE_APP = path.join(PACKAGE_ROOT, 'helper-mac', 'bin', 'DshMacToast.app')
const MAC_DATA_DIR = process.env.DSH_MAC_TOAST_DATA_DIR
  || path.join(os.homedir(), 'Library', 'Application Support', 'dsh-mac-toast')
const MAC_RUNTIME_APP = path.join(MAC_DATA_DIR, 'DshMacToast.app')
const MAC_RUNTIME_EXECUTABLE = path.join(MAC_RUNTIME_APP, 'Contents', 'MacOS', 'DshMacToast')

const PERMANENT_MAC_NOTIFICATION_ERRORS = new Set([
  'not-authorized',
  'notifications-not-allowed',
  'invalid-toast',
])

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {}
}

/** Deploy and launch the original Windows helper from LOCALAPPDATA. */
function deployWindowsRuntime(log) {
  try {
    fs.mkdirSync(path.join(WINDOWS_DATA_DIR, 'bin'), { recursive: true })
    const source = fs.readFileSync(WINDOWS_HELPER_SOURCE)
    let same = false
    try { same = fs.readFileSync(WINDOWS_RUNTIME_HELPER).equals(source) } catch {}
    if (!same) {
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          fs.writeFileSync(WINDOWS_RUNTIME_HELPER, source)
          same = true
          break
        } catch (error) {
          if (attempt === 9) log.warn(`helper deploy failed: ${String(error?.message ?? error).slice(0, 160)}`)
          else sleepSync(200)
        }
      }
    }
    try {
      const icon = fs.readFileSync(WINDOWS_ICON_SOURCE)
      let iconSame = false
      try { iconSame = fs.readFileSync(WINDOWS_RUNTIME_ICON).equals(icon) } catch {}
      if (!iconSame) fs.writeFileSync(WINDOWS_RUNTIME_ICON, icon)
    } catch (error) {
      log.warn(`icon deploy failed: ${String(error?.message ?? error).slice(0, 160)}`)
    }
    if (same) return WINDOWS_RUNTIME_HELPER
    if (fs.existsSync(WINDOWS_RUNTIME_HELPER)) return WINDOWS_RUNTIME_HELPER
  } catch (error) {
    log.warn(`helper deploy failed: ${String(error?.message ?? error).slice(0, 160)}`)
  }
  return WINDOWS_HELPER_SOURCE
}

function macHelperFingerprint() {
  const hash = crypto.createHash('sha256')
  for (const relative of [
    'Contents/MacOS/DshMacToast',
    'Contents/Info.plist',
    'Contents/Resources/AppIcon.icns',
  ]) {
    hash.update(fs.readFileSync(path.join(MAC_HELPER_SOURCE_APP, relative)))
  }
  return hash.digest('hex')
}

/** Deploy and launch the macOS helper from Application Support. */
function deployMacRuntime(log) {
  const marker = path.join(MAC_DATA_DIR, 'helper.sha256')
  const temporary = path.join(MAC_DATA_DIR, `DshMacToast.app.new-${process.pid}`)
  const backup = path.join(MAC_DATA_DIR, `DshMacToast.app.old-${process.pid}`)
  try {
    const fingerprint = macHelperFingerprint()
    fs.mkdirSync(MAC_DATA_DIR, { recursive: true })
    let installed = ''
    try { installed = fs.readFileSync(marker, 'utf8').trim() } catch {}
    if (installed === fingerprint && fs.existsSync(MAC_RUNTIME_EXECUTABLE)) return MAC_RUNTIME_EXECUTABLE

    fs.rmSync(temporary, { recursive: true, force: true })
    fs.cpSync(MAC_HELPER_SOURCE_APP, temporary, { recursive: true, force: true })
    fs.chmodSync(path.join(temporary, 'Contents', 'MacOS', 'DshMacToast'), 0o755)
    try {
      execFileSync('/usr/bin/xattr', ['-cr', temporary], { stdio: 'ignore' })
    } catch {}
    try {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', temporary], { stdio: 'pipe' })
    } catch (error) {
      log.warn(`helper signature verification failed after deploy: ${String(error?.message ?? error).slice(0, 160)}`)
    }

    fs.rmSync(backup, { recursive: true, force: true })
    if (fs.existsSync(MAC_RUNTIME_APP)) fs.renameSync(MAC_RUNTIME_APP, backup)
    fs.renameSync(temporary, MAC_RUNTIME_APP)
    try { fs.rmSync(backup, { recursive: true, force: true }) } catch {}
    fs.writeFileSync(marker, `${fingerprint}\n`, 'utf8')
    log.info('helper deployed to Application Support')
    return MAC_RUNTIME_EXECUTABLE
  } catch (error) {
    log.warn(`helper deploy failed: ${String(error?.message ?? error).slice(0, 200)}`)
    try { fs.rmSync(temporary, { recursive: true, force: true }) } catch {}
    if (fs.existsSync(MAC_RUNTIME_EXECUTABLE)) return MAC_RUNTIME_EXECUTABLE
    return path.join(MAC_HELPER_SOURCE_APP, 'Contents', 'MacOS', 'DshMacToast')
  }
}

const windowsPlatform = Object.freeze({
  kind: 'windows',
  prepare: deployWindowsRuntime,
  helperArgs(config) {
    return ['--aumid', config.helper.aumid]
  },
  readyLog(info) {
    return `pid=${info.pid} aumid=${info.aumid} setting=${info.setting ?? 'unknown'}`
  },
  readyWarning(info) {
    const setting = String(info.setting ?? '')
    if (setting.length > 0 && setting.toLowerCase() !== 'enabled') {
      return `Windows notifications may be disabled: setting=${setting}`
    }
    return null
  },
  isPermanentNotificationError() {
    return false
  },
})

const macosPlatform = Object.freeze({
  kind: 'macos',
  prepare: deployMacRuntime,
  helperArgs(config) {
    return ['--target-bundle-id', config.helper.targetBundleId]
  },
  readyLog(info) {
    const authorization = String(info.authorizationStatus ?? 'unknown')
    const alert = String(info.alertSetting ?? 'unknown')
    return `pid=${info.pid} bundle=${info.bundleId ?? 'unknown'} authorization=${authorization} alert=${alert}`
  },
  readyWarning(info) {
    const authorization = String(info.authorizationStatus ?? 'unknown')
    if (authorization !== 'authorized' && authorization !== 'provisional') {
      return `notifications unavailable: authorization=${authorization}; enable them in System Settings > Notifications > DSH Mac Toast, then reload the plugin`
    }
    return null
  },
  isPermanentNotificationError(code) {
    return PERMANENT_MAC_NOTIFICATION_ERRORS.has(code)
  },
})

/**
 * Select the platform-specific native helper adapter for this Host process.
 * Unsupported platforms return null so the shared Host logic can stay quiet without throwing.
 */
export function createPlatform(platform = process.platform) {
  if (platform === 'win32') return windowsPlatform
  if (platform === 'darwin') return macosPlatform
  return null
}

export { windowsPlatform, macosPlatform }
