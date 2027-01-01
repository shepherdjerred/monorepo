import SwiftUI
import WebKit

@main
struct IrisApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            #if DEBUG && targetEnvironment(simulator)
                if ProcessInfo.processInfo.arguments.contains("--iris-fixture-share") {
                    ShareComposer(editor: IrisFixtures.shareEditor)
                } else {
                    app
                }
            #else
                app
            #endif
        }
    }

    private var app: some View {
        Shell(browser: delegate.browser)
            .irisVoiceReview { sessionID in
                delegate.browser.navigate(NotificationRoute(sessionID: sessionID))
            }
            .onOpenURL { url in
                if let sessionID = IrisActivityAttributes.destination(from: url) {
                    delegate.browser.navigate(NotificationRoute(sessionID: sessionID))
                }
            }
            .onContinueUserActivity("red.sjer.iris.continue") { activity in
                guard let id = activity.userInfo?["sessionId"] as? String,
                    NotificationRoute.validSession(id)
                else { return }
                let reference = (activity.userInfo?["approvalRef"] as? String)
                    .flatMap(UUID.init(uuidString:))
                let route = NotificationRoute(
                    sessionID: id, kind: reference == nil ? .done : .approval,
                    approvalRef: reference)
                Task { await delegate.open(route) }
            }
            .onChange(of: phase, initial: true) { _, next in
                if next == .active, IrisServer.current.root == IrisServer.live.root {
                    Task { await delegate.notifications.onForeground() }
                    Task { await delegate.browser.activities.refresh() }
                }
            }
    }
}

private struct Shell: View {
    let browser: Browser

    var body: some View {
        ZStack {
            Color("Canvas").ignoresSafeArea()
            Page(browser: browser)
                .ignoresSafeArea(.container)
                .accessibilityHidden(browser.offline)
            if browser.offline {
                Color("Canvas").ignoresSafeArea()
                ContentUnavailableView {
                    Label {
                        Text("Can’t reach Iris")
                    } icon: {
                        Image("IrisMark")
                    }
                } description: {
                    Text("Check your connection and make sure Tailscale is connected.")
                } actions: {
                    Button("Try again", action: browser.retry)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                        .tint(Color(red: 0.67, green: 0.27, blue: 0.16))
                }
            } else if browser.loading {
                ProgressView("Connecting to Iris…")
            }
        }
        .onAppear { browser.start() }
        .alert(
            "Approval unavailable",
            isPresented: Binding(
                get: { browser.routeError != nil },
                set: { presented in if !presented { browser.routeError = nil } })
        ) {
            Button("OK", role: .cancel) { browser.routeError = nil }
        } message: {
            Text(browser.routeError ?? "")
        }
    }
}

private struct Page: UIViewRepresentable {
    let browser: Browser

    func makeUIView(context: Context) -> WKWebView { browser.webView }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
