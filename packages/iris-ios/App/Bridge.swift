import WebKit

@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var browser: Browser?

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
                    guard let body = message.body as? [String: Any],
                        let kind = body["kind"] as? String, ["light", "medium"].contains(kind)
                    else {
                        replyHandler(nil, "Unsupported haptic.")
                        return
                    }
                    UIImpactFeedbackGenerator(style: kind == "light" ? .light : .medium)
                        .impactOccurred()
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
                }
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }
}

@MainActor
final class Downloads: NSObject, WKDownloadDelegate {
    private var files: [ObjectIdentifier: URL] = [:]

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
        let picker = UIActivityViewController(
            activityItems: [destination], applicationActivities: nil)
        picker.completionWithItemsHandler = { _, _, _, _ in
            ShareDraft.cleanUp(destination.deletingLastPathComponent())
        }
        presenter.present(picker, animated: true)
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
