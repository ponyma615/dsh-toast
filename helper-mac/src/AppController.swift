import AppKit
import UserNotifications

struct InputSpec {
    let id: String
    let placeholder: String
}

struct ButtonSpec {
    let id: String
    let label: String
    let inputId: String?
}

struct ToastSpec {
    let kind: String
    let title: String
    let body: String
    let group: String
    let input: InputSpec?
    let buttons: [ButtonSpec]
    let suppressWhenForeground: Bool
    let expiresAt: Double?

    init?(_ object: [String: Any]) {
        let title = stringValue(object["title"]) ?? ""
        let body = stringValue(object["body"]) ?? ""
        if title.isEmpty && body.isEmpty { return nil }
        self.kind = stringValue(object["kind"]) ?? "notice"
        self.title = title
        self.body = body
        self.group = stringValue(object["group"]) ?? "dshmt"
        self.suppressWhenForeground = boolValue(object["suppressWhenForeground"])
        self.expiresAt = doubleValue(object["expiresAt"])

        if let rawInput = object["input"] as? [String: Any] {
            self.input = InputSpec(
                id: stringValue(rawInput["id"]) ?? "reply",
                placeholder: stringValue(rawInput["placeholder"]) ?? ""
            )
        } else {
            self.input = nil
        }

        var parsedButtons: [ButtonSpec] = []
        if let rawButtons = object["buttons"] as? [[String: Any]] {
            for raw in rawButtons {
                guard let id = stringValue(raw["id"]), !id.isEmpty,
                      let label = stringValue(raw["label"]), !label.isEmpty else { continue }
                parsedButtons.append(ButtonSpec(
                    id: id,
                    label: label,
                    inputId: stringValue(raw["inputId"])
                ))
            }
        }
        self.buttons = parsedButtons
    }
}

