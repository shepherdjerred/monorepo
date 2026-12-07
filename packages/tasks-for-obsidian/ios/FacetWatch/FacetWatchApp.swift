import SwiftUI

@main
struct FacetWatchApp: App {
    @State private var session: WatchVoiceNoteSession
    @State private var recorder = WatchVoiceNoteRecorder()
    @State private var selectedPage = 0

    private let launchCoordinator = WatchRecordingLaunchCoordinator.shared

    init() {
        let watchSession = WatchVoiceNoteSession()
        watchSession.activate()
        _session = State(initialValue: watchSession)
    }

    var body: some Scene {
        WindowGroup {
            TabView(selection: $selectedPage) {
                WatchRecordView(
                    recorder: recorder,
                    session: session,
                    launchCoordinator: launchCoordinator
                )
                .tag(0)

                WatchRecentNotesView(session: session)
                    .tag(1)
            }
            .tabViewStyle(.verticalPage)
            .onChange(of: launchCoordinator.startRecordingRequestID) { _, newValue in
                if newValue != nil {
                    selectedPage = 0
                }
            }
        }
    }
}
