import Foundation
import Synchronization
import TaskNotesTestSupport
import Testing

@testable import TaskNotesKit

@Suite("Facet Sync Coalescing, Batching, Parking & Replay")
struct FacetSyncCoalescingAndParkingTests {
    @Test("Concurrent mutation + sync while syncing coalesces into an immediate follow-up pass")
    @MainActor
    func midSyncConcurrentMutationCoalesces() async throws {
        let store = FacetLocalStore()
        let firstTask = store.addTask(title: "First task", projectId: "proj-1")
        let requestCount = Mutex(0)

        let session = makeStubSession { [weak store] request in
            let attempt = requestCount.withLock { count -> Int in
                count += 1
                return count
            }
            let decoded = try decodeSyncRequest(request)
            if attempt == 1 {
                triggerMidSyncUpdate(on: store, taskID: firstTask.id, title: "Edited mid-sync")
            }
            let mapping = attempt == 1 ? [firstTask.id: "srv-task-1"] : [:]
            let statuses = Dictionary(
                uniqueKeysWithValues: decoded.commands.map { ($0.uuid, "ok") })
            let title = attempt == 1 ? "First task" : "Edited mid-sync"
            let response = makeSyncResponse(
                token: "seq:\(attempt)",
                fullSync: attempt == 1,
                mapping: mapping,
                statuses: statuses,
                tasks: [makeTask(id: "srv-task-1", title: title)]
            )
            return try makeHTTPResponse(for: request, body: response)
        }

        let client = FacetAPIClient(
            baseURL: URL(string: "https://coalesce.test")!, authToken: "tok", session: session)
        try await store.sync(client: client)

        #expect(requestCount.withLock { $0 } == 2)
        #expect(store.outbox.isEmpty)
        #expect(store.tasks.first?.id == "srv-task-1")
        #expect(store.tasks.first?.title == "Edited mid-sync")
    }

    @Test("commentBoundedBatch always includes an oversized first command instead of stalling")
    @MainActor
    func oversizedFirstCommentNeverStalls() {
        let note = TaskComment(
            id: "c1", body: "Big file", created_at: "2026-06-15T00:00:00Z", file_name: "big.bin")
        let helper = FacetLocalStore()
        var patch = FacetTaskPatch()
        patch.appendComment = CommentUpload(
            comment: note,
            attachment_base64: String(repeating: "A", count: 500)
        )
        helper.updateTask(id: "t1", patch: patch, recordUndo: false)
        helper.deleteTask(id: "t2", recordUndo: false)
        let firstUUID = helper.outbox[0].uuid
        let batch = FacetLocalStore.commentBoundedBatch(helper.outbox[...], maxAttachmentBytes: 100)
        #expect(batch.map(\.uuid) == [firstUUID])
    }

    @Test("Rejected append_comment is parked once and does not loop or trigger a full-sync storm")
    @MainActor
    func rejectedCommentParksWithoutInfiniteRetry() async throws {
        let scratch = try TemporaryDirectory()
        let db = try FacetSQLiteDatabase(fileURL: scratch.url.appending(path: "parked.sqlite3"))
        let store = FacetLocalStore(
            tasks: [makeTask(id: "srv-1", title: "Draft memo")], syncToken: "seq:1", database: db)
        try await store.flushPersistence()

        let rejectedUUID = queueOversizedComment(on: store, taskID: "srv-1")
        let requests = RequestRecorder()
        let client = makeRejectingCommentClient(rejectedUUID: rejectedUUID, recorder: requests)

        try await store.sync(client: client)
        #expect(store.outbox.isEmpty)
        #expect(store.parkedOutbox.count == 1)
        #expect(store.parkedOutbox.first?.rejectionReason == "error: attachment exceeds limit")
        #expect(store.parkedOutbox.first?.commandDescription == "Add comment")
        #expect(store.parkedOutbox.first?.targetTitle == "Draft memo")
        #expect(store.tasks.first?.chronologicalComments.isEmpty == true)

        try await store.sync(client: client)
        let recorded = requests.snapshot()
        #expect(recorded.count == 3)
        #expect(recorded[2].commands.isEmpty)
        #expect(recorded[2].sync_token == "seq:2")

        let reloaded = FacetLocalStore(database: db)
        try await reloaded.load()
        #expect(reloaded.parkedOutbox.map(\.id) == [rejectedUUID])
        await db.close()
    }

