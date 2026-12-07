import AVFAudio
import Foundation
import Observation
import TaskNotesKit

/// Playback state and lazy authenticated audio loading for a single voice note.
@Observable
internal final class FacetAudioPlayerModel {
    var isLoading = false
    var isPlaying = false
    var currentTime: TimeInterval = 0
    var duration: TimeInterval = 0
    var errorMessage: String?

    @ObservationIgnored private var loadedNoteID: String?
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var loadTask: _Concurrency.Task<Void, Never>?
    @ObservationIgnored private var loadGeneration: UInt64 = 0
    @ObservationIgnored private var progressTask: _Concurrency.Task<Void, Never>?

    func configureFallbackDuration(_ seconds: Double) {
        if duration == 0 && seconds > 0 {
            duration = seconds
        }
    }

    func togglePlayback(noteID: String, store: FacetStore) async {
        if loadedNoteID == noteID, let existing = player {
            if existing.isPlaying {
                existing.pause()
                isPlaying = false
                progressTask?.cancel()
            } else {
                startPlaying(existing)
            }
            return
        }

        stop()
        let generation = loadGeneration
        isLoading = true
        errorMessage = nil

        let task = _Concurrency.Task {
            defer {
                if loadGeneration == generation {
                    isLoading = false
                    loadTask = nil
                }
            }

            do {
                #if os(iOS)
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.playback, mode: .spokenAudio)
                    try session.setActive(true)
                #endif
                let localURL = try await store.loadVoiceNoteAudio(id: noteID)
                guard loadGeneration == generation, !_Concurrency.Task.isCancelled else {
                    return
                }
                let created = try AVAudioPlayer(contentsOf: localURL)
                created.prepareToPlay()
                guard loadGeneration == generation, !_Concurrency.Task.isCancelled else {
                    return
                }
                player = created
                loadedNoteID = noteID
                duration = created.duration
                currentTime = 0
                startPlaying(created)
            } catch {
                guard loadGeneration == generation, !_Concurrency.Task.isCancelled else {
                    return
                }
                errorMessage = error.localizedDescription
            }
        }
        loadTask = task
        await task.value
    }

    func seek(to seconds: TimeInterval) {
        let clamped = max(0, min(seconds, duration))
        currentTime = clamped
        player?.currentTime = clamped
    }

    func stop() {
        loadGeneration &+= 1
        loadTask?.cancel()
        loadTask = nil
        isLoading = false
        progressTask?.cancel()
        progressTask = nil
        player?.stop()
        player = nil
        loadedNoteID = nil
        isPlaying = false
        currentTime = 0
    }

    private func startPlaying(_ activePlayer: AVAudioPlayer) {
        if activePlayer.currentTime >= activePlayer.duration, activePlayer.duration > 0 {
            activePlayer.currentTime = 0
        }
        guard activePlayer.play() else {
            errorMessage = "Audio playback could not start."
            return
        }
        isPlaying = true
        startProgressLoop()
    }

    private func startProgressLoop() {
        progressTask?.cancel()
        progressTask = _Concurrency.Task {
            while !_Concurrency.Task.isCancelled {
                guard let activePlayer = player else {
                    isPlaying = false
                    return
                }
                currentTime = activePlayer.currentTime
                if !activePlayer.isPlaying {
                    isPlaying = false
                    if activePlayer.duration > 0,
                        activePlayer.currentTime >= activePlayer.duration - 0.05
                    {
                        currentTime = 0
                    }
                    return
                }
                do {
                    try await _Concurrency.Task.sleep(for: .milliseconds(200))
                } catch {
                    return
                }
            }
        }
    }

    static func formattedDuration(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "0:00" }
        let rounded = Int(seconds.rounded())
        let minutes = rounded / 60
        let remaining = rounded % 60
        return "\(minutes):\(remaining < 10 ? "0" : "")\(remaining)"
    }
}
