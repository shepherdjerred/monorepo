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
    public var isSyncing: Bool = false
    private var syncError: String?
    private var persistenceError: String?
    public var lastError: String? {
        get { persistenceError ?? syncError }
        set {
            syncError = newValue
            persistenceError = nil
        }
    }
    public var lastSyncedAt: Date?
    public var lastTempIdMapping: [String: String] = [:]
    private var syncedIDs: [String: String] = [:]

    /// Resolves IDs held by a live window even after subsequent sync batches.
    public func resolvedID(_ id: String) -> String {
        syncedIDs[id] ?? id
    }
    public internal(set) var undoStack: [FacetUndoEntry] = []

    @ObservationIgnored public let database: FacetSQLiteDatabase?
    @ObservationIgnored private var persistenceRevision: UInt64 = 0
    @ObservationIgnored private var pendingPersistenceTask: _Concurrency.Task<Void, any Error>?

    public init(
        tasks: [Task] = [],
        projects: [Project] = [],
        sections: [Section] = [],
        labels: [Label] = [],
        filters: [Filter] = [],
        voiceNotes: [VoiceNote] = [],
        syncToken: String? = nil,
        outbox: [QueuedCommand] = [],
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

    // MARK: - Persistence Lifecycle

    public func load() async throws {
        guard let database else { return }
        let persisted = try await database.loadState()
        tasks = persisted.tasks
        projects = persisted.projects
        sections = persisted.sections
        labels = persisted.labels
        filters = persisted.filters
        voiceNotes = persisted.voiceNotes
        outbox = persisted.outbox
        syncToken = persisted.syncToken
    }

    public func flushPersistence() async throws {
        if let pending = pendingPersistenceTask {
            _ = await pending.result
        }
        guard let database else { return }
        persistenceRevision &+= 1
        try await persist(currentPersistedState(), revision: persistenceRevision, to: database)
    }

    private func persist(
        _ snapshot: FacetPersistedState, revision: UInt64, to database: FacetSQLiteDatabase
    ) async throws {
        do {
            try await database.saveIfNewest(revision: revision, state: snapshot)
            if revision == persistenceRevision { persistenceError = nil }
        } catch {
            if revision == persistenceRevision { persistenceError = error.localizedDescription }
            throw error
        }
    }

    internal func currentPersistedState() -> FacetPersistedState {
        FacetPersistedState(
            tasks: tasks,
            projects: projects,
            sections: sections,
            labels: labels,
            filters: filters,
            voiceNotes: voiceNotes,
            outbox: outbox,
            syncToken: syncToken
        )
    }

    internal func schedulePersistence() {
        guard let database else { return }
        persistenceRevision &+= 1
        let revision = persistenceRevision
        let snapshot = currentPersistedState()
        let previous = pendingPersistenceTask
        pendingPersistenceTask = _Concurrency.Task { @MainActor in
            if let previous {
                _ = await previous.result
            }
            try await persist(snapshot, revision: revision, to: database)
        }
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

extension FacetLocalStore {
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

    // MARK: - Synchronization

    public func sync(client: FacetAPIClient) async throws {
        guard !isSyncing else { return }
        isSyncing = true
        syncError = nil
        defer { isSyncing = false }

        try await flushPersistence()
        // Split file-bearing commands across requests so offline captures cannot exceed the
        // HTTP body limit together. Each batch keeps FIFO order and its original receipt IDs.
        var remaining = Set(outbox.map(\.uuid))
        repeat {
            let sentCommands = Self.commentBoundedBatch(
                outbox.prefix { remaining.contains($0.uuid) })
            remaining.subtract(sentCommands.map(\.uuid))
            try await sendBatch(sentCommands, client: client)
            if sentCommands.isEmpty || syncError != nil { break }
        } while !remaining.isEmpty
    }

    private func sendBatch(_ sentCommands: [QueuedCommand], client: FacetAPIClient) async throws {
        let sentUUIDs = Set(sentCommands.map(\.uuid))

        do {
            let request = SyncRequest(
                sync_token: syncToken,
                resource_types: [
                    "tasks", "projects", "sections", "labels", "filters", "voice_notes",
                ],
                commands: sentCommands
            )
            let response = try await client.sync(request: request)
            let failures = Self.extractCommandFailures(from: response.sync_status)
            let resources: SyncResponse
            if failures.isEmpty || response.full_sync {
                resources = response
            } else {
                // A rejected command creates no delta. Fetch authoritative values before
                // acknowledging the outbox so a failed refresh remains retryable.
                resources = try await client.sync(
                    request: SyncRequest(
                        sync_token: nil, resource_types: request.resource_types, commands: []))
                guard resources.full_sync else {
                    throw FacetAPIError.decodingError(
                        "Expected full workspace after rejected changes")
                }
            }
            reconcileBatch(response, resources: resources, sentUUIDs: sentUUIDs)
            if !failures.isEmpty {
                syncError = failures.joined(separator: "; ")
            }
            syncToken = resources.sync_token
            lastSyncedAt = Date()
        } catch {
            syncError = error.localizedDescription
            throw error
        }
        try await flushPersistence()
    }

    private func reconcileBatch(
        _ response: SyncResponse, resources: SyncResponse, sentUUIDs: Set<String>
    ) {
        undoStack.removeAll { entry in
            response.sync_status[entry.id].map { $0 != "ok" } == true
        }
        outbox.removeAll { queued in
            guard sentUUIDs.contains(queued.uuid) else { return false }
            if case .taskUpdate(let args) = queued.command, args.append_comment != nil {
                // The queued upload is the user's durable copy until the server accepts it.
                return response.sync_status[queued.uuid] == "ok"
            }
            return true
        }
        if !response.temp_id_mapping.isEmpty {
            lastTempIdMapping = response.temp_id_mapping
            syncedIDs.merge(response.temp_id_mapping) { _, serverID in serverID }
            applyTempIdMapping(response.temp_id_mapping)
        }
        let restoredIDs = Set(
            outbox.compactMap { entry -> String? in
                guard case .taskUpdate(let update) = entry.command,
                    update.restore_deleted == true
                else { return nil }
                return update.id
            })
        let restoring = tasks.filter { restoredIDs.contains($0.id) }
        applySyncResponseResources(resources)
        if !outbox.isEmpty {
            let refreshed = Set(resources.tasks.map(\.id))
            let retained = resources.full_sync ? [] : tasks.filter { !refreshed.contains($0.id) }
            replayQueuedOutbox(outbox, retaining: retained)
        }
        for task in restoring where !tasks.contains(where: { $0.id == task.id }) {
            tasks.append(task)
        }
    }
}
