public import Foundation
import SQLite3

/// Errors raised by `FacetSQLiteDatabase`.
public enum FacetSQLiteError: Error, LocalizedError, Sendable, Equatable {
    case appGroupForbidden(String)
    case sqliteFailure(code: Int32, message: String)
    case corruptedPayload(table: String)
    case persistenceBlocked(String)

    public var errorDescription: String? {
        switch self {
        case .appGroupForbidden(let path):
            "SQLite databases cannot reside inside the iOS App Group container (\(path))."
        case .sqliteFailure(let code, let message):
            "SQLite error \(code): \(message)"
        case .corruptedPayload(let table):
            "Corrupted JSON row encountered in local SQLite table '\(table)'."
        case .persistenceBlocked(let reason):
            "Local SQLite saves are blocked to prevent data loss: \(reason)"
        }
    }
}

/// Complete durable snapshot persisted inside `FacetSQLiteDatabase`.
public struct FacetPersistedState: Sendable, Equatable {
    public var tasks: [Task]
    public var projects: [Project]
    public var sections: [Section]
    public var labels: [Label]
    public var filters: [Filter]
    public var voiceNotes: [VoiceNote]
    public var outbox: [QueuedCommand]
    public var parkedOutbox: [ParkedMutation]
    public var tempIdMapping: [String: String]
    public var syncToken: String?

    public init(
        tasks: [Task] = [],
        projects: [Project] = [],
        sections: [Section] = [],
        labels: [Label] = [],
        filters: [Filter] = [],
        voiceNotes: [VoiceNote] = [],
        outbox: [QueuedCommand] = [],
        parkedOutbox: [ParkedMutation] = [],
        tempIdMapping: [String: String] = [:],
        syncToken: String? = nil
    ) {
        self.tasks = tasks
        self.projects = projects
        self.sections = sections
        self.labels = labels
        self.filters = filters
        self.voiceNotes = voiceNotes
        self.outbox = outbox
        self.parkedOutbox = parkedOutbox
        self.tempIdMapping = tempIdMapping
        self.syncToken = syncToken
    }
}

/// Row-level delta for a single entity table.
public struct FacetEntityDelta<Entity: Sendable & Equatable>: Sendable, Equatable {
    public var upserts: [Entity]
    public var deletedIDs: Set<String>
    public var replaceAll: Bool

    public init(
        upserts: [Entity] = [],
        deletedIDs: Set<String> = [],
        replaceAll: Bool = false
    ) {
        self.upserts = upserts
        self.deletedIDs = deletedIDs
        self.replaceAll = replaceAll
    }

    public var isEmpty: Bool {
        !replaceAll && upserts.isEmpty && deletedIDs.isEmpty
    }
}

/// Row-level delta for the FIFO offline outbox table.
public struct FacetOutboxDelta: Sendable, Equatable {
    public var appended: [QueuedCommand]
    public var updated: [QueuedCommand]
    public var deletedUUIDs: Set<String>
    public var replaceAll: Bool
    public var fullOutbox: [QueuedCommand]

    public init(
        appended: [QueuedCommand] = [],
        updated: [QueuedCommand] = [],
        deletedUUIDs: Set<String> = [],
        replaceAll: Bool = false,
        fullOutbox: [QueuedCommand] = []
    ) {
        self.appended = appended
        self.updated = updated
        self.deletedUUIDs = deletedUUIDs
        self.replaceAll = replaceAll
        self.fullOutbox = fullOutbox
    }

    public var isEmpty: Bool {
        !replaceAll && appended.isEmpty && updated.isEmpty && deletedUUIDs.isEmpty
    }
}

/// Row-level delta for the parked rejected-mutations table.
public struct FacetParkedDelta: Sendable, Equatable {
    public var upserts: [ParkedMutation]
    public var deletedIDs: Set<String>
    public var replaceAll: Bool
    public var fullParked: [ParkedMutation]

    public init(
        upserts: [ParkedMutation] = [],
        deletedIDs: Set<String> = [],
        replaceAll: Bool = false,
        fullParked: [ParkedMutation] = []
    ) {
        self.upserts = upserts
        self.deletedIDs = deletedIDs
        self.replaceAll = replaceAll
        self.fullParked = fullParked
    }

    public var isEmpty: Bool {
        !replaceAll && upserts.isEmpty && deletedIDs.isEmpty
    }
}

