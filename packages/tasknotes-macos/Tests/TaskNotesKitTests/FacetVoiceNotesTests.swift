import Foundation
import Synchronization
import TaskNotesKit
import TaskNotesTestSupport
import TaskNotesWatchBridge
import Testing

@Suite("Voice Notes SQLite, Sync Merge, and Watch Bridge")
struct FacetVoiceNotesTests {
    @Test("FacetSQLiteDatabase persists voice_notes ordered by recorded_at DESC, id ASC")
    @MainActor
    func sqliteVoiceNotesRoundTrip() async throws {
        let scratch = try TemporaryDirectory()
        let dbURL = scratch.url.appending(path: "Facet/facet-sync.sqlite3")
        let database = try FacetSQLiteDatabase(fileURL: dbURL)

        let store = FacetLocalStore(database: database)
        store.upsertVoiceNote(
            Self.makeVoiceNote(
                id: "vn-older", title: "Morning walk", recordedAt: "2026-06-15T08:00:00Z",
                tags: ["personal", "ideas"]
            )
        )
        store.upsertVoiceNote(
            Self.makeVoiceNote(
                id: "vn-b", title: "Sprint planning", recordedAt: "2026-06-16T10:00:00Z",
                status: .processing, tags: ["work"]
            )
        )
        store.upsertVoiceNote(
            Self.makeVoiceNote(
                id: "vn-a", title: "Architecture thoughts", recordedAt: "2026-06-16T10:00:00Z",
                suggestedTasks: [Self.sampleSuggestion(id: "st-1", title: "Draft RFC")]
            )
        )
        try await store.flushPersistence()
        await database.close()

        let reopenedDB = try FacetSQLiteDatabase(fileURL: dbURL)
        let reopenedStore = FacetLocalStore(database: reopenedDB)
        try await reopenedStore.load()

        #expect(reopenedStore.voiceNotes.map(\.id) == ["vn-a", "vn-b", "vn-older"])
        #expect(reopenedStore.voiceNotes[0].suggested_tasks.count == 1)
        #expect(reopenedStore.voiceNotes[2].tags == ["personal", "ideas"])
        await reopenedDB.close()
    }

    @Test("FacetLocalStore merges full and delta voice_notes sync and tombstones")
    @MainActor
    func localStoreVoiceNoteSyncMergeAndTombstones() async throws {
        let store = FacetLocalStore()
        let capturedResourceTypes = Mutex<[String]>([])
        VoiceNotesSyncStubURLProtocol.setHandler { request in
            let decodedRequest = try JSONDecoder().decode(
                SyncRequest.self, from: Self.readRequestBody(request)
            )
            capturedResourceTypes.withLock { $0 = decodedRequest.resource_types ?? [] }
            let response = Self.makeSyncResponse(isFull: decodedRequest.sync_token == nil)
            return try Self.jsonHTTPResponse(for: request, payload: response)
        }

        let client = Self.makeStubClient()
        try await store.sync(client: client)
        #expect(capturedResourceTypes.withLock { $0 }.contains("voice_notes"))
        #expect(store.voiceNotes.map(\.id) == ["vn-1"])

        try await store.sync(client: client)
        #expect(store.voiceNotes.map(\.id) == ["vn-2"])
    }

    @Test("FacetLocalStore queues voice note updates, deletes, and promoted task state")
    @MainActor
    func localStoreVoiceNoteOptimisticMutations() {
        let store = FacetLocalStore()
        store.upsertVoiceNote(
            Self.makeVoiceNote(id: "vn-2", title: "Initial", recordedAt: "2026-06-16T12:00:00Z")
        )
        store.updateVoiceNote(
            id: "vn-2",
            title: "Renamed note",
            tags: .set(["followup"]),
            isArchived: .set(true)
        )
        #expect(store.voiceNotes.first?.title == "Renamed note")
        #expect(store.voiceNotes.first?.tags == ["followup"])
        #expect(store.voiceNotes.first?.is_archived == true)
        if case .voiceNoteUpdate(let args) = store.outbox.last?.command {
            #expect(args.id == "vn-2")
            #expect(args.title == "Renamed note")
            #expect(args.tags == ["followup"])
            #expect(args.is_archived == true)
        } else {
            Issue.record("Expected .voiceNoteUpdate command in outbox")
        }

        store.deleteVoiceNote(id: "vn-2")
        #expect(store.voiceNotes.isEmpty)
        if case .voiceNoteDelete(let args) = store.outbox.last?.command {
            #expect(args.id == "vn-2")
        } else {
            Issue.record("Expected .voiceNoteDelete command in outbox")
        }
    }

