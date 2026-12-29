import AppKit
import Foundation

let helperVersion = "1.0.0"
let arguments = CommandLine.arguments

if arguments.contains("--version") {
    print("dsh-mac-toast-helper \(helperVersion)")
    exit(0)
}

var targetBundleId = "com.deepseek.dsh"
if let index = arguments.firstIndex(of: "--target-bundle-id"),
   index + 1 < arguments.count {
    targetBundleId = arguments[index + 1]
}

if arguments.contains("--print-foreground") {
    let state = foregroundState(targetBundleId: targetBundleId)
    emitJSON([
        "bundleId": state.bundleId ?? "",
        "windowTitle": state.windowTitle ?? "",
        "isDsh": state.isDsh,
    ])
    exit(0)
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let controller = AppController(targetBundleId: targetBundleId)
application.delegate = controller
application.run()
