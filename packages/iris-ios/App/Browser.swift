import Observation
import WebKit

@Observable
@MainActor
final class Browser: NSObject, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    let server = IrisServer.current
    let notifications: Notifications
    let downloads = Downloads()
    var offline = false
    var loading = true
    private var started = false
    private var ready = false
    private var pending: NotificationRoute?
    private var lastPage: URL

    init(notifications: Notifications) {
        self.notifications = notifications
        lastPage = server.root
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.keyboardDismissMode = .interactive
        webView.isOpaque = false
        config.userContentController.addScriptMessageHandler(
            Bridge(self), contentWorld: .page, name: "iris")
    }

    func start() {
        guard !started else { return }
        started = true
        retry()
    }

    func retry() {
        offline = false
        loading = true
        ready = false
        #if DEBUG && targetEnvironment(simulator)
            if ProcessInfo.processInfo.arguments.contains("--iris-fixture-offline") {
                offline = true
                loading = false
                return
            }
            if ProcessInfo.processInfo.arguments.contains("--iris-fixture") {
                webView.loadHTMLString(Self.fixture, baseURL: server.root)
                return
            }
        #endif
        if let route = pending {
            lastPage = route.url(on: server)
            pending = nil
        }
        webView.load(
            URLRequest(
                url: lastPage, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
    }

    func navigate(_ route: NotificationRoute) {
        pending = route
        if ready {
            deliver()
        } else if started && offline {
            retry()
        }
    }

    func pageReady() {
        ready = true
        loading = false
        deliver()
    }

    private func deliver() {
        guard let route = pending, let page = webView.url, server.isPage(page) else { return }
        pending = nil
        let script =
            "window.dispatchEvent(new CustomEvent('iris:navigate', {detail: {sessionId, kind}}));"
        webView.callAsyncJavaScript(
            script, arguments: ["sessionId": route.sessionID, "kind": route.kind.rawValue], in: nil,
            in: .page
        ) { [weak self] result in
            if case .failure = result {
                self?.pending = route
                self?.retry()
            }
        }
    }

    func trusted(_ frame: WKFrameInfo, origin: WKSecurityOrigin) -> Bool {
        guard frame.isMainFrame, let url = webView.url, server.isPage(url) else { return false }
        return server.allows(scheme: origin.protocol, host: origin.host, port: origin.port)
    }

    func webView(
        _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
        initiatedBy frame: WKFrameInfo,
        type: WKMediaCaptureType
    ) async -> WKPermissionDecision {
        trusted(frame, origin: origin) ? .prompt : .deny
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
        -> WKNavigationActionPolicy
    {
        guard let url = action.request.url else { return .cancel }
        if action.targetFrame?.isMainFrame == false { return .allow }
        if action.shouldPerformDownload && (server.contains(url) || url.scheme == "blob") {
            return .download
        }
        if server.isPage(url) {
            if action.targetFrame == nil {
                webView.load(action.request)
                return .cancel
            }
            return .allow
        }
        if let external = server.externalURL(url),
            action.sourceFrame.isMainFrame || action.navigationType == .linkActivated
        {
            await UIApplication.shared.open(external)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async
        -> WKNavigationResponsePolicy
    {
        guard response.isForMainFrame else { return .allow }
        if let status = (response.response as? HTTPURLResponse)?.statusCode, status >= 400 {
            offline = true
            loading = false
            return .cancel
        }
        return response.canShowMIMEType ? .allow : .download
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation?) {
        ready = false
        loading = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {
        if let url = webView.url, server.isPage(url) { lastPage = url }
        loading = false
        offline = false
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?,
        withError error: Error
    ) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation?, withError error: Error) {
        failed(error)
    }

    private func failed(_ error: Error) {
        if (error as? URLError)?.code == .cancelled { return }
        offline = true
        loading = false
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let url = webView.url, server.isPage(url) { lastPage = url }
        retry()
    }

    func webView(
        _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
    ) {
        download.delegate = downloads
    }

    func webView(
        _ webView: WKWebView, navigationResponse: WKNavigationResponse,
        didBecome download: WKDownload
    ) {
        download.delegate = downloads
    }
}

#if DEBUG && targetEnvironment(simulator)
    extension Browser {
        private static let fixture = """
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <style>body{font:17px system-ui;padding:80px 16px}button{font:inherit}</style>
            <h1>Iris</h1><button>Connecting</button>
            <script>
              const iris = window.webkit.messageHandlers.iris;
              iris.postMessage({version:1, type:'ready'}).then(() => {
                document.querySelector('button').textContent = 'Send sample';
              });
              document.querySelector('button').onclick = async function () {
                await iris.postMessage({version:1, type:'haptic', kind:'light'});
                this.textContent = 'Sent';
              };
            </script>
            """
    }
#endif
