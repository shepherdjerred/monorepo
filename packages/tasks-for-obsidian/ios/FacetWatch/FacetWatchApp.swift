import SwiftUI
import TaskNotesKit

@main
struct FacetWatchApp: App {
    @State private var session: WatchVoiceNoteSession
    @State private var watchStore: FacetWatchStore
    @State private var recorder = WatchVoiceNoteRecorder()

    private let launchCoordinator = WatchRecordingLaunchCoordinator.shared

    init() {
        TaskNotesErrorReporting.start(component: "watch-app")
        let watchSession = WatchVoiceNoteSession()
        watchSession.activate()
        let taskBridge = FacetWatchSyncBridge(transport: watchSession.taskSyncTransport)
        _session = State(initialValue: watchSession)
        _watchStore = State(initialValue: FacetWatchStore(bridge: taskBridge))
    }

    var body: some Scene {
        WindowGroup {
            FacetWatchRootView(
                watchStore: watchStore,
                voiceSession: session,
                recorder: recorder,
                launchCoordinator: launchCoordinator
            )
        }
    }
}
