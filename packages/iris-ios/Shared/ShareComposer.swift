import SwiftUI

@MainActor
@Observable
final class ShareEditor {
    var draft = ShareDraft()
    var sessions: [Destination] = []
    var loading = true
    var sending = false
    var message: String?
    var needsRetry = false
    var activeStream: String? { sessions.first { $0.id == draft.destination }?.activeStreamId }
    private let client = IrisClient()
    private var previous: ShareDraft?
    private var loaded = false
    private let directory = FileManager.default.temporaryDirectory.appending(
        path: UUID().uuidString, directoryHint: .isDirectory)
    private let read: (URL) async throws -> ShareDraft
    private let finish: () -> Void

    init(read: @escaping (URL) async throws -> ShareDraft, finish: @escaping () -> Void) {
        self.read = read
        self.finish = finish
    }

    func prepare() async {
        loading = true
        needsRetry = false
        message = nil
        defer { loading = false }
        do {
            if !loaded {
                try FileManager.default.createDirectory(
                    at: directory, withIntermediateDirectories: true)
                draft = try await read(directory)
                loaded = true
            }
            sessions = try await client.destinations()
            if !sessions.contains(where: { $0.id == draft.destination }) {
                draft.destination = "new"
            }
        } catch {
            message = Self.describe(error)
            needsRetry = true
        }
    }

    func send() async {
        guard !sending, !loading, !needsRetry, draft.validation == nil else { return }
        sending = true
        message = nil
        defer { sending = false }
        draft.steerStreamID = activeStream
        if let previous, previous != draft {
            draft.shareID = UUID()
        }
        previous = draft
        do {
            try await client.send(draft, in: directory)
            Self.feedback(.success)
            UIAccessibility.post(notification: .announcement, argument: "Sent to Iris.")
            complete()
        } catch IrisError.rejected(409, let reason) {
            await prepare()
            if !needsRetry { message = "\(reason) Check the destination and try again." }
            Self.feedback(.error)
        } catch {
            message = Self.describe(error)
            Self.feedback(.error)
        }
    }

    func complete() {
        ShareDraft.cleanUp(directory)
        finish()
    }

    private static func describe(_ failure: Error) -> String {
        if failure is URLError {
            return "Can’t reach Iris. Check your connection and make sure Tailscale is connected."
        }
        return failure.localizedDescription
    }

    private static func feedback(_ kind: UINotificationFeedbackGenerator.FeedbackType) {
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        UINotificationFeedbackGenerator().notificationOccurred(kind)
    }
}

struct ShareComposer: View {
    @Bindable var editor: ShareEditor

    var body: some View {
        NavigationStack {
            Form {
                if editor.loading {
                    HStack {
                        ProgressView()
                        Text("Preparing share…")
                    }
                } else if !editor.needsRetry {
                    destination
                    content
                }
                if let message = editor.message {
                    Section {
                        Text(message).foregroundStyle(.red)
                        if editor.needsRetry {
                            Button("Try again") { Task { await editor.prepare() } }
                        }
                    }
                }
            }
            .disabled(editor.sending)
            .navigationTitle("Share to Iris")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: editor.complete).disabled(editor.sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if editor.sending {
                        ProgressView()
                    } else {
                        Button(editor.activeStream == nil ? "Send" : "Steer now") {
                            Task { await editor.send() }
                        }
                        .disabled(
                            editor.loading || editor.needsRetry || editor.draft.validation != nil)
                    }
                }
            }
        }
        .tint(Color(red: 0.70, green: 0.29, blue: 0.17))
        .interactiveDismissDisabled(editor.sending)
        .task { if editor.loading { await editor.prepare() } }
    }

    private var destination: some View {
        Section {
            Picker("To", selection: $editor.draft.destination) {
                Text("New chat").tag("new")
                ForEach(editor.sessions) { session in
                    Text(session.title).tag(session.id)
                }
            }
        } footer: {
            if editor.activeStream != nil {
                Text(
                    "Iris is replying in this chat. Steer now adds your message to the current reply."
                )
            }
        }
    }

    private var content: some View {
        Section("Message") {
            TextField("Add a message", text: $editor.draft.text, axis: .vertical)
                .lineLimit(3...10)
                .textFieldStyle(.plain)
            ForEach(editor.draft.files) { file in
                Label {
                    VStack(alignment: .leading) {
                        Text(file.name).lineLimit(2).truncationMode(.middle)
                        Text(Int64(file.bytes), format: .byteCount(style: .file)).font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } icon: {
                    Image(systemName: file.mediaType.hasPrefix("image/") ? "photo" : "doc")
                }
                .swipeActions {
                    Button("Remove", role: .destructive) {
                        editor.draft.files.removeAll { $0.id == file.id }
                    }
                }
            }
            if let validation = editor.draft.validation {
                Text(validation).foregroundStyle(.secondary)
            }
        }
    }
}
