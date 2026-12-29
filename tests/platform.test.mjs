import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlatform, windowsPlatform, macosPlatform } from '../host/platform.js'
import { normalizeConfig } from '../host/config.js'

test('platform adapter is selected from the running operating system', () => {
  assert.equal(createPlatform('win32'), windowsPlatform)
  assert.equal(createPlatform('darwin'), macosPlatform)
  assert.equal(createPlatform('linux'), null)
})

test('each platform passes only its own helper arguments', () => {
  const config = normalizeConfig({
    helper: { aumid: 'Local.TestToast', targetBundleId: 'example.dsh-test' },
  })
  assert.deepEqual(windowsPlatform.helperArgs(config), ['--aumid', 'Local.TestToast'])
  assert.deepEqual(macosPlatform.helperArgs(config), ['--target-bundle-id', 'example.dsh-test'])
})

test('platform readiness messages preserve the Windows contract and describe macOS authorization', () => {
  assert.equal(
    windowsPlatform.readyLog({ pid: 123, aumid: 'Local.DshWinToast', setting: 'Enabled' }),
    'pid=123 aumid=Local.DshWinToast setting=Enabled',
  )
  assert.equal(
    windowsPlatform.readyWarning({ setting: 'Enabled' }),
    null,
  )
  assert.match(windowsPlatform.readyWarning({ setting: 'Disabled' }), /setting=Disabled/)

  assert.equal(
    macosPlatform.readyLog({
      pid: 456, bundleId: 'local.dsh.mac-toast', authorizationStatus: 'authorized', alertSetting: 'enabled',
    }),
    'pid=456 bundle=local.dsh.mac-toast authorization=authorized alert=enabled',
  )
  assert.equal(macosPlatform.readyWarning({ authorizationStatus: 'authorized' }), null)
  assert.match(macosPlatform.readyWarning({ authorizationStatus: 'denied' }), /authorization=denied/)
})

test('only macOS treats notification permission errors as permanent', () => {
  assert.equal(macosPlatform.isPermanentNotificationError('not-authorized'), true)
  assert.equal(macosPlatform.isPermanentNotificationError('notifications-not-allowed'), true)
  assert.equal(macosPlatform.isPermanentNotificationError('show-failed'), false)
  assert.equal(windowsPlatform.isPermanentNotificationError('not-authorized'), false)
  assert.equal(windowsPlatform.isPermanentNotificationError('show-failed'), false)
})
