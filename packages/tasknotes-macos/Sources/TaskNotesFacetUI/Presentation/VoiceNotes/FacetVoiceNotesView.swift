import Foundation
import SwiftUI
import TaskNotesKit

/// Shared searchable chronological Voice Notes list for macOS and iOS, showing local pending
/// uploads alongside synced voice notes and polling while server transcription is in flight.
internal struct FacetVoiceNotesView: View {
    let store: FacetStore

    @State private var searchText = ""
    @State private var showArchived = false
    @State private var selectedNoteID: String?
    @State private var isDrainingUploads = false
    #if os(iOS)
        @State private var showingRecorder = false
    #endif

    private var displayedNotes: [VoiceNote] {
        let base =
            showArchived
            ? store.activeVoiceNotes + store.archivedVoiceNotes : store.activeVoiceNotes
        let trimmed = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return base }
        return base.filter { note in
            note.title.localizedStandardContains(trimmed)
                || note.summary.localizedStandardContains(trimmed)
                || note.transcript.localizedStandardContains(trimmed)
                || note.tags.contains { $0.localizedStandardContains(trimmed) }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            FacetSyncStatusBanners(store: store)
            #if os(macOS)
                desktopSplitBody
            #else
                mobileListBody
            #endif
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccessibilityIdentifier.detail(.section(.voiceNotes)))
        .task(id: store.hasProcessingVoiceNotes) {
            await pollProcessingNotes()
        }
    }

    private func pollProcessingNotes() async {
        guard store.hasProcessingVoiceNotes else { return }
        for _ in 0..<120 {
            do {
                try await _Concurrency.Task.sleep(for: .seconds(3))
            } catch {
                return
            }
            guard !_Concurrency.Task.isCancelled else { return }
            await store.syncNow()
            guard store.hasProcessingVoiceNotes else { return }
        }
    }

    #if os(macOS)
        private var desktopSplitBody: some View {
            HSplitView {
                VStack(spacing: 0) {
                    desktopHeaderBar
                    Divider()
                    notesScrollList
                }
                .frame(minWidth: 300, idealWidth: 360, maxWidth: 480)

                Group {
                    if let currentID = selectedNoteID, store.voiceNote(for: currentID) != nil {
                        FacetVoiceNoteDetailView(noteID: currentID, store: store) {
                            selectedNoteID = nil
                        }
                    } else {
                        ContentUnavailableView(
                            "Select a Voice Note",
                            systemImage: "waveform",
                            description: Text(
                                "Choose a voice note to listen, inspect its transcript, and promote suggested tasks."
                            )
                        )
                    }
                }
                .frame(minWidth: 360, maxWidth: .infinity, maxHeight: .infinity)
            }
            .onAppear {
                if selectedNoteID == nil {
                    selectedNoteID = displayedNotes.first?.id
                }
            }
        }

        private var desktopHeaderBar: some View {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Voice Notes")
                        .font(.title2.weight(.bold))
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    if !store.archivedVoiceNotes.isEmpty {
                        Toggle("Archived", isOn: $showArchived)
                            .toggleStyle(.checkbox)
                            .controlSize(.small)
                    }
                }
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                    TextField("Search voice notes", text: $searchText)
                        .textFieldStyle(.plain)
                        .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.search)
                    if !searchText.isEmpty {
                        Button {
                            searchText = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(.secondary.opacity(0.1), in: .rect(cornerRadius: 8))
            }
            .padding(14)
        }

        private var notesScrollList: some View {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if !store.pendingVoiceNoteUploads.isEmpty {
                        pendingUploadsSection
                    }
                    if displayedNotes.isEmpty && store.pendingVoiceNoteUploads.isEmpty {
                        emptyVoiceNotesState
                    } else {
                        ForEach(displayedNotes) { note in
                            Button {
                                selectedNoteID = note.id
                            } label: {
                                FacetVoiceNoteCard(
                                    note: note,
                                    isSelected: selectedNoteID == note.id
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier(
                                AccessibilityIdentifier.VoiceNotes.row(note.id))
                        }
                    }
                }
                .padding(12)
            }
            .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.list)
        }
    #endif

    #if os(iOS)
        private var mobileListBody: some View {
            List {
                if !store.pendingVoiceNoteUploads.isEmpty {
                    SwiftUI.Section("Pending Uploads") {
                        ForEach(store.pendingVoiceNoteUploads) { upload in
                            pendingUploadRow(upload)
                        }
                    }
                }
                if displayedNotes.isEmpty && store.pendingVoiceNoteUploads.isEmpty {
                    emptyVoiceNotesState
                        .listRowSeparator(.hidden)
                } else {
                    SwiftUI.Section {
                        ForEach(displayedNotes) { note in
                            NavigationLink {
                                FacetVoiceNoteDetailView(noteID: note.id, store: store) {}
                            } label: {
                                FacetVoiceNoteCard(note: note, isSelected: false)
                            }
                            .accessibilityIdentifier(
                                AccessibilityIdentifier.VoiceNotes.row(note.id))
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .searchable(text: $searchText, prompt: "Search voice notes")
            .navigationTitle("Voice Notes")
            .navigationBarTitleDisplayMode(.large)
            .refreshable {
                await store.syncNow()
            }
            .toolbar {
                if !store.archivedVoiceNotes.isEmpty || showArchived {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            showArchived.toggle()
                        } label: {
                            Label(
                                showArchived ? "Hide Archived" : "Show Archived",
                                systemImage: showArchived ? "archivebox.fill" : "archivebox"
                            )
                        }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showingRecorder = true
                    } label: {
                        Label("Record", systemImage: "mic.fill")
                    }
                    .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.record)
                }
            }
            .sheet(isPresented: $showingRecorder) {
                FacetVoiceNoteRecorderSheet(store: store) { _ in }
            }
            .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.list)
        }
    #endif
}

