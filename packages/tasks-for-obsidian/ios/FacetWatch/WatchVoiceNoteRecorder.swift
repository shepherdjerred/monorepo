import AVFAudio
import Foundation
import OSLog
import Observation

/// Metadata captured for a completed Apple Watch recording.
struct WatchCompletedRecording: Sendable {
    let id: String
    let fileURL: URL
    let durationSeconds: Double
    let recordedAt: Date
}

/// Errors raised while capturing audio on Apple Watch.
enum WatchVoiceNoteRecorderError: Error, LocalizedError, Sendable {
    case notRecording
    case failedToStart
    case emptyRecording

    var errorDescription: String? {
        switch self {
        case .notRecording:
            "No voice note recording is active."
        case .failedToStart:
            "Unable to start audio recording."
        case .emptyRecording:
            "The recorded audio file is empty."
        }
    }
}

/// `@Observable @MainActor` recorder writing MPEG-4 AAC `.m4a` voice notes into
/// app-private `Application Support/PendingVoiceNotes/`.
@Observable
@MainActor
final class WatchVoiceNoteRecorder {
    private static let logger = Logger(
        subsystem: "org.reactjs.native.example.TasksForObsidian.watchkitapp",
        category: "VoiceNoteRecorder"
    )
    private static let waveformBarCount = 14
    private static let baselineLevel = 0.14

    private(set) var isRecording = false
    private(set) var isStarting = false
    private(set) var elapsedSeconds: Double = 0
    private(set) var audioLevel: Double = 0
    private(set) var levelHistory: [Double] = Array(
        repeating: WatchVoiceNoteRecorder.baselineLevel,
        count: WatchVoiceNoteRecorder.waveformBarCount
    )
    private(set) var permissionDenied = false
    private(set) var errorMessage: String?
    private(set) var lastCompletedRecording: WatchCompletedRecording?

    private var startGeneration: UInt64 = 0
    private var recorder: AVAudioRecorder?
    private var activeRecordingID: String?
    private var activeRecordingURL: URL?
    private var activeRecordedAt: Date?
    private var meterTask: Task<Void, Never>?

    @discardableResult
    func startRecording() async -> Bool {
        guard !isRecording else { return true }
        guard !isStarting else { return false }
        isStarting = true
        let generation = startGeneration
        defer { isStarting = false }

        errorMessage = nil
        permissionDenied = false

        let granted = await AVAudioApplication.requestRecordPermission()
        guard startGeneration == generation, !Task.isCancelled else {
            return false
        }
        guard granted else {
            permissionDenied = true
            errorMessage = "Enable Microphone access in Settings to record voice notes."
            return false
        }

        do {
            let directoryURL = try WatchVoiceNotePendingStore.defaultDirectoryURL()
            let noteID = UUID().uuidString.lowercased()
            let fileURL = directoryURL.appendingPathComponent("\(noteID).m4a")

            let newRecorder = try Self.makeStartedRecorder(at: fileURL)

            recorder = newRecorder
            activeRecordingID = noteID
            activeRecordingURL = fileURL
            activeRecordedAt = Date()
            elapsedSeconds = 0
            audioLevel = 0
            levelHistory = Array(
                repeating: Self.baselineLevel,
                count: Self.waveformBarCount
            )
            isRecording = true
            startMeterLoop()
            return true
        } catch {
            Self.logger.error(
                "Watch recording failed to start: \(error.localizedDescription, privacy: .public)"
            )
            errorMessage = error.localizedDescription
            deactivateAudioSession()
            return false
        }
    }

    private static func makeStartedRecorder(at fileURL: URL) throws -> AVAudioRecorder {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .spokenAudio)
        try session.setActive(true)

        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 24_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 48_000,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ]
        let newRecorder = try AVAudioRecorder(url: fileURL, settings: settings)
        newRecorder.isMeteringEnabled = true
        guard newRecorder.prepareToRecord(), newRecorder.record() else {
            throw WatchVoiceNoteRecorderError.failedToStart
        }
        return newRecorder
    }

    func stopAndSave() throws -> URL {
        guard
            let activeRecorder = recorder,
            let fileURL = activeRecordingURL,
            let noteID = activeRecordingID
        else {
            throw WatchVoiceNoteRecorderError.notRecording
        }

        stopMeterLoop()
        let finalDuration = max(elapsedSeconds, activeRecorder.currentTime)
        let recordedAt = activeRecordedAt ?? Date()
        activeRecorder.stop()
        recorder = nil
        activeRecordingID = nil
        activeRecordingURL = nil
        activeRecordedAt = nil
        isRecording = false
        audioLevel = 0
        deactivateAudioSession()

        let attributes = try FileManager.default.attributesOfItem(atPath: fileURL.path)
        let fileSize = (attributes[.size] as? NSNumber)?.intValue ?? 0
        guard fileSize > 0 else {
            removeFileIfExists(at: fileURL)
            throw WatchVoiceNoteRecorderError.emptyRecording
        }

        lastCompletedRecording = WatchCompletedRecording(
            id: noteID,
            fileURL: fileURL,
            durationSeconds: finalDuration,
            recordedAt: recordedAt
        )
        return fileURL
    }

    func cancelRecording() {
        startGeneration &+= 1
        stopMeterLoop()
        if let activeRecorder = recorder {
            activeRecorder.stop()
        }
        recorder = nil
        isRecording = false
        elapsedSeconds = 0
        audioLevel = 0
        levelHistory = Array(
            repeating: Self.baselineLevel,
            count: Self.waveformBarCount
        )
        if let fileURL = activeRecordingURL {
            removeFileIfExists(at: fileURL)
        }
        activeRecordingID = nil
        activeRecordingURL = nil
        activeRecordedAt = nil
        deactivateAudioSession()
    }

    static func formattedDuration(_ seconds: Double) -> String {
        let clamped = max(0, Int(seconds.rounded(.down)))
        let minutes = clamped / 60
        let remaining = clamped % 60
        let paddedSeconds = remaining < 10 ? "0\(remaining)" : "\(remaining)"
        return "\(minutes):\(paddedSeconds)"
    }

    private func startMeterLoop() {
        stopMeterLoop()
        meterTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let activeRecorder = self.recorder else { return }
                activeRecorder.updateMeters()
                let power = Double(activeRecorder.averagePower(forChannel: 0))
                let normalized = min(max((power + 55.0) / 55.0, 0.0), 1.0)
                self.elapsedSeconds = activeRecorder.currentTime
                self.audioLevel = normalized
                var nextHistory = self.levelHistory
                if !nextHistory.isEmpty {
                    nextHistory.removeFirst()
                }
                nextHistory.append(max(Self.baselineLevel, normalized))
                self.levelHistory = nextHistory

                do {
                    try await Task.sleep(for: .milliseconds(80))
                } catch {
                    return
                }
            }
        }
    }

    private func stopMeterLoop() {
        meterTask?.cancel()
        meterTask = nil
    }

    private func deactivateAudioSession() {
        do {
            try AVAudioSession.sharedInstance().setActive(
                false,
                options: [.notifyOthersOnDeactivation]
            )
        } catch {
            Self.logger.error(
                "Watch audio session deactivation failed: \(error.localizedDescription, privacy: .public)"
            )
        }
    }

    private func removeFileIfExists(at fileURL: URL) {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        do {
            try FileManager.default.removeItem(at: fileURL)
        } catch {
            Self.logger.error(
                "Watch temp audio cleanup failed: \(error.localizedDescription, privacy: .public)"
            )
        }
    }
}
