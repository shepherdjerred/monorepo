public import Foundation
import OSLog
public import TaskNotesKit

extension FacetStore {
    // MARK: - Startup & Teardown

    public func start() async {
        if let existing = startupTask {
            await existing.value
            return
        }
        let task = _Concurrency.Task { @MainActor in
            do {
                try await localStore.load()
                #if DEBUG
                    if isIsolatedLaunch
                        && CommandLine.arguments.contains("--facet-personal-workspace-fixture")
                        && localStore.projects.isEmpty && localStore.tasks.isEmpty
                    {
                        seedPersonalWorkspaceFixture()
                    }
                #endif
            } catch {
                errorBanner = error.localizedDescription
            }
            if !isIsolatedLaunch {
                await FacetRetiredNotifications.clearIfNeeded()
            }
            bumpRevision()
            refreshTokenPresence()
            refreshPendingVoiceNoteUploads()

            #if os(macOS)
                do {
                    if let smoke = try FacetReleaseSmokeConfiguration.launch() {
                        try smoke.recordStartup()
                    }
                } catch {
                    Self.logger.error(
                        "Release smoke receipt failed: \(error.localizedDescription, privacy: .public)"
                    )
                }
            #endif

            if !isPersistenceDegraded && hasConfiguredToken
                && (!isIsolatedLaunch || serverURLString != "http://127.0.0.1:1")
            {
                await syncNow()
            }
        }
        startupTask = task
        await task.value
    }

