import Foundation
import SwiftUI
import TaskNotesKit
import TaskNotesTestSupport
import Testing

@testable import TaskNotesFacetUI

@Suite("Voice Notes Store & Workspace UI")
@MainActor
struct FacetVoiceNotesUITests {
    @Test(
        "voiceNotesBadgeCount counts processing notes, unreviewed suggestions, and pending uploads")
    func badgeCountAndDeepLink() throws {
        let scratch = try TemporaryDirectory()
        let queue = try FacetVoiceNoteUploadQueue(
            directory: scratch.url.appending(path: "PendingVoiceNotes")
        )
        try queue.enqueue(
            audioData: Data("audio".utf8),
            metadata: FacetPendingVoiceNoteUpload(
                id: "pending-1", recordedAt: "2026-06-15T11:00:00Z", durationSeconds: 5,
                sourceDevice: "Apple Watch", fileName: "pending-1.m4a"
            )
        )

        let local = FacetLocalStore()
        local.upsertVoiceNote(Self.sampleNote(id: "vn-proc", title: "", status: .processing))
        local.upsertVoiceNote(
            Self.sampleNote(
                id: "vn-ready",
                title: "Groceries",
                status: .ready,
                suggestions: [Self.sampleSuggestion(id: "s-1", title: "Buy milk")]
            )
        )

        let store = Self.makeStore(local: local, queue: queue)
        #expect(store.pendingVoiceNoteUploads.count == 1)
        #expect(store.voiceNotesBadgeCount == 3)
        #expect(store.hasProcessingVoiceNotes == true)

        let link = try #require(URL(string: "tasknotes://voice-notes"))
        store.handleURL(link)
        #expect(store.destination == .section(.voiceNotes))
    }

    @Test("Renders Voice Notes workspace in Light and Dark appearances")
    func rendersVoiceNotesSnapshot() throws {
        let local = FacetLocalStore()
        local.upsertVoiceNote(
            Self.sampleNote(
                id: "vn-snap-1",
                title: "Design sync recap",
                status: .ready,
                tags: ["product", "watch"],
                suggestions: [Self.sampleSuggestion(id: "s-1", title: "Polish onboarding flow")]
            )
        )
        let store = Self.makeStore(local: local, queue: nil)
        store.destination = .section(.voiceNotes)

        for appearance in SnapshotAppearance.allCases {
            let shot = try OffscreenSnapshot.write(
                FacetRootView(store: store),
                named: "facet-macos-voice-notes",
                size: CGSize(width: 1180, height: 740),
                appearance: appearance
            )
            #expect(shot.byteCount > 15_000)
            #expect(shot.distinctColors >= 6)
        }
    }
}

extension FacetVoiceNotesUITests {
    fileprivate static func makeStore(
        local: FacetLocalStore,
        queue: FacetVoiceNoteUploadQueue?
    ) -> FacetStore {
        FacetStore(
            localStore: local,
            tokenStore: InMemoryTokenStore(token: "tok"),
            serverConfig: FacetServerConfiguration(
                suiteName: "red.sjer.facet.vn.\(UUID().uuidString)"
            ),
            isIsolatedLaunch: true,
            voiceNoteUploadQueue: queue
        )
    }

    fileprivate static func sampleSuggestion(id: String, title: String) -> VoiceNoteSuggestedTask {
        VoiceNoteSuggestedTask(
            id: id, title: title, description: "Review mobile empty states",
            suggested_project_name: "Facet", suggested_due_date: "2026-06-18",
            suggested_priority: .p2, created_task_id: nil, dismissed: false
        )
    }

    fileprivate static func sampleNote(
        id: String,
        title: String,
        status: VoiceNoteStatus,
        tags: [String] = [],
        suggestions: [VoiceNoteSuggestedTask] = []
    ) -> VoiceNote {
        VoiceNote(
            id: id, user_id: "u1", title: title,
            summary: status == .ready ? "Follow up on watch voice capture." : "",
            transcript: status == .ready ? "Let's ship watch voice capture." : "",
            raw_transcript: status == .ready ? "uh let's ship watch voice capture" : "",
            status: status, error_message: nil, duration_seconds: 42,
            audio_mime_type: "audio/mp4", audio_byte_size: 8192, source_device: "Apple Watch",
            tags: tags, suggested_tasks: suggestions, recorded_at: "2026-06-15T09:30:00Z",
            processed_at: status == .ready ? "2026-06-15T09:31:00Z" : nil,
            is_archived: false, is_deleted: false,
            created_at: "2026-06-15T09:30:00Z", updated_at: "2026-06-15T09:31:00Z"
        )
    }
}
