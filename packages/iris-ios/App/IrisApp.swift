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
                    ShareComposer(editor: Self.example)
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
            .onChange(of: phase) { _, next in
                if next == .active, IrisServer.current.root == IrisServer.live.root {
                    Task { await delegate.notifications.onForeground() }
                }
            }
    }

    #if DEBUG && targetEnvironment(simulator)
        private static let example: ShareEditor = {
            let editor = ShareEditor { _ in
                ShareDraft()
            } finish: {
            }
            editor.loading = false
            editor.draft.destination = "topic-example"
            editor.draft.text = "Can you compare this route to the one we picked yesterday?"
            editor.draft.files = [
                SharedFile(
                    url: URL(filePath: "/guide.pdf"), name: "Trail guide.pdf",
                    mediaType: "application/pdf", bytes: 527812)
            ]
            editor.sessions = [
                Destination(id: "home", title: "Home", activeStreamId: nil),
                Destination(id: "topic-example", title: "Weekend hike", activeStreamId: "stream"),
            ]
            return editor
        }()
    #endif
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
    }
}

private struct Page: UIViewRepresentable {
    let browser: Browser

    func makeUIView(context: Context) -> WKWebView { browser.webView }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
