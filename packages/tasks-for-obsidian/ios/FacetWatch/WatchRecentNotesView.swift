import Foundation
import SwiftUI
import TaskNotesWatchBridge

/// Closed status representation for synced voice notes displayed on Apple Watch.
private enum WatchVoiceNoteDisplayStatus {
    case pending
    case processing
    case ready
    case failed
    case unknown

    init(statusRaw: String) {
        if statusRaw == "Pending" {
            self = .pending
        } else if statusRaw == "Processing" {
            self = .processing
        } else if statusRaw == "Ready" {
            self = .ready
        } else if statusRaw == "Failed" {
            self = .failed
        } else {
            self = .unknown
        }
    }

    var systemImage: String {
        switch self {
        case .pending:
            "clock"
        case .processing:
            "waveform"
        case .ready:
            "checkmark.circle.fill"
        case .failed:
            "exclamationmark.triangle.fill"
        case .unknown:
            "waveform.circle"
        }
    }

    var tint: Color {
        switch self {
        case .pending:
            .orange
        case .processing:
            .blue
        case .ready:
            .green
        case .failed:
            .red
        case .unknown:
            .secondary
        }
    }

    var label: String {
        switch self {
        case .pending:
            "Pending"
        case .processing:
            "Processing"
        case .ready:
            "Ready"
        case .failed:
            "Failed"
        case .unknown:
            "Synced"
        }
    }
}

/// Second Watch page listing locally queued recordings followed by recent synced notes from iPhone.
struct WatchRecentNotesView: View {
    let session: WatchVoiceNoteSession

    var body: some View {
        NavigationStack {
            List {
                if let errorMessage = session.lastErrorMessage {
                    Section("Sync Error") {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(errorMessage)
                                .font(.caption2)
                                .foregroundStyle(.red)
                                .lineLimit(3)
                            Button("Retry Sync") {
                                session.retryPendingTransfers()
                            }
                            .font(.caption2.weight(.semibold))
                        }
                    }
                }

                if !session.pendingNotes.isEmpty {
                    Section("Queued for iPhone") {
                        ForEach(session.pendingNotes, id: \.id) { pending in
                            HStack(spacing: 8) {
                                Image(systemName: "clock")
                                    .foregroundStyle(.orange)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Sending to iPhone")
                                        .font(.footnote.weight(.medium))
                                        .lineLimit(1)
                                    Text(
                                        WatchVoiceNoteRecorder.formattedDuration(
                                            pending.durationSeconds
                                        )
                                    )
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .monospacedDigit()
                                }
                            }
                        }
                    }
                }

                if !session.recentNotes.isEmpty {
                    Section("Recent Notes") {
                        ForEach(session.recentNotes) { note in
                            let displayStatus = WatchVoiceNoteDisplayStatus(
                                statusRaw: note.statusRaw
                            )
                            HStack(spacing: 8) {
                                Image(systemName: displayStatus.systemImage)
                                    .foregroundStyle(displayStatus.tint)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(note.title.isEmpty ? "Voice Note" : note.title)
                                        .font(.footnote.weight(.medium))
                                        .lineLimit(2)
                                    Text(displayStatus.label)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }

                if session.pendingNotes.isEmpty
                    && session.recentNotes.isEmpty
                    && session.lastErrorMessage == nil
                {
                    VStack(spacing: 6) {
                        Image(systemName: "waveform")
                            .font(.title3)
                            .foregroundStyle(.secondary)
                        Text("No Voice Notes")
                            .font(.footnote.weight(.semibold))
                        Text("Swipe up to record a note on your Watch.")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .listRowBackground(Color.clear)
                }
            }
            .navigationTitle("Notes")
        }
    }
}
