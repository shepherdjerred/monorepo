import BackgroundTasks
import Foundation
import OSLog
import TaskNotesFacetUI
import TaskNotesKit
import UIKit
import WidgetKit

@MainActor
enum FacetBackgroundTasks {
    private static let logger = Logger(subsystem: "red.sjer.facet", category: "BackgroundTasks")
    private static let processingIdentifier = "org.reactjs.native.example.TasksForObsidian.sync"
    private static let refreshIdentifier = "org.reactjs.native.example.TasksForObsidian.refresh"
    private static var registered = false
    private static weak var store: FacetStore?

    static func install(store: FacetStore) {
        self.store = store
        guard !store.isIsolatedLaunch else { return }
        guard !registered else { return }
        let processingOK = BGTaskScheduler.shared.register(
            forTaskWithIdentifier: processingIdentifier,
            using: .main
        ) { task in
            MainActor.assumeIsolated { run(task) }
        }
        let refreshOK = BGTaskScheduler.shared.register(
            forTaskWithIdentifier: refreshIdentifier,
            using: .main
        ) { task in
            MainActor.assumeIsolated { run(task) }
        }
        registered = processingOK && refreshOK
    }

    static func schedule() throws {
        try scheduleProcessing()
        try scheduleRefresh()
    }

    private static func scheduleProcessing() throws {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: processingIdentifier)
        let request = BGProcessingTaskRequest(identifier: processingIdentifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try BGTaskScheduler.shared.submit(request)
    }

    private static func scheduleRefresh() throws {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshIdentifier)
        let request = BGAppRefreshTaskRequest(identifier: refreshIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try BGTaskScheduler.shared.submit(request)
    }

    private static func reschedule(identifier: String) {
        do {
            if identifier == refreshIdentifier {
                try scheduleRefresh()
            } else {
                try scheduleProcessing()
            }
        } catch {
            let reason = error.localizedDescription
            logger.error(
                "Background reschedule failed (\(identifier, privacy: .public)): \(reason, privacy: .public)"
            )
        }
    }

    private static func run(_ task: BGTask) {
        reschedule(identifier: task.identifier)
        guard let store, UIApplication.shared.applicationState != .active else {
            task.setTaskCompleted(success: false)
            return
        }
        let work = _Concurrency.Task { @MainActor in
            await store.start()
            await drainQueuedIntents(into: store)
            _ = await store.drainPendingVoiceNoteUploads()
            let completed = await store.runBackgroundSync()
            if !_Concurrency.Task.isCancelled {
                FacetWidgetPublisher.publish(store: store)
                FacetWatchBridge.shared.pushStatusSnapshot(
                    voiceNotes: store.activeVoiceNotes,
                    pendingUploads: store.pendingVoiceNoteUploads
                )
            }
            task.setTaskCompleted(success: completed)
        }
        task.expirationHandler = { work.cancel() }
    }

    private static func drainQueuedIntents(into store: FacetStore) async {
        guard
            let group = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: "group.com.tasksforobsidian"
            )
        else { return }
        do {
            let queue = try FacetIntentQueue(
                directory: group.appendingPathComponent("FacetIntentActions", isDirectory: true)
            )
            await store.processIntentCaptures(queue)
        } catch {
            logger.error(
                "Background intent drain failed: \(error.localizedDescription, privacy: .public)"
            )
        }
    }
}

@MainActor
enum FacetWidgetPublisher {
    static func publish(store: FacetStore) {
        guard !store.isIsolatedLaunch else { return }
        guard let data = store.widgetEnvelope(),
            !_Concurrency.Task.isCancelled,
            let group = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: "group.com.tasksforobsidian"
            )
        else { return }
        do {
            try FacetWidgetSnapshotStore(directory: group).write(data)
        } catch {
            store.reportNativeFailure(error)
            return
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "TodayTasksWidget")
    }
}
