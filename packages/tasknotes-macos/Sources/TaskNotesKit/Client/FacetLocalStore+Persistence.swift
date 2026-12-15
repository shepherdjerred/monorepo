import Foundation

extension FacetLocalStore {
    public func load() async throws {
        guard let database else { return }
        do {
            let persisted = try await database.loadState()
            tasks = persisted.tasks
            projects = persisted.projects
            sections = persisted.sections
            labels = persisted.labels
            filters = persisted.filters
            voiceNotes = persisted.voiceNotes
            outbox = persisted.outbox
            parkedOutbox = persisted.parkedOutbox
            syncedIDs = persisted.tempIdMapping
            syncToken = persisted.syncToken
            lastPersistedSnapshot = persisted
            isPersistenceBlocked = false
            persistenceDegradedReason = nil
            quarantinedDatabasePath = nil
            persistenceError = nil
        } catch {
            isPersistenceBlocked = true
            persistenceDegradedReason = error.localizedDescription
            persistenceError = error.localizedDescription
            do {
                quarantinedDatabasePath = try await database.quarantineBackupCopy()?.path
            } catch {
                // Keep the original load error as the primary degraded reason.
            }
            throw error
        }
    }

    public func flushPersistence() async throws {
        if let pending = pendingPersistenceTask {
            _ = await pending.result
        }
        guard let database else { return }
        if isPersistenceBlocked {
            let reason = persistenceDegradedReason ?? "Local database load failed"
            throw FacetSQLiteError.persistenceBlocked(reason)
        }
        persistenceRevision &+= 1
        try await persist(currentPersistedState(), revision: persistenceRevision, to: database)
    }

    /// Resets all cached workspace data and sync state cleanly when switching servers.
    public func resetForServerSwitch() async throws {
        if let database, !isPersistenceBlocked {
            if let pending = pendingPersistenceTask {
                _ = await pending.result
            }
            persistenceRevision &+= 1
            try await persist(FacetPersistedState(), revision: persistenceRevision, to: database)
        }
        tasks = []
        projects = []
        sections = []
        labels = []
        filters = []
        voiceNotes = []
        outbox = []
        parkedOutbox = []
        syncToken = nil
        lastTempIdMapping = [:]
        syncedIDs = [:]
        undoStack = []
        lastSyncedAt = nil
        syncError = nil
    }

    /// Replaces a corrupted database with a fresh handle and clears the persistence block.
    public func attachRecoveredDatabase(_ newDatabase: FacetSQLiteDatabase) {
        database = newDatabase
        tasks = []
        projects = []
        sections = []
        labels = []
        filters = []
        voiceNotes = []
        outbox = []
        parkedOutbox = []
        syncToken = nil
        lastTempIdMapping = [:]
        syncedIDs = [:]
        undoStack = []
        lastSyncedAt = nil
        lastPersistedSnapshot = nil
        isPersistenceBlocked = false
        persistenceDegradedReason = nil
        persistenceError = nil
        syncError = nil
    }

    internal func persist(
        _ targetState: FacetPersistedState, revision: UInt64, to database: FacetSQLiteDatabase
    ) async throws {
        if isPersistenceBlocked {
            let reason = persistenceDegradedReason ?? "Local database load failed"
            throw FacetSQLiteError.persistenceBlocked(reason)
        }
        let delta = Self.computeDelta(from: lastPersistedSnapshot, to: targetState)
        do {
            try await database.saveIfNewest(revision: revision, delta: delta)
            lastPersistedSnapshot = targetState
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
            parkedOutbox: parkedOutbox,
            tempIdMapping: syncedIDs,
            syncToken: syncToken
        )
    }

