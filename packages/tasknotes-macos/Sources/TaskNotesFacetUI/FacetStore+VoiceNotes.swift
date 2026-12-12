public import Foundation
import OSLog
public import TaskNotesKit

/// Errors raised when loading voice note audio for playback.
public enum FacetVoiceNoteAudioError: Error, LocalizedError, Sendable, Equatable {
    case notConnected
    case invalidNoteID(String)

    public var errorDescription: String? {
        switch self {
        case .notConnected:
            "Connect to your Facet server in Settings to play voice notes."
        case .invalidNoteID(let id):
            "Invalid voice note identifier: \(id)."
        }
    }
}

extension FacetStore {
    internal static func openDefaultVoiceNoteUploadQueue(
        releaseSmoke: Bool,
        defaults: UserDefaults
    ) -> FacetVoiceNoteUploadQueue? {
        guard !releaseSmoke else { return nil }
        do {
            let folder =
                defaults.string(forKey: UITesting.storageFolderDefaultsKey)
                .flatMap { $0.isEmpty ? nil : $0 } ?? "Facet"
            let queueURL = try FacetVoiceNoteUploadQueue.defaultQueueURL(folderName: folder)
            return try FacetVoiceNoteUploadQueue(directory: queueURL)
        } catch {
            logger.error(
                "Voice note upload queue open failed: \(error.localizedDescription, privacy: .public)"
            )
            return nil
        }
    }

    // MARK: - Voice Notes Queries

    public var voiceNotes: [VoiceNote] {
        localStore.voiceNotes
    }

    public var activeVoiceNotes: [VoiceNote] {
        localStore.voiceNotes.filter { !$0.is_deleted && !$0.is_archived }
    }

    public var archivedVoiceNotes: [VoiceNote] {
        localStore.voiceNotes.filter { !$0.is_deleted && $0.is_archived }
    }

    public func voiceNote(for id: String) -> VoiceNote? {
        localStore.voiceNotes.first { $0.id == id && !$0.is_deleted }
    }

    public var hasProcessingVoiceNotes: Bool {
        activeVoiceNotes.contains { $0.status == .pending || $0.status == .processing }
    }

    /// Count of processing notes plus notes with unreviewed non-dismissed suggestions
    /// plus local pending uploads waiting to reach the server.
    public var voiceNotesBadgeCount: Int {
        let syncedCount = activeVoiceNotes.count { note in
            if note.status == .pending || note.status == .processing {
                return true
            }
            return Self.unreviewedSuggestedTaskCount(for: note) > 0
        }
        return syncedCount + pendingVoiceNoteUploads.count
    }

    public static func unreviewedSuggestedTaskCount(for note: VoiceNote) -> Int {
        note.suggested_tasks.count { !$0.dismissed && $0.created_task_id == nil }
    }

    // MARK: - Voice Notes Upload Queue & Actions

    public func refreshPendingVoiceNoteUploads() {
        guard let queue = voiceNoteUploadQueue else {
            pendingVoiceNoteUploads = []
            return
        }
        do {
            pendingVoiceNoteUploads = try queue.listPending()
        } catch {
            Self.logger.error(
                "Pending voice note scan failed: \(error.localizedDescription, privacy: .public)"
            )
            errorBanner = error.localizedDescription
        }
    }

    @discardableResult
    public func uploadVoiceNote(
        id: String = UUID().uuidString.lowercased(),
        audioURL: URL,
        durationSeconds: Double,
        sourceDevice: String,
        recordedAt: String? = nil,
        audioMimeType: String = "audio/mp4",
        fileName: String? = nil
    ) async -> VoiceNote? {
        let timestamp = recordedAt ?? ISO8601DateFormatter().string(from: Date())
        let resolvedName = fileName ?? "\(id).m4a"
        let metadata = FacetPendingVoiceNoteUpload(
            id: id,
            recordedAt: timestamp,
            durationSeconds: durationSeconds,
            sourceDevice: sourceDevice,
            audioMimeType: audioMimeType,
            fileName: resolvedName
        )
        if let queue = voiceNoteUploadQueue {
            do {
                _ = try queue.enqueue(audioURL: audioURL, metadata: metadata)
                refreshPendingVoiceNoteUploads()
            } catch {
                errorBanner = error.localizedDescription
                return nil
            }
            let uploaded = await drainPendingVoiceNoteUploads()
            return uploaded.first(where: { $0.id == id })
        }
        do {
            let audioData = try Data(contentsOf: audioURL)
            return await uploadVoiceNote(
                id: id,
                audioData: audioData,
                fileName: resolvedName,
                mimeType: audioMimeType,
                recordedAt: timestamp,
                durationSeconds: durationSeconds,
                sourceDevice: sourceDevice
            )
        } catch {
            errorBanner = error.localizedDescription
            return nil
        }
    }

