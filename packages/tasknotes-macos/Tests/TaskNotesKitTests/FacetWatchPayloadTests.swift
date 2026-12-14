import Foundation
import TaskNotesKit
import TaskNotesTestSupport
import Testing

@Suite("Facet Watch payloads, optimistic state, and snapshot persistence")
@MainActor
struct FacetWatchPayloadTests {
    @Test("FacetWatchSnapshot round-trips JSON and carries project and label names")
    func snapshotRoundTrip() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let localStore = FacetLocalStore()
        let inbox = localStore.addProject(name: "Inbox", color: "grey", isFavorite: false)
        let groceries = localStore.addProject(name: "Groceries", color: "moss", isFavorite: true)
        _ = localStore.addLabel(name: "errands", color: "teal", isFavorite: false)
        _ = localStore.addTask(
            FacetTaskDraft(
                title: "Buy oat milk",
                projectId: groceries.id,
                priority: .p2,
                dueDate: "2026-06-15"
            )
        )
        _ = localStore.addTask(
            FacetTaskDraft(title: "Unscheduled inbox item", projectId: inbox.id, priority: .p3)
        )

        let snapshot = FacetWatchFixtures.snapshot(from: localStore, calendar: calendar)
        let decoded = try FacetWatchSnapshot.decodeData(try snapshot.encodeData())
        #expect(decoded == snapshot)
        #expect(decoded.projectNames.contains("Groceries"))
        #expect(decoded.labelNames.contains("errands"))
    }

    @Test("FacetWatchCommand round-trips JSON and rejects invalid payloads")
    func commandRoundTripAndValidation() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let command = FacetWatchCommand.quickCapture(
            rawText: "Buy milk tomorrow #Groceries p2",
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(try FacetWatchCommand.decodeData(try command.encodeData()) == command)

        let invalidCommand = FacetWatchCommand(
            schemaVersion: 99,
            kind: .quickCapture,
            rawCaptureText: "Valid",
            at: "2026-06-15T10:00:00Z",
            today: "2026-06-15",
            timezone: "GMT"
        )
        #expect(throws: FacetWatchTransferError.unsupportedSchemaVersion(99)) {
            try invalidCommand.validate()
        }

        let emptyCapture = FacetWatchCommand.quickCapture(
            rawText: "   ",
            at: calendar.instant,
            timeZone: calendar.timeZone
        )
        #expect(throws: FacetWatchTransferError.invalidPayload) {
            try emptyCapture.validate()
        }
    }

    @Test("Optimistic Watch completion and Undo reopen update Today and Inbox")
    func optimisticCompletionAndUndo() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let localStore = FacetLocalStore()
        _ = localStore.addTask(
            FacetTaskDraft(
                title: "Pay utility bill", projectId: "", priority: .p1, dueDate: "2026-06-15")
        )
        let overdue = localStore.addTask(
            FacetTaskDraft(
                title: "Renew passport", projectId: "", priority: .p2, dueDate: "2026-06-12")
        )
        let initial = FacetWatchFixtures.snapshot(from: localStore, calendar: calendar)
        let initialDay = try FacetWatchFixtures.day(of: initial, calendar: calendar)
        #expect(initialDay.stats.today == 1)
        #expect(initialDay.stats.overdue == 1)
        #expect(initial.inboxTasks.contains(where: { $0.id == overdue.id }))

        let completed = initial.completing(taskId: overdue.id)
        let completedDay = try FacetWatchFixtures.day(of: completed, calendar: calendar)
        #expect(completedDay.stats.overdue == 0)
        #expect(completedDay.todayTasks.first(where: { $0.id == overdue.id })?.completed == true)
        #expect(completed.inboxTasks.first(where: { $0.id == overdue.id })?.completed == true)

        let reopened = completed.reopening(taskId: overdue.id)
        let reopenedDay = try FacetWatchFixtures.day(of: reopened, calendar: calendar)
        #expect(reopenedDay.stats.overdue == 1)
        #expect(reopenedDay.todayTasks.first(where: { $0.id == overdue.id })?.completed == false)
        #expect(reopened.inboxTasks.first(where: { $0.id == overdue.id })?.completed == false)
    }

    @Test("Wrist Quick Capture inserts a parsed optimistic task without disturbing others")
    func optimisticQuickCapture() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let localStore = FacetLocalStore()
        let groceries = localStore.addProject(name: "Groceries", color: "moss", isFavorite: false)
        let existing = localStore.addTask(
            FacetTaskDraft(
                title: "Pay utility bill",
                projectId: groceries.id,
                priority: .p1,
                dueDate: "2026-06-15"
            )
        )
        let initial = FacetWatchFixtures.snapshot(from: localStore, calendar: calendar)

        let captured = initial.addingOptimisticCapture(
            rawInput: "Buy coffee beans today #Groceries p2",
            id: "optimistic-1",
            now: calendar.instant,
            timeZone: calendar.timeZone
        )
        let day = try FacetWatchFixtures.day(of: captured, calendar: calendar)
        #expect(day.stats.today == 2)
        let inserted = try #require(day.todayTasks.first(where: { $0.id == "optimistic-1" }))
        #expect(inserted.title == "Buy coffee beans")
        #expect(inserted.priority == "P2")
        #expect(inserted.project == "Groceries")
        #expect(inserted.dateLabel == "Today")
        #expect(day.todayTasks.contains(where: { $0.id == existing.id }))
    }

    @Test("FacetWatchSnapshotStore persists snapshots and complication envelopes")
    func snapshotStorePersistence() throws {
        let calendar = try FacetWatchFixtures.calendar()
        let scratch = try TemporaryDirectory()
        let suite = "red.sjer.facet.watch.store.\(UUID().uuidString)"
        let store = FacetWatchSnapshotStore(directory: scratch.url, suiteName: suite)

        let localStore = FacetLocalStore()
        _ = localStore.addTask(
            FacetTaskDraft(title: "Walk the dog", projectId: "", dueDate: "2026-06-15")
        )
        let snapshot = FacetWatchFixtures.snapshot(from: localStore, calendar: calendar)

        try store.save(snapshot)
        let loaded = try #require(try store.load())
        #expect(loaded == snapshot)
        let envelope = try #require(try store.loadEnvelope())
        #expect(envelope == snapshot.envelope)

        let defaultsOnlyStore = FacetWatchSnapshotStore(directory: nil, suiteName: suite)
        let loadedFromDefaults = try #require(try defaultsOnlyStore.load())
        #expect(loadedFromDefaults == snapshot)
    }
}
