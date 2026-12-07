import Foundation

extension FacetLocalStore {
    // MARK: - Voice Notes

    public func updateVoiceNote(
        id: String,
        title: String? = nil,
        summary: String? = nil,
        transcript: String? = nil,
        tags: FacetFieldPatch<[String]> = .unchanged,
        isArchived: FacetFieldPatch<Bool> = .unchanged
    ) {
        let now = Self.nowTimestamp()
        let wireArchived =
            isArchived == .set(true) ? true : (isArchived == .set(false) ? false : nil)
        let args = VoiceNoteUpdateArgs(
            id: id,
            title: title,
            summary: summary,
            transcript: transcript,
            tags: {
                switch tags {
                case .unchanged: nil
                case .set(let values): values
                case .clear: []
                }
            }(),
            is_archived: wireArchived
        )
        applyVoiceNoteUpdate(args, now: now)
        outbox.append(
            QueuedCommand(uuid: UUID().uuidString, temp_id: nil, command: .voiceNoteUpdate(args))
        )
        schedulePersistence()
    }

    public func deleteVoiceNote(id: String) {
        voiceNotes.removeAll(where: { $0.id == id })
        outbox.append(
            QueuedCommand(
                uuid: UUID().uuidString,
                temp_id: nil,
                command: .voiceNoteDelete(VoiceNoteDeleteArgs(id: id))
            )
        )
        schedulePersistence()
    }

    public func upsertVoiceNote(_ note: VoiceNote) {
        if note.is_deleted {
            voiceNotes.removeAll(where: { $0.id == note.id })
        } else if let index = voiceNotes.firstIndex(where: { $0.id == note.id }) {
            voiceNotes[index] = note
            voiceNotes = Self.sortedVoiceNotes(voiceNotes)
        } else {
            voiceNotes.append(note)
            voiceNotes = Self.sortedVoiceNotes(voiceNotes)
        }
        schedulePersistence()
    }

    public func applyPromotedTask(_ task: Task, voiceNote: VoiceNote) {
        if task.is_deleted {
            tasks.removeAll(where: { $0.id == task.id })
        } else if let index = tasks.firstIndex(where: { $0.id == task.id }) {
            tasks[index] = task
        } else {
            tasks.append(task)
        }
        upsertVoiceNote(voiceNote)
    }

    internal func applyVoiceNoteUpdate(_ args: VoiceNoteUpdateArgs, now: String) {
        guard let index = voiceNotes.firstIndex(where: { $0.id == args.id }) else { return }
        let current = voiceNotes[index]
        voiceNotes[index] = VoiceNote(
            id: current.id,
            user_id: current.user_id,
            title: args.title ?? current.title,
            summary: args.summary ?? current.summary,
            transcript: args.transcript ?? current.transcript,
            raw_transcript: current.raw_transcript,
            status: current.status,
            error_message: current.error_message,
            duration_seconds: current.duration_seconds,
            audio_mime_type: current.audio_mime_type,
            audio_byte_size: current.audio_byte_size,
            source_device: current.source_device,
            tags: args.tags ?? current.tags,
            suggested_tasks: current.suggested_tasks,
            recorded_at: current.recorded_at,
            processed_at: current.processed_at,
            is_archived: args.is_archived ?? current.is_archived,
            is_deleted: current.is_deleted,
            created_at: current.created_at,
            updated_at: now
        )
    }

    internal static func sortedVoiceNotes(_ notes: [VoiceNote]) -> [VoiceNote] {
        notes.sorted { lhs, rhs in
            if lhs.recorded_at != rhs.recorded_at {
                return lhs.recorded_at > rhs.recorded_at
            }
            return lhs.id < rhs.id
        }
    }
}
