public import Foundation
import OSLog
public import Observation
import SwiftUI
import TaskNotesKit

#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

public enum FacetHapticKind: String, Sendable, Equatable, CaseIterable {
    case success
    case light
    case selection
    case error
    case none
}

public enum FacetFeedbackEvent: String, Sendable, CaseIterable {
    case created
    case completed
    case deleted
    case reopened
    case undone
    case saved

    /// Audio cue name mapped directly from the shared `feedback.json` policy.
    public var cueName: String? {
        FacetFeedbackPolicy.shared.events[rawValue]?.sound
    }

    /// Haptic kind mapped directly from the shared `feedback.json` policy.
    public var hapticKind: FacetHapticKind {
        let raw = FacetFeedbackPolicy.shared.events[rawValue]?.haptic ?? "none"
        return FacetHapticKind(rawValue: raw) ?? .none
    }
}

@Observable
@MainActor
public final class FacetFeedbackController {
    private static let preferenceKey = "Facet.feedback.preference"
    nonisolated private static let logger = Logger(
        subsystem: "red.sjer.facet", category: "Feedback"
    )

    public private(set) var soundsEnabled: Bool
    public private(set) var hapticsEnabled: Bool
    public private(set) var preferenceError: String?

    private let defaults: UserDefaults
    private let policy = FacetFeedbackPolicy.shared
    internal let permission: FacetAudioPermission
    private let audioPlayer: FacetNativeAudioPlayer
    internal let soundURLs: [String: URL]
    private let enabledForLaunch: Bool
    private let hapticSink: (@MainActor (FacetHapticKind) -> Void)?

    private var hasRegisteredScene = false
    private var activeScenes: [UUID: UUID] = [:]
    private var currentSceneOwner: FacetAudioPermission.Owner?

    #if os(iOS)
        private let notificationGenerator = UINotificationFeedbackGenerator()
        private let lightImpactGenerator = UIImpactFeedbackGenerator(style: .light)
        private let selectionGenerator = UISelectionFeedbackGenerator()
    #endif

    public convenience init(defaults: UserDefaults = .standard, enabledForLaunch: Bool = true) {
        self.init(
            defaults: defaults,
            enabledForLaunch: enabledForLaunch,
            audioPlayer: FacetNativeAudioPlayer(),
            permission: FacetAudioPermission(),
            hapticSink: nil
        )
    }

    internal init(
        defaults: UserDefaults = .standard,
        enabledForLaunch: Bool = true,
        audioPlayer: FacetNativeAudioPlayer = FacetNativeAudioPlayer(),
        permission: FacetAudioPermission = FacetAudioPermission(),
        hapticSink: (@MainActor (FacetHapticKind) -> Void)? = nil
    ) {
        self.defaults = defaults
        self.enabledForLaunch = enabledForLaunch
        self.audioPlayer = audioPlayer
        self.permission = permission
        self.hapticSink = hapticSink

        #if os(macOS)
            let defaultHaptics = policy.defaults.desktopHaptics
        #else
            let defaultHaptics = policy.defaults.mobileHaptics
        #endif
        let defaultSounds = policy.defaults.sounds

        if let rawData = defaults.data(forKey: Self.preferenceKey) {
            do {
                let decoded = try FacetFeedbackPreference.decode(rawData)
                soundsEnabled = decoded.sounds
                hapticsEnabled = decoded.haptics
                preferenceError = nil
            } catch {
                soundsEnabled = false
                hapticsEnabled = false
                preferenceError =
                    "The saved feedback preference is invalid. Toggle a setting to replace it."
            }
        } else {
            soundsEnabled = defaultSounds
            hapticsEnabled = defaultHaptics
            preferenceError = nil
        }

        soundURLs = Self.loadBundledSoundURLs()
        prepareHapticsIfNeeded()
        preloadSoundsIfNeeded()
    }

    public func setSceneActive(_ active: Bool, sceneID: UUID) {
        hasRegisteredScene = true
        if active {
            let activation = UUID()
            activeScenes[sceneID] = activation
            permission.setScene(sceneID, activation: activation)
            currentSceneOwner = FacetAudioPermission.Owner(id: sceneID, activation: activation)
            prepareHapticsIfNeeded()
            preloadSoundsIfNeeded()
        } else {
            activeScenes.removeValue(forKey: sceneID)
            permission.setScene(sceneID, activation: nil)
            if let next = activeScenes.first {
                currentSceneOwner = FacetAudioPermission.Owner(id: next.key, activation: next.value)
            } else {
                currentSceneOwner = nil
                permission.invalidate()
                let generation = permission.generation
                let playerRef = audioPlayer
                _Concurrency.Task {
                    await playerRef.stop(before: generation)
                }
            }
        }
    }

    public func setSoundsEnabled(_ value: Bool) {
        soundsEnabled = value
        if !value {
            permission.invalidate()
            let generation = permission.generation
            let playerRef = audioPlayer
            _Concurrency.Task {
                await playerRef.stop(before: generation)
            }
        } else {
            preloadSoundsIfNeeded()
        }
        persistPreference()
    }