    @Test("Rejected create cascade-parks dependent outbox commands and supports retry/discard")
    @MainActor
    func tempIDDependencyCascadeRetryAndDiscard() async throws {
        let store = FacetLocalStore()
        let project = store.addProject(name: "Blocked Project")
        _ = store.addTask(title: "Child task", projectId: project.id)
        let projectUUID = store.outbox[0].uuid
        let taskUUID = store.outbox[1].uuid
        let client = makeRejectingPairClient(firstUUID: projectUUID, secondUUID: taskUUID)

        try await store.sync(client: client)
        #expect(store.outbox.isEmpty)
        #expect(store.parkedOutbox.count == 2)
        #expect(store.parkedOutbox[1].dependsOnParkedTempID == project.id)

        store.retryParkedMutation(id: taskUUID)
        #expect(store.parkedOutbox.isEmpty)
        #expect(store.outbox.count == 2)
        if case .projectAdd = store.outbox[0].command, case .taskAdd = store.outbox[1].command {
            #expect(store.outbox[0].uuid != projectUUID)
            #expect(store.outbox[1].uuid != taskUUID)
        } else {
            Issue.record("Expected parent projectAdd before dependent taskAdd on retry")
        }

        verifyCascadeDiscard(on: store)
    }

    @Test("Queued sectionUpdate replays over incoming server baseline")
    @MainActor
    func sectionUpdateReplaysOverServerTruth() {
        let baseline = Section(
            id: "sec-1",
            project_id: "proj-1",
            user_id: "u1",
            name: "Old Name",
            section_order: 1,
            is_archived: false,
            is_deleted: false,
            created_at: "2026-06-01T00:00:00Z",
            updated_at: "2026-06-01T00:00:00Z"
        )
        let store = FacetLocalStore(sections: [baseline])
        store.updateSection(
            id: "sec-1", name: "Renamed Section", sectionOrder: 4, isArchived: .set(true))
        #expect(store.sections.first?.name == "Renamed Section")

        store.sections = [baseline]
        store.replayQueuedOutbox(store.outbox)
        #expect(store.sections.first?.name == "Renamed Section")
        #expect(store.sections.first?.section_order == 4)
        #expect(store.sections.first?.is_archived == true)
    }
}

private func triggerMidSyncUpdate(on store: FacetLocalStore?, taskID: String, title: String) {
    let mutated = DispatchSemaphore(value: 0)
    _Concurrency.Task { @MainActor in
        store?.updateTask(id: taskID, patch: FacetTaskPatch(title: title))
        mutated.signal()
    }
    _ = mutated.wait(timeout: .now() + 5)
}

@MainActor
private func queueOversizedComment(on store: FacetLocalStore, taskID: String) -> String {
    let note = TaskComment(
        id: "note-1", body: "Too large", created_at: "2026-06-15T10:00:00Z", file_name: "huge.pdf")
    var patch = FacetTaskPatch()
    patch.appendComment = CommentUpload(comment: note, attachment_base64: "AAAA")
    store.updateTask(id: taskID, patch: patch, recordUndo: false)
    return store.outbox.first!.uuid
}

private final class RequestRecorder: Sendable {
    private let items = Mutex<[SyncRequest]>([])

    func append(_ request: SyncRequest) {
        items.withLock { $0.append(request) }
    }

    func snapshot() -> [SyncRequest] {
        items.withLock { $0 }
    }
}

private func makeRejectingCommentClient(
    rejectedUUID: String, recorder: RequestRecorder
) -> FacetAPIClient {
    let session = makeStubSession { request in
        let decoded = try decodeSyncRequest(request)
        recorder.append(decoded)
        let isFirst = decoded.commands.contains(where: { $0.uuid == rejectedUUID })
        let response = makeSyncResponse(
            token: isFirst ? "seq:1" : "seq:2",
            fullSync: !isFirst,
            mapping: [:],
            statuses: isFirst ? [rejectedUUID: "error: attachment exceeds limit"] : [:],
            tasks: [makeTask(id: "srv-1", title: "Draft memo")]
        )
        return try makeHTTPResponse(for: request, body: response)
    }
    return FacetAPIClient(
        baseURL: URL(string: "https://parked.test")!, authToken: "tok", session: session)
}

