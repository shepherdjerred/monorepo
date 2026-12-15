import Foundation

extension FacetLocalStore {
    // MARK: - Synchronization

    public func sync(client: FacetAPIClient) async throws {
        if isSyncing {
            syncRequested = true
            pendingSyncClient = client
            if let active = activeSyncTask {
                try await active.value
            }
            return
        }
        isSyncing = true
        syncError = nil
        syncRequested = false
        pendingSyncClient = nil

        let runner = _Concurrency.Task<Void, any Error> { @MainActor in
            var activeClient = client
            defer {
                isSyncing = false
                syncRequested = false
                pendingSyncClient = nil
                activeSyncTask = nil
            }
            while true {
                if let nextClient = pendingSyncClient {
                    activeClient = nextClient
                    pendingSyncClient = nil
                }
                syncRequested = false
                try await runSyncPass(client: activeClient)
                if syncRequested {
                    activeClient = pendingSyncClient ?? activeClient
                    pendingSyncClient = nil
                    continue
                }
                if syncError == nil && !outbox.isEmpty {
                    continue
                }
                break
            }
        }
        activeSyncTask = runner
        try await runner.value
    }

    private func runSyncPass(client: FacetAPIClient) async throws {
        try await flushPersistence()
        // Split file-bearing commands across requests so offline captures cannot exceed the
        // HTTP body limit together. Each batch keeps FIFO order and its original receipt IDs.
        var remaining = Set(outbox.map(\.uuid))
        repeat {
            let sentCommands = Self.commentBoundedBatch(
                outbox.prefix { remaining.contains($0.uuid) })
            remaining.subtract(sentCommands.map(\.uuid))
            let hadFailure = try await sendBatch(sentCommands, client: client)
            if sentCommands.isEmpty || hadFailure { break }
        } while !remaining.isEmpty
    }

