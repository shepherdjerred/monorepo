public import Foundation
public import Observation

/// Local observable store for tasks, projects, sections, labels, and filters
/// backed by `FacetSQLiteDatabase` and `/api/v1/sync`.
@Observable
@MainActor
public final class FacetLocalStore {
    public var tasks: [Task] = []
    public var projects: [Project] = []
    public var sections: [Section] = []
    public var labels: [Label] = []
    public var filters: [Filter] = []
    public var voiceNotes: [VoiceNote] = []
    public var syncToken: String?
    public var outbox: [QueuedCommand] = []
    public var parkedOutbox: [ParkedMutation] = []
    public var isSyncing: Bool = false
    internal var syncError: String?
    internal var persistenceError: String?
    public var lastError: String? {
        get { persistenceError ?? syncError }
        set {
            syncError = newValue
            persistenceError = nil
        }
    }
    public var lastSyncedAt: Date?
    public var lastTempIdMapping: [String: String] = [:]
    public internal(set) var isPersistenceBlocked: Bool = false
    public internal(set) var persistenceDegradedReason: String?
    public internal(set) var quarantinedDatabasePath: String?
    internal var syncedIDs: [String: String] = [:]

    /// Resolves IDs held by a live window even after subsequent sync batches and restarts.
    public func resolvedID(_ id: String) -> String {
        syncedIDs[id] ?? id
    }
    public internal(set) var undoStack: [FacetUndoEntry] = []

    @ObservationIgnored public internal(set) var database: FacetSQLiteDatabase?
    @ObservationIgnored internal var lastPersistedSnapshot: FacetPersistedState?
    @ObservationIgnored internal var persistenceRevision: UInt64 = 0
    @ObservationIgnored internal var pendingPersistenceTask: _Concurrency.Task<Void, any Error>?
    @ObservationIgnored internal var syncRequested: Bool = false
    @ObservationIgnored internal var pendingSyncClient: FacetAPIClient?
    @ObservationIgnored internal var activeSyncTask: _Concurrency.Task<Void, any Error>?

    public init(
        tasks: [Task] = [],
        projects: [Project] = [],
        sections: [Section] = [],
        labels: [Label] = [],
        filters: [Filter] = [],
        voiceNotes: [VoiceNote] = [],
        syncToken: String? = nil,
        outbox: [QueuedCommand] = [],
        parkedOutbox: [ParkedMutation] = [],
        database: FacetSQLiteDatabase? = nil
    ) {
        self.tasks = tasks
        self.projects = projects
        self.sections = sections
        self.labels = labels
        self.filters = filters
        self.voiceNotes = voiceNotes
        self.syncToken = syncToken
        self.outbox = outbox
        self.parkedOutbox = parkedOutbox
        self.database = database
    }

    public var inboxProject: Project? {
        projects.first(where: { !$0.is_deleted && $0.is_inbox })
    }

    public var canUndo: Bool {
        !undoStack.isEmpty
    }

    public var latestUndoEntry: FacetUndoEntry? {
        undoStack.last
    }

    // MARK: - Task Mutations

    @discardableResult
    public func addTask(
        title: String,
        projectId: String,
        priority: Priority = .p4
    ) -> Task {
        addTask(FacetTaskDraft(title: title, projectId: projectId, priority: priority))
    }