    @discardableResult
    public func uploadVoiceNote(
        id: String = UUID().uuidString.lowercased(),
        audioData: Data,
        fileName: String? = nil,
        mimeType: String = "audio/mp4",
        recordedAt: String? = nil,
        durationSeconds: Double,
        sourceDevice: String
    ) async -> VoiceNote? {
        let timestamp = recordedAt ?? ISO8601DateFormatter().string(from: Date())
        let resolvedName = fileName ?? "\(id).m4a"
        if let queue = voiceNoteUploadQueue {
            let metadata = FacetPendingVoiceNoteUpload(
                id: id,
                recordedAt: timestamp,
                durationSeconds: durationSeconds,
                sourceDevice: sourceDevice,
                audioMimeType: mimeType,
                fileName: resolvedName
            )
            do {
                _ = try queue.enqueue(audioData: audioData, metadata: metadata)
                refreshPendingVoiceNoteUploads()
            } catch {
                errorBanner = error.localizedDescription
                return nil
            }
            let uploaded = await drainPendingVoiceNoteUploads()
            return uploaded.first(where: { $0.id == id })
        }
        guard let client = makeAPIClient() else { return nil }
        do {
            let uploaded = try await client.uploadVoiceNote(
                id: id,
                audioData: audioData,
                fileName: resolvedName,
                mimeType: mimeType,
                recordedAt: timestamp,
                durationSeconds: durationSeconds,
                sourceDevice: sourceDevice
            )
            localStore.upsertVoiceNote(uploaded)
            bumpRevision()
            return uploaded
        } catch {
            errorBanner = error.localizedDescription
            return nil
        }
    }

    @discardableResult
    public func drainPendingVoiceNoteUploads() async -> [VoiceNote] {
        guard let queue = voiceNoteUploadQueue else { return [] }
        do {
            let pending = try queue.listPending()
            pendingVoiceNoteUploads = pending
            guard !pending.isEmpty, let client = makeAPIClient() else { return [] }
            let uploaded = try await queue.drain(using: client)
            for note in uploaded {
                localStore.upsertVoiceNote(note)
            }
            refreshPendingVoiceNoteUploads()
            if !uploaded.isEmpty {
                bumpRevision()
            }
            return uploaded
        } catch {
            errorBanner = error.localizedDescription
            refreshPendingVoiceNoteUploads()
            return []
        }
    }

    public func removePendingVoiceNoteUpload(id: String) {
        guard let queue = voiceNoteUploadQueue else { return }
        do {
            try queue.remove(id: id)
            refreshPendingVoiceNoteUploads()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    @discardableResult
    public func promoteSuggestedTask(
        voiceNoteID: String,
        suggestedTaskID: String
    ) async -> TaskNotesKit.Task? {
        guard let client = makeAPIClient() else { return nil }
        do {
            let promoted = try await client.promoteSuggestedTask(
                voiceNoteID: voiceNoteID,
                suggestedTaskID: suggestedTaskID
            )
            localStore.applyPromotedTask(promoted.task, voiceNote: promoted.voiceNote)
            feedback.trigger(.created)
            bumpRevision()
            return promoted.task
        } catch {
            errorBanner = error.localizedDescription
            return nil
        }
    }

    @discardableResult
    public func dismissSuggestedTask(
        voiceNoteID: String,
        suggestedTaskID: String
    ) async -> VoiceNote? {
        guard let client = makeAPIClient() else { return nil }
        do {
            let updated = try await client.dismissSuggestedTask(
                voiceNoteID: voiceNoteID,
                suggestedTaskID: suggestedTaskID
            )
            localStore.upsertVoiceNote(updated)
            bumpRevision()
            return updated
        } catch {
            errorBanner = error.localizedDescription
            return nil
        }
    }

    @discardableResult
    public func reprocessVoiceNote(id: String) async -> VoiceNote? {
        guard let client = makeAPIClient() else { return nil }
        do {
            let updated = try await client.reprocessVoiceNote(id: id)
            localStore.upsertVoiceNote(updated)
            bumpRevision()
            return updated
        } catch {
            errorBanner = error.localizedDescription
            return nil
        }
    }

    public func updateVoiceNote(
        id: String,
        title: String? = nil,
        summary: String? = nil,
        transcript: String? = nil,
        tags: FacetFieldPatch<[String]> = .unchanged,
        isArchived: FacetFieldPatch<Bool> = .unchanged
    ) {
        localStore.updateVoiceNote(
            id: id,
            title: title,
            summary: summary,
            transcript: transcript,
            tags: tags,
            isArchived: isArchived
        )
        scheduleAutoSync()
    }

    public func deleteVoiceNote(id: String) {
        localStore.deleteVoiceNote(id: id)
        feedback.trigger(.deleted)
        scheduleAutoSync()
    }

    public func loadVoiceNoteAudio(id: String) async throws -> URL {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        guard !id.isEmpty, id.unicodeScalars.allSatisfy(allowed.contains) else {
            throw FacetVoiceNoteAudioError.invalidNoteID(id)
        }
        let cacheDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("FacetVoiceNotesAudio", isDirectory: true)
        try FileManager.default.createDirectory(
            at: cacheDirectory,
            withIntermediateDirectories: true
        )
        let cachedURL = cacheDirectory.appendingPathComponent("\(id).m4a")
        if FileManager.default.fileExists(atPath: cachedURL.path) {
            let existingData = try Data(contentsOf: cachedURL)
            if !existingData.isEmpty {
                return cachedURL
            }
        }
        guard let client = makeAPIClient() else {
            throw FacetVoiceNoteAudioError.notConnected
        }
        let audioData = try await client.voiceNoteAudio(id: id)
        try audioData.write(to: cachedURL, options: .atomic)
        return cachedURL
    }
}
