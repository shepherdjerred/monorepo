#if os(iOS)
    import AVFAudio
    import Foundation
    import SwiftUI
    import TaskNotesKit

    /// Compact iOS audio recorder sheet capturing `.m4a` voice notes into `FacetVoiceNoteUploadQueue`.
    internal struct FacetVoiceNoteRecorderSheet: View {
        let store: FacetStore
        let onUploaded: (VoiceNote?) -> Void

        @Environment(\.dismiss) private var dismiss
        @State private var isStarting = false
        @State private var isRecording = false
        @State private var isSaving = false
        @State private var elapsedSeconds: Double = 0
        @State private var errorMessage: String?
        @State private var recorder: AVAudioRecorder?
        @State private var recordingID: String?
        @State private var recordingURL: URL?
        @State private var recordedDuration: Double = 0
        @State private var startGeneration: UInt64 = 0
        @State private var timerTask: _Concurrency.Task<Void, Never>?

        var body: some View {
            NavigationStack {
                VStack(spacing: 24) {
                    Spacer()
                    Image(systemName: isRecording ? "waveform.circle.fill" : "mic.circle.fill")
                        .font(.system(size: 72))
                        .foregroundStyle(isRecording ? FacetNativeStyle.brand : .secondary)
                        .symbolEffect(.pulse, isActive: isRecording)

                    Text(FacetAudioPlayerModel.formattedDuration(elapsedSeconds))
                        .font(.system(size: 44, weight: .semibold, design: .rounded))
                        .monospacedDigit()

                    Text(
                        isRecording
                            ? "Recording voice note…"
                            : (isSaving
                                ? "Saving and uploading…"
                                : "Tap Record to capture a voice note.")
                    )
                    .font(.subheadline)
                    .foregroundStyle(.secondary)

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(.red)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal)
                    }

                    Spacer()

                    if isRecording {
                        Button {
                            _Concurrency.Task { await finishAndUpload() }
                        } label: {
                            Label("Stop & Save", systemImage: "stop.circle.fill")
                                .font(.headline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(FacetNativeStyle.actionFill)
                        .disabled(isSaving)
                    } else if recordingURL != nil {
                        Button {
                            _Concurrency.Task { await savePendingRecording() }
                        } label: {
                            Label("Retry Save", systemImage: "arrow.clockwise.circle.fill")
                                .font(.headline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(FacetNativeStyle.actionFill)
                        .disabled(isSaving)
                    } else {
                        Button {
                            _Concurrency.Task { await startRecording() }
                        } label: {
                            Label("Start Recording", systemImage: "record.circle")
                                .font(.headline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(FacetNativeStyle.actionFill)
                        .disabled(isSaving || isStarting)
                    }
                }
                .padding(24)
                .navigationTitle("New Voice Note")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            cancelRecording()
                            dismiss()
                        }
                        .disabled(isSaving)
                    }
                }
            }
            .onDisappear {
                cleanupRecorder()
            }
        }

        private func startRecording() async {
            guard !isRecording, !isStarting else { return }
            isStarting = true
            let generation = startGeneration
            defer { isStarting = false }

            errorMessage = nil
            let granted = await AVAudioApplication.requestRecordPermission()
            guard startGeneration == generation, !_Concurrency.Task.isCancelled else {
                return
            }
            guard granted else {
                errorMessage = "Microphone access is required to record voice notes."
                return
            }
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(
                    .playAndRecord,
                    mode: .spokenAudio,
                    options: [.defaultToSpeaker]
                )
                try session.setActive(true)

                let noteID = UUID().uuidString.lowercased()
                let fileURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("facet-recording-\(noteID).m4a")
                let settings: [String: Any] = [
                    AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                    AVSampleRateKey: 16_000,
                    AVNumberOfChannelsKey: 1,
                    AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
                ]
                let newRecorder = try AVAudioRecorder(url: fileURL, settings: settings)
                guard newRecorder.record() else {
                    deactivateAudioSession()
                    errorMessage = "Unable to start audio recording."
                    return
                }
                recorder = newRecorder
                recordingID = noteID
                recordingURL = fileURL
                recordedDuration = 0
                elapsedSeconds = 0
                isRecording = true
                startTimer()
            } catch {
                deactivateAudioSession()
                errorMessage = error.localizedDescription
            }
        }

        private func finishAndUpload() async {
            guard let activeRecorder = recorder else { return }
            timerTask?.cancel()
            timerTask = nil
            recordedDuration = max(elapsedSeconds, activeRecorder.currentTime)
            activeRecorder.stop()
            recorder = nil
            isRecording = false
            deactivateAudioSession()
            await savePendingRecording()
        }

        private func savePendingRecording() async {
            guard let tempURL = recordingURL else { return }
            let noteID = recordingID ?? UUID().uuidString.lowercased()
            recordingID = noteID
            isSaving = true
            errorMessage = nil

            let uploaded = await store.uploadVoiceNote(
                id: noteID,
                audioURL: tempURL,
                durationSeconds: recordedDuration,
                sourceDevice: "iPhone"
            )
            let persistedInQueue = store.pendingVoiceNoteUploads.contains { $0.id == noteID }
            if uploaded != nil || persistedInQueue {
                removeTempFile(at: tempURL)
                recordingURL = nil
                recordingID = nil
                isSaving = false
                onUploaded(uploaded)
                dismiss()
            } else {
                isSaving = false
                errorMessage =
                    store.errorBanner
                    ?? "Could not save recording. Tap Retry Save to try again."
            }
        }

        private func cancelRecording() {
            cleanupRecorder()
        }

        private func cleanupRecorder() {
            startGeneration &+= 1
            timerTask?.cancel()
            timerTask = nil
            let hadActiveRecorder = recorder != nil || isRecording
            recorder?.stop()
            recorder = nil
            isRecording = false
            if hadActiveRecorder {
                deactivateAudioSession()
            }
            if let tempURL = recordingURL {
                removeTempFile(at: tempURL)
                recordingURL = nil
            }
            recordingID = nil
        }

        private func deactivateAudioSession() {
            do {
                try AVAudioSession.sharedInstance().setActive(
                    false,
                    options: [.notifyOthersOnDeactivation]
                )
            } catch {
                // Best-effort audio session deactivation.
            }
        }

        private func removeTempFile(at url: URL) {
            if FileManager.default.fileExists(atPath: url.path) {
                do {
                    try FileManager.default.removeItem(at: url)
                } catch {
                    // Best-effort temp file cleanup.
                }
            }
        }

        private func startTimer() {
            timerTask?.cancel()
            timerTask = _Concurrency.Task {
                while !_Concurrency.Task.isCancelled {
                    if let activeRecorder = recorder {
                        elapsedSeconds = activeRecorder.currentTime
                    }
                    do {
                        try await _Concurrency.Task.sleep(for: .milliseconds(200))
                    } catch {
                        return
                    }
                }
            }
        }
    }
#endif