/// Incremental persistence delta committed atomically in a single SQLite transaction.
public struct FacetPersistenceDelta: Sendable, Equatable {
    public var tasks = FacetEntityDelta<Task>()
    public var projects = FacetEntityDelta<Project>()
    public var sections = FacetEntityDelta<Section>()
    public var labels = FacetEntityDelta<Label>()
    public var filters = FacetEntityDelta<Filter>()
    public var voiceNotes = FacetEntityDelta<VoiceNote>()
    public var outbox = FacetOutboxDelta()
    public var parked = FacetParkedDelta()
    public var tempIdMappingUpserts: [String: String] = [:]
    public var clearTempIdMapping: Bool = false
    public var syncTokenChanged: Bool = false
    public var syncToken: String?

    public init() {}

    public var isEmpty: Bool {
        tasks.isEmpty && projects.isEmpty && sections.isEmpty && labels.isEmpty && filters.isEmpty
            && voiceNotes.isEmpty && outbox.isEmpty && parked.isEmpty
            && tempIdMappingUpserts.isEmpty
            && !clearTempIdMapping && !syncTokenChanged
    }
}

/// App-private SQLite3 persistence actor for all Facet resources, offline outbox, and sync token.
@safe
public actor FacetSQLiteDatabase {
    internal static let syncTokenMetaKey = "sync_token"

    public nonisolated let databasePath: String
    private var dbAddress: Int
    private var newestRevision: UInt64 = 0

    public init(fileURL: URL) throws {
        let standardized = fileURL.standardizedFileURL.resolvingSymlinksInPath().path
        if standardized.contains("group.com.tasksforobsidian") {
            throw FacetSQLiteError.appGroupForbidden(standardized)
        }
        let parent = fileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
        self.databasePath = fileURL.path
        let handle = try unsafe Self.openConnection(at: fileURL.path, inMemory: false)
        self.dbAddress = Int(bitPattern: handle)
    }

    public init(inMemoryNamed _: String = ":memory:") throws {
        self.databasePath = ":memory:"
        let handle = try unsafe Self.openConnection(at: ":memory:", inMemory: true)
        self.dbAddress = Int(bitPattern: handle)
    }

    deinit {
        if dbAddress != 0, let pointer = unsafe OpaquePointer(bitPattern: dbAddress) {
            _ = unsafe sqlite3_close_v2(pointer)
        }
    }

    public func close() {
        if dbAddress != 0, let pointer = unsafe OpaquePointer(bitPattern: dbAddress) {
            dbAddress = 0
            _ = unsafe sqlite3_close_v2(pointer)
        }
    }

    public func schemaVersion() throws -> Int32 {
        let handle = try unsafe requireHandle()
        return try unsafe Self.readUserVersion(from: handle)
    }

    public func totalChangeCount() throws -> Int {
        let handle = try unsafe requireHandle()
        return Int(unsafe sqlite3_total_changes(handle))
    }

    /// Creates a backup copy of a file-backed database (plus WAL/SHM sidecars) for corruption recovery.
    public func quarantineBackupCopy() throws -> URL? {
        guard databasePath != ":memory:" else { return nil }
        let sourceURL = URL(fileURLWithPath: databasePath)
        return try Self.copyDatabaseToQuarantine(at: sourceURL)
    }

    public static func moveDatabaseAside(at fileURL: URL) throws -> URL? {
        let fileManager = FileManager.default
        guard fileManager.fileExists(atPath: fileURL.path) else { return nil }
        let destination = quarantineURL(for: fileURL)
        try fileManager.moveItem(at: fileURL, to: destination)
        for suffix in ["-wal", "-shm"] {
            let sidecar = URL(fileURLWithPath: fileURL.path + suffix)
            if fileManager.fileExists(atPath: sidecar.path) {
                let sidecarDest = URL(fileURLWithPath: destination.path + suffix)
                try fileManager.moveItem(at: sidecar, to: sidecarDest)
            }
        }
        return destination
    }

    private static func copyDatabaseToQuarantine(at fileURL: URL) throws -> URL? {
        let fileManager = FileManager.default
        guard fileManager.fileExists(atPath: fileURL.path) else { return nil }
        let destination = quarantineURL(for: fileURL)
        try fileManager.copyItem(at: fileURL, to: destination)
        for suffix in ["-wal", "-shm"] {
            let sidecar = URL(fileURLWithPath: fileURL.path + suffix)
            if fileManager.fileExists(atPath: sidecar.path) {
                let sidecarDest = URL(fileURLWithPath: destination.path + suffix)
                try fileManager.copyItem(at: sidecar, to: sidecarDest)
            }
        }
        return destination
    }

    private static func quarantineURL(for fileURL: URL) -> URL {
        let stamp = Int(Date().timeIntervalSince1970)
        let suffix = UUID().uuidString.prefix(8).lowercased()
        let stem = fileURL.deletingPathExtension().lastPathComponent
        let ext = fileURL.pathExtension.isEmpty ? "sqlite3" : fileURL.pathExtension
        let name = "\(stem).corrupt-\(stamp)-\(suffix).\(ext)"
        return fileURL.deletingLastPathComponent().appendingPathComponent(name)
    }

    public static func defaultDatabaseURL(folderName: String = "Facet") throws -> URL {
        let appSupport = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let directory = appSupport.appendingPathComponent(folderName, isDirectory: true)
        if directory.standardizedFileURL.path.contains("group.com.tasksforobsidian") {
            throw FacetSQLiteError.appGroupForbidden(directory.path)
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent("facet-sync.sqlite3")
    }

    public func loadState() throws -> FacetPersistedState {
        let handle = try unsafe requireHandle()
        let decoder = JSONDecoder()
        return try unsafe FacetPersistedState(
            tasks: Self.readEntities(
                from: handle, sql: "SELECT payload FROM tasks ORDER BY child_order ASC, id ASC;",
                table: "tasks", decoder: decoder
            ),
            projects: Self.readEntities(
                from: handle, sql: "SELECT payload FROM projects ORDER BY child_order ASC, id ASC;",
                table: "projects", decoder: decoder
            ),
            sections: Self.readEntities(
                from: handle,
                sql: "SELECT payload FROM sections ORDER BY section_order ASC, id ASC;",
                table: "sections", decoder: decoder
            ),
            labels: Self.readEntities(
                from: handle, sql: "SELECT payload FROM labels ORDER BY item_order ASC, id ASC;",
                table: "labels", decoder: decoder
            ),
            filters: Self.readEntities(
                from: handle, sql: "SELECT payload FROM filters ORDER BY item_order ASC, id ASC;",
                table: "filters", decoder: decoder
            ),
            voiceNotes: Self.readBlobEntities(
                from: handle,
                sql: "SELECT payload FROM voice_notes ORDER BY recorded_at DESC, id ASC;",
                table: "voice_notes", decoder: decoder
            ),
            outbox: Self.readEntities(
                from: handle, sql: "SELECT payload FROM outbox ORDER BY seq ASC;",
                table: "outbox", decoder: decoder
            ),
            parkedOutbox: Self.readEntities(
                from: handle, sql: "SELECT payload FROM parked_mutations ORDER BY seq ASC;",
                table: "parked_mutations", decoder: decoder
            ),
            tempIdMapping: Self.readTempIdMapping(from: handle),
            syncToken: Self.readMetaValue(from: handle, key: Self.syncTokenMetaKey)
        )
    }

    public func saveIfNewest(revision: UInt64, state: FacetPersistedState) throws {
        guard revision >= newestRevision else { return }
        try saveState(state)
        newestRevision = revision
    }

    public func saveIfNewest(revision: UInt64, delta: FacetPersistenceDelta) throws {
        guard revision >= newestRevision else { return }
        if !delta.isEmpty {
            try saveDelta(delta)
        }
        newestRevision = revision
    }

    public func saveState(_ state: FacetPersistedState) throws {
        let handle = try unsafe requireHandle()
        let encoder = JSONEncoder()
        try unsafe Self.execute(on: handle, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            try unsafe Self.writeAllTables(on: handle, state: state, encoder: encoder)
            try unsafe Self.execute(on: handle, sql: "COMMIT TRANSACTION;")
        } catch {
            _ = Result { try unsafe Self.execute(on: handle, sql: "ROLLBACK TRANSACTION;") }
            throw error
        }
    }

    public func saveDelta(_ delta: FacetPersistenceDelta) throws {
        guard !delta.isEmpty else { return }
        let handle = try unsafe requireHandle()
        let encoder = JSONEncoder()
        try unsafe Self.execute(on: handle, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            try unsafe Self.writeDelta(on: handle, delta: delta, encoder: encoder)
            try unsafe Self.execute(on: handle, sql: "COMMIT TRANSACTION;")
        } catch {
            _ = Result { try unsafe Self.execute(on: handle, sql: "ROLLBACK TRANSACTION;") }
            throw error
        }
    }

    @unsafe
    private func requireHandle() throws -> OpaquePointer {
        guard dbAddress != 0, let handle = unsafe OpaquePointer(bitPattern: dbAddress) else {
            throw FacetSQLiteError.sqliteFailure(code: SQLITE_MISUSE, message: "Database closed")
        }
        return unsafe handle
    }
}
