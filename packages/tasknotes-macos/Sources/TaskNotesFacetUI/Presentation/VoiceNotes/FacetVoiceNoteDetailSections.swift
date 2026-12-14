import Foundation
import SwiftUI
import TaskNotesKit

#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

private enum TranscriptDisplayMode: String, CaseIterable, Identifiable {
    case cleaned
    case raw

    var id: String { rawValue }

    var label: String {
        switch self {
        case .cleaned: "Cleaned"
        case .raw: "Raw"
        }
    }
}

internal struct FacetVoiceNoteSuggestedTasksSection: View {
    let note: VoiceNote
    let store: FacetStore

    @State private var busySuggestionIDs: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Suggested Tasks")
                .font(.headline)

            ForEach(note.suggested_tasks, id: \.id) { suggestion in
                suggestedTaskCard(suggestion)
            }
        }
    }

    private func suggestedTaskCard(_ suggestion: VoiceNoteSuggestedTask) -> some View {
        let isBusy = busySuggestionIDs.contains(suggestion.id)
        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(suggestion.title)
                    .font(.subheadline.weight(.semibold))
                    .strikethrough(suggestion.dismissed)
                    .foregroundStyle(suggestion.dismissed ? .secondary : .primary)

                if !suggestion.description.isEmpty {
                    Text(suggestion.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                suggestionMetadataRow(suggestion)
            }
            Spacer()
            suggestionActionControls(suggestion, isBusy: isBusy)
        }
        .padding(12)
        .background(.secondary.opacity(0.08), in: .rect(cornerRadius: 10))
    }

    @ViewBuilder
    private func suggestionMetadataRow(_ suggestion: VoiceNoteSuggestedTask) -> some View {
        if suggestion.suggested_project_name != nil || suggestion.suggested_due_date != nil
            || suggestion.suggested_priority != nil
        {
            HStack(spacing: 8) {
                if let projectName = suggestion.suggested_project_name, !projectName.isEmpty {
                    Label(projectName, systemImage: "folder")
                }
                if let dueDate = suggestion.suggested_due_date, !dueDate.isEmpty {
                    Label(dueDate, systemImage: "calendar")
                }
                if let priority = suggestion.suggested_priority {
                    Text(FacetNativeStyle.priorityTitle(priority))
                        .foregroundStyle(FacetNativeStyle.priorityColor(priority))
                        .fontWeight(.semibold)
                }
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func suggestionActionControls(
        _ suggestion: VoiceNoteSuggestedTask,
        isBusy: Bool
    ) -> some View {
        if let createdTaskID = suggestion.created_task_id {
            Button {
                store.selectedTaskId = createdTaskID
                store.showsInspector = true
            } label: {
                Label("Added", systemImage: "checkmark.circle.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.green)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.green.opacity(0.14), in: .capsule)
            }
            .buttonStyle(.plain)
            .help("Open created task")
        } else if suggestion.dismissed {
            Text("Dismissed")
                .font(.caption)
                .foregroundStyle(.secondary)
        } else {
            HStack(spacing: 6) {
                promoteButton(suggestion, isBusy: isBusy)
                dismissButton(suggestion, isBusy: isBusy)
            }
        }
    }

    private func promoteButton(
        _ suggestion: VoiceNoteSuggestedTask,
        isBusy: Bool
    ) -> some View {
        Button("Add to Facet") {
            _Concurrency.Task {
                busySuggestionIDs.insert(suggestion.id)
                _ = await store.promoteSuggestedTask(
                    voiceNoteID: note.id,
                    suggestedTaskID: suggestion.id
                )
                busySuggestionIDs.remove(suggestion.id)
            }
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.small)
        .tint(FacetNativeStyle.actionFill)
        .disabled(isBusy)
        .accessibilityIdentifier(
            AccessibilityIdentifier.VoiceNotes.promoteSuggestion(suggestion.id)
        )
    }

    private func dismissButton(
        _ suggestion: VoiceNoteSuggestedTask,
        isBusy: Bool
    ) -> some View {
        Button("Dismiss") {
            _Concurrency.Task {
                busySuggestionIDs.insert(suggestion.id)
                _ = await store.dismissSuggestedTask(
                    voiceNoteID: note.id,
                    suggestedTaskID: suggestion.id
                )
                busySuggestionIDs.remove(suggestion.id)
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(isBusy)
        .accessibilityIdentifier(
            AccessibilityIdentifier.VoiceNotes.dismissSuggestion(suggestion.id)
        )
    }
}

internal struct FacetVoiceNoteTranscriptSection: View {
    let note: VoiceNote

    @State private var transcriptMode: TranscriptDisplayMode = .cleaned
    @State private var copiedTranscript = false

    private var shownText: String {
        switch transcriptMode {
        case .cleaned:
            note.transcript.isEmpty ? note.raw_transcript : note.transcript
        case .raw:
            note.raw_transcript
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Transcript")
                    .font(.headline)
                Spacer()
                Picker("Transcript", selection: $transcriptMode) {
                    ForEach(TranscriptDisplayMode.allCases) { mode in
                        Text(mode.label).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 180)

                Button {
                    copyToPasteboard(shownText)
                    copiedTranscript = true
                } label: {
                    Label(
                        copiedTranscript ? "Copied" : "Copy",
                        systemImage: copiedTranscript ? "checkmark" : "doc.on.doc"
                    )
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(shownText.isEmpty)
            }

            if shownText.isEmpty {
                Text("Transcript not yet available.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                Text(shownText)
                    .font(.body)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(.secondary.opacity(0.06), in: .rect(cornerRadius: 10))
            }
        }
    }

    private func copyToPasteboard(_ text: String) {
        #if os(macOS)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        #else
            UIPasteboard.general.string = text
        #endif
    }
}
