import SwiftUI

enum IrisVoiceSender {
    static func send(_ submission: IrisDraftSubmission) async throws -> String {
        let draft = ShareDraft(
            shareID: submission.id, destination: submission.destination,
            text: submission.text, steerStreamID: submission.streamID)
        return try await IrisClient().sendText(draft)
    }

    static func message(for error: Error) -> String {
        if error is URLError {
            return "Can’t reach Iris. Check your connection and make sure Tailscale is connected."
        }
        return error.localizedDescription
    }
}

extension View {
    func irisVoiceReview(onSent: @escaping (String) -> Void) -> some View {
        modifier(IrisVoiceReviewModifier(onSent: onSent))
    }
}

private struct IrisVoiceReviewModifier: ViewModifier {
    let onSent: (String) -> Void
    @Bindable private var drafts = IrisVoiceDrafts.shared

    func body(content: Content) -> some View {
        content.sheet(item: $drafts.pending) { pending in
            IrisVoiceReview(text: pending.text) { sessionID in
                drafts.pending = nil
                onSent(sessionID)
            }
        }
        #if DEBUG && targetEnvironment(simulator)
            .task {
                if ProcessInfo.processInfo.arguments.contains("--iris-fixture-voice"),
                    drafts.pending == nil
                {
                    drafts.pending = .init(text: "Check whether the nightly backups finished.")
                }
            }
        #endif
    }
}

private struct IrisVoiceReview: View {
    @Environment(\.dismiss) private var dismiss
    @State private var draft: IrisVoiceDraft
    @State private var sending = false
    @State private var failure: String?
    @State private var busyStreamID: String?
    private let onSent: (String) -> Void

    init(text: String, onSent: @escaping (String) -> Void) {
        var initial = IrisVoiceDraft()
        initial.text = text
        _draft = State(initialValue: initial)
        self.onSent = onSent
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Message") {
                    TextField("Your request", text: $draft.text, axis: .vertical)
                        .lineLimit(3...10)
                        .accessibilityIdentifier("irisVoiceDraftText")
                }
                if let failure {
                    Section { Text(failure).foregroundStyle(.red) }
                }
                if let busyStreamID {
                    Section("Home is busy") {
                        Button("Send in a new chat") { submit(destination: "new") }
                        Button("Steer now") { submit(streamID: busyStreamID) }
                    }
                    .disabled(!draft.canSend)
                }
            }
            .disabled(sending)
            .navigationTitle("Review Iris draft")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if sending {
                        ProgressView()
                    } else if busyStreamID == nil {
                        Button("Send") { submit() }
                            .disabled(!draft.canSend)
                    }
                }
            }
        }
        .interactiveDismissDisabled(sending)
    }

    private func submit(destination: String = "home", streamID: String? = nil) {
        guard !sending, draft.canSend else { return }
        let submission = draft.submission(destination: destination, streamID: streamID)
        sending = true
        failure = nil
        Task {
            defer { sending = false }
            do {
                onSent(try await IrisVoiceSender.send(submission))
            } catch IrisError.rejected(409, let reason) {
                do {
                    busyStreamID = try await IrisClient().destinations()
                        .first { $0.id == "home" }?.activeStreamId
                    failure = busyStreamID == nil ? reason : nil
                } catch {
                    failure = IrisVoiceSender.message(for: error)
                }
            } catch {
                failure = IrisVoiceSender.message(for: error)
            }
        }
    }
}
