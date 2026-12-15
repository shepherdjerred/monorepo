import Foundation
import SQLite3
import Synchronization
import TaskNotesFacetUI
import TaskNotesTestSupport
import Testing

@testable import TaskNotesKit

@Suite("Facet Persistence Safety, Incremental SQLite, Keychain, Close Flush & Siri")
struct FacetPersistenceAndHostReliabilityTests {
    @Test("Failed SQLite load blocks overwriting DB, preserves outbox, and quarantines a backup")
    @MainActor
    func failedLoadBlocksOverwriteAndQuarantines() async throws {
        let scratch = try TemporaryDirectory()
        let dbURL = scratch.url.appending(path: "corrupt.sqlite3")
        let seededDB = try FacetSQLiteDatabase(fileURL: dbURL)
        let seedStore = FacetLocalStore(database: seededDB)
        _ = seedStore.addTask(title: "Keep me safe", projectId: "proj-1")
        try await seedStore.flushPersistence()
        await seededDB.close()

        // Inject a corrupted JSON row directly into the tasks table.
        var rawHandle: OpaquePointer?
        try #require(unsafe sqlite3_open(dbURL.path, &rawHandle) == SQLITE_OK)
        guard let handle = unsafe rawHandle else {
            Issue.record("Expected SQLite handle")
            return
        }
        let corruptSQL =
            "INSERT INTO tasks (id, child_order, payload) VALUES ('bad-row', 99, '{not-json');"
        try #require(unsafe sqlite3_exec(handle, corruptSQL, nil, nil, nil) == SQLITE_OK)
        _ = unsafe sqlite3_close_v2(handle)

        let reopenedDB = try FacetSQLiteDatabase(fileURL: dbURL)
        let store = FacetLocalStore(database: reopenedDB)
        await #expect(throws: FacetSQLiteError.corruptedPayload(table: "tasks")) {
            try await store.load()
        }
        #expect(store.isPersistenceBlocked == true)
        let quarantinePath = try #require(store.quarantinedDatabasePath)
        #expect(FileManager.default.fileExists(atPath: quarantinePath))

