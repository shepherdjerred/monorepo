public import Foundation

/// Durable local cache for Apple Watch snapshots and complication envelopes.
///
/// Writes to the shared App Group directory when available and falls back to `UserDefaults`
/// so Watch views, complications, and unit tests remain reliable without SQLite on watchOS.
public struct FacetWatchSnapshotStore: Sendable {
    public static let snapshotFilename = "FacetWatchSnapshot.json"
    public static let defaultsKey = "Facet.watch.snapshot.v1"

    private let directory: URL?
    private let suiteName: String?

    public init(directory: URL? = nil, suiteName: String? = nil) {
        self.directory = directory
        self.suiteName = suiteName
    }

    public func save(_ snapshot: FacetWatchSnapshot) throws {
        let data = try snapshot.encodeData()
        if let directory {
            try FileManager.default.createDirectory(
                at: directory,
                withIntermediateDirectories: true
            )
            let snapshotURL = directory.appendingPathComponent(Self.snapshotFilename)
            try data.write(to: snapshotURL, options: .atomic)
            let envelopeData = try JSONEncoder().encode(snapshot.envelope)
            try FacetWidgetSnapshotStore(directory: directory).write(envelopeData)
        }
        defaults.set(data, forKey: Self.defaultsKey)
    }

    public func load() throws -> FacetWatchSnapshot? {
        if let directory {
            let snapshotURL = directory.appendingPathComponent(Self.snapshotFilename)
            if FileManager.default.fileExists(atPath: snapshotURL.path) {
                let data = try Data(contentsOf: snapshotURL)
                return try FacetWatchSnapshot.decodeData(data)
            }
        }
        guard let data = defaults.data(forKey: Self.defaultsKey) else {
            return nil
        }
        return try FacetWatchSnapshot.decodeData(data)
    }

    public func loadEnvelope() throws -> FacetWidgetEnvelope? {
        if let snapshot = try load() {
            return snapshot.envelope
        }
        if let directory,
            let raw = try FacetWidgetSnapshotStore(directory: directory).read()
        {
            return try JSONDecoder().decode(FacetWidgetEnvelope.self, from: raw)
        }
        return nil
    }

    private var defaults: UserDefaults {
        if let suiteName, let suite = UserDefaults(suiteName: suiteName) {
            return suite
        }
        return .standard
    }
}

/// Applies validated Apple Watch commands to a `FacetLocalStore` on the paired iPhone.
public enum FacetWatchCommandIngestor {
    @MainActor
    @discardableResult
    public static func ingest(
        _ command: FacetWatchCommand,
        into localStore: FacetLocalStore,
        defaultCalendar: ViewerCalendar = ViewerCalendar()
    ) throws -> Bool {
        try command.validate()
        switch command.kind {
        case .completeTask:
            return try ingestComplete(
                command,
                into: localStore,
                defaultCalendar: defaultCalendar
            )
        case .reopenTask:
            return try ingestReopen(command, into: localStore)
        case .quickCapture:
            return try ingestQuickCapture(
                command,
                into: localStore,
                defaultCalendar: defaultCalendar
            )
        }
    }

    @MainActor
    private static func ingestComplete(
        _ command: FacetWatchCommand,
        into localStore: FacetLocalStore,
        defaultCalendar: ViewerCalendar
    ) throws -> Bool {
        guard let rawId = command.taskId else {
            throw FacetWatchTransferError.invalidPayload
        }
        let resolved = localStore.resolvedID(rawId)
        guard let existing = localStore.tasks.first(where: { $0.id == resolved }),
            !existing.is_deleted,
            !existing.completed
        else {
            return false
        }
        let completedAt = ViewerCalendar.parseISO8601(command.at) ?? defaultCalendar.instant
        localStore.completeTask(id: existing.id, at: completedAt)
        return true
    }

    @MainActor
    private static func ingestReopen(
        _ command: FacetWatchCommand,
        into localStore: FacetLocalStore
    ) throws -> Bool {
        guard let rawId = command.taskId else {
            throw FacetWatchTransferError.invalidPayload
        }
        let resolved = localStore.resolvedID(rawId)
        guard let existing = localStore.tasks.first(where: { $0.id == resolved }),
            !existing.is_deleted,
            existing.completed
        else {
            return false
        }
        localStore.uncompleteTask(id: existing.id)
        return true
    }

    @MainActor
    private static func ingestQuickCapture(
        _ command: FacetWatchCommand,
        into localStore: FacetLocalStore,
        defaultCalendar: ViewerCalendar
    ) throws -> Bool {
        guard let rawText = command.rawCaptureText else {
            throw FacetWatchTransferError.invalidPayload
        }
        let captureZone = TimeZone(identifier: command.timezone) ?? defaultCalendar.timeZone
        let captureInstant =
            ViewerCalendar.parseISO8601(command.at)
            ?? ViewerCalendar.date(fromCivil: command.today, timeZone: captureZone)
            ?? defaultCalendar.instant
        let captureCalendar = ViewerCalendar(
            today: command.today,
            timeZone: captureZone,
            instant: captureInstant
        )
        let activeProjects = localStore.projects.filter { !$0.is_deleted && !$0.is_archived }
        let activeSections = localStore.sections.filter { !$0.is_deleted }
        let activeLabels = localStore.labels.filter { !$0.is_deleted }
        let defaultProjectId = activeProjects.first(where: \.is_inbox)?.id ?? ""
        let parsed = FacetQuickCaptureParser.parse(
            rawText,
            projects: activeProjects,
            sections: activeSections,
            labels: activeLabels,
            defaultProjectId: defaultProjectId,
            calendar: captureCalendar
        )
        guard !parsed.isEmpty else { return false }
        _ = localStore.addTask(
            FacetTaskDraft(
                title: parsed.title,
                projectId: parsed.projectId,
                sectionId: parsed.sectionId,
                description: "",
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
        return true
    }
}
