import Foundation
import OSLog
import SwiftUI
import TaskNotesFacetUI
import TaskNotesKit
import WidgetKit

@main
struct FacetApp: App {
    private static let watchLogger = Logger(subsystem: "red.sjer.facet", category: "WatchSync")

    @State private var store: FacetStore
    private let watchBridge: FacetWatchSyncBridge

    init() {
        let model = FacetStore()
        let bridge = FacetWatchSyncBridge(transport: FacetWatchBridge.shared.taskSyncTransport)
        _store = State(initialValue: model)
        watchBridge = bridge
        FacetBackgroundTasks.install(store: model)
        FacetWatchBridge.shared.install(store: model)

        if !model.isIsolatedLaunch {
            TaskNotesErrorReporting.start(component: "ios-app")
            bridge.activate(
                onReceiveSnapshot: nil,
                onReceiveCommand: { command in
                    _Concurrency.Task { @MainActor in
                        await model.start()
                        if model.processWatchCommand(command) {
                            FacetWidgetPublisher.publish(store: model)
                            do {
                                try bridge.pushSnapshot(model.watchSnapshot())
                            } catch {
                                let message = error.localizedDescription
                                FacetApp.watchLogger.error(
                                    "Watch snapshot push after command failed: \(message, privacy: .public)"
                                )
                            }
                        }
                    }
                }
            )
        }
    }

    var body: some Scene {
        WindowGroup(id: "facet.workspace") {
            FacetSceneView(store: store, watchBridge: watchBridge)
        }
        .commands {
            FacetKeyboardCommands(store: store, workspaceSceneID: "facet.workspace")
        }
    }
}

private struct FacetSceneView: View {
    private static let watchLogger = Logger(subsystem: "red.sjer.facet", category: "WatchSync")

    let store: FacetStore
    let watchBridge: FacetWatchSyncBridge

    @State private var windowModel: FacetWindowModel
    @State private var intentFailure: String?
    @Environment(\.scenePhase) private var scenePhase

    init(store: FacetStore, watchBridge: FacetWatchSyncBridge) {
        self.store = store
        self.watchBridge = watchBridge
        _windowModel = State(initialValue: FacetWindowModel(store: store))
    }

    var body: some View {
        FacetRootView(store: store, windowModel: windowModel)
            .task(id: store.dataRevision) {
                await publishWidgetAndWatch()
            }
            .onOpenURL { url in
                if url.host == "queued-capture" {
                    _Concurrency.Task { await processIntents() }
                }
            }
            .onChange(of: scenePhase) {
                if scenePhase == .active {
                    _Concurrency.Task { await processIntents() }
                } else if scenePhase == .background,
                    !store.isIsolatedLaunch,
                    store.hasConfiguredToken
                {
                    do {
                        try FacetBackgroundTasks.schedule()
                    } catch {
                        intentFailure = "Background sync could not be scheduled."
                    }
                }
            }
            .alert(
                "Facet Notice",
                isPresented: Binding(
                    get: { intentFailure != nil },
                    set: { if !$0 { intentFailure = nil } }
                )
            ) {
                Button("OK") { intentFailure = nil }
            } message: {
                Text(intentFailure ?? "")
            }
    }

    private func intentQueue() throws -> FacetIntentQueue? {
        guard !store.isIsolatedLaunch else { return nil }
        guard
            let group = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: "group.com.tasksforobsidian"
            )
        else {
            return nil
        }
        return try FacetIntentQueue(
            directory: group.appendingPathComponent("FacetIntentActions", isDirectory: true)
        )
    }

    private func processIntents() async {
        await store.start()
        do {
            if let queue = try intentQueue() {
                await store.processIntentCaptures(queue)
            }
            _ = await store.drainPendingVoiceNoteUploads()
            FacetWidgetPublisher.publish(store: store)
            FacetWatchBridge.shared.pushStatusSnapshot(
                voiceNotes: store.activeVoiceNotes,
                pendingUploads: store.pendingVoiceNoteUploads
            )
            pushWatchSnapshotIfAvailable()
        } catch {
            intentFailure = error.localizedDescription
        }
    }

    private func publishWidgetAndWatch() async {
        await store.start()
        do {
            if let queue = try intentQueue() {
                await store.processIntentCaptures(queue)
            }
        } catch {
            intentFailure = error.localizedDescription
        }
        FacetWidgetPublisher.publish(store: store)
        FacetWatchBridge.shared.pushStatusSnapshot(
            voiceNotes: store.activeVoiceNotes,
            pendingUploads: store.pendingVoiceNoteUploads
        )
        pushWatchSnapshotIfAvailable()
    }

    private func pushWatchSnapshotIfAvailable() {
        guard !store.isIsolatedLaunch, watchBridge.isSupported else { return }
        do {
            try watchBridge.pushSnapshot(store.watchSnapshot())
        } catch {
            Self.watchLogger.error(
                "Watch snapshot push failed: \(error.localizedDescription, privacy: .public)"
            )
        }
    }
}
