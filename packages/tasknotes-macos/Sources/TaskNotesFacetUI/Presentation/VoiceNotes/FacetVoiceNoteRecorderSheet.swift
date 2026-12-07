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
        @State private var isRecording = false
        @State private var isSaving = false
        @State private var elapsedSeconds: Double = 0
        @State private var errorMessage: String?
        @State private var recorder: AVAudioRecorder?
        @State private var recordingURL: URL?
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
                        .disabled(isSaving)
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
            errorMessage = nil
            let granted = await AVAudioApplication.requestRecordPermission()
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
                    errorMessage = "Unable to start audio recording."
                    return
                }
                recorder = newRecorder
                recordingURL = fileURL
                elapsedSeconds = 0
                isRecording = true
                startTimer()
            } catch {
                errorMessage = error.localizedDescription
            }
        }

        private func finishAndUpload() async {
            guard let activeRecorder = recorder, let tempURL = recordingURL else { return }
            timerTask?.cancel()
            timerTask = nil
            let finalDuration = max(elapsedSeconds, activeRecorder.currentTime)
            activeRecorder.stop()
            recorder = nil
            isRecording = false
            isSaving = true

            let uploaded = await store.uploadVoiceNote(
                audioURL: tempURL,
                durationSeconds: finalDuration,
                sourceDevice: "iPhone"
            )
            removeTempFile(at: tempURL)
            recordingURL = nil
            isSaving = false
            onUploaded(uploaded)
            dismiss()
        }

        private func cancelRecording() {
            cleanupRecorder()
        }

        private func cleanupRecorder() {
            timerTask?.cancel()
            timerTask = nil
            recorder?.stop()
            recorder = nil
            isRecording = false
            if let tempURL = recordingURL {
                removeTempFile(at: tempURL)
                recordingURL = nil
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