extension FacetVoiceNotesView {
    fileprivate var pendingUploadsSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Pending Uploads")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Retry All") {
                    _Concurrency.Task {
                        isDrainingUploads = true
                        _ = await store.drainPendingVoiceNoteUploads()
                        isDrainingUploads = false
                    }
                }
                .buttonStyle(.borderless)
                .font(.caption)
                .disabled(isDrainingUploads || !store.hasConfiguredToken)
            }
            ForEach(store.pendingVoiceNoteUploads) { upload in
                pendingUploadRow(upload)
            }
        }
        .padding(.bottom, 6)
    }

    fileprivate func pendingUploadRow(_ upload: FacetPendingVoiceNoteUpload) -> some View {
        HStack(spacing: 10) {
            if upload.lastError == nil {
                ProgressView()
                    .controlSize(.small)
            } else {
                Image(systemName: "exclamationmark.arrow.trianglehead.2.clockwise.rotate.90")
                    .foregroundStyle(.orange)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(upload.lastError == nil ? "Uploading…" : "Upload failed")
                    .font(.subheadline.weight(.medium))
                if let err = upload.lastError {
                    Text(err)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                } else {
                    let dur = FacetAudioPlayerModel.formattedDuration(upload.durationSeconds)
                    Text("\(upload.sourceDevice) · \(dur)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
            if upload.lastError != nil {
                Button("Retry") {
                    _Concurrency.Task {
                        isDrainingUploads = true
                        _ = await store.drainPendingVoiceNoteUploads()
                        isDrainingUploads = false
                    }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(isDrainingUploads || !store.hasConfiguredToken)
            }
        }
        .padding(10)
        .background(.secondary.opacity(0.08), in: .rect(cornerRadius: 8))
    }

    fileprivate var emptyVoiceNotesState: some View {
        let emptyMessage =
            "Record a voice note on Apple Watch or iPhone and it will appear here "
            + "with an AI summary and suggested tasks."
        return VStack(spacing: 8) {
            Image(systemName: "waveform")
                .font(.largeTitle)
                .foregroundStyle(.secondary)
            Text(searchText.isEmpty ? "No Voice Notes Yet" : "No Matching Voice Notes")
                .font(.headline)
            Text(searchText.isEmpty ? emptyMessage : "Try a different search term.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .accessibilityIdentifier(AccessibilityIdentifier.VoiceNotes.empty)
    }
}

private struct FacetVoiceNoteCard: View {
    let note: VoiceNote
    let isSelected: Bool

    private var unreviewedSuggestions: Int {
        FacetStore.unreviewedSuggestedTaskCount(for: note)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                if note.status == .pending || note.status == .processing {
                    ProgressView()
                        .controlSize(.small)
                    Text(note.title.isEmpty ? "Transcribing…" : note.title)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                } else {
                    if note.status == .failed {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(.orange)
                    }
                    Text(note.title.isEmpty ? "Untitled voice note" : note.title)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                }
                Spacer()
                Text(FacetAudioPlayerModel.formattedDuration(note.duration_seconds))
                    .font(.caption2.monospacedDigit())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(.secondary.opacity(0.14), in: .capsule)
            }

            if !note.summary.isEmpty {
                Text(note.summary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            HStack(spacing: 6) {
                Text(relativeDateLabel(note.recorded_at))
                    .font(.caption2)
                    .foregroundStyle(.secondary)

                ForEach(note.tags.prefix(3), id: \.self) { tag in
                    Text("#\(tag)")
                        .font(.caption2)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(FacetNativeStyle.brand.opacity(0.12), in: .capsule)
                        .foregroundStyle(FacetNativeStyle.brand)
                }

                Spacer()

                if unreviewedSuggestions > 0 {
                    Label("\(unreviewedSuggestions)", systemImage: "checklist")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(FacetNativeStyle.brand.opacity(0.16), in: .capsule)
                        .foregroundStyle(FacetNativeStyle.brand)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            isSelected ? FacetNativeStyle.brand.opacity(0.14) : Color.secondary.opacity(0.06),
            in: .rect(cornerRadius: 9)
        )
    }

    private func relativeDateLabel(_ isoString: String) -> String {
        guard let instant = ViewerCalendar.parseISO8601(isoString) else { return isoString }
        return instant.formatted(date: .abbreviated, time: .shortened)
    }
}
