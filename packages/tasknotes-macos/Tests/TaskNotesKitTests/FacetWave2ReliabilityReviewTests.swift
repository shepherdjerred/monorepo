import Foundation
import SQLite3
import Synchronization
import TaskNotesTestSupport
import Testing

@testable import TaskNotesFacetUI
@testable import TaskNotesKit

@Suite("Facet Wave 2 Review Reliability Fixes")
struct FacetWave2ReliabilityReviewTests {
    @Test("Sync runner clears activeSyncTask before completion so back-to-back syncs never drop")
    @MainActor
    func syncRunnerClearsActiveTaskBeforeExit() async throws {
        let store = FacetLocalStore()
        let releaseFirst = DispatchSemaphore(value: 0)
        let firstCount = Mutex(0)
        let secondCount = Mutex(0)

        let firstClient = FacetAPIClient(
            baseURL: URL(string: "https://race-1.test")!,
            authToken: "tok",
            session: makeReviewStubSession { request in
                firstCount.withLock { $0 += 1 }
                _ = releaseFirst.wait(timeout: .now() + 5)
                return try makeEmptySyncHTTPResponse(for: request, token: "seq:1")
            }
        )
        let secondClient = FacetAPIClient(
            baseURL: URL(string: "https://race-2.test")!,
            authToken: "tok",
            session: makeReviewStubSession { request in
                secondCount.withLock { $0 += 1 }
                return try makeEmptySyncHTTPResponse(for: request, token: "seq:2")
            }
        )

        let firstCall = _Concurrency.Task { @MainActor in
            try await store.sync(client: firstClient)
        }
        try await waitUntil { store.activeSyncTask != nil && firstCount.withLock { $0 } == 1 }
        let runner = try #require(store.activeSyncTask)
        releaseFirst.signal()

        // The instant the runner finishes, activeSyncTask and isSyncing must already be cleared
        // on @MainActor before the outer sync(client:) continuation runs.
        try await runner.value
        #expect(store.isSyncing == false)
        #expect(store.activeSyncTask == nil)

        try await store.sync(client: secondClient)
        try await firstCall.value

        #expect(firstCount.withLock { $0 } == 1)
        #expect(secondCount.withLock { $0 } == 1)
        #expect(store.syncToken == "seq:2")
        #expect(store.isSyncing == false)
        #expect(store.activeSyncTask == nil)
    }

    @Test("resetForServerSwitch preserves in-memory and durable state when SQLite flush fails")
    @MainActor
    func resetForServerSwitchPreservesStateOnSQLiteFailure() async throws {
        let scratch = try TemporaryDirectory()
        let dbURL = scratch.url.appending(path: "switch-fail.sqlite3")
        let db = try FacetSQLiteDatabase(fileURL: dbURL)
        let store = FacetLocalStore(syncToken: "seq:42", database: db)
        let task = store.addTask(title: "Keep on failed reset", projectId: "proj-1")
        try await store.flushPersistence()

        try executeRawSQL(
            at: dbURL,
            sql: """
                CREATE TRIGGER block_task_delete BEFORE DELETE ON tasks
                BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END;
                """
        )

        await #expect(throws: FacetSQLiteError.self) {
            try await store.resetForServerSwitch()
        }

        // In-memory state must remain intact after the failed flush.
        #expect(store.tasks.map(\.id) == [task.id])
        #expect(store.outbox.count == 1)
        #expect(store.syncToken == "seq:42")