final class AppController: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    private let targetBundleId: String
    private var categories = Set<UNNotificationCategory>()
    private var categoryBySignature: [String: UNNotificationCategory] = [:]
    private var categoryCounter = 0
    private var expiryWork: [String: DispatchWorkItem] = [:]
    private var queuedShows: [(id: String, toast: ToastSpec)] = []
    private var ready = false
    private var stdinClosed = false
    private var shuttingDown = false

    init(targetBundleId: String) {
        self.targetBundleId = targetBundleId
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        center.delegate = self
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()

        startStdinLoop()
        center.requestAuthorization(options: [.alert, .sound]) { [weak self] _, error in
            if let error = error {
                logStderr("authorization request failed: \(error.localizedDescription)")
            }
            self?.reportReady()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
    }

    private func reportReady() {
        center.getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async {
                guard let self = self else { return }
                let fg = foregroundState(targetBundleId: self.targetBundleId)
                emitJSON([
                    "v": protocolVersion,
                    "type": "ready",
                    "pid": getpid(),
                    "bundleId": Bundle.main.bundleIdentifier ?? "",
                    "authorizationStatus": authorizationName(settings.authorizationStatus),
                    "alertSetting": settingName(settings.alertSetting),
                    "foregroundBundleId": fg.bundleId ?? "",
                    "foregroundIsDsh": fg.isDsh,
                ])
                if self.ready { return }
                self.ready = true
                let pendingShows = self.queuedShows
                self.queuedShows.removeAll()
                for item in pendingShows {
                    self.present(id: item.id, toast: item.toast)
                }
            }
        }
    }

    private func startStdinLoop() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    emitJSON([
                        "v": protocolVersion,
                        "type": "error",
                        "code": "bad-json",
                        "message": "invalid JSON command",
                    ])
                    continue
                }
                DispatchQueue.main.async { [weak self] in
                    self?.handle(object)
                }
            }
            DispatchQueue.main.async { [weak self] in
                self?.stdinClosed = true
                self?.shutdown()
            }
        }
    }

    private func handle(_ object: [String: Any]) {
        guard let type = stringValue(object["type"]) else {
            emitJSON(["v": protocolVersion, "type": "error", "code": "bad-message", "message": "missing message type"])
            return
        }
        switch type {
        case "show":
            guard let id = stringValue(object["id"]), !id.isEmpty,
                  let raw = object["toast"] as? [String: Any],
                  let toast = ToastSpec(raw) else {
                emitJSON([
                    "v": protocolVersion,
                    "type": "error",
                    "code": "invalid-toast",
                    "message": "show requires a non-empty id and toast with a title or body",
                ])
                return
            }
            if !ready {
                queuedShows.append((id: id, toast: toast))
                return
            }
            present(id: id, toast: toast)
        case "remove":
            if let id = stringValue(object["id"]), !id.isEmpty { removeNotification(id) }
        case "clear":
            clearAll()
        case "status":
            reportStatus()
        case "list-delivered":
            reportDelivered()
        default:
            emitJSON([
                "v": protocolVersion,
                "type": "error",
                "code": "unknown-type",
                "message": "unknown message type",
            ])
        }
    }

    private func present(id: String, toast: ToastSpec) {
        if toast.suppressWhenForeground && foregroundState(targetBundleId: targetBundleId).isDsh {
            emitJSON(["v": protocolVersion, "type": "suppressed", "id": id])
            return
        }

        let content = UNMutableNotificationContent()
        content.title = toast.title
        content.body = toast.body
        content.sound = .default
        content.threadIdentifier = toast.group
        content.userInfo = ["toastId": id, "kind": toast.kind]

        let category = categoryFor(toast)
        if let category = category {
            content.categoryIdentifier = category.identifier
        }
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)

        center.getNotificationSettings { [weak self] settings in
            let status = settings.authorizationStatus
            if status == .denied || status == .notDetermined {
                DispatchQueue.main.async {
                    emitJSON([
                        "v": protocolVersion,
                        "type": "error",
                        "id": id,
                        "code": "not-authorized",
                        "message": "Notification permission is not granted",
                    ])
                }
                return
            }
            self?.center.add(request) { error in
                if let error = error as NSError? {
                    let code = (error.domain == "UNErrorDomain" && error.code == 1) ? "not-authorized" : "show-failed"
                    emitJSON([
                        "v": protocolVersion,
                        "type": "error",
                        "id": id,
                        "code": code,
                        "message": String(error.localizedDescription.prefix(200)),
                    ])
                    return
                }
                DispatchQueue.main.async { [weak self] in
                    self?.scheduleExpiry(id: id, toast: toast)
                }
                emitJSON(["v": protocolVersion, "type": "shown", "id": id])
            }
        }
    }

    private func actionIdentifier(for buttonId: String) -> String {
        return "dsh.action." + buttonId
    }

    private func categoryFor(_ toast: ToastSpec) -> UNNotificationCategory? {
        guard !toast.buttons.isEmpty else { return nil }
        let usableButtons = Array(toast.buttons.prefix(4))
        let signature = usableButtons.map { "\($0.id)|\($0.label)|\($0.inputId ?? "")" }.joined(separator: "\n")
            + "\n--\n" + (toast.input?.placeholder ?? "")
        if let existing = categoryBySignature[signature] { return existing }

        var actions: [UNNotificationAction] = []
        for button in usableButtons {
            let identifier = actionIdentifier(for: button.id)
            if button.inputId != nil, let input = toast.input {
                actions.append(UNTextInputNotificationAction(
                    identifier: identifier,
                    title: button.label,
                    options: [],
                    textInputButtonTitle: button.label,
                    textInputPlaceholder: input.placeholder
                ))
            } else {
                let options: UNNotificationActionOptions = button.id == "reject" ? [.destructive] : []
                actions.append(UNNotificationAction(identifier: identifier, title: button.label, options: options))
            }
        }

        categoryCounter += 1
        let category = UNNotificationCategory(
            identifier: "dsh.toast.category.\(categoryCounter)",
            actions: actions,
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
        categoryBySignature[signature] = category
        categories.insert(category)
        center.setNotificationCategories(categories)
        return category
    }

    private func scheduleExpiry(id: String, toast: ToastSpec) {
        guard let expiresAt = toast.expiresAt else { return }
        let delay = expiresAt / 1000.0 - Date().timeIntervalSince1970
        expiryWork[id]?.cancel()
        if delay <= 0 {
            removeNotification(id)
            return
        }
        let work = DispatchWorkItem { [weak self] in
            self?.expiryWork.removeValue(forKey: id)
            self?.removeNotification(id)
        }
        expiryWork[id] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func cancelExpiry(_ id: String) {
        expiryWork[id]?.cancel()
        expiryWork.removeValue(forKey: id)
    }

    private func removeNotification(_ id: String) {
        cancelExpiry(id)
        center.removeDeliveredNotifications(withIdentifiers: [id])
        center.removePendingNotificationRequests(withIdentifiers: [id])
    }

    private func clearAll() {
        for (_, work) in expiryWork { work.cancel() }
        expiryWork.removeAll()
        queuedShows.removeAll()
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
        center.setNotificationCategories([])
        categories.removeAll()
        categoryBySignature.removeAll()
    }

    private func reportStatus() {
        center.getNotificationSettings { [weak self] settings in
            guard let self = self else { return }
            let fg = foregroundState(targetBundleId: self.targetBundleId)
            DispatchQueue.main.async {
                emitJSON([
                    "v": protocolVersion,
                    "type": "status",
                    "pid": getpid(),
                    "bundleId": Bundle.main.bundleIdentifier ?? "",
                    "authorizationStatus": authorizationName(settings.authorizationStatus),
                    "alertSetting": settingName(settings.alertSetting),
                    "foregroundBundleId": fg.bundleId ?? "",
                    "foregroundWindowTitle": fg.windowTitle ?? "",
                    "foregroundIsDsh": fg.isDsh,
                ])
            }
        }
    }

    private func reportDelivered() {
        center.getDeliveredNotifications { notifications in
            let items: [[String: Any]] = notifications.map { delivered in
                let request = delivered.request
                return [
                    "id": request.identifier,
                    "title": request.content.title,
                    "body": request.content.body,
                    "category": request.content.categoryIdentifier,
                ]
            }
            emitJSON(["v": protocolVersion, "type": "delivered", "items": items])
        }
    }

    private func shutdown() {
        if shuttingDown { return }
        shuttingDown = true
        for (_, work) in expiryWork { work.cancel() }
        expiryWork.removeAll()
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
        exit(0)
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        // An accessory helper may be considered foreground while spawned by DSH. Never silently
        // swallow a notification just because of that; the Host/helper did its own DSH check.
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let request = response.notification.request
        let id = (request.content.userInfo["toastId"] as? String) ?? request.identifier
        self.removeNotification(id)

        if response.actionIdentifier == UNNotificationDismissActionIdentifier {
            emitJSON(["v": protocolVersion, "type": "dismissed", "id": id])
            completionHandler()
            return
        }

        if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            emitJSON(["v": protocolVersion, "type": "activated", "id": id, "action": "default"])
            activateTarget(bundleIdentifier: targetBundleId)
            completionHandler()
            return
        }

        let prefix = "dsh.action."
        guard response.actionIdentifier.hasPrefix(prefix) else {
            completionHandler()
            return
        }
        let action = String(response.actionIdentifier.dropFirst(prefix.count))
        var message: [String: Any] = [
            "v": protocolVersion,
            "type": "activated",
            "id": id,
            "action": action,
        ]
        if let textResponse = response as? UNTextInputNotificationResponse {
            message["input"] = textResponse.userText
        }
        emitJSON(message)
        completionHandler()
    }
}
