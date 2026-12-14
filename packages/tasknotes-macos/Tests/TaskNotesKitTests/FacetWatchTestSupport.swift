import Foundation
import Synchronization
import TaskNotesKit
import Testing

@MainActor
enum FacetWatchFixtures {
    static func calendar() throws -> ViewerCalendar {
        let instant = try #require(ViewerCalendar.parseISO8601("2026-06-15T10:00:00Z"))
        return ViewerCalendar(today: "2026-06-15", timeZone: .gmt, instant: instant)
    }

    static func snapshot(
        from store: FacetLocalStore,
        calendar: ViewerCalendar
    ) -> FacetWatchSnapshot {
        FacetWatchSnapshot.build(
            tasks: store.tasks,
            projects: store.projects,
            labels: store.labels,
            now: calendar.instant,
            viewerTimeZone: calendar.timeZone
        )
    }

    static func day(
        of snapshot: FacetWatchSnapshot,
        calendar: ViewerCalendar
    ) throws -> FacetWidgetDay {
        try #require(snapshot.projection(for: calendar.instant, timeZone: calendar.timeZone))
    }
}

final class MockWatchSessionTransport: FacetWatchSessionTransport, Sendable {
    struct Snapshot: Sendable {
        var activated = false
        var reachable = true
        var fastSendSucceeds = true
        var lastApplicationContext: [String: Data] = [:]
        var sentMessagePayloads: [Data] = []
        var transferredUserInfos: [[String: Data]] = []
    }

    private struct Handlers: Sendable {
        var onReceiveContext: (@Sendable ([String: Data]) -> Void)?
        var onReceiveCommand: (@Sendable (Data) -> Void)?
    }

    private let storage = Mutex(Snapshot())
    private let handlers = Mutex(Handlers())

    var isSupported: Bool { true }
    var isReachable: Bool { storage.withLock(\.reachable) }

    func stateSnapshot() -> Snapshot {
        storage.withLock { $0 }
    }

    func setReachable(_ reachable: Bool, fastSendSucceeds: Bool) {
        storage.withLock { current in
            current.reachable = reachable
            current.fastSendSucceeds = fastSendSucceeds
        }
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
        storage.withLock { $0.activated = true }
    }

    func updateApplicationContext(_ context: [String: Data]) throws {
        storage.withLock { $0.lastApplicationContext = context }
    }

    func sendMessageData(_ data: Data) async -> Bool {
        storage.withLock { current in
            current.sentMessagePayloads.append(data)
            return current.fastSendSucceeds
        }
    }

    func transferUserInfo(_ userInfo: [String: Data]) {
        storage.withLock { $0.transferredUserInfos.append(userInfo) }
    }

    func simulateIncomingContext(_ context: [String: Data]) {
        let callback = handlers.withLock(\.onReceiveContext)
        callback?(context)
    }

    func simulateIncomingCommand(_ data: Data) {
        let callback = handlers.withLock(\.onReceiveCommand)
        callback?(data)
    }
}
