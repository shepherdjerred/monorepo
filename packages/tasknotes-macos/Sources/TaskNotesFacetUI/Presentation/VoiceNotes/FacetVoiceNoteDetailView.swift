import Foundation
import SwiftUI
import TaskNotesKit

/// Full detail viewer for a synced voice note: audio playback, editable title, AI summary,
/// tags, suggested task promotion/dismissal, cleaned/raw transcript, and note actions.
internal struct FacetVoiceNoteDetailView: View {
    let noteID: String
    let store: FacetStore
    let onDeleted: () -> Void

    @State private var player = FacetAudioPlayerModel()
    @State private var editedTitle = ""
    @State private var isReprocessing = false

    private var note: VoiceNote? {
        store.voiceNote(for: noteID)
    }

    var body: some View {
        Group {
            if let currentNote = note {
                detailScrollContent(currentNote)
            } else {
                ContentUnavailableView(
                    "Voice Note Unavailable",
                    systemImage: "waveform",
                    description: Text("This voice note was removed or is no longer available.")
                )
            }
        }
        .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.detail)
        .onAppear {
            if let currentNote = note {
                editedTitle = currentNote.title
                player.configureFallbackDuration(currentNote.duration_seconds)
            }
        }
        .onChange(of: noteID) {
            player.stop()
            editedTitle = note?.title ?? ""
            if let duration = note?.duration_seconds {
                player.configureFallbackDuration(duration)
            }
        }
        .onChange(of: note?.title) { _, updatedTitle in
            if let updatedTitle, editedTitle.isEmpty {
                editedTitle = updatedTitle
            }
        }
        .onDisappear {
            player.stop()
        }
        .task(id: detailPollingKey) {
            await pollWhileProcessing()
        }
    }

    private var detailPollingKey: String {
        guard let status = note?.status else { return "none" }
        let active = status == .pending || status == .processing
        return "\(noteID)-\(active)"
    }

    private func pollWhileProcessing() async {
        guard let currentNote = note,
            currentNote.status == .pending || currentNote.status == .processing
        else { return }
        for _ in 0..<120 {
            do {
                try await _Concurrency.Task.sleep(for: .seconds(3))
            } catch {
                return
            }
            guard !_Concurrency.Task.isCancelled else { return }
            await store.syncNow()
            guard let refreshed = store.voiceNote(for: noteID),
                refreshed.status == .pending || refreshed.status == .processing
            else { return }
        }
    }

    private func detailScrollContent(_ currentNote: VoiceNote) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                titleHeader(currentNote)
                statusBanner(currentNote)
                audioPlayerBar(currentNote)
                if !currentNote.summary.isEmpty {
                    summaryCard(currentNote.summary)
                }
                if !currentNote.tags.isEmpty {
                    tagChipsRow(currentNote.tags)
                }
                if !currentNote.suggested_tasks.isEmpty {
                    FacetVoiceNoteSuggestedTasksSection(note: currentNote, store: store)
                }
                FacetVoiceNoteTranscriptSection(note: currentNote)
                actionsBar(currentNote)
            }
            .padding(20)
        }
        #if os(iOS)
            .navigationTitle(currentNote.title.isEmpty ? "Voice Note" : currentNote.title)
            .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    private func titleHeader(_ currentNote: VoiceNote) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                TextField("Untitled voice note", text: $editedTitle)
                    .font(.title2.weight(.bold))
                    .textFieldStyle(.plain)
                    .onSubmit { commitTitleEdit(for: currentNote) }

                if editedTitle != currentNote.title,
                    !editedTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
                    Button("Save") { commitTitleEdit(for: currentNote) }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .tint(FacetNativeStyle.actionFill)
                }
            }

            HStack(spacing: 10) {
                Text(formattedRecordedDate(currentNote.recorded_at))
                Text("•")
                Text(FacetAudioPlayerModel.formattedDuration(currentNote.duration_seconds))
                    .monospacedDigit()
                if !currentNote.source_device.isEmpty {
                    Text("•")
                    Text(currentNote.source_device)
                }
                if currentNote.is_archived {
                    Text("Archived")
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(.secondary.opacity(0.16), in: .capsule)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func statusBanner(_ currentNote: VoiceNote) -> some View {
        switch currentNote.status {
        case .pending, .processing:
            HStack(spacing: 10) {
                ProgressView()
                    .controlSize(.small)
                Text("Transcribing and extracting tasks…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer()
            }
            .padding(12)
            .background(.secondary.opacity(0.1), in: .rect(cornerRadius: 10))
        case .failed:
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Processing failed")
                        .font(.subheadline.weight(.semibold))
                    if let message = currentNote.error_message, !message.isEmpty {
                        Text(message)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Button("Retry") {
                    _Concurrency.Task { await triggerReprocess(currentNote.id) }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(isReprocessing)
            }
            .padding(12)
            .background(Color.orange.opacity(0.12), in: .rect(cornerRadius: 10))
        case .ready:
            EmptyView()
        }
    }
}

extension FacetVoiceNoteDetailView {
    fileprivate func audioPlayerBar(_ currentNote: VoiceNote) -> some View {
        let totalDuration = max(player.duration, currentNote.duration_seconds)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 12) {
                Button {
                    _Concurrency.Task {
                        await player.togglePlayback(noteID: currentNote.id, store: store)
                    }
                } label: {
                    if player.isLoading {
                        ProgressView()
                            .controlSize(.small)
                            .frame(width: 28, height: 28)
                    } else {
                        Image(
                            systemName: player.isPlaying ? "pause.circle.fill" : "play.circle.fill"
                        )
                        .font(.title)
                        .foregroundStyle(FacetNativeStyle.brand)
                    }
                }
                .buttonStyle(.plain)
                .disabled(player.isLoading)
                .accessibilityLabel(player.isPlaying ? "Pause audio" : "Play audio")
                .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.playPause)

                Text(FacetAudioPlayerModel.formattedDuration(player.currentTime))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)

                Slider(
                    value: Binding(
                        get: { player.currentTime },
                        set: { player.seek(to: $0) }
                    ),
                    in: 0...max(totalDuration, 0.1)
                )
                .disabled(totalDuration <= 0)

                Text(FacetAudioPlayerModel.formattedDuration(totalDuration))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            if let errorMessage = player.errorMessage {
                Text(errorMessage)
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
        .padding(12)
        .background(.secondary.opacity(0.08), in: .rect(cornerRadius: 10))
    }

    fileprivate func summaryCard(_ summary: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("AI Summary", systemImage: "sparkles")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(summary)
                .font(.body)
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(.secondary.opacity(0.08), in: .rect(cornerRadius: 10))
    }

    fileprivate func tagChipsRow(_ tags: [String]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(tags, id: \.self) { tag in
                    Text("#\(tag)")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(FacetNativeStyle.brand.opacity(0.14), in: .capsule)
                        .foregroundStyle(FacetNativeStyle.brand)
                }
            }
        }
    }

    fileprivate func actionsBar(_ currentNote: VoiceNote) -> some View {
        HStack(spacing: 10) {
            Button {
                _Concurrency.Task { await triggerReprocess(currentNote.id) }
            } label: {
                Label("Reprocess", systemImage: "arrow.clockwise")
            }
            .buttonStyle(.bordered)
            .disabled(isReprocessing)

            Button {
                store.updateVoiceNote(
                    id: currentNote.id,
                    isArchived: .set(!currentNote.is_archived)
                )
            } label: {
                Label(
                    currentNote.is_archived ? "Unarchive" : "Archive",
                    systemImage: currentNote.is_archived ? "tray.and.arrow.up" : "archivebox"
                )
            }
            .buttonStyle(.bordered)

            Spacer()

            Button(role: .destructive) {
                player.stop()
                store.deleteVoiceNote(id: currentNote.id)
                onDeleted()
            } label: {
                Label("Delete", systemImage: "trash")
            }
            .buttonStyle(.bordered)
        }
        .padding(.top, 6)
    }

    fileprivate func commitTitleEdit(for currentNote: VoiceNote) {
        let trimmed = editedTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != currentNote.title else { return }
        store.updateVoiceNote(id: currentNote.id, title: trimmed)
    }

    fileprivate func triggerReprocess(_ id: String) async {
        isReprocessing = true
        _ = await store.reprocessVoiceNote(id: id)
        isReprocessing = false
    }

    fileprivate func formattedRecordedDate(_ isoString: String) -> String {
        guard let instant = ViewerCalendar.parseISO8601(isoString) else { return isoString }
        return instant.formatted(date: .abbreviated, time: .shortened)
    }
}