    private func sendBatch(_ sentCommands: [QueuedCommand], client: FacetAPIClient) async throws
        -> Bool
    {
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
                // acknowledging or parking the outbox so a failed refresh remains retryable.
                resources = try await client.sync(
                    request: SyncRequest(
                        sync_token: nil, resource_types: request.resource_types, commands: []))
                guard resources.full_sync else {
                    throw FacetAPIError.decodingError(
                        "Expected full workspace after rejected changes")
                }
            }
            reconcileBatch(response, resources: resources, sentCommands: sentCommands)
            if !failures.isEmpty {
                syncError = failures.joined(separator: "; ")
            }
            syncToken = resources.sync_token
            lastSyncedAt = Date()
            try await flushPersistence()
            return !failures.isEmpty
        } catch {
            syncError = error.localizedDescription
            throw error
        }
    }

    private func reconcileBatch(
        _ response: SyncResponse, resources: SyncResponse, sentCommands: [QueuedCommand]
    ) {
        let sentUUIDs = Set(sentCommands.map(\.uuid))
        undoStack.removeAll { entry in
            response.sync_status[entry.id].map { $0 != "ok" } == true
        }
        parkRejectedCommands(from: sentCommands, syncStatus: response.sync_status)
        outbox.removeAll { sentUUIDs.contains($0.uuid) }

        if !response.temp_id_mapping.isEmpty {
            lastTempIdMapping = response.temp_id_mapping
            syncedIDs.merge(response.temp_id_mapping) { _, serverID in serverID }
            applyTempIdMapping(response.temp_id_mapping)
        }
        parkDependentOutboxCommands()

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

    private func parkRejectedCommands(
        from sentCommands: [QueuedCommand], syncStatus: [String: String]
    ) {
        let now = Self.nowTimestamp()
        var blockedTempIDs = Set(parkedOutbox.compactMap(\.command.temp_id))
            .subtracting(syncedIDs.keys)
        for queued in sentCommands {
            guard let status = syncStatus[queued.uuid], status != "ok" else { continue }
            let summary = describeCommand(queued.command)
            let dependency = queued.command.referencedTempIDs
                .intersection(blockedTempIDs).sorted().first
            let entry = ParkedMutation(
                command: queued,
                rejectionReason: status,
                commandDescription: summary.description,
                targetTitle: summary.targetTitle,
                parkedAt: now,
                dependsOnParkedTempID: dependency
            )
            parkedOutbox.removeAll { $0.id == entry.id }
            parkedOutbox.append(entry)
            if let tempId = queued.temp_id {
                blockedTempIDs.insert(tempId)
            }
        }
    }

    private func parkDependentOutboxCommands() {
        var blockedTempIDs = Set(parkedOutbox.compactMap(\.command.temp_id))
            .subtracting(syncedIDs.keys)
        guard !blockedTempIDs.isEmpty else { return }
        let now = Self.nowTimestamp()
        var remaining: [QueuedCommand] = []
        for queued in outbox {
            if let dep = queued.command.referencedTempIDs.intersection(blockedTempIDs).sorted()
                .first
            {
                let summary = describeCommand(queued.command)
                let entry = ParkedMutation(
                    command: queued,
                    rejectionReason: "Blocked by rejected creation (\(dep))",
                    commandDescription: summary.description,
                    targetTitle: summary.targetTitle,
                    parkedAt: now,
                    dependsOnParkedTempID: dep
                )
                parkedOutbox.removeAll { $0.id == entry.id }
                parkedOutbox.append(entry)
                if let tempId = queued.temp_id {
                    blockedTempIDs.insert(tempId)
                }
            } else {
                remaining.append(queued)
            }
        }
        outbox = remaining
    }

    // MARK: - Parked Mutation Recovery

    public func retryParkedMutation(id: String) {
        guard let target = parkedOutbox.first(where: { $0.id == id }) else { return }
        let idsToRetry = collectPrerequisiteChain(for: target)
        let selected = parkedOutbox.filter { idsToRetry.contains($0.id) }
        parkedOutbox.removeAll { idsToRetry.contains($0.id) }
        enqueueParkedForRetry(selected)
    }

    public func retryAllParkedMutations() {
        guard !parkedOutbox.isEmpty else { return }
        let all = parkedOutbox
        parkedOutbox.removeAll()
        enqueueParkedForRetry(all)
    }

    public func discardParkedMutation(id: String) {
        guard let target = parkedOutbox.first(where: { $0.id == id }) else { return }
        var discardedIDs: Set<String> = [target.id]
        var discardedTempIDs: Set<String> = []
        if let tempId = target.command.temp_id {
            discardedTempIDs.insert(tempId)
        }
        var changed = true
        while changed {
            changed = false
            for entry in parkedOutbox where !discardedIDs.contains(entry.id) {
                let matchesDep = entry.dependsOnParkedTempID.map { discardedTempIDs.contains($0) }
                let matchesRef = !entry.command.command.referencedTempIDs
                    .isDisjoint(with: discardedTempIDs)
                if matchesDep == true || matchesRef {
                    discardedIDs.insert(entry.id)
                    if let tempId = entry.command.temp_id {
                        discardedTempIDs.insert(tempId)
                    }
                    changed = true
                }
            }
        }
        parkedOutbox.removeAll { discardedIDs.contains($0.id) }
        if parkedOutbox.isEmpty {
            syncError = nil
        }
        schedulePersistence()
    }

    public func discardAllParkedMutations() {
        guard !parkedOutbox.isEmpty else { return }
        parkedOutbox.removeAll()
        syncError = nil
        schedulePersistence()
    }

    private func collectPrerequisiteChain(for target: ParkedMutation) -> Set<String> {
        var collected: Set<String> = [target.id]
        var neededTempIDs = target.command.command.referencedTempIDs
        if let dep = target.dependsOnParkedTempID {
            neededTempIDs.insert(dep)
        }
        var changed = true
        while changed {
            changed = false
            for entry in parkedOutbox where !collected.contains(entry.id) {
                if let tempId = entry.command.temp_id, neededTempIDs.contains(tempId) {
                    collected.insert(entry.id)
                    neededTempIDs.formUnion(entry.command.command.referencedTempIDs)
                    if let dep = entry.dependsOnParkedTempID {
                        neededTempIDs.insert(dep)
                    }
                    changed = true
                }
            }
        }
        return collected
    }

    private func enqueueParkedForRetry(_ entries: [ParkedMutation]) {
        var requeued: [QueuedCommand] = []
        for entry in entries {
            let remapped = entry.command.remapping(ids: syncedIDs)
            let fresh = QueuedCommand(
                uuid: UUID().uuidString,
                temp_id: remapped.temp_id,
                command: remapped.command
            )
            outbox.append(fresh)
            requeued.append(fresh)
        }
        if !requeued.isEmpty {
            replayQueuedOutbox(requeued)
        }
        if parkedOutbox.isEmpty {
            syncError = nil
        }
        schedulePersistence()
    }
}
