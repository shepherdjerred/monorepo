import Foundation
import Synchronization
import TaskNotesFacetUI
import TaskNotesKit
import Testing

@Suite("Facet Watch sync bridge routing and command ingestion")
@MainActor
struct FacetWatchBridgeTests {
    @Test("Bridge pushes snapshots through the application context")
    func bridgePushesSnapshotContext() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let transport = MockWatchSessionTransport()
        let bridge = FacetWatchSyncBridge(transport: transport)
        let receivedSnapshots = Mutex<[FacetWatchSnapshot]>([])

        bridge.activate(
            onReceiveSnapshot: { snapshot in receivedSnapshots.withLock { $0.append(snapshot) } },
            onReceiveCommand: { _ in }
        )
        #expect(transport.stateSnapshot().activated == true)

        let snapshot = FacetWatchSnapshot.build(
            tasks: [],
            projects: [],
            now: calendar.instant,
            viewerTimeZone: calendar.timeZone
        )
        try bridge.pushSnapshot(snapshot)
        let pushed = transport.stateSnapshot().lastApplicationContext
        #expect(pushed.isEmpty == false)
        transport.simulateIncomingContext(pushed)
        #expect(receivedSnapshots.withLock { $0 } == [snapshot])
    }

    @Test("Bridge uses live messages when reachable, durable transfers otherwise, and dedupes")
    func bridgeCommandRoutingAndDeduplication() async throws {
        let calendar = try FacetWatchFixtures.calendar()
        let transport = MockWatchSessionTransport()
        let bridge = FacetWatchSyncBridge(transport: transport)
        let receivedCommands = Mutex<[FacetWatchCommand]>([])
        bridge.activate(
            onReceiveSnapshot: { _ in },
            onReceiveCommand: { command in receivedCommands.withLock { $0.append(command) } }
        )

        transport.setReachable(true, fastSendSucceeds: true)
        let liveCommand = FacetWatchCommand.complete(
            taskId: "task-123",
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(try await bridge.sendCommand(liveCommand) == true)
        #expect(transport.stateSnapshot().sentMessagePayloads.count == 1)
        #expect(transport.stateSnapshot().transferredUserInfos.isEmpty)

        transport.setReachable(false, fastSendSucceeds: false)
        let queuedCommand = FacetWatchCommand.quickCapture(
            rawText: "Pick up package tomorrow p1",
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(try await bridge.sendCommand(queuedCommand) == false)
        #expect(transport.stateSnapshot().transferredUserInfos.count == 1)

        let commandBytes = try queuedCommand.encodeData()
        transport.simulateIncomingCommand(commandBytes)
        transport.simulateIncomingCommand(commandBytes)
        #expect(receivedCommands.withLock { $0 } == [queuedCommand])
    }

    private static func makeStore(calendar: ViewerCalendar) throws -> FacetStore {
        let database = try FacetSQLiteDatabase(inMemoryNamed: ":memory:")
        let suite = "red.sjer.facet.watch.ingest.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        return FacetStore(
            localStore: FacetLocalStore(database: database),
            tokenStore: InMemoryTokenStore(token: "test-token"),
            serverConfig: FacetServerConfiguration(suiteName: suite),
            defaults: defaults,
            calendar: calendar,
            isIsolatedLaunch: true
        )
    }

    @Test("FacetStore ingests Watch completion and Undo commands")
    func ingestsCompletionAndUndo() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let store = try Self.makeStore(calendar: calendar)
        let groceries = store.createProject(name: "Groceries", color: "moss", isFavorite: false)
        let existing = store.localStore.addTask(
            FacetTaskDraft(
                title: "Return library books",
                projectId: groceries.id,
                dueDate: "2026-06-15"
            )
        )

        let complete = FacetWatchCommand.complete(
            taskId: existing.id,
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(store.processWatchCommand(complete) == true)
        #expect(store.task(for: existing.id)?.completed == true)

        let reopen = FacetWatchCommand.reopen(
            taskId: existing.id,
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(store.processWatchCommand(reopen) == true)
        #expect(store.task(for: existing.id)?.completed == false)
    }

    @Test("FacetStore ingests Watch Quick Capture and exposes it in the next snapshot")
    func ingestsQuickCapture() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let store = try Self.makeStore(calendar: calendar)
        let groceries = store.createProject(name: "Groceries", color: "moss", isFavorite: false)
        _ = store.createLabel(name: "errands", color: "teal", isFavorite: false)

        let capture = FacetWatchCommand.quickCapture(
            rawText: "Buy milk tomorrow #Groceries @errands p2",
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(store.processWatchCommand(capture) == true)

        let created = try #require(store.localStore.tasks.first(where: { $0.title == "Buy milk" }))
        #expect(created.project_id == groceries.id)
        #expect(created.priority == .p2)
        #expect(created.due_date == "2026-06-16")
        #expect(created.label_ids.count == 1)

        let snapshot = store.watchSnapshot()
        #expect(snapshot.projectNames.contains("Groceries"))
        #expect(snapshot.labelNames.contains("errands"))
        let day = try #require(
            snapshot.projection(for: calendar.instant, timeZone: calendar.timeZone)
        )
        #expect(day.stats.today == 0)
        #expect(snapshot.inboxTasks.contains(where: { $0.title == "Buy milk" }) == false)
    }
}
