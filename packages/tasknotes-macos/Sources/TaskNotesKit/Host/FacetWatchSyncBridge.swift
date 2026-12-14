public import Foundation
internal import Synchronization

#if canImport(WatchConnectivity) && !os(macOS)
    internal import WatchConnectivity
#endif

/// Protocol abstraction over `WCSession` so Watch/iPhone sync routing is 100% unit-testable.
public protocol FacetWatchSessionTransport: Sendable {
    var isSupported: Bool { get }
    var isReachable: Bool { get }

    func setHandlers(
        onReceiveContext: @escaping @Sendable ([String: Data]) -> Void,
        onReceiveCommand: @escaping @Sendable (Data) -> Void
    )
    func activate()
    func updateApplicationContext(_ context: [String: Data]) throws
    func sendMessageData(_ data: Data) async -> Bool
    func transferUserInfo(_ userInfo: [String: Data])
}

/// Coordinates WatchConnectivity snapshot publishing (iPhone -> Watch) and command relay
/// (Watch -> iPhone) with bounded payload keys and duplicate-command suppression.
public final class FacetWatchSyncBridge: Sendable {
    public static let snapshotKey = "facetWatchSnapshot"
    public static let commandKey = "facetWatchCommand"

    private struct BridgeState: Sendable {
        var processedCommandIDs: [String] = []
        var onReceiveSnapshot: (@Sendable (FacetWatchSnapshot) -> Void)?
        var onReceiveCommand: (@Sendable (FacetWatchCommand) -> Void)?
        var lastErrorDescription: String?
    }

    private let transport: any FacetWatchSessionTransport
    private let state: Mutex<BridgeState>

    public init(transport: any FacetWatchSessionTransport = FacetWatchSyncBridge.defaultTransport())
    {
        self.transport = transport
        self.state = Mutex(BridgeState())
        self.transport.setHandlers(
            onReceiveContext: { [weak self] context in
                self?.handleIncomingContext(context)
            },
            onReceiveCommand: { [weak self] data in
                self?.handleIncomingCommandData(data)
            }
        )
    }

    public var isSupported: Bool { transport.isSupported }
    public var isReachable: Bool { transport.isReachable }

    public var lastErrorDescription: String? {
        state.withLock(\.lastErrorDescription)
    }

    public func activate(
        onReceiveSnapshot: (@Sendable (FacetWatchSnapshot) -> Void)? = nil,
        onReceiveCommand: (@Sendable (FacetWatchCommand) -> Void)? = nil
    ) {
        state.withLock { current in
            current.onReceiveSnapshot = onReceiveSnapshot
            current.onReceiveCommand = onReceiveCommand
        }
        guard transport.isSupported else { return }
        transport.activate()
    }

    /// Pushes the latest snapshot from iPhone to Apple Watch via `updateApplicationContext`.
    public func pushSnapshot(_ snapshot: FacetWatchSnapshot) throws {
        guard transport.isSupported else { return }
        let encoded = try snapshot.encodeData()
        try transport.updateApplicationContext([Self.snapshotKey: encoded])
    }

    /// Relays a Watch command to the paired iPhone using `sendMessageData` when reachable,
    /// falling back to durable `transferUserInfo` delivery when unreachable or if fast send fails.
    @discardableResult
    public func sendCommand(_ command: FacetWatchCommand) async throws -> Bool {
        let encoded = try command.encodeData()
        guard transport.isSupported else { return false }
        if transport.isReachable {
            let sentLive = await transport.sendMessageData(encoded)
            if sentLive {
                return true
            }
        }
        transport.transferUserInfo([Self.commandKey: encoded])
        return false
    }

    internal func handleIncomingContext(_ context: [String: Data]) {
        guard let payload = context[Self.snapshotKey] else { return }
        do {
            let snapshot = try FacetWatchSnapshot.decodeData(payload)
            let handler = state.withLock { current -> (@Sendable (FacetWatchSnapshot) -> Void)? in
                current.lastErrorDescription = nil
                return current.onReceiveSnapshot
            }
            handler?(snapshot)
        } catch {
            state.withLock { $0.lastErrorDescription = error.localizedDescription }
        }
    }

