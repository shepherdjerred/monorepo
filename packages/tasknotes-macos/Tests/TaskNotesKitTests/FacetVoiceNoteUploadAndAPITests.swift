import Foundation
import Synchronization
import TaskNotesKit
import TaskNotesTestSupport
import Testing

@Suite("Voice Notes Upload Queue and API Client", .serialized)
struct FacetVoiceNoteUploadAndAPITests {
    @Test("FacetVoiceNoteUploadQueue rejects App Group container paths")
    func rejectsAppGroupContainerPath() {
        let forbidden = URL(
            fileURLWithPath: "/tmp/group.com.tasksforobsidian/Facet/PendingVoiceNotes"
        )
        #expect(throws: FacetVoiceNoteUploadQueueError.self) {
            _ = try FacetVoiceNoteUploadQueue(directory: forbidden)
        }
    }

    @Test("FacetVoiceNoteUploadQueue enqueues, records failures, and retries on drain")
    func uploadQueueDrainAndRetry() async throws {
        let scratch = try TemporaryDirectory()
        let queue = try FacetVoiceNoteUploadQueue(
            directory: scratch.url.appending(path: "PendingVoiceNotes")
        )
        let sourceAudioURL = scratch.url.appending(path: "source-watch.m4a")
        try Data("fake-m4a-bytes-1".utf8).write(to: sourceAudioURL)

        let firstMeta = FacetPendingVoiceNoteUpload(
            id: "upload-1", recordedAt: "2026-06-15T10:00:00Z", durationSeconds: 12.5,
            sourceDevice: "Apple Watch", fileName: "upload-1.m4a"
        )
        let secondMeta = FacetPendingVoiceNoteUpload(
            id: "upload-2", recordedAt: "2026-06-15T10:05:00Z", durationSeconds: 8.0,
            sourceDevice: "iPhone", fileName: "upload-2.m4a"
        )
        try queue.enqueue(audioURL: sourceAudioURL, metadata: firstMeta)
        try queue.enqueue(audioData: Data("fake-m4a-bytes-2".utf8), metadata: secondMeta)
        #expect(try queue.listPending().map(\.id) == ["upload-1", "upload-2"])

        let failFirstOnce = Mutex(true)
        VoiceNotesAPIStubURLProtocol.setHandler { request in
            Self.handleQueueUploadRequest(request, failFirstOnce: failFirstOnce)
        }

        let client = Self.makeStubClient()
        let firstDrain = try await queue.drain(using: client)
        #expect(firstDrain.map(\.id) == ["upload-2"])

        let remaining = try queue.listPending()
        #expect(remaining.map(\.id) == ["upload-1"])
        #expect(remaining.first?.attemptCount == 1)
        #expect(remaining.first?.lastError?.contains("503") == true)

        let secondDrain = try await queue.drain(using: client)
        #expect(secondDrain.map(\.id) == ["upload-1"])
        #expect(try queue.listPending().isEmpty)
    }

    @Test("FacetAPIClient encodes multipart upload and fetches audio bytes")
    func apiClientUploadAndAudio() async throws {
        let capturedContentType = Mutex("")
        let capturedBody = Mutex(Data())

        VoiceNotesAPIStubURLProtocol.setHandler { request in
            capturedContentType.withLock {
                $0 = request.value(forHTTPHeaderField: "Content-Type") ?? ""
            }
            capturedBody.withLock { $0 = Self.readRequestBody(request) }
            if request.url?.path == "/api/v1/voice-notes/vn-upload/audio" {
                let http = HTTPURLResponse(
                    url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": "audio/mp4"]
                )!
                return (http, Data([0x00, 0x01, 0x02, 0x03]))
            }
            let created = Self.makeVoiceNote(id: "vn-upload", title: "", status: .pending)
            return try Self.jsonHTTPResponse(for: request, payload: created)
        }

        let client = Self.makeStubClient()
        let uploaded = try await client.uploadVoiceNote(
            id: "vn-upload",
            audioData: Data("m4a-binary".utf8),
            fileName: "vn-upload.m4a",
            mimeType: "audio/mp4",
            recordedAt: "2026-06-15T12:00:00Z",
            durationSeconds: 14.2,
            sourceDevice: "Apple Watch"
        )
        #expect(uploaded.id == "vn-upload")
        #expect(capturedContentType.withLock { $0 }.hasPrefix("multipart/form-data; boundary="))
        let multipartText = String(bytes: capturedBody.withLock { $0 }, encoding: .utf8) ?? ""
        #expect(multipartText.contains("name=\"audio\"; filename=\"vn-upload.m4a\""))
        #expect(multipartText.contains("name=\"source_device\""))
        #expect(multipartText.contains("Apple Watch"))

        let audioBytes = try await client.voiceNoteAudio(id: "vn-upload")
        #expect(audioBytes == Data([0x00, 0x01, 0x02, 0x03]))
    }

    @Test("FacetAPIClient decodes promote, dismiss, and reprocess responses")
    func apiClientPromoteDismissAndReprocess() async throws {
        let lastPath = Mutex("")
        VoiceNotesAPIStubURLProtocol.setHandler { request in
            let path = request.url?.path ?? ""
            lastPath.withLock { $0 = path }
            return try Self.routeSuggestionOrReprocess(request: request, path: path)
        }

        let client = Self.makeStubClient()
        let promoted = try await client.promoteSuggestedTask(
            voiceNoteID: "vn-upload", suggestedTaskID: "st-1"
        )
        #expect(promoted.task.id == "task-created-1")
        #expect(promoted.voiceNote.suggested_tasks.first?.created_task_id == "task-created-1")

        let dismissed = try await client.dismissSuggestedTask(
            voiceNoteID: "vn-upload", suggestedTaskID: "st-2"
        )
        #expect(dismissed.suggested_tasks.first?.dismissed == true)

        let reprocessed = try await client.reprocessVoiceNote(id: "vn-upload")
        #expect(lastPath.withLock { $0 } == "/api/v1/voice-notes/vn-upload/reprocess")
        #expect(reprocessed.status == .processing)
    }
}