    public func setHapticsEnabled(_ value: Bool) {
        hapticsEnabled = value
        if value {
            prepareHapticsIfNeeded()
        }
        persistPreference()
    }

    public func trigger(_ event: FacetFeedbackEvent) {
        guard enabledForLaunch, isSceneEligibleForDelivery else { return }
        let cueName = event.cueName
        let hapticKind = event.hapticKind
        let soundURL = cueName.flatMap { soundURLs[$0] }
        let shouldPlaySound = soundsEnabled && cueName != nil && soundURL != nil
        let shouldPlayHaptic = hapticsEnabled && hapticKind != .none
        guard shouldPlaySound || shouldPlayHaptic else { return }

        let generation = permission.generation
        let owner = currentSceneOwner
        let permissionRef = permission
        let playerRef = audioPlayer

        _Concurrency.Task { @MainActor in
            await FacetSensoryDelivery.deliver(
                soundEnabled: shouldPlaySound,
                audio: {
                    guard let cueName, let soundURL else { return true }
                    do {
                        return try await playerRef.play(
                            cueName,
                            url: soundURL,
                            generation: generation,
                            permission: permissionRef,
                            owner: owner
                        )
                    } catch {
                        Self.logger.error(
                            "Audio playback failed: \(error.localizedDescription, privacy: .public)"
                        )
                        return false
                    }
                },
                current: { permissionRef.allows(generation, owner: owner) },
                haptic: {
                    guard shouldPlayHaptic, self.hapticsEnabled else { return }
                    self.deliverHaptic(hapticKind, event: event)
                }
            )
        }
    }

    public func triggerSelection() {
        guard enabledForLaunch, isSceneEligibleForDelivery, hapticsEnabled else { return }
        deliverHaptic(.selection, event: nil)
    }

    public func triggerError() {
        guard enabledForLaunch, isSceneEligibleForDelivery, hapticsEnabled else { return }
        deliverHaptic(.error, event: nil)
    }

    internal var isSceneEligibleForDelivery: Bool {
        !hasRegisteredScene || currentSceneOwner != nil
    }
}

extension FacetFeedbackController {
    fileprivate func preloadSoundsIfNeeded() {
        guard enabledForLaunch, soundsEnabled, !soundURLs.isEmpty else { return }
        let urls = soundURLs
        let generation = permission.generation
        let permissionRef = permission
        let playerRef = audioPlayer
        _Concurrency.Task.detached(priority: .utility) {
            do {
                try await playerRef.preload(
                    urls,
                    generation: generation,
                    permission: permissionRef
                )
            } catch {
                Self.logger.error(
                    "Audio preload failed: \(error.localizedDescription, privacy: .public)"
                )
            }
        }
    }

    fileprivate func prepareHapticsIfNeeded() {
        #if os(iOS)
            guard enabledForLaunch, hapticsEnabled else { return }
            notificationGenerator.prepare()
            lightImpactGenerator.prepare()
            selectionGenerator.prepare()
        #endif
    }

    fileprivate func deliverHaptic(_ kind: FacetHapticKind, event: FacetFeedbackEvent?) {
        if let hapticSink {
            hapticSink(kind)
            return
        }
        #if os(iOS)
            switch kind {
            case .success:
                notificationGenerator.notificationOccurred(.success)
                notificationGenerator.prepare()
            case .light:
                lightImpactGenerator.impactOccurred()
                lightImpactGenerator.prepare()
            case .selection:
                selectionGenerator.selectionChanged()
                selectionGenerator.prepare()
            case .error:
                notificationGenerator.notificationOccurred(.error)
                notificationGenerator.prepare()
            case .none:
                break
            }
        #else
            if event == .completed || kind == .selection {
                NSHapticFeedbackManager.defaultPerformer.perform(
                    .alignment,
                    performanceTime: .default
                )
            }
        #endif
    }

    fileprivate func persistPreference() {
        let preference = FacetFeedbackPreference(sounds: soundsEnabled, haptics: hapticsEnabled)
        do {
            let encoded = try JSONEncoder().encode(preference)
            defaults.set(encoded, forKey: Self.preferenceKey)
            preferenceError = nil
        } catch {
            Self.logger.error(
                "Could not save feedback preference: \(error.localizedDescription, privacy: .public)"
            )
        }
    }

    fileprivate static func loadBundledSoundURLs() -> [String: URL] {
        guard let paletteURL = Bundle.module.url(forResource: "palette", withExtension: "json")
        else {
            return [:]
        }
        do {
            let data = try Data(contentsOf: paletteURL)
            let palette = try FacetFeedbackPolicy.palette(data: data)
            var resolved: [String: URL] = [:]
            for (name, cue) in palette.cues {
                let nsFile = cue.file as NSString
                let base = nsFile.deletingPathExtension
                let ext = nsFile.pathExtension
                if let url = Bundle.module.url(forResource: base, withExtension: ext) {
                    resolved[name] = url
                }
            }
            return resolved
        } catch {
            logger.error(
                "Bundled sound palette validation failed: \(error.localizedDescription, privacy: .public)"
            )
            return [:]
        }
    }
}