    internal func handleIncomingCommandData(_ data: Data) {
        do {
            let command = try FacetWatchCommand.decodeData(data)
            let handler = state.withLock { current -> (@Sendable (FacetWatchCommand) -> Void)? in
                if current.processedCommandIDs.contains(command.id) {
                    return nil
                }
                current.processedCommandIDs.append(command.id)
                if current.processedCommandIDs.count > 256 {
                    current.processedCommandIDs.removeFirst(current.processedCommandIDs.count - 256)
                }
                current.lastErrorDescription = nil
                return current.onReceiveCommand
            }
            handler?(command)
        } catch {
            state.withLock { $0.lastErrorDescription = error.localizedDescription }
        }
    }

    public static func defaultTransport() -> any FacetWatchSessionTransport {
        #if canImport(WatchConnectivity) && !os(macOS)
            SystemWatchSessionTransport()
        #else
            UnsupportedWatchSessionTransport()
        #endif
    }
}

private struct UnsupportedWatchSessionTransport: FacetWatchSessionTransport {
    var isSupported: Bool { false }
    var isReachable: Bool { false }

    func setHandlers(
        onReceiveContext: @escaping @Sendable ([String: Data]) -> Void,
        onReceiveCommand: @escaping @Sendable (Data) -> Void
    ) {}

    func activate() {}

    func updateApplicationContext(_ context: [String: Data]) throws {}

    func sendMessageData(_ data: Data) async -> Bool { false }

    func transferUserInfo(_ userInfo: [String: Data]) {}
}

#if canImport(WatchConnectivity) && !os(macOS)
    private final class WatchSessionDelegateProxy: NSObject, WCSessionDelegate, Sendable {
        private struct Handlers: Sendable {
            var onReceiveContext: (@Sendable ([String: Data]) -> Void)?
            var onReceiveCommand: (@Sendable (Data) -> Void)?
        }

        private let handlers = Mutex(Handlers())

        func setHandlers(
            onReceiveContext: @escaping @Sendable ([String: Data]) -> Void,
            onReceiveCommand: @escaping @Sendable (Data) -> Void
        ) {
            handlers.withLock { current in
                current.onReceiveContext = onReceiveContext
                current.onReceiveCommand = onReceiveCommand
            }
        }

        func session(
            _ session: WCSession,
            activationDidCompleteWith activationState: WCSessionActivationState,
            error: (any Error)?
        ) {
            guard activationState == .activated else { return }
            let received = extractDataDictionary(from: session.receivedApplicationContext)
            if !received.isEmpty {
                let callback = handlers.withLock(\.onReceiveContext)
                callback?(received)
            }
        }

        #if os(iOS)
            func sessionDidBecomeInactive(_ session: WCSession) {}

            func sessionDidDeactivate(_ session: WCSession) {
                session.activate()
            }
        #endif

        func session(
            _ session: WCSession,
            didReceiveApplicationContext applicationContext: [String: Any]
        ) {
            let extracted = extractDataDictionary(from: applicationContext)
            guard !extracted.isEmpty else { return }
            let callback = handlers.withLock(\.onReceiveContext)
            callback?(extracted)
        }

        func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
            let extracted = extractDataDictionary(from: userInfo)
            if let commandData = extracted[FacetWatchSyncBridge.commandKey] {
                let callback = handlers.withLock(\.onReceiveCommand)
                callback?(commandData)
            }
        }

        func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
            let callback = handlers.withLock(\.onReceiveCommand)
            callback?(messageData)
        }

        func session(
            _ session: WCSession,
            didReceiveMessageData messageData: Data,
            replyHandler: @escaping (Data) -> Void
        ) {
            let callback = handlers.withLock(\.onReceiveCommand)
            callback?(messageData)
            replyHandler(Data())
        }

        private func extractDataDictionary(from raw: [String: Any]) -> [String: Data] {
            var extracted: [String: Data] = [:]
            for (key, value) in raw {
                if let bytes = value as? Data {
                    extracted[key] = bytes
                }
            }
            return extracted
        }
    }

    private final class SystemWatchSessionTransport: FacetWatchSessionTransport, Sendable {
        private let delegateProxy = WatchSessionDelegateProxy()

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
            delegateProxy.setHandlers(
                onReceiveContext: onReceiveContext,
                onReceiveCommand: onReceiveCommand
            )
        }

        func activate() {
            guard WCSession.isSupported() else { return }
            let session = WCSession.default
            session.delegate = delegateProxy
            session.activate()
        }

        func updateApplicationContext(_ context: [String: Data]) throws {
            guard WCSession.isSupported() else { return }
            let session = WCSession.default
            guard session.activationState == .activated else { return }
            #if os(iOS)
                guard session.isPaired, session.isWatchAppInstalled else { return }
            #endif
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
    }
#endif