    internal func schedulePersistence() {
        guard let database else { return }
        if isPersistenceBlocked {
            persistenceError = persistenceDegradedReason ?? "Local persistence is blocked."
            return
        }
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

    internal static func computeDelta(
        from previous: FacetPersistedState?,
        to current: FacetPersistedState
    ) -> FacetPersistenceDelta {
        guard let previous else {
            return makeInitialDelta(for: current)
        }
        var delta = FacetPersistenceDelta()
        delta.tasks = diffEntities(previous: previous.tasks, current: current.tasks, idOf: \.id)
        delta.projects = diffEntities(
            previous: previous.projects, current: current.projects, idOf: \.id)
        delta.sections = diffEntities(
            previous: previous.sections, current: current.sections, idOf: \.id)
        delta.labels = diffEntities(previous: previous.labels, current: current.labels, idOf: \.id)
        delta.filters = diffEntities(
            previous: previous.filters, current: current.filters, idOf: \.id)
        delta.voiceNotes = diffEntities(
            previous: previous.voiceNotes, current: current.voiceNotes, idOf: \.id)
        delta.outbox = diffOutbox(previous: previous.outbox, current: current.outbox)
        delta.parked = diffParked(previous: previous.parkedOutbox, current: current.parkedOutbox)
        applyTempIDDiff(
            previous: previous.tempIdMapping,
            current: current.tempIdMapping,
            into: &delta
        )
        if previous.syncToken != current.syncToken {
            delta.syncTokenChanged = true
            delta.syncToken = current.syncToken
        }
        return delta
    }

    private static func makeInitialDelta(for current: FacetPersistedState) -> FacetPersistenceDelta
    {
        var delta = FacetPersistenceDelta()
        delta.tasks = FacetEntityDelta(upserts: current.tasks, replaceAll: true)
        delta.projects = FacetEntityDelta(upserts: current.projects, replaceAll: true)
        delta.sections = FacetEntityDelta(upserts: current.sections, replaceAll: true)
        delta.labels = FacetEntityDelta(upserts: current.labels, replaceAll: true)
        delta.filters = FacetEntityDelta(upserts: current.filters, replaceAll: true)
        delta.voiceNotes = FacetEntityDelta(upserts: current.voiceNotes, replaceAll: true)
        delta.outbox = FacetOutboxDelta(replaceAll: true, fullOutbox: current.outbox)
        delta.parked = FacetParkedDelta(replaceAll: true, fullParked: current.parkedOutbox)
        delta.tempIdMappingUpserts = current.tempIdMapping
        delta.clearTempIdMapping = true
        delta.syncTokenChanged = true
        delta.syncToken = current.syncToken
        return delta
    }

    private static func diffEntities<Entity: Sendable & Equatable>(
        previous: [Entity],
        current: [Entity],
        idOf: (Entity) -> String
    ) -> FacetEntityDelta<Entity> {
        var prevByID: [String: Entity] = [:]
        prevByID.reserveCapacity(previous.count)
        for item in previous {
            prevByID[idOf(item)] = item
        }
        var seenCurrent: Set<String> = []
        var upserts: [Entity] = []
        for item in current {
            let itemID = idOf(item)
            let isDuplicate = !seenCurrent.insert(itemID).inserted
            if isDuplicate {
                // Ensure duplicate primary keys surface as UNIQUE constraint failures.
                if let existing = prevByID[itemID], !upserts.contains(where: { idOf($0) == itemID })
                {
                    upserts.append(existing)
                }
                upserts.append(item)
            } else if prevByID[itemID] != item {
                upserts.append(item)
            }
        }
        let deletedIDs = Set(prevByID.keys).subtracting(seenCurrent)
        return FacetEntityDelta(upserts: upserts, deletedIDs: deletedIDs, replaceAll: false)
    }

    private static func diffOutbox(
        previous: [QueuedCommand],
        current: [QueuedCommand]
    ) -> FacetOutboxDelta {
        if previous == current { return FacetOutboxDelta() }
        var prevIndexByUUID: [String: Int] = [:]
        var prevByUUID: [String: QueuedCommand] = [:]
        for (index, cmd) in previous.enumerated() {
            prevIndexByUUID[cmd.uuid] = index
            prevByUUID[cmd.uuid] = cmd
        }
        var currentUUIDs: Set<String> = []
        var appended: [QueuedCommand] = []
        var updated: [QueuedCommand] = []
        var lastSurvivingIndex = -1
        var sawNew = false
        for cmd in current {
            guard currentUUIDs.insert(cmd.uuid).inserted else {
                return FacetOutboxDelta(replaceAll: true, fullOutbox: current)
            }
            if let oldIndex = prevIndexByUUID[cmd.uuid] {
                if oldIndex < lastSurvivingIndex || sawNew {
                    return FacetOutboxDelta(replaceAll: true, fullOutbox: current)
                }
                lastSurvivingIndex = oldIndex
                if prevByUUID[cmd.uuid] != cmd {
                    updated.append(cmd)
                }
            } else {
                sawNew = true
                appended.append(cmd)
            }
        }
        let deleted = Set(prevByUUID.keys).subtracting(currentUUIDs)
        return FacetOutboxDelta(
            appended: appended,
            updated: updated,
            deletedUUIDs: deleted,
            replaceAll: false
        )
    }

    private static func diffParked(
        previous: [ParkedMutation],
        current: [ParkedMutation]
    ) -> FacetParkedDelta {
        if previous == current { return FacetParkedDelta() }
        let prevByID = Dictionary(uniqueKeysWithValues: previous.map { ($0.id, $0) })
        let currentIDs = Set(current.map(\.id))
        let deleted = Set(prevByID.keys).subtracting(currentIDs)
        let upserts = current.filter { prevByID[$0.id] != $0 }
        return FacetParkedDelta(upserts: upserts, deletedIDs: deleted, replaceAll: false)
    }

    private static func applyTempIDDiff(
        previous: [String: String],
        current: [String: String],
        into delta: inout FacetPersistenceDelta
    ) {
        if previous == current { return }
        let removedKeys = Set(previous.keys).subtracting(current.keys)
        if !removedKeys.isEmpty {
            delta.clearTempIdMapping = true
            delta.tempIdMappingUpserts = current
            return
        }
        for (tempID, serverID) in current where previous[tempID] != serverID {
            delta.tempIdMappingUpserts[tempID] = serverID
        }
    }
}
