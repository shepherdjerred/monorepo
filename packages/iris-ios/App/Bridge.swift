import WebKit

@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var browser: Browser?
    private let scanner = DocumentScanner()
    private var scanning = false

    init(_ browser: Browser) {
        self.browser = browser
    }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor (Any?, String?) -> Void
    ) {
        guard let browser, message.webView === browser.webView,
            browser.trusted(message.frameInfo, origin: message.frameInfo.securityOrigin),
            let action = BridgeAction(body: message.body)
        else {
            replyHandler(nil, "Invalid Iris message or untrusted origin.")
            return
        }
        Task {
            do {
                switch action {
                case .ready:
                    browser.pageReady()
                    replyHandler(true, nil)
                case .haptic:
                    try playHaptic(message.body)
                    replyHandler(true, nil)
                case .pushStatus:
                    replyHandler(await browser.notifications.status(), nil)
                case .disablePush, .enablePush:
                    replyHandler(
                        try await browser.notifications.update(enabled: action == .enablePush), nil)
                case .testPush:
                    try await browser.notifications.test()
                    replyHandler(true, nil)
                case .openSettings:
                    guard let url = URL(string: UIApplication.openNotificationSettingsURLString)
                    else {
                        replyHandler(nil, "Notification settings unavailable.")
                        return
                    }
                    replyHandler(await UIApplication.shared.open(url), nil)
                case .canScanDocument, .scanDocument, .canFollowRun, .followRun, .stopFollowing:
                    replyHandler(try await nativeFeature(action, message, in: browser), nil)
                }
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    private func nativeFeature(
        _ action: BridgeAction, _ message: WKScriptMessage, in browser: Browser
    ) async throws -> Any? {
        switch action {
        case .canScanDocument:
            return DocumentScanner.isSupported
        case .scanDocument:
            if let attachment = try await scan(message, in: browser) {
                return attachment.bridgeValue
            }
            return NSNull()
        case .canFollowRun:
            return browser.activities.isSupported
        case .followRun:
            try await follow(message, in: browser)
            return true
        case .stopFollowing:
            try await browser.activities.stop()
            return true
        case .ready, .haptic, .pushStatus, .disablePush, .enablePush, .testPush, .openSettings:
            preconditionFailure("Native feature dispatch received a shell command.")
        }
    }

    private enum Haptic: String {
        case light, medium, error
    }

    private func playHaptic(_ raw: Any) throws {
        guard let body = raw as? [String: Any], let kind = body["kind"] as? String,
            let haptic = Haptic(rawValue: kind)
        else {
            throw IrisError.share("Unsupported haptic.")
        }
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        switch haptic {
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .medium: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }

    private func scan(_ message: WKScriptMessage, in browser: Browser) async throws
        -> ScannedAttachment?
    {
        guard !scanning else { throw IrisError.share("Iris is already scanning a document.") }
        guard let body = message.body as? [String: Any],
            let sessionID = body["sessionId"] as? String,
            NotificationRoute.validSession(sessionID)
        else { throw IrisError.share("Choose a valid chat to scan into.") }
        guard let presenter = browser.webView.window?.rootViewController else {
            throw IrisError.share("Open Iris before scanning a document.")
        }
        scanning = true
        defer { scanning = false }
        return try await scanner.stage(in: sessionID, from: presenter)
    }

    private func follow(_ message: WKScriptMessage, in browser: Browser) async throws {
        guard let body = message.body as? [String: Any],
            let sessionID = body["sessionId"] as? String,
            let messageID = body["messageId"] as? String,
            NotificationRoute.validSession(sessionID), NotificationRoute.validSession(messageID)
        else { throw IrisError.share("Choose an active Iris run to follow.") }
        try await browser.activities.follow(sessionID: sessionID, messageID: messageID)
    }
}

@MainActor
final class Downloads: NSObject, WKDownloadDelegate {
    private var files: [ObjectIdentifier: URL] = [:]
    private let presentation = DownloadPresentation()

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse,
        suggestedFilename: String
    ) async -> URL? {
        let name = (suggestedFilename as NSString).lastPathComponent
        guard !["", ".", "..", "/"].contains(name) else { return nil }
        let directory = FileManager.default.temporaryDirectory.appending(
            path: UUID().uuidString, directoryHint: .isDirectory)
        do {
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: false)
            let destination = directory.appending(component: name)
            files[ObjectIdentifier(download)] = destination
            return destination
        } catch {
            showError(download, error)
            return nil
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let destination = files.removeValue(forKey: ObjectIdentifier(download)) else {
            return
        }
        guard let presenter = download.webView?.window?.rootViewController else {
            ShareDraft.cleanUp(destination.deletingLastPathComponent())
            return
        }
        presentation.show(destination, from: presenter)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = files.removeValue(forKey: ObjectIdentifier(download)) {
            ShareDraft.cleanUp(file.deletingLastPathComponent())
        }
        showError(download, error)
    }

    private func showError(_ download: WKDownload, _ error: Error) {
        let alert = UIAlertController(
            title: "Download failed", message: error.localizedDescription, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        download.webView?.window?.rootViewController?.present(alert, animated: true)
    }
}
