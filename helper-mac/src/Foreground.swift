import AppKit
import CoreGraphics

struct ForegroundState {
    let bundleId: String?
    let windowTitle: String?
    let isDsh: Bool
}

/// Whether the frontmost window is DSH itself or a browser window whose title names the DSH page.
func foregroundState(targetBundleId: String) -> ForegroundState {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return ForegroundState(bundleId: nil, windowTitle: nil, isDsh: false)
    }
    let bundleId = app.bundleIdentifier
    var title: String?

    // Reading another application's window title may require Screen Recording permission.
    // Without it macOS omits kCGWindowName; the bundle-id check below still works for DSH Desktop.
    if bundleId != targetBundleId,
       let windows = CGWindowListCopyWindowInfo(
           [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
       ) as? [[String: Any]] {
        let pid = app.processIdentifier
        for window in windows {
            guard let owner = window[kCGWindowOwnerPID as String] as? NSNumber,
                  owner.int32Value == pid else { continue }
            let layer = (window[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
            if layer != 0 { continue }
            if let name = window[kCGWindowName as String] as? String, !name.isEmpty {
                title = name
                break
            }
        }
    }

    let titleMatches = (title ?? "").localizedCaseInsensitiveContains("DeepSeek Harness")
    let nameMatches = (app.localizedName ?? "").localizedCaseInsensitiveContains("DeepSeek Harness")
    let frontIsTarget = bundleId == targetBundleId
    let browserTitleMatches = bundleId != targetBundleId && titleMatches
    let desktopNameFallback = bundleId != targetBundleId && title == nil && nameMatches
    return ForegroundState(
        bundleId: bundleId,
        windowTitle: title,
        isDsh: frontIsTarget || browserTitleMatches || desktopNameFallback
    )
}

/// Bring the target DSH Desktop window forward when the user clicks a notification body.
func activateTarget(bundleIdentifier: String) {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier)
    if let app = running.first(where: { !$0.isTerminated }) {
        let ok = app.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
        if !ok {
            logStderr("could not activate running target bundle")
        }
        return
    }
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier) else {
        logStderr("target application not found")
        return
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, error in
        if let error = error {
            logStderr("could not open target application: \(error.localizedDescription)")
        }
    }
}