        // Attempting to add and flush MUST NOT overwrite the original SQLite outbox.
        _ = store.addTask(title: "Should not overwrite", projectId: "proj-1")
        await #expect(throws: FacetSQLiteError.self) {
            try await store.flushPersistence()
        }
        await reopenedDB.close()

        // Repair the bad row directly and confirm the original outbox command survived intact.
        var verifyHandle: OpaquePointer?
        try #require(unsafe sqlite3_open(dbURL.path, &verifyHandle) == SQLITE_OK)
        guard let inspect = unsafe verifyHandle else {
            Issue.record("Expected SQLite handle for inspection")
            return
        }
        try #require(
            unsafe sqlite3_exec(inspect, "DELETE FROM tasks WHERE id = 'bad-row';", nil, nil, nil)
                == SQLITE_OK)
        _ = unsafe sqlite3_close_v2(inspect)

        let recoveredDB = try FacetSQLiteDatabase(fileURL: dbURL)
        let verifiedState = try await recoveredDB.loadState()
        #expect(verifiedState.outbox.count == 1)
        #expect(verifiedState.tasks.map(\.title) == ["Keep me safe"])
        await recoveredDB.close()
    }

    @Test(
        "Incremental SQLite upserts touch only dirty rows and persist temp_id_mapping across boot")
    @MainActor
    func incrementalUpsertsAndPersistedTempIDMapping() async throws {
        let scratch = try TemporaryDirectory()
        let dbURL = scratch.url.appending(path: "incremental.sqlite3")
        let db = try FacetSQLiteDatabase(fileURL: dbURL)
        #expect(try await db.schemaVersion() == 2)

        let store = FacetLocalStore(database: db)
        var createdTasks: [Task] = []
        for idx in 0..<30 {
            createdTasks.append(store.addTask(title: "Task \(idx)", projectId: "proj-1"))
        }
        try await store.flushPersistence()
        let changesBefore = try await db.totalChangeCount()

        store.updateTask(
            id: createdTasks[0].id,
            patch: FacetTaskPatch(title: "Task 0 updated")
        )
        try await store.flushPersistence()
        let changesAfter = try await db.totalChangeCount()
        // Updating 1 task out of 30 should touch only the 1 task row + 1 outbox row (<= 3),
        // never O(N) full-table delete + 30 re-inserts (60+ changes).
        #expect(changesAfter - changesBefore <= 3)

        // Persist temp_id_mapping and verify resolution across relaunch.
        let tempID = createdTasks[0].id
        store.syncedIDs[tempID] = "srv-task-0"
        try await store.flushPersistence()
        await db.close()

        let relaunchedDB = try FacetSQLiteDatabase(fileURL: dbURL)
        let relaunched = FacetLocalStore(database: relaunchedDB)
        try await relaunched.load()
        #expect(relaunched.resolvedID(tempID) == "srv-task-0")
        #expect(relaunched.tasks.first(where: { $0.id == tempID })?.title == "Task 0 updated")
        await relaunchedDB.close()
    }

    @Test("flushBeforeClose bounds offline sync timeout and keeps SQLite outbox durable")
    @MainActor
    func flushBeforeCloseBoundsTimeout() async throws {
        let scratch = try TemporaryDirectory()
        let dbURL = scratch.url.appending(path: "close-flush.sqlite3")
        let db = try FacetSQLiteDatabase(fileURL: dbURL)
        let localStore = FacetLocalStore(database: db)
        _ = localStore.addTask(title: "Offline edit before quit", projectId: "proj-1")

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [HangingURLProtocol.self]
        let suiteName = "red.sjer.facet.close.tests.\(UUID().uuidString)"
        let serverConfig = FacetServerConfiguration(suiteName: suiteName)
        _ = try serverConfig.setBaseURLString("https://offline.test")
        let store = FacetStore(
            localStore: localStore,
            tokenStore: InMemoryTokenStore(token: "secret-tok"),
            serverConfig: serverConfig,
            urlSession: URLSession(configuration: config),
            isIsolatedLaunch: true
        )

        let started = ContinuousClock.now
        let completed = await store.flushBeforeClose(timeout: .milliseconds(250))
        let elapsed = started.duration(to: .now)
        #expect(completed == true)
        #expect(elapsed < .seconds(10))

        // Outbox remains durably persisted in SQLite.
        let persisted = try await db.loadState()
        #expect(persisted.outbox.count == 1)
        await db.close()
    }

    @Test("Siri captures parse against stored date/timezone and quarantine poison JSON files")
    @MainActor
    func siriCaptureUsesStoredDateAndQuarantinesPoisonFile() async throws {
        let scratch = try TemporaryDirectory()
        let queueDir = scratch.url.appending(path: "FacetIntentActions")
        let queue = try FacetIntentQueue(directory: queueDir)

        // Write a corrupt poison file that sorts before the valid capture.
        let poisonURL = queueDir.appending(path: "captures/0000-poison.json")
        try Data("not valid json".utf8).write(to: poisonURL)

        let captureZone = try #require(TimeZone(identifier: "America/New_York"))
        let captureInstant = try #require(ViewerCalendar.parseISO8601("2026-06-15T14:00:00Z"))
        _ = try queue.enqueue(
            title: "File quarterly taxes tomorrow",
            at: captureInstant,
            timeZone: captureZone
        )

        // Store is currently in a later day and different timezone.
        let laterZone = try #require(TimeZone(identifier: "Europe/London"))
        let laterInstant = try #require(ViewerCalendar.parseISO8601("2026-06-20T09:00:00Z"))
        let store = FacetStore(
            localStore: FacetLocalStore(),
            tokenStore: InMemoryTokenStore(),
            calendar: ViewerCalendar(
                today: "2026-06-20", timeZone: laterZone, instant: laterInstant),
            isIsolatedLaunch: true
        )

        await store.processIntentCaptures(queue)

        let quarantined = try queue.quarantinedFiles()
        #expect(quarantined.count == 1)
        #expect(try queue.pending().isEmpty)
        let added = try #require(store.localStore.tasks.first)
        #expect(added.title == "File quarterly taxes")
        // Tomorrow relative to stored 2026-06-15 (America/New_York), NOT current 2026-06-20.
        #expect(added.due_date == "2026-06-16")
    }

    @Test(
        "KeychainTokenStore migrates legacy login item, caches in memory, and falls back on missing entitlement"
    )
    func keychainDataProtectionMigrationCacheAndFallback() {
        let mock = MockKeychainBackend(legacyValue: "legacy-secret")
        let store = KeychainTokenStore(
            service: "test.service",
            backend: mock,
            usesLegacyMigration: true
        )

        #expect(store.token() == .success("legacy-secret"))
        // Migrated to Data Protection and deleted legacy copy.
        #expect(mock.value(in: .dataProtection) == "legacy-secret")
        #expect(mock.value(in: .legacyLogin) == nil)

        // Second read uses in-memory cache with zero additional Keychain reads.
        let readsAfterFirst = mock.readCount()
        #expect(store.token() == .success("legacy-secret"))
        #expect(mock.readCount() == readsAfterFirst)

        // Unsigned CLI runner fallback when Data Protection returns errSecMissingEntitlement.
        let unsignedMock = MockKeychainBackend(
            legacyValue: "cli-token",
            dataProtectionError: errSecMissingEntitlement
        )
        let unsignedStore = KeychainTokenStore(
            service: "test.service",
            backend: unsignedMock,
            usesLegacyMigration: true
        )
        #expect(unsignedStore.token() == .success("cli-token"))
        #expect(unsignedStore.setToken("updated-cli") == nil)
        #expect(unsignedMock.value(in: .legacyLogin) == "updated-cli")
    }

    @Test(
        "Server switch guards unsynced outbox and backoff skips 401/403 while retrying 5xx/network")
    @MainActor
    func serverSwitchGuardAndBackoffPolicy() async throws {
        let suiteName = "red.sjer.facet.switch.tests.\(UUID().uuidString)"
        let config = FacetServerConfiguration(suiteName: suiteName)
        _ = try config.setBaseURLString("https://server-a.test")

        let local = FacetLocalStore()
        _ = local.addTask(title: "Unsynced task", projectId: "proj-1")
        let store = FacetStore(
            localStore: local,
            tokenStore: InMemoryTokenStore(),
            serverConfig: config,
            isIsolatedLaunch: true
        )

        #expect(store.requiresServerSwitchConfirmation(for: "https://server-b.test") == true)
        let blocked = await store.saveConnection(
            urlString: "https://server-b.test",
            apiToken: "",
            discardUnsyncedChanges: false
        )
        #expect(blocked == false)
        #expect(store.localStore.outbox.count == 1)
        #expect(store.serverURLString == "https://server-a.test")

        let switched = await store.saveConnection(
            urlString: "https://server-b.test",
            apiToken: "",
            discardUnsyncedChanges: true
        )
        #expect(switched == true)
        #expect(store.localStore.tasks.isEmpty)
        #expect(store.localStore.outbox.isEmpty)
        #expect(store.serverURLString == "https://server-b.test")

        // Backoff error classification
        #expect(
            FacetStore.isRetryableSyncError(
                FacetAPIError.badServerResponse(statusCode: 401, body: "Unauthorized")) == false)
        #expect(
            FacetStore.isRetryableSyncError(
                FacetAPIError.badServerResponse(statusCode: 403, body: "Forbidden")) == false)
        #expect(
            FacetStore.isRetryableSyncError(
                FacetAPIError.badServerResponse(statusCode: 503, body: "Down")) == true)
        #expect(FacetStore.isRetryableSyncError(URLError(.notConnectedToInternet)) == true)
        #expect(FacetStore.backoffDelay(forAttempt: 1) == .seconds(2))
        #expect(FacetStore.backoffDelay(forAttempt: 10) == .seconds(60))
    }
}

