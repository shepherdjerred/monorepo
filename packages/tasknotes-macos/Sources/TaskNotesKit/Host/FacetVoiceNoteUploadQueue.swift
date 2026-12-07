public import Foundation

/// Errors raised by `FacetVoiceNoteUploadQueue`.
public enum FacetVoiceNoteUploadQueueError: Error, LocalizedError, Sendable, Equatable {
    case appGroupForbidden(String)
    case invalidUploadID(String)
    case emptyAudioData
    case missingAudioFile(String)
    case invalidMetadata(String)

    public var errorDescription: String? {
        switch self {
        case .appGroupForbidden(let path):
            "Pending voice note uploads cannot reside inside the iOS App Group container (\(path))."
        case .invalidUploadID(let id):
            "Invalid voice note upload identifier: \(id)."
        case .emptyAudioData:
            "Voice note audio recording is empty."
        case .missingAudioFile(let id):
            "Missing audio payload for pending voice note \(id)."
        case .invalidMetadata(let detail):
            "Invalid pending voice note metadata: \(detail)."
        }
    }
}

/// Durable metadata paired with `<id>.m4a` inside the app-private pending upload queue.
public struct FacetPendingVoiceNoteUpload: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let recordedAt: String
    public let durationSeconds: Double
    public let sourceDevice: String
    public let audioMimeType: String
    public let fileName: String
    public var attemptCount: Int
    public var lastError: String?

    public init(
        id: String,
        recordedAt: String,
        durationSeconds: Double,
        sourceDevice: String,
        audioMimeType: String = "audio/mp4",
        fileName: String,
        attemptCount: Int = 0,
        lastError: String? = nil
    ) {
        self.id = id
        self.recordedAt = recordedAt
        self.durationSeconds = durationSeconds
        self.sourceDevice = sourceDevice
        self.audioMimeType = audioMimeType
        self.fileName = fileName
        self.attemptCount = attemptCount
        self.lastError = lastError
    }
}

/// App-private file-backed queue (`Application Support/Facet/PendingVoiceNotes/`) storing
/// `<id>.m4a` and `<id>.json` until uploaded to `/api/v1/voice-notes`.
public struct FacetVoiceNoteUploadQueue: Sendable {
    public let directoryURL: URL

