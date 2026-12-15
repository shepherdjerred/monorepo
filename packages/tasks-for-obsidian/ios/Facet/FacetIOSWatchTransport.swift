import Foundation
import Synchronization
import TaskNotesKit
import TaskNotesWatchBridge
import WatchConnectivity

/// Shared iOS `FacetWatchSessionTransport` that multiplexes task snapshots and commands over
/// `WCSession.default` alongside `FacetWatchBridge`'s voice note status snapshots so neither
/// overwrites the other's `WCSessionDelegate` or `applicationContext` keys.
nonisolated final class FacetIOSWatchTransport: FacetWatchSessionTransport, Sendable {
    private struct State: Sendable {
        var onReceiveContext: (@Sendable ([String: Data]) -> Void)?
        var onReceiveCommand: (@Sendable (Data) -> Void)?
        var taskContext: [String: Data] = [:]
        var voiceNoteSnapshot: WatchVoiceNoteStatusSnapshot?
    }

    private let state = Mutex(State())

    var isSupported: Bool { WCSession.isSupported() }

    var isReachable: Bool {
        guard WCSession.isSupported() else { return false }
        let session = WCSession.default
        return session.activationState == .activated && session.isReachable
    }

    func setHandlers(
        onReceiveContext: @escaping @Sendable ([String: Data]) -> Void,
        onReceiveCommand: @escaping @Sendable (Data) -> Void
    ) {
        state.withLock { current in
            current.onReceiveContext = onReceiveContext
            current.onReceiveCommand = onReceiveCommand
        }
    }

    func activate() {
        // `FacetWatchBridge.install(store:)` owns `WCSession.default.delegate` and activation.
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.activationState == .activated {
            deliverContext(from: session.receivedApplicationContext)
        }
    }

    func updateApplicationContext(_ context: [String: Data]) throws {
        state.withLock { current in
            for (key, value) in context {
                current.taskContext[key] = value
            }
        }
        try pushMergedApplicationContext()
    }

    func updateVoiceNoteSnapshot(_ snapshot: WatchVoiceNoteStatusSnapshot) throws {
        state.withLock { current in
            current.voiceNoteSnapshot = snapshot
        }
        try pushMergedApplicationContext()
    }

    func sendMessageData(_ data: Data) async -> Bool {
        guard WCSession.isSupported() else { return false }
        let session = WCSession.default
        guard session.activationState == .activated, session.isReachable else { return false }
        return await withCheckedContinuation { continuation in
            session.sendMessageData(
                data,
                replyHandler: { _ in
                    continuation.resume(returning: true)
                },
                errorHandler: { _ in
                    continuation.resume(returning: false)
                }
            )
        }
    }

    func transferUserInfo(_ userInfo: [String: Data]) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }
        session.transferUserInfo(userInfo)
    }

    func deliverContext(from raw: [String: Any]) {
        var extracted: [String: Data] = [:]
        for (key, value) in raw {
            if let bytes = value as? Data {
                extracted[key] = bytes
            }
        }
        guard !extracted.isEmpty else { return }
        let callback = state.withLock(\.onReceiveContext)
        callback?(extracted)
    }

    func deliverUserInfo(_ raw: [String: Any]) {
        if let commandData = raw[FacetWatchSyncBridge.commandKey] as? Data {
            deliverCommand(commandData)
        }
    }

    func deliverCommand(_ data: Data) {
        let callback = state.withLock(\.onReceiveCommand)
        callback?(data)
    }

    private func pushMergedApplicationContext() throws {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard
            session.activationState == .activated,
            session.isPaired,
            session.isWatchAppInstalled
        else {
            return
        }
        let (taskContext, voiceNoteSnapshot) = state.withLock {
            ($0.taskContext, $0.voiceNoteSnapshot)
        }
        var merged: [String: Any] = [:]
        if let voiceNoteSnapshot {
            for (key, value) in voiceNoteSnapshot.toApplicationContext() {
                merged[key] = value
            }
        }
        for (key, value) in taskContext {
            merged[key] = value
        }
        guard !merged.isEmpty else { return }
        try session.updateApplicationContext(merged)
    }
}