    @discardableResult
    public func addTask(_ draft: FacetTaskDraft, recordUndo: Bool = true) -> Task {
        let tempId = "tmp-\(UUID().uuidString.lowercased())"
        let now = Self.nowTimestamp()
        let resolvedProjectId =
            draft.projectId.isEmpty ? (inboxProject?.id ?? "") : draft.projectId
        let order = draft.childOrder ?? nextTaskOrder(projectId: resolvedProjectId)
        let created = Self.buildLocalTask(
            tempId: tempId,
            projectId: resolvedProjectId,
            order: order,
            draft: draft,
            now: now
        )
        tasks.append(created)
        let wireArgs = Self.buildTaskAddArgs(
            projectId: resolvedProjectId,
            order: order,
            draft: draft
        )
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: tempId, command: .taskAdd(wireArgs))
        )
        if recordUndo {
            pushUndo(
                FacetUndoEntry(
                    summary: "Added \"\(draft.title)\"",
                    action: .deleteCreatedTask(taskId: tempId)
                )
            )
        }
        schedulePersistence()
        return created
    }

    public func updateTask(id: String, patch: FacetTaskPatch, recordUndo: Bool = true) {
        let now = Self.nowTimestamp()
        if let index = tasks.firstIndex(where: { $0.id == id }) {
            let previous = tasks[index]
            let updated = previous.applying(patch: patch, updatedAt: now)
            tasks[index] = updated
            if recordUndo {
                pushUndo(
                    FacetUndoEntry(
                        summary: "Updated \"\(updated.title)\"",
                        action: .restoreTaskSnapshot(previous: previous, wasEndedRecurring: false)
                    )
                )
            }
        }
        let args = patch.makeWireArgs(id: id)
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: nil, command: .taskUpdate(args))
        )
        schedulePersistence()
    }

    public func completeTask(id: String, at completionDate: Date = .now, recordUndo: Bool = true) {
        let now = ISO8601DateFormatter().string(from: completionDate)
        if let index = tasks.firstIndex(where: { $0.id == id }) {
            let existing = tasks[index]
            let outcome = Self.completedState(for: existing, at: completionDate, nowISO: now)
            tasks[index] = outcome.updatedTask
            if recordUndo {
                let undoAction: FacetUndoEntry.Action =
                    existing.is_recurring
                    ? .restoreTaskSnapshot(previous: existing, wasEndedRecurring: outcome.ended)
                    : .uncompleteTask(taskId: id)
                pushUndo(
                    FacetUndoEntry(
                        summary: outcome.advanced
                            ? "Scheduled next occurrence of \"\(existing.title)\""
                            : "Completed \"\(existing.title)\"",
                        action: undoAction
                    )
                )
            }
        }
        let args = TaskCompleteArgs(id: id, completed_at: now)
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: nil, command: .taskComplete(args))
        )
        schedulePersistence()
    }

    public func uncompleteTask(id: String, recordUndo: Bool = true) {
        let now = Self.nowTimestamp()
        if let index = tasks.firstIndex(where: { $0.id == id }) {
            let title = tasks[index].title
            tasks[index] = tasks[index].setting(completed: false, completedAt: nil, updatedAt: now)
            if recordUndo {
                pushUndo(
                    FacetUndoEntry(
                        summary: "Reopened \"\(title)\"",
                        action: .completeTask(taskId: id)
                    )
                )
            }
        }
        let args = TaskUncompleteArgs(id: id)
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: nil, command: .taskUncomplete(args))
        )
        schedulePersistence()
    }

    public func reorderTask(id: String, childOrder: Double) {
        let now = Self.nowTimestamp()
        if let index = tasks.firstIndex(where: { $0.id == id }) {
            tasks[index] = tasks[index].applying(
                patch: FacetTaskPatch(childOrder: childOrder),
                updatedAt: now
            )
        }
        let args = TaskReorderArgs(id: id, child_order: childOrder)
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: nil, command: .taskReorder(args))
        )
        schedulePersistence()
    }

    public func deleteTask(id: String, recordUndo: Bool = true) {
        if let existing = tasks.first(where: { $0.id == id }), recordUndo {
            pushUndo(
                FacetUndoEntry(
                    summary: "Deleted \"\(existing.title)\"",
                    action: .recreateDeletedTask(snapshot: existing)
                )
            )
        }
        // The server tombstones this row. Preserve child records so Undo restores their parent.
        tasks.removeAll(where: { $0.id == id })
        let args = TaskDeleteArgs(id: id)
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: nil, command: .taskDelete(args))
        )
        schedulePersistence()
    }

    // MARK: - Internal Helpers

    internal func pushUndo(_ entry: FacetUndoEntry) {
        undoStack.append(entry)
        if undoStack.count > 25 {
            undoStack.removeFirst(undoStack.count - 25)
        }
    }

    private func nextTaskOrder(projectId: String) -> Double {
        let maxOrder =
            tasks
            .filter { !$0.is_deleted && $0.project_id == projectId }
            .map(\.child_order)
            .max() ?? 0
        return maxOrder + 1
    }

    internal static func nowTimestamp() -> String {
        ISO8601DateFormatter().string(from: Date())
    }
}