    public static func defaultQueueURL(folderName: String = "Facet") throws -> URL {
        let appSupport = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let directory =
            appSupport
            .appendingPathComponent(folderName, isDirectory: true)
            .appendingPathComponent("PendingVoiceNotes", isDirectory: true)
        try validateNotAppGroup(directory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    public init(directory: URL) throws {
        try Self.validateNotAppGroup(directory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        self.directoryURL = directory
    }

    @discardableResult
    public func enqueue(
        audioURL: URL,
        metadata: FacetPendingVoiceNoteUpload
    ) throws -> FacetPendingVoiceNoteUpload {
        let audioData = try Data(contentsOf: audioURL)
        return try enqueue(audioData: audioData, metadata: metadata)
    }

    @discardableResult
    public func enqueue(
        audioData: Data,
        metadata: FacetPendingVoiceNoteUpload
    ) throws -> FacetPendingVoiceNoteUpload {
        try Self.validate(metadata)
        guard !audioData.isEmpty else {
            throw FacetVoiceNoteUploadQueueError.emptyAudioData
        }
        let audioDestination = audioFileURL(for: metadata.id)
        let metadataDestination = metadataFileURL(for: metadata.id)
        // Write audio before metadata so `listPending()` never sees a metadata file without audio.
        try audioData.write(to: audioDestination, options: .atomic)
        let encoded = try JSONEncoder().encode(metadata)
        try encoded.write(to: metadataDestination, options: .atomic)
        return metadata
    }

    public func listPending() throws -> [FacetPendingVoiceNoteUpload] {
        let entries = try FileManager.default.contentsOfDirectory(
            at: directoryURL,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        let jsonFiles =
            entries
            .filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }

        let decoder = JSONDecoder()
        var results: [FacetPendingVoiceNoteUpload] = []
        for fileURL in jsonFiles {
            let bytes = try Data(contentsOf: fileURL)
            let decoded = try decoder.decode(FacetPendingVoiceNoteUpload.self, from: bytes)
            try Self.validate(decoded)
            results.append(decoded)
        }
        return results.sorted { lhs, rhs in
            if lhs.recordedAt != rhs.recordedAt {
                return lhs.recordedAt < rhs.recordedAt
            }
            return lhs.id < rhs.id
        }
    }

    public func markAttemptFailed(id: String, error: String) throws {
        try Self.validateID(id)
        let metaURL = metadataFileURL(for: id)
        guard FileManager.default.fileExists(atPath: metaURL.path) else { return }
        let bytes = try Data(contentsOf: metaURL)
        var current = try JSONDecoder().decode(FacetPendingVoiceNoteUpload.self, from: bytes)
        current.attemptCount += 1
        current.lastError = error
        let updated = try JSONEncoder().encode(current)
        try updated.write(to: metaURL, options: .atomic)
    }

    public func remove(id: String) throws {
        try Self.validateID(id)
        let metaURL = metadataFileURL(for: id)
        let audioURL = audioFileURL(for: id)
        if FileManager.default.fileExists(atPath: metaURL.path) {
            try FileManager.default.removeItem(at: metaURL)
        }
        if FileManager.default.fileExists(atPath: audioURL.path) {
            try FileManager.default.removeItem(at: audioURL)
        }
    }

    public func drain(using client: FacetAPIClient) async throws -> [VoiceNote] {
        let pendingItems = try listPending()
        var uploaded: [VoiceNote] = []
        for item in pendingItems {
            let audioURL = audioFileURL(for: item.id)
            guard FileManager.default.fileExists(atPath: audioURL.path) else {
                try markAttemptFailed(
                    id: item.id,
                    error: FacetVoiceNoteUploadQueueError.missingAudioFile(item.id)
                        .localizedDescription
                )
                continue
            }
            do {
                let audioData = try Data(contentsOf: audioURL)
                guard !audioData.isEmpty else {
                    throw FacetVoiceNoteUploadQueueError.emptyAudioData
                }
                let voiceNote = try await client.uploadVoiceNote(
                    id: item.id,
                    audioData: audioData,
                    fileName: item.fileName,
                    mimeType: item.audioMimeType,
                    recordedAt: item.recordedAt,
                    durationSeconds: item.durationSeconds,
                    sourceDevice: item.sourceDevice
                )
                try remove(id: item.id)
                uploaded.append(voiceNote)
            } catch {
                try markAttemptFailed(id: item.id, error: error.localizedDescription)
            }
        }
        return uploaded
    }

    public func audioFileURL(for id: String) -> URL {
        directoryURL.appendingPathComponent("\(id).m4a")
    }

    private func metadataFileURL(for id: String) -> URL {
        directoryURL.appendingPathComponent("\(id).json")
    }

    private static func validateNotAppGroup(_ url: URL) throws {
        let standardized = url.standardizedFileURL.resolvingSymlinksInPath().path
        if standardized.contains("group.com.tasksforobsidian") {
            throw FacetVoiceNoteUploadQueueError.appGroupForbidden(standardized)
        }
    }

    private static func validateID(_ id: String) throws {
        guard !id.isEmpty, id.count <= 128 else {
            throw FacetVoiceNoteUploadQueueError.invalidUploadID(id)
        }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        guard id.unicodeScalars.allSatisfy(allowed.contains) else {
            throw FacetVoiceNoteUploadQueueError.invalidUploadID(id)
        }
    }

    private static func validate(_ metadata: FacetPendingVoiceNoteUpload) throws {
        try validateID(metadata.id)
        guard !metadata.recordedAt.isEmpty else {
            throw FacetVoiceNoteUploadQueueError.invalidMetadata("recordedAt is empty")
        }
        guard metadata.durationSeconds.isFinite, metadata.durationSeconds >= 0 else {
            throw FacetVoiceNoteUploadQueueError.invalidMetadata("durationSeconds is invalid")
        }
        guard !metadata.sourceDevice.isEmpty else {
            throw FacetVoiceNoteUploadQueueError.invalidMetadata("sourceDevice is empty")
        }
        guard !metadata.audioMimeType.isEmpty else {
            throw FacetVoiceNoteUploadQueueError.invalidMetadata("audioMimeType is empty")
        }
        guard !metadata.fileName.isEmpty else {
            throw FacetVoiceNoteUploadQueueError.invalidMetadata("fileName is empty")
        }
    }
}
