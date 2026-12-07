import AVFAudio
import Foundation
import Synchronization
import TaskNotesKit

/// Revocation is synchronous, even while audio hardware is being prepared.
internal final class FacetAudioPermission: Sendable {
    private struct State: Sendable {
        var generation: UInt64 = 0
        var scenes: [UUID: UUID] = [:]
    }
    struct Owner: Sendable, Equatable {
        let id: UUID
        let activation: UUID
    }
    private let value = Mutex(State())
    nonisolated var generation: UInt64 { value.withLock { $0.generation } }
    nonisolated func invalidate() { value.withLock { $0.generation += 1 } }
    nonisolated func setScene(_ id: UUID, activation: UUID?) {
        value.withLock { $0.scenes[id] = activation }
    }
    nonisolated func allows(_ generation: UInt64, owner: Owner? = nil) -> Bool {
        value.withLock { state in
            state.generation == generation
                && (owner.map { state.scenes[$0.id] == $0.activation } ?? true)
        }
    }
}

nonisolated internal protocol FacetAudioVoice: AnyObject {
    var isPlaying: Bool { get }
    var currentTime: TimeInterval { get set }
    @discardableResult func prepareToPlay() -> Bool
    @discardableResult func play() -> Bool
    func stop()
}

nonisolated private final class FacetAVAudioVoice: FacetAudioVoice {
    private let player: AVAudioPlayer

    init(contentsOf url: URL) throws {
        player = try AVAudioPlayer(contentsOf: url)
    }

    var isPlaying: Bool { player.isPlaying }

    var currentTime: TimeInterval {
        get { player.currentTime }
        set { player.currentTime = newValue }
    }

    @discardableResult
    func prepareToPlay() -> Bool {
        player.prepareToPlay()
    }

    @discardableResult
    func play() -> Bool {
        player.play()
    }

    func stop() {
        player.stop()
    }
}

/// Audio hardware activation and polyphonic player pools never run on the UI actor.
internal actor FacetNativeAudioPlayer {
    typealias VoiceFactory = @Sendable (URL) throws -> sending any FacetAudioVoice

    private let maxVoicesPerCue: Int
    private let voiceFactory: VoiceFactory
    private var voicePools: [String: [any FacetAudioVoice]] = [:]
    private var nextRestartIndex: [String: Int] = [:]
    private var playerGeneration: UInt64 = 0

    init(
        maxVoicesPerCue: Int = 4,
        voiceFactory: @escaping VoiceFactory = { url in try FacetAVAudioVoice(contentsOf: url) }
    ) {
        self.maxVoicesPerCue = max(1, maxVoicesPerCue)
        self.voiceFactory = voiceFactory
    }

    func preload(
        _ urls: [String: URL],
        generation: UInt64,
        permission: FacetAudioPermission
    ) throws {
        guard permission.allows(generation) else { return }
        try configure()
        for (sound, url) in urls where voicePools[sound]?.isEmpty ?? true {
            guard permission.allows(generation) else { return }
            let voice = try voiceFactory(url)
            voice.prepareToPlay()
            voicePools[sound] = [voice]
        }
        playerGeneration = generation
    }

    func play(
        _ sound: String,
        url: URL,
        generation: UInt64,
        permission: FacetAudioPermission,
        owner: FacetAudioPermission.Owner? = nil
    ) throws -> Bool {
        guard permission.allows(generation, owner: owner) else {
            return false
        }
        try preload([sound: url], generation: generation, permission: permission)
        // Preparation can block on hardware. A scene/preference change during
        // that operation consumes this cue instead of playing it afterwards.
        guard permission.allows(generation, owner: owner) else {
            return false
        }
        let voice = try acquireVoice(for: sound, url: url)
        guard permission.allows(generation, owner: owner) else {
            return false
        }
        voice.currentTime = 0
        guard voice.play() else { throw FacetContractError.unsupportedResponse }
        playerGeneration = generation
        return true
    }

    func stop(before generation: UInt64) {
        guard playerGeneration < generation else { return }
        for pool in voicePools.values {
            for voice in pool {
                voice.stop()
            }
        }
        voicePools.removeAll()
        nextRestartIndex.removeAll()
    }

    func preloadedCueNames() -> Set<String> {
        Set(voicePools.keys)
    }

    func voiceCount(for sound: String) -> Int {
        voicePools[sound]?.count ?? 0
    }

    private func acquireVoice(for sound: String, url: URL) throws -> any FacetAudioVoice {
        var pool = voicePools[sound] ?? []
        if let idle = pool.first(where: { !$0.isPlaying }) {
            return idle
        }
        if pool.count < maxVoicesPerCue {
            let voice = try voiceFactory(url)
            voice.prepareToPlay()
            pool.append(voice)
            voicePools[sound] = pool
            return voice
        }
        let index = nextRestartIndex[sound, default: 0] % pool.count
        nextRestartIndex[sound] = (index + 1) % pool.count
        return pool[index]
    }

    private func configure() throws {
        #if os(iOS)
            try AVAudioSession.sharedInstance().setCategory(
                .ambient, mode: .default, options: [.mixWithOthers])
        #endif
    }
}
