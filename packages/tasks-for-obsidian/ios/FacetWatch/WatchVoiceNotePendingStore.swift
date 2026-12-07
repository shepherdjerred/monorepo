import Foundation
import TaskNotesWatchBridge

/// Errors raised when persisting pending voice note recordings on Apple Watch.
nonisolated enum WatchVoiceNotePendingStoreError: Error, LocalizedError, Sendable {
    case invalidNoteID(String)

    var errorDescription: String? {
        switch self {
        case .invalidNoteID(let noteID):
            "Invalid voice note identifier: \(noteID)."
        }
    }
}

/// App-private persistence for pending Apple Watch recordings under
/// `Application Support/PendingVoiceNotes/`.
nonisolated struct WatchVoiceNotePendingStore: Sendable {
    let directoryURL: URL

    static func defaultDirectoryURL() throws -> URL {
        let appSupport = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let directory = appSupport.appendingPathComponent("PendingVoiceNotes", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    init(directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        self.directoryURL = directory
    }

    func audioFileURL(for id: String) -> URL {
        directoryURL.appendingPathComponent("\(id).m4a")
    }

    func metadataFileURL(for id: String) -> URL {
        directoryURL.appendingPathComponent("\(id).json")
    }

    func saveMetadata(_ metadata: WatchVoiceNoteTransferMetadata) throws {
        try Self.validateID(metadata.id)
        let encoded = try JSONEncoder().encode(metadata)
        try encoded.write(to: metadataFileURL(for: metadata.id), options: .atomic)
    }

    func listPending() throws -> [WatchVoiceNoteTransferMetadata] {
        let entries = try FileManager.default.contentsOfDirectory(
            at: directoryURL,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        let metadataFiles = entries.filter { $0.pathExtension == "json" }
        let decoder = JSONDecoder()
        var items: [WatchVoiceNoteTransferMetadata] = []
        items.reserveCapacity(metadataFiles.count)
        for fileURL in metadataFiles {
            let data = try Data(contentsOf: fileURL)
            let decoded = try decoder.decode(WatchVoiceNoteTransferMetadata.self, from: data)
            items.append(decoded)
        }
        return items.sorted { lhs, rhs in
            if lhs.recordedAt != rhs.recordedAt {
                return lhs.recordedAt > rhs.recordedAt
            }
            return lhs.id > rhs.id
        }
    }

    func remove(id: String) throws {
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

    private static func validateID(_ id: String) throws {
        guard !id.isEmpty, id.count <= 128 else {
            throw WatchVoiceNotePendingStoreError.invalidNoteID(id)
        }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        guard id.unicodeScalars.allSatisfy(allowed.contains) else {
            throw WatchVoiceNotePendingStoreError.invalidNoteID(id)
        }
    }
}
