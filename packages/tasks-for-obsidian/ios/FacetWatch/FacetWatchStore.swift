import Foundation
import OSLog
import Observation
import TaskNotesKit
import WatchKit
import WidgetKit

internal struct FacetWatchUndoCandidate: Equatable {
    let taskId: String
    let title: String
}

@Observable
@MainActor
internal final class FacetWatchStore {
    private static let logger = Logger(subsystem: "red.sjer.facet", category: "WatchStore")
    private static let appGroupIdentifier = "group.com.tasksforobsidian"
    private static let complicationKind = "FacetWatchComplication"

    private let snapshotStore: FacetWatchSnapshotStore
    private let bridge: FacetWatchSyncBridge

    private(set) var snapshot: FacetWatchSnapshot
    private(set) var undoCandidate: FacetWatchUndoCandidate?
    private(set) var lastSyncError: String?

    init(
        snapshotStore: FacetWatchSnapshotStore? = nil,
        bridge: FacetWatchSyncBridge = FacetWatchSyncBridge()
    ) {
        let groupURL = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier
        )
        let resolvedStore =
            snapshotStore
            ?? FacetWatchSnapshotStore(directory: groupURL, suiteName: Self.appGroupIdentifier)
        self.snapshotStore = resolvedStore
        self.bridge = bridge

        let initial: FacetWatchSnapshot
        do {
            initial = try resolvedStore.load() ?? Self.emptySnapshot()
        } catch {
            Self.logger.error(
                "Watch snapshot load failed: \(error.localizedDescription, privacy: .public)"
            )
            initial = Self.emptySnapshot()
        }
        self.snapshot = initial

        bridge.activate(
            onReceiveSnapshot: { [weak self] incoming in
                _Concurrency.Task { @MainActor [weak self] in
                    self?.applyIncomingSnapshot(incoming)
                }
            },
            onReceiveCommand: nil
        )
    }

    var todayDay: FacetWidgetDay {
        snapshot.projection(for: .now, timeZone: .current)
            ?? FacetWidgetDay(
                todayTasks: [],
                stats: FacetWidgetStats(total: 0, overdue: 0, today: 0)
            )
    }

    var overdueTasks: [FacetWidgetTask] {
        todayDay.todayTasks.filter { !$0.completed && $0.dateLabel == "Overdue" }
    }

    var dueTodayTasks: [FacetWidgetTask] {
        todayDay.todayTasks.filter { !$0.completed && $0.dateLabel != "Overdue" }
    }

    var inboxTasks: [FacetWidgetTask] {
        snapshot.inboxTasks.filter { !$0.completed }
    }

    func completeTask(_ task: FacetWidgetTask) {
        guard !task.completed else { return }
        WKInterfaceDevice.current().play(.success)
        snapshot = snapshot.completing(taskId: task.id)
        undoCandidate = FacetWatchUndoCandidate(taskId: task.id, title: task.title)
        persistAndReloadComplications()

        let command = FacetWatchCommand.complete(taskId: task.id)
        relay(command)
    }

    func undoLastCompletion() {
        guard let candidate = undoCandidate else { return }
        WKInterfaceDevice.current().play(.click)
        snapshot = snapshot.reopening(taskId: candidate.taskId)
        undoCandidate = nil
        persistAndReloadComplications()

        let command = FacetWatchCommand.reopen(taskId: candidate.taskId)
        relay(command)
    }

    func dismissUndo() {
        undoCandidate = nil
    }

    func submitQuickCapture(rawInput: String) {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        WKInterfaceDevice.current().play(.success)
        snapshot = snapshot.addingOptimisticCapture(rawInput: trimmed)
        persistAndReloadComplications()

        let command = FacetWatchCommand.quickCapture(rawText: trimmed)
        relay(command)
    }

    private func applyIncomingSnapshot(_ incoming: FacetWatchSnapshot) {
        snapshot = incoming
        lastSyncError = nil
        persistAndReloadComplications()
    }

    private func persistAndReloadComplications() {
        do {
            try snapshotStore.save(snapshot)
        } catch {
            lastSyncError = error.localizedDescription
            Self.logger.error(
                "Watch snapshot save failed: \(error.localizedDescription, privacy: .public)"
            )
        }
        WidgetCenter.shared.reloadTimelines(ofKind: Self.complicationKind)
    }

    private func relay(_ command: FacetWatchCommand) {
        _Concurrency.Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                _ = try await self.bridge.sendCommand(command)
                self.lastSyncError = nil
            } catch {
                self.lastSyncError = error.localizedDescription
                Self.logger.error(
                    "Watch command relay failed: \(error.localizedDescription, privacy: .public)"
                )
            }
        }
    }

    private static func emptySnapshot() -> FacetWatchSnapshot {
        let generatedAt = ISO8601DateFormatter().string(from: .now)
        return FacetWatchSnapshot(
            generatedAt: generatedAt,
            envelope: FacetWidgetEnvelope(generatedAt: generatedAt, projections: [:]),
            inboxTasks: [],
            projectNames: [],
            labelNames: []
        )
    }
}
