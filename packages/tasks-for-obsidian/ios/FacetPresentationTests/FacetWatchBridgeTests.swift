import Foundation
import TaskNotesKit
import TaskNotesWatchBridge
import Testing

@testable import TaskNotesFacetUI
@testable import TasksForObsidian

@Suite("Facet WatchConnectivity Bridge")
@MainActor
struct FacetWatchBridgeTests {
    @Test("Watch transfer metadata round-trips through WatchConnectivity dictionary")
    func transferMetadataRoundTrip() throws {
        let original = WatchVoiceNoteTransferMetadata(
            id: "watch-note-1",
            recordedAt: "2026-12-07T19:40:00Z",
            durationSeconds: 18.5,
            sourceDevice: "Apple Watch",
            audioMimeType: "audio/mp4",
            fileName: "watch-note-1.m4a"
        )
        let dictionary = original.toTransferDictionary()
        let decoded = try #require(WatchVoiceNoteTransferMetadata(transferDictionary: dictionary))
        #expect(decoded == original)
    }

    @Test("Ingesting a Watch file synchronously copies audio before ephemeral source deletion")
    func synchronousFileIngestSurvivesSourceDeletion() throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("facet-watch-bridge-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer {
            do {
                try FileManager.default.removeItem(at: tempRoot)
            } catch {
                // Best-effort temp test directory cleanup.
            }
        }

        let sourceURL = tempRoot.appendingPathComponent("ephemeral-watch-file.m4a")
        let expectedAudio = Data([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70])
        try expectedAudio.write(to: sourceURL)

        let queueDir = tempRoot.appendingPathComponent("PendingVoiceNotes", isDirectory: true)
        let queue = try FacetVoiceNoteUploadQueue(directory: queueDir)

        let metadata = WatchVoiceNoteTransferMetadata(
            id: "watch-note-sync-1",
            recordedAt: "2026-12-07T19:42:00Z",
            durationSeconds: 12.25,
            sourceDevice: "Apple Watch",
            audioMimeType: "audio/mp4",
            fileName: "watch-note-sync-1.m4a"
        )

        let enqueued = try FacetWatchBridge.ingestReceivedFile(
            at: sourceURL,
            transferMetadata: metadata.toTransferDictionary(),
            into: queue
        )
        // Simulate WatchConnectivity deleting the ephemeral inbox file immediately on return.
        try FileManager.default.removeItem(at: sourceURL)

        #expect(enqueued.id == metadata.id)
        #expect(enqueued.sourceDevice == "Apple Watch")
        #expect(enqueued.durationSeconds == 12.25)

        let pending = try queue.listPending()
        #expect(pending.count == 1)
        #expect(pending.first?.id == metadata.id)

        let copiedData = try Data(contentsOf: queue.audioFileURL(for: metadata.id))
        #expect(copiedData == expectedAudio)
    }

    @Test("Malformed Watch transfer metadata is rejected loudly")
    func rejectsMalformedTransferMetadata() throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("facet-watch-invalid-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer {
            do {
                try FileManager.default.removeItem(at: tempRoot)
            } catch {
                // Best-effort temp test directory cleanup.
            }
        }

        let sourceURL = tempRoot.appendingPathComponent("audio.m4a")
        try Data([0x01, 0x02, 0x03]).write(to: sourceURL)
        let queue = try FacetVoiceNoteUploadQueue(
            directory: tempRoot.appendingPathComponent("PendingVoiceNotes", isDirectory: true)
        )

        #expect(throws: FacetWatchBridgeError.invalidTransferMetadata) {
            _ = try FacetWatchBridge.ingestReceivedFile(
                at: sourceURL,
                transferMetadata: ["id": "only-id"],
                into: queue
            )
        }
    }

    @Test("Status snapshot merges pending uploads and synced notes and caps at 10 entries")
    func buildsBoundedStatusSnapshot() throws {
        let pending = [
            FacetPendingVoiceNoteUpload(
                id: "note-pending",
                recordedAt: "2026-12-07T20:00:00Z",
                durationSeconds: 9.0,
                sourceDevice: "Apple Watch",
                fileName: "note-pending.m4a"
            )
        ]
        let synced = (0..<12).map(Self.sampleVoiceNote(index:))

        let snapshot = FacetWatchBridge.buildStatusSnapshot(
            voiceNotes: synced,
            pendingUploads: pending
        )
        #expect(snapshot.items.count == 10)
        #expect(snapshot.items[0].id == "note-pending")
        #expect(snapshot.items[0].statusRaw == VoiceNoteStatus.pending.rawValue)
        #expect(snapshot.items[1].id == "note-11")
        #expect(snapshot.items[1].title == "Voice Note")
        #expect(snapshot.items[1].statusRaw == VoiceNoteStatus.processing.rawValue)

        let roundTripped = try #require(
            WatchVoiceNoteStatusSnapshot(applicationContext: snapshot.toApplicationContext())
        )
        #expect(roundTripped == snapshot)
    }

    private static func sampleVoiceNote(index: Int) -> VoiceNote {
        let minute = index < 10 ? "0\(index)" : "\(index)"
        return VoiceNote(
            id: "note-\(index)",
            user_id: "user-1",
            title: index == 11 ? "" : "Note \(index)",
            summary: "",
            transcript: "",
            raw_transcript: "",
            status: index == 11 ? .processing : .ready,
            error_message: nil,
            duration_seconds: 15,
            audio_mime_type: "audio/mp4",
            audio_byte_size: 1024,
            source_device: "Apple Watch",
            tags: [],
            suggested_tasks: [],
            recorded_at: "2026-12-07T19:\(minute):00Z",
            processed_at: nil,
            is_archived: false,
            is_deleted: false,
            created_at: "2026-12-07T19:\(minute):00Z",
            updated_at: "2026-12-07T19:\(minute):00Z"
        )
    }
}