        // Removing the fault and flushing again must NOT overwrite SQLite with empty state.
        try executeRawSQL(at: dbURL, sql: "DROP TRIGGER block_task_delete;")
        try await store.flushPersistence()
        let persisted = try await db.loadState()
        #expect(persisted.tasks.map(\.id) == [task.id])
        #expect(persisted.outbox.count == 1)
        #expect(persisted.syncToken == "seq:42")
        await db.close()
    }

    @Test("Multi-scene activity stays active until all scenes become inactive")
    @MainActor
    func multiSceneActiveStateTracking() {
        let store = FacetStore(
            localStore: FacetLocalStore(),
            tokenStore: InMemoryTokenStore(),
            isIsolatedLaunch: true
        )
        let firstScene = UUID()
        let secondScene = UUID()

        #expect(store.isSceneActive == false)
        store.setSceneActive(true, sceneID: firstScene)
        store.setSceneActive(true, sceneID: secondScene)
        #expect(store.isSceneActive == true)

        // First window goes inactive while second window remains active.
        store.setSceneActive(false, sceneID: firstScene)
        #expect(store.isSceneActive == true)

        // Second window goes inactive -> store is now inactive.
        store.setSceneActive(false, sceneID: secondScene)
        #expect(store.isSceneActive == false)

        // Single-scene overload continues to work as before.
        store.setSceneActive(true)
        #expect(store.isSceneActive == true)
        store.setSceneActive(false)
        #expect(store.isSceneActive == false)
    }

    @Test("Server URL comparison folds scheme and host case while preserving path case")
    @MainActor
    func serverURLComparisonPreservesPathCase() throws {
        let suiteName = "red.sjer.facet.urlcase.tests.\(UUID().uuidString)"
        let config = FacetServerConfiguration(suiteName: suiteName)
        _ = try config.setBaseURLString("https://Example.COM/TenantA")

        let local = FacetLocalStore()
        _ = local.addTask(title: "Unsynced", projectId: "proj-1")
        let store = FacetStore(
            localStore: local,
            tokenStore: InMemoryTokenStore(),
            serverConfig: config,
            isIsolatedLaunch: true
        )

        #expect(store.requiresServerSwitchConfirmation(for: "https://example.com/TenantA") == false)
        #expect(
            store.requiresServerSwitchConfirmation(for: "https://example.com/TenantA/") == false)
        #expect(store.requiresServerSwitchConfirmation(for: "https://example.com/tenanta") == true)
    }

    @Test("Reordering outbox commands via replaceAll persists new FIFO order across SQLite reload")
    @MainActor
    func outboxReplaceAllPersistsReorderedSequence() async throws {
        let scratch = try TemporaryDirectory()
        let dbURL = scratch.url.appending(path: "outbox-reorder.sqlite3")
        let db = try FacetSQLiteDatabase(fileURL: dbURL)
        let store = FacetLocalStore(database: db)

        _ = store.addTask(title: "First", projectId: "proj-1")
        _ = store.addTask(title: "Second", projectId: "proj-1")
        _ = store.addTask(title: "Third", projectId: "proj-1")
        try await store.flushPersistence()

        let original = store.outbox
        #expect(original.count == 3)
        let reordered = [original[2], original[0], original[1]]
        store.outbox = reordered
        try await store.flushPersistence()
        await db.close()

        let reopened = try FacetSQLiteDatabase(fileURL: dbURL)
        let reloaded = FacetLocalStore(database: reopened)
        try await reloaded.load()
        #expect(reloaded.outbox.map(\.uuid) == reordered.map(\.uuid))
        await reopened.close()
    }
}

@MainActor
private func waitUntil(condition: () -> Bool) async throws {
    for _ in 0..<200 {
        if condition() { return }
        try await _Concurrency.Task.sleep(for: .milliseconds(5))
    }
}

private func executeRawSQL(at dbURL: URL, sql: String) throws {
    var rawHandle: OpaquePointer?
    try #require(unsafe sqlite3_open(dbURL.path, &rawHandle) == SQLITE_OK)
    guard let handle = unsafe rawHandle else {
        Issue.record("Expected SQLite handle")
        return
    }
    defer { _ = unsafe sqlite3_close_v2(handle) }
    try #require(unsafe sqlite3_exec(handle, sql, nil, nil, nil) == SQLITE_OK)
}

private func makeEmptySyncHTTPResponse(
    for request: URLRequest, token: String
) throws -> (HTTPURLResponse, Data) {
    let body = SyncResponse(
        sync_token: token,
        full_sync: true,
        temp_id_mapping: [:],
        sync_status: [:],
        tasks: [],
        projects: [],
        sections: [],
        labels: [],
        filters: []
    )
    let data = try JSONEncoder().encode(body)
    let http = HTTPURLResponse(
        url: request.url!,
        statusCode: 200,
        httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": "application/json"]
    )!
    return (http, data)
}

private func makeReviewStubSession(
    handler: @escaping @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)
) -> URLSession {
    let key = UUID().uuidString
    ReviewStubProtocol.register(hostKey: key, handler: handler)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ReviewStubProtocol.self]
    config.httpAdditionalHeaders = ["X-Facet-Review-Route": key]
    return URLSession(configuration: config)
}

private final class ReviewStubProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)
    private static let routes = Mutex<[String: Handler]>([:])

    static func register(hostKey: String, handler: @escaping Handler) {
        routes.withLock { $0[hostKey] = handler }
    }

    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let routeKey = request.value(forHTTPHeaderField: "X-Facet-Review-Route") ?? ""
        let handler = Self.routes.withLock { $0[routeKey] }
        guard let handler else {
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
