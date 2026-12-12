import AppIntents
import Foundation
import Observation

/// Coordinates Action Button and Smart Stack intent launches with `FacetWatchApp`.
@Observable
@MainActor
final class WatchRecordingLaunchCoordinator {
    static let shared = WatchRecordingLaunchCoordinator()

    private(set) var startRecordingRequestID: UUID?

    private init() {}

    func requestStartRecording() {
        startRecordingRequestID = UUID()
    }

    func clearPendingRequest() {
        startRecordingRequestID = nil
    }
}

/// Apple Watch App Intent launching Facet directly into active voice note recording
/// for the Action Button and Smart Stack.
struct RecordVoiceNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Record Voice Note"
    static let description: IntentDescription =
        "Open Facet on Apple Watch and start recording a voice note."
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        WatchRecordingLaunchCoordinator.shared.requestStartRecording()
        return .result()
    }
}

/// Registers Facet Watch shortcuts for Action Button, Siri, and Smart Stack discovery.
struct FacetWatchShortcutsProvider: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: RecordVoiceNoteIntent(),
            phrases: [
                "Record a voice note in \(.applicationName)",
                "New voice note in \(.applicationName)",
                "Start recording in \(.applicationName)",
            ],
            shortTitle: "Record Note",
            systemImageName: "mic.circle.fill"
        )
    }
}
