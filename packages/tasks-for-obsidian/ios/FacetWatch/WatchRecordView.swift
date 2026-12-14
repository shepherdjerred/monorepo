import SwiftUI
import WatchKit

/// Primary Apple Watch capture screen with one-tap record/stop, live audio waveform bars,
/// haptic feedback, and pending-sync indicator.
struct WatchRecordView: View {
    let recorder: WatchVoiceNoteRecorder
    let session: WatchVoiceNoteSession
    let launchCoordinator: WatchRecordingLaunchCoordinator

    @State private var showQueuedBanner = false
    @State private var bannerDismissTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 8) {
            topStatusRow

            Spacer(minLength: 2)

            if recorder.isRecording {
                waveformBars
                    .frame(height: 24)
                    .padding(.horizontal, 8)
            } else if showQueuedBanner {
                queuedBanner
            } else if recorder.permissionDenied {
                permissionWarning
            }

            recordButton

            bottomControls
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .onChange(of: launchCoordinator.startRecordingRequestID) { _, newValue in
            guard newValue != nil else { return }
            launchCoordinator.clearPendingRequest()
            Task { await handleStartRecording() }
        }
        .task {
            if launchCoordinator.startRecordingRequestID != nil {
                launchCoordinator.clearPendingRequest()
                await handleStartRecording()
            }
        }
    }

    @ViewBuilder
    private var topStatusRow: some View {
        if recorder.isRecording {
            Text(WatchVoiceNoteRecorder.formattedDuration(recorder.elapsedSeconds))
                .font(.system(.title3, design: .rounded, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(.primary)
                .accessibilityLabel("Recording duration")
        } else if session.pendingCount > 0 {
            Label(
                session.pendingCount == 1
                    ? "1 waiting for iPhone"
                    : "\(session.pendingCount) waiting for iPhone",
                systemImage: "iphone.and.arrow.forward"
            )
            .font(.caption2.weight(.medium))
            .foregroundStyle(.orange)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(.orange.opacity(0.16), in: Capsule())
        } else {
            Text("Facet")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
        }
    }

    private var waveformBars: some View {
        HStack(alignment: .center, spacing: 3) {
            ForEach(Array(recorder.levelHistory.enumerated()), id: \.offset) { entry in
                Capsule()
                    .fill(Color.red.gradient)
                    .frame(width: 4, height: max(4, CGFloat(entry.element) * 24))
            }
        }
        .animation(.easeOut(duration: 0.08), value: recorder.levelHistory)
        .accessibilityHidden(true)
    }

    private var queuedBanner: some View {
        Label("Queued for iPhone", systemImage: "checkmark.circle.fill")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(.green)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(.green.opacity(0.18), in: Capsule())
            .transition(.opacity.combined(with: .scale))
    }

    private var permissionWarning: some View {
        Text("Microphone permission required in Watch Settings.")
            .font(.caption2)
            .foregroundStyle(.red)
            .multilineTextAlignment(.center)
            .lineLimit(2)
    }

    private var recordButton: some View {
        Button {
            if recorder.isRecording {
                handleStopRecording()
            } else {
                Task { await handleStartRecording() }
            }
        } label: {
            ZStack {
                Circle()
                    .stroke(Color.red.opacity(0.4), lineWidth: 3)
                    .frame(width: 74, height: 74)

                if recorder.isRecording {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Color.red)
                        .frame(width: 28, height: 28)
                } else {
                    Circle()
                        .fill(Color.red)
                        .frame(width: 60, height: 60)
                        .overlay {
                            Image(systemName: "mic.fill")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(.white)
                        }
                }
            }
        }
        .buttonStyle(.plain)
        .disabled(recorder.isStarting)
        .accessibilityLabel(recorder.isRecording ? "Stop and Save Recording" : "Record Voice Note")
    }

    @ViewBuilder
    private var bottomControls: some View {
        if recorder.isRecording {
            Button(role: .destructive) {
                recorder.cancelRecording()
                WKInterfaceDevice.current().play(.failure)
            } label: {
                Text("Cancel")
                    .font(.caption.weight(.medium))
            }
            .buttonStyle(.bordered)
            .controlSize(.mini)
        } else if let errorMessage = recorder.errorMessage ?? session.lastErrorMessage {
            Text(errorMessage)
                .font(.caption2)
                .foregroundStyle(.red)
                .multilineTextAlignment(.center)
                .lineLimit(2)
        } else {
            Text("Tap to Record")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private func handleStartRecording() async {
        guard !recorder.isRecording, !recorder.isStarting else { return }
        showQueuedBanner = false
        bannerDismissTask?.cancel()
        let started = await recorder.startRecording()
        if started {
            WKInterfaceDevice.current().play(.start)
        } else {
            WKInterfaceDevice.current().play(.failure)
        }
    }

    private func handleStopRecording() {
        do {
            let fileURL = try recorder.stopAndSave()
            WKInterfaceDevice.current().play(.stop)
            guard let completed = recorder.lastCompletedRecording else {
                WKInterfaceDevice.current().play(.failure)
                return
            }
            let queued = session.enqueueAndTransfer(
                id: completed.id,
                fileURL: fileURL,
                durationSeconds: completed.durationSeconds,
                recordedAt: completed.recordedAt
            )
            if queued {
                WKInterfaceDevice.current().play(.success)
                presentQueuedBanner()
            } else {
                WKInterfaceDevice.current().play(.failure)
            }
        } catch {
            WKInterfaceDevice.current().play(.failure)
        }
    }

    private func presentQueuedBanner() {
        bannerDismissTask?.cancel()
        withAnimation(.easeInOut(duration: 0.2)) {
            showQueuedBanner = true
        }
        bannerDismissTask = Task {
            do {
                try await Task.sleep(for: .seconds(2.5))
                if !Task.isCancelled {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        showQueuedBanner = false
                    }
                }
            } catch {
                // Dismiss timer cancelled by a newer recording action.
            }
        }
    }
}