extension FacetVoiceNoteUploadAndAPITests {
    fileprivate static func handleQueueUploadRequest(
        _ request: URLRequest,
        failFirstOnce: borrowing Mutex<Bool>
    ) -> (HTTPURLResponse, Data) {
        let bodyText = String(bytes: readRequestBody(request), encoding: .utf8) ?? ""
        if bodyText.contains("upload-1") {
            let shouldFail = failFirstOnce.withLock { value in
                defer { value = false }
                return value
            }
            if shouldFail {
                let http = HTTPURLResponse(
                    url: request.url!, statusCode: 503, httpVersion: "HTTP/1.1", headerFields: nil
                )!
                return (http, Data("temporarily unavailable".utf8))
            }
        }
        let noteID = bodyText.contains("upload-1") ? "upload-1" : "upload-2"
        let created = makeVoiceNote(id: noteID, title: "", status: .pending)
        return try! jsonHTTPResponse(for: request, payload: created)
    }

    fileprivate static func routeSuggestionOrReprocess(
        request: URLRequest,
        path: String
    ) throws -> (HTTPURLResponse, Data) {
        if path.hasSuffix("/promote") {
            let promotedTask = Task(
                id: "task-created-1", user_id: "u1", project_id: "proj-inbox", section_id: nil,
                parent_id: nil, title: "Call dentist", description: "", priority: .p2,
                child_order: 1, due_date: "2026-06-18", due_datetime: nil, due_timezone: nil,
                due_string: nil, is_recurring: false, recurrence_rule: nil, label_ids: [],
                completed: false, completed_at: nil, is_deleted: false,
                created_at: "2026-06-15T12:01:00Z", updated_at: "2026-06-15T12:01:00Z"
            )
            let updatedNote = makeVoiceNote(
                id: "vn-upload", title: "Dentist reminder",
                suggestedTasks: [
                    VoiceNoteSuggestedTask(
                        id: "st-1", title: "Call dentist", description: "",
                        suggested_project_name: nil, suggested_due_date: "2026-06-18",
                        suggested_priority: .p2, created_task_id: "task-created-1", dismissed: false
                    )
                ]
            )
            return try jsonHTTPResponse(
                for: request,
                payload: FacetPromotedVoiceNoteTask(task: promotedTask, voiceNote: updatedNote)
            )
        }
        if path.hasSuffix("/dismiss") {
            let dismissedNote = makeVoiceNote(
                id: "vn-upload", title: "Dentist reminder",
                suggestedTasks: [
                    VoiceNoteSuggestedTask(
                        id: "st-2", title: "Ignore me", description: "",
                        suggested_project_name: nil, suggested_due_date: nil,
                        suggested_priority: nil, created_task_id: nil, dismissed: true
                    )
                ]
            )
            return try jsonHTTPResponse(for: request, payload: dismissedNote)
        }
        let reprocessed = makeVoiceNote(id: "vn-upload", title: "", status: .processing)
        return try jsonHTTPResponse(for: request, payload: reprocessed)
    }

    fileprivate static func makeVoiceNote(
        id: String,
        title: String,
        status: VoiceNoteStatus = .ready,
        suggestedTasks: [VoiceNoteSuggestedTask] = []
    ) -> VoiceNote {
        VoiceNote(
            id: id, user_id: "u1", title: title, summary: "Summary", transcript: "Transcript",
            raw_transcript: "Raw", status: status, error_message: nil, duration_seconds: 15.0,
            audio_mime_type: "audio/mp4", audio_byte_size: 4096, source_device: "Apple Watch",
            tags: [], suggested_tasks: suggestedTasks, recorded_at: "2026-06-15T12:00:00Z",
            processed_at: status == .ready ? "2026-06-15T12:01:00Z" : nil,
            is_archived: false, is_deleted: false,
            created_at: "2026-06-15T12:00:00Z", updated_at: "2026-06-15T12:00:00Z"
        )
    }

    fileprivate static func makeStubClient() -> FacetAPIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [VoiceNotesAPIStubURLProtocol.self]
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
            url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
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

private final class VoiceNotesAPIStubURLProtocol: URLProtocol {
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
