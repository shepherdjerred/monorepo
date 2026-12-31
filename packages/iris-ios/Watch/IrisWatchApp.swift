import SwiftUI

@main
struct IrisWatchApp: App {
    var body: some Scene {
        WindowGroup {
            WatchHome()
        }
    }
}

private struct WatchHome: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = WatchIrisState()
    @State private var reviewing = false
    @State private var continuing = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button {
                        reviewing = true
                    } label: {
                        Label(
                            model.draft.text.isEmpty ? "Ask Iris" : "Resume draft",
                            systemImage: "waveform")
                    }
                    Button {
                        Task { await model.refresh() }
                    } label: {
                        Label("Check Status", systemImage: "arrow.clockwise")
                    }
                    .disabled(model.checking)
                }
                if let status = model.status {
                    response(status)
                } else if model.requestID != nil {
                    Label("Sent to Iris", systemImage: "checkmark.circle")
                }
                if let error = model.statusError ?? model.diskError {
                    Text(error).font(.footnote).foregroundStyle(.secondary)
                }
                if let threadID = model.status?.sessionId ?? model.threadID {
                    Section {
                        Button {
                            continuing = true
                        } label: {
                            Label(
                                "Continue on iPhone", systemImage: "iphone.and.arrow.right.inward")
                        }
                    }
                    .userActivity(IrisWatchHandoff.activityType, isActive: continuing) { activity in
                        activity.title = "Iris"
                        var route = ["sessionId": threadID]
                        if let reference = model.status?.approvalRef {
                            route["approvalRef"] = reference
                        }
                        activity.userInfo = route
                        activity.isEligibleForHandoff = true
                    }
                    if continuing {
                        Text("Open Iris from Handoff on your iPhone.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Iris")
            .navigationDestination(isPresented: $reviewing) {
                WatchDraftReview(model: model) {
                    reviewing = false
                    continuing = false
                }
            }
        }
        .onAppear { model.start() }
        .task(id: RefreshKey(requestID: model.requestID, phase: scenePhase)) {
            guard scenePhase == .active else { return }
            await model.refresh()
            while model.status?.status == .running, model.statusError == nil {
                do {
                    try await Task.sleep(for: .seconds(4))
                } catch {
                    break
                }
                await model.refresh()
            }
        }
    }

    private struct RefreshKey: Equatable {
        let requestID: UUID?
        let phase: ScenePhase
    }

    private func response(_ current: IrisRequestStatus) -> some View {
        Section {
            Label(current.status.label, systemImage: current.status.icon)
                .font(.headline)
            if let answer = current.answer, !answer.isEmpty {
                Text(answer).font(.body)
            }
            if let time = current.date {
                Text("Updated \(time, style: .relative) ago")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

private struct WatchDraftReview: View {
    @Bindable var model: WatchIrisState
    let onSent: () -> Void

    var body: some View {
        List {
            Section("Draft") {
                TextField("Dictate or type", text: $model.draft.text)
                    .disabled(model.sending)
            }
            if let message = model.deliveryError ?? model.diskError {
                Text(message).font(.footnote).foregroundStyle(.secondary)
            }
            Button {
                Task { if await model.submit() { onSent() } }
            } label: {
                if model.sending {
                    ProgressView("Sending…")
                } else {
                    Label("Send", systemImage: "arrow.up.circle.fill")
                }
            }
            .disabled(model.sending || !model.draft.canSend)
        }
        .navigationTitle("Ask Iris")
        .onChange(of: model.draft.text) { _, _ in model.saveDraft() }
    }
}

extension IrisRequestStatus.Status {
    fileprivate var label: LocalizedStringKey {
        switch self {
        case .running: "Running"
        case .needsAttention: "Needs you"
        case .done: "Done"
        case .failed: "Failed"
        }
    }

    fileprivate var icon: String {
        switch self {
        case .running: "ellipsis.circle"
        case .needsAttention: "exclamationmark.bubble"
        case .done: "checkmark.circle"
        case .failed: "exclamationmark.circle"
        }
    }
}
