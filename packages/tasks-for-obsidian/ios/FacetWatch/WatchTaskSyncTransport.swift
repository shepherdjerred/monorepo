import Foundation
import Synchronization
import TaskNotesKit
import WatchConnectivity

/// Shared watchOS `FacetWatchSessionTransport` that shares `WCSession.default` with
/// `WatchVoiceNoteSession` so both task sync and voice note transfers receive delegate callbacks.
nonisolated final class WatchTaskSyncTransport: FacetWatchSessionTransport, Sendable {
    private struct Handlers: Sendable {
        var onReceiveContext: (@Sendable ([String: Data]) -> Void)?
        var onReceiveCommand: (@Sendable (Data) -> Void)?
    }

    private let handlers = Mutex(Handlers())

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
        handlers.withLock { current in
            current.onReceiveContext = onReceiveContext
            current.onReceiveCommand = onReceiveCommand
        }
    }

    func activate() {
        // `WatchVoiceNoteSession.activate()` owns `WCSession.default.delegate` and activation.
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.activationState == .activated {
            deliverContext(from: session.receivedApplicationContext)
        }
    }

    func updateApplicationContext(_ context: [String: Data]) throws {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }
        try session.updateApplicationContext(context)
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
        let callback = handlers.withLock(\.onReceiveContext)
        callback?(extracted)
    }

    func deliverCommand(_ data: Data) {
        let callback = handlers.withLock(\.onReceiveCommand)
        callback?(data)
    }
}
