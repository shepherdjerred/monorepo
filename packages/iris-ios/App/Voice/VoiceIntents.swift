import AppIntents
import Foundation
import Observation

@MainActor
@Observable
final class IrisVoiceDrafts {
    struct Pending: Identifiable {
        let id = UUID()
        let text: String
    }

    static let shared = IrisVoiceDrafts()
    var pending: Pending?

    private init() {}

    func review(_ text: String) throws {
        guard pending == nil else { throw VoiceDraftError.alreadyReviewing }
        var draft = IrisVoiceDraft()
        draft.text = text
        guard draft.canSend else { throw VoiceDraftError.invalidText }
        pending = Pending(text: text)
    }
}

private enum VoiceDraftError: LocalizedError {
    case alreadyReviewing, invalidText

    var errorDescription: String? {
        switch self {
        case .alreadyReviewing: "Finish reviewing the current Iris draft first."
        case .invalidText: "Add a request under 1 MB to review in Iris."
        }
    }
}

@available(iOS 27.3, *)
@AppEntity(.generable)
struct SpokenIrisRequest: TransientAppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Iris Request"

    @Property(
        title: "Request",
        description: "The user's actual question or instruction for Iris. Preserve their wording.")
    var text: String

    var displayRepresentation: DisplayRepresentation { .init(title: "\(text)") }
}

@available(iOS 27.3, *)
@AppIntent(.tool)
struct SendToIrisIntent: AppIntent {
    static let title: LocalizedStringResource = "Send to Iris"
    static let description = IntentDescription(
        "Opens a draft of a question or instruction for Iris. The user reviews it before sending.")
    static let supportedModes: IntentModes = .foreground
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @Parameter(title: "Iris Request", description: "The request the user wants to give Iris.")
    var request: SpokenIrisRequest

    @MainActor
    func perform() async throws -> some IntentResult {
        try IrisVoiceDrafts.shared.review(request.text)
        return .result()
    }
}

struct ReviewIrisDraftIntent: AppIntent {
    static let title: LocalizedStringResource = "Review Iris Draft"
    static let description = IntentDescription(
        "Opens dictated or typed text in Iris for review before sending.")
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @available(iOS 26.0, *)
    static let supportedModes: IntentModes = .foreground

    @Parameter(
        title: "Request",
        description: "Provide text from a previous action, such as Dictate Text.",
        requestValueDialog: "What should I tell Iris?")
    var text: String

    @MainActor
    func perform() async throws -> some IntentResult {
        try IrisVoiceDrafts.shared.review(text)
        return .result()
    }
}

struct IrisVoiceShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: ReviewIrisDraftIntent(),
            phrases: ["Tell \(.applicationName)", "Start a draft in \(.applicationName)"],
            shortTitle: "Review Draft",
            systemImageName: "waveform")
    }
}