    @Test("TaskNotesWatchBridge encodes and decodes transfer metadata and status snapshots")
    func watchBridgeDictionaryRoundTrips() throws {
        let metadata = WatchVoiceNoteTransferMetadata(
            id: "watch-note-1",
            recordedAt: "2026-06-15T14:22:00Z",
            durationSeconds: 31.4,
            sourceDevice: "Apple Watch",
            audioMimeType: "audio/mp4",
            fileName: "watch-note-1.m4a"
        )
        let dict = metadata.toTransferDictionary()
        let decoded = try #require(WatchVoiceNoteTransferMetadata(transferDictionary: dict))
        #expect(decoded == metadata)

        var bridgedNumberDict = dict
        bridgedNumberDict["durationSeconds"] = NSNumber(value: 31.4)
        #expect(WatchVoiceNoteTransferMetadata(transferDictionary: bridgedNumberDict) == metadata)

        var invalidDict = dict
        invalidDict["durationSeconds"] = -1.0
        #expect(WatchVoiceNoteTransferMetadata(transferDictionary: invalidDict) == nil)

        let snapshot = WatchVoiceNoteStatusSnapshot(
            items: [
                WatchVoiceNoteStatusItem(
                    id: "vn-1",
                    title: "Grocery run",
                    statusRaw: "Ready",
                    recordedAt: "2026-06-15T14:22:00Z"
                )
            ],
            updatedAt: "2026-06-15T14:25:00Z"
        )
        let context = snapshot.toApplicationContext()
        let decodedSnapshot = try #require(
            WatchVoiceNoteStatusSnapshot(applicationContext: context)
        )
        #expect(decodedSnapshot == snapshot)
    }
}

extension FacetVoiceNotesTests {
    fileprivate static func makeSyncResponse(isFull: Bool) -> SyncResponse {
        if isFull {
            let noteA = makeVoiceNote(
                id: "vn-1", title: "Initial title", recordedAt: "2026-06-15T09:00:00Z"
            )
            let deleted = makeVoiceNote(
                id: "vn-gone", title: "Deleted", recordedAt: "2026-06-14T09:00:00Z", isDeleted: true
            )
            return SyncResponse(
                sync_token: "seq:1", full_sync: true, temp_id_mapping: [:], sync_status: [:],
                tasks: [], projects: [], sections: [], labels: [], reminders: [], filters: [],
                voice_notes: [noteA, deleted]
            )
        }
        let noteB = makeVoiceNote(
            id: "vn-2", title: "Delta arrival", recordedAt: "2026-06-16T12:00:00Z"
        )
        let tombstone = makeVoiceNote(
            id: "vn-1", title: "Initial title", recordedAt: "2026-06-15T09:00:00Z", isDeleted: true
        )
        return SyncResponse(
            sync_token: "seq:2", full_sync: false, temp_id_mapping: [:], sync_status: [:],
            tasks: [], projects: [], sections: [], labels: [], reminders: [], filters: [],
            voice_notes: [noteB, tombstone]
        )
    }

    fileprivate static func sampleSuggestion(
        id: String,
        title: String
    ) -> VoiceNoteSuggestedTask {
        VoiceNoteSuggestedTask(
            id: id,
            title: title,
            description: "Outline sync strategy",
            suggested_project_name: "Engineering",
            suggested_due_date: "2026-06-20",
            suggested_priority: .p1,
            created_task_id: nil,
            dismissed: false
        )
    }

    fileprivate static func makeVoiceNote(
        id: String,
        title: String,
        recordedAt: String,
        status: VoiceNoteStatus = .ready,
        tags: [String] = [],
        suggestedTasks: [VoiceNoteSuggestedTask] = [],
        isDeleted: Bool = false
    ) -> VoiceNote {
        VoiceNote(
            id: id,
            user_id: "u1",
            title: title,
            summary: "Summary for \(title)",
            transcript: "Cleaned transcript for \(title)",
            raw_transcript: "Raw transcript for \(title)",
            status: status,
            error_message: nil,
            duration_seconds: 15.0,
            audio_mime_type: "audio/mp4",
            audio_byte_size: 4096,
            source_device: "Apple Watch",
            tags: tags,
            suggested_tasks: suggestedTasks,
            recorded_at: recordedAt,
            processed_at: status == .ready ? recordedAt : nil,
            is_archived: false,
            is_deleted: isDeleted,
            created_at: recordedAt,
            updated_at: recordedAt
        )
    }

    fileprivate static func makeStubClient() -> FacetAPIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [VoiceNotesSyncStubURLProtocol.self]
        return FacetAPIClient(
            baseURL: URL(string: "https://facet.test")!,
            authToken: "secret-token",
            session: URLSession(configuration: config)
        )
    }

    fileprivate static func jsonHTTPResponse<T: Encodable>(
        for request: URLRequest,
        payload: T
    ) throws -> (HTTPURLResponse, Data) {
        let data = try JSONEncoder().encode(payload)
        let http = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (http, data)
    }

    fileprivate static func readRequestBody(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var collected = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = unsafe stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            collected.append(contentsOf: buffer.prefix(count))
        }
        return collected
    }
}

private final class VoiceNotesSyncStubURLProtocol: URLProtocol {
    typealias Handler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)
    private static let storage = Mutex<Handler?>(nil)

    static func setHandler(_ handler: @escaping Handler) {
        storage.withLock { $0 = handler }
    }

    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let activeHandler = Self.storage.withLock { $0 }
        guard let activeHandler else {
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        do {
            let (response, data) = try activeHandler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