private func makeRejectingPairClient(firstUUID: String, secondUUID: String) -> FacetAPIClient {
    let session = makeStubSession { request in
        let decoded = try decodeSyncRequest(request)
        let rejecting = decoded.commands.contains(where: { $0.uuid == firstUUID })
        let statuses =
            rejecting
            ? [firstUUID: "error: project name rejected", secondUUID: "error: unknown project"]
            : [:]
        let response = makeSyncResponse(
            token: "seq:5", fullSync: true, mapping: [:], statuses: statuses, tasks: [])
        return try makeHTTPResponse(for: request, body: response)
    }
    return FacetAPIClient(
        baseURL: URL(string: "https://dep.test")!, authToken: "tok", session: session)
}

@MainActor
private func verifyCascadeDiscard(on store: FacetLocalStore) {
    let seed = FacetLocalStore()
    let parentProj = seed.addProject(name: "P")
    _ = seed.addTask(title: "T", projectId: parentProj.id)
    let parentCmd = seed.outbox[0]
    let childCmd = seed.outbox[1]
    store.parkedOutbox = [
        ParkedMutation(
            command: parentCmd, rejectionReason: "rejected", commandDescription: "Create project"),
        ParkedMutation(
            command: childCmd, rejectionReason: "blocked", commandDescription: "Create task",
            dependsOnParkedTempID: parentProj.id),
    ]
    store.discardParkedMutation(id: parentCmd.uuid)
    #expect(store.parkedOutbox.isEmpty)
}

private func makeSyncResponse(
    token: String,
    fullSync: Bool,
    mapping: [String: String],
    statuses: [String: String],
    tasks: [Task]
) -> SyncResponse {
    SyncResponse(
        sync_token: token,
        full_sync: fullSync,
        temp_id_mapping: mapping,
        sync_status: statuses,
        tasks: tasks,
        projects: [],
        sections: [],
        labels: [],
        filters: []
    )
}

private func makeTask(id: String, title: String) -> Task {
    Task(
        id: id,
        user_id: "u1",
        project_id: "proj-1",
        section_id: nil,
        parent_id: nil,
        title: title,
        description: "",
        priority: .p4,
        child_order: 1,
        due_date: nil,
        due_datetime: nil,
        due_timezone: nil,
        due_string: nil,
        is_recurring: false,
        recurrence_rule: nil,
        label_ids: [],
        completed: false,
        completed_at: nil,
        is_deleted: false,
        created_at: "2026-06-15T00:00:00Z",
        updated_at: "2026-06-15T00:00:00Z"
    )
}

private func decodeSyncRequest(_ request: URLRequest) throws -> SyncRequest {
    let data: Data
    if let body = request.httpBody {
        data = body
    } else if let stream = request.httpBodyStream {
        stream.open()
        defer { stream.close() }
        var collected = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = unsafe stream.read(&buffer, maxLength: buffer.count)
            if count > 0 {
                collected.append(contentsOf: buffer.prefix(count))
            } else {
                break
            }
        }
        data = collected
    } else {
        data = Data()
    }
    return try JSONDecoder().decode(SyncRequest.self, from: data)
}

private func makeHTTPResponse(
    for request: URLRequest, body: SyncResponse
) throws -> (HTTPURLResponse, Data) {
    let data = try JSONEncoder().encode(body)
    let http = HTTPURLResponse(
        url: request.url!,
        statusCode: 200,
        httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": "application/json"]
    )!
    return (http, data)
}

private func makeStubSession(
    handler: @escaping @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)
) -> URLSession {
    let key = UUID().uuidString
    RoutedStubProtocol.register(hostKey: key, handler: handler)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [RoutedStubProtocol.self]
    config.httpAdditionalHeaders = ["X-Facet-Test-Route": key]
    return URLSession(configuration: config)
}

private final class RoutedStubProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)
    private static let routes = Mutex<[String: Handler]>([:])

    static func register(hostKey: String, handler: @escaping Handler) {
        routes.withLock { $0[hostKey] = handler }
    }

    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let routeKey = request.value(forHTTPHeaderField: "X-Facet-Test-Route") ?? ""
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