    /// Quarantines a corrupted database file, opens a clean SQLite database, and resyncs.
    public func recoverFromCorruptedDatabase() async {
        guard canRecoverCorruptedDatabase else { return }
        if let existing = localStore.database {
            await existing.close()
        }
        do {
            let dbURL = try FacetSQLiteDatabase.defaultDatabaseURL(folderName: databaseFolderName)
            _ = try FacetSQLiteDatabase.moveDatabaseAside(at: dbURL)
            let freshDB = try FacetSQLiteDatabase(fileURL: dbURL)
            localStore.attachRecoveredDatabase(freshDB)
            errorBanner = nil
            bumpRevision()
            if hasConfiguredToken {
                await syncNow()
            }
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    public func runBackgroundSync() async -> Bool {
        await start()
        guard !isPersistenceDegraded, let client = makeAPIClient() else { return false }
        do {
            try await localStore.sync(client: client)
            resolveProjectPreferences()
        } catch {
            return false
        }
        bumpRevision()
        return localStore.lastError == nil
    }

    public func flushBeforeClose(timeout: Duration = .milliseconds(2_500)) async -> Bool {
        if !isPersistenceDegraded {
            do {
                try await localStore.flushPersistence()
            } catch {
                errorBanner = error.localizedDescription
            }
        }
        if !isPersistenceDegraded, !localStore.outbox.isEmpty,
            let closeClient = makeCloseSyncClient(timeout: timeout)
        {
            let syncTask = _Concurrency.Task { @MainActor in
                do {
                    try await localStore.sync(client: closeClient)
                    resolveProjectPreferences()
                } catch {
                    // Retain offline outbox in SQLite so closing never hangs.
                }
            }
            await Self.waitForCloseSync(syncTask, timeout: timeout) {
                closeClient.session.invalidateAndCancel()
                syncTask.cancel()
            }
            closeClient.session.finishTasksAndInvalidate()
        }
        if !isPersistenceDegraded {
            do {
                try await localStore.flushPersistence()
            } catch {
                errorBanner = error.localizedDescription
            }
        }
        return true
    }

    private func makeCloseSyncClient(timeout: Duration) -> FacetAPIClient? {
        guard let base = makeAPIClient() else { return nil }
        let seconds = max(
            0.1,
            Double(timeout.components.seconds)
                + Double(timeout.components.attoseconds) / 1_000_000_000_000_000_000.0
        )
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = seconds
        config.timeoutIntervalForResource = seconds
        config.waitsForConnectivity = false
        config.protocolClasses = urlSession.configuration.protocolClasses
        let closeSession = URLSession(configuration: config)
        return FacetAPIClient(
            baseURL: base.baseURL,
            authToken: base.authToken,
            session: closeSession
        )
    }

    private static func waitForCloseSync(
        _ work: _Concurrency.Task<Void, Never>,
        timeout: Duration,
        onTimeout: @escaping @MainActor () -> Void
    ) async {
        await withCheckedContinuation { continuation in
            var resumed = false
            let resumeOnce: @MainActor () -> Void = {
                guard !resumed else { return }
                resumed = true
                continuation.resume()
            }
            let timer = _Concurrency.Task { @MainActor in
                do {
                    try await _Concurrency.Task.sleep(for: timeout)
                    onTimeout()
                    resumeOnce()
                } catch {
                    // Cancelled because work completed before timeout.
                }
            }
            _Concurrency.Task { @MainActor in
                await work.value
                timer.cancel()
                resumeOnce()
            }
        }
    }

    // MARK: - Undo Toast & Sensory Cues

    public var canUndo: Bool { localStore.canUndo }

    public func undoLast() {
        guard let undone = localStore.undoLast() else { return }
        completionRows = completionRows.filter { $0.value.receipt != undone.id }
        clearUndoToastState()
        feedback.trigger(.undone)
        scheduleAutoSync()
    }

    internal func undoAction(for receipt: String?) {
        guard let receipt, receipt == localStore.latestUndoEntry?.id else { return }
        undoLast()
    }

    public func dismissUndoToast() {
        clearUndoToastState()
    }

    public func setUndoToastHovered(_ hovered: Bool) {
        guard undoToastHovered != hovered else { return }
        undoToastHovered = hovered
        updateUndoCountdownPauseState()
    }

    public func setUndoToastVoiceOverRunning(_ running: Bool) {
        guard undoToastVoiceOverActive != running else { return }
        undoToastVoiceOverActive = running
        updateUndoCountdownPauseState()
    }

    internal func presentUndoToast(_ message: String) {
        toastReceiptID = localStore.latestUndoEntry?.id
        undoToastMessage = message
        undoDismissTask?.cancel()
        undoDismissTask = nil
        undoCountdownRemaining = undoToastDuration
        undoCountdownStartedAt = nil
        startUndoCountdownIfNeeded()
    }

    private func clearUndoToastState() {
        undoToastMessage = nil
        undoDismissTask?.cancel()
        undoDismissTask = nil
        undoCountdownRemaining = .zero
        undoCountdownStartedAt = nil
        undoToastHovered = false
    }

    private func updateUndoCountdownPauseState() {
        guard undoToastMessage != nil else {
            undoDismissTask?.cancel()
            undoDismissTask = nil
            undoCountdownStartedAt = nil
            return
        }
        if isUndoToastCountdownPaused {
            pauseUndoCountdown()
        } else {
            startUndoCountdownIfNeeded()
        }
    }

    private func pauseUndoCountdown() {
        if let started = undoCountdownStartedAt {
            let elapsed = started.duration(to: .now)
            undoCountdownRemaining =
                undoCountdownRemaining > elapsed ? undoCountdownRemaining - elapsed : .zero
            undoCountdownStartedAt = nil
        }
        undoDismissTask?.cancel()
        undoDismissTask = nil
    }

    private func startUndoCountdownIfNeeded() {
        guard undoToastMessage != nil, !isUndoToastCountdownPaused, undoDismissTask == nil else {
            return
        }
        guard undoCountdownRemaining > .zero else {
            clearUndoToastState()
            return
        }
        let remaining = undoCountdownRemaining
        undoCountdownStartedAt = .now
        undoDismissTask = _Concurrency.Task { @MainActor [weak self] in
            do {
                try await _Concurrency.Task.sleep(for: remaining)
                guard let self, !_Concurrency.Task.isCancelled else { return }
                self.clearUndoToastState()
            } catch {
                // Cancelled by pause, newer toast, or explicit dismissal.
            }
        }
    }

    // MARK: - Deep Links, Widget & App Intents

    public func handleURL(_ url: URL) {
        defaultWindowModel.handleURL(url)
    }

    public func processIntentCaptures(_ queue: FacetIntentQueue) async {
        var didMutate = false
        defer {
            if didMutate {
                scheduleAutoSync()
            }
        }
        do {
            let drained = try queue.pending()
            let completions = try queue.pendingCompletions()
            guard !drained.isEmpty || !completions.isEmpty else { return }
            let defaultProject = inboxProject?.id ?? ""
            for item in drained {
                try queue.acknowledge(id: item.id)
                ingestIntentCapture(item, defaultProject: defaultProject)
                didMutate = true
            }
            var completedTaskIDs: Set<String> = []
            for completion in completions {
                try queue.acknowledgeCompletion(id: completion.id)
                guard completedTaskIDs.insert(completion.taskId).inserted else { continue }
                if let current = task(for: completion.taskId), !current.completed {
                    let completedAt =
                        ViewerCalendar.parseISO8601(completion.at) ?? calendar.instant
                    localStore.completeTask(id: current.id, at: completedAt)
                    didMutate = true
                }
            }
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    private func ingestIntentCapture(_ item: FacetIntentCapture, defaultProject: String) {
        let captureZone = TimeZone(identifier: item.timezone) ?? calendar.timeZone
        let captureInstant =
            ViewerCalendar.parseISO8601(item.at)
            ?? ViewerCalendar.date(fromCivil: item.today, timeZone: captureZone)
            ?? calendar.instant
        let captureCalendar = ViewerCalendar(
            today: item.today,
            timeZone: captureZone,
            instant: captureInstant
        )
        let parsed = FacetQuickCaptureParser.parse(
            item.title,
            projects: activeProjects,
            sections: activeSections,
            labels: activeLabels,
            defaultProjectId: defaultProject,
            calendar: captureCalendar
        )
        guard !parsed.isEmpty else { return }
        let cleanDescription = (item.description ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        _ = localStore.addTask(
            FacetTaskDraft(
                title: parsed.title,
                projectId: parsed.projectId,
                sectionId: parsed.sectionId,
                description: cleanDescription,
                priority: parsed.priority,
                dueDate: parsed.dueDate,
                dueDatetime: parsed.dueDatetime,
                dueTimezone: parsed.dueTimezone,
                dueString: parsed.dueString,
                deadline: parsed.deadline,
                recurrenceBasis: parsed.recurrenceBasis,
                recurrenceRule: parsed.recurrenceRule,
                labelIds: parsed.labelIds
            )
        )
    }

    public func widgetEnvelope() -> Data? {
        do {
            return try FacetWidgetProjection.encodeEnvelope(
                tasks: localStore.tasks,
                projects: localStore.projects,
                now: calendar.instant,
                viewerTimeZone: calendar.timeZone
            )
        } catch {
            Self.logger.error(
                "Widget projection failed: \(error.localizedDescription, privacy: .public)"
            )
            return nil
        }
    }

    public func watchSnapshot() -> FacetWatchSnapshot {
        FacetWatchSnapshot.build(
            tasks: localStore.tasks,
            projects: localStore.projects,
            labels: localStore.labels,
            now: calendar.instant,
            viewerTimeZone: calendar.timeZone
        )
    }

    @discardableResult
    public func processWatchCommand(_ command: FacetWatchCommand) -> Bool {
        do {
            let applied = try FacetWatchCommandIngestor.ingest(
                command,
                into: localStore,
                defaultCalendar: calendar
            )
            if applied {
                bumpRevision()
                scheduleAutoSync()
            }
            return applied
        } catch {
            errorBanner = error.localizedDescription
            return false
        }
    }

    public func reportNativeFailure(_ error: any Error) {
        errorBanner = error.localizedDescription
        if !isIsolatedLaunch {
            TaskNotesErrorReporting.reportFailure(operation: "native.failure", error: error)
        }
    }
}