private final class HangingURLProtocol: URLProtocol {
    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {}
    override func stopLoading() {}
}

private final class MockKeychainBackend: FacetKeychainBackend {
    private struct Storage: Sendable {
        var dataProtection: Data?
        var legacyLogin: Data?
        var reads: Int = 0
        var dataProtectionError: OSStatus?
    }

    private let storage: Mutex<Storage>

    init(legacyValue: String? = nil, dataProtectionError: OSStatus? = nil) {
        storage = Mutex(
            Storage(
                dataProtection: nil,
                legacyLogin: legacyValue?.data(using: .utf8),
                dataProtectionError: dataProtectionError
            ))
    }

    func value(in partition: KeychainPartition) -> String? {
        storage.withLock { current in
            let raw = partition == .dataProtection ? current.dataProtection : current.legacyLogin
            return raw.flatMap { String(data: $0, encoding: .utf8) }
        }
    }

    func readCount() -> Int {
        storage.withLock { $0.reads }
    }

    func read(service: String, account: String, partition: KeychainPartition) -> KeychainReadResult
    {
        storage.withLock { current in
            current.reads += 1
            if partition == .dataProtection, let err = current.dataProtectionError {
                return KeychainReadResult(status: err, data: nil)
            }
            let raw = partition == .dataProtection ? current.dataProtection : current.legacyLogin
            guard let raw else {
                return KeychainReadResult(status: errSecItemNotFound, data: nil)
            }
            return KeychainReadResult(status: errSecSuccess, data: raw)
        }
    }

    func write(
        data: Data, service: String, account: String, partition: KeychainPartition
    ) -> OSStatus {
        storage.withLock { current in
            if partition == .dataProtection, let err = current.dataProtectionError {
                return err
            }
            if partition == .dataProtection {
                current.dataProtection = data
            } else {
                current.legacyLogin = data
            }
            return errSecSuccess
        }
    }

    func delete(service: String, account: String, partition: KeychainPartition) -> OSStatus {
        storage.withLock { current in
            if partition == .dataProtection, let err = current.dataProtectionError {
                return err
            }
            if partition == .dataProtection {
                let existed = current.dataProtection != nil
                current.dataProtection = nil
                return existed ? errSecSuccess : errSecItemNotFound
            }
            let existed = current.legacyLogin != nil
            current.legacyLogin = nil
            return existed ? errSecSuccess : errSecItemNotFound
        }
    }
}
