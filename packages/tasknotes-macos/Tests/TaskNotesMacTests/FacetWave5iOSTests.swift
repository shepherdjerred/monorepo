import Foundation
import TaskNotesKit
import TaskNotesTestSupport
import Testing

@testable import TaskNotesFacetUI

@Suite("Facet Wave 5 iOS Preferences, Display Sheet, Capture Chips & Intent Ingestion")
@MainActor
struct FacetWave5iOSTests {
    private static func makeStore(defaults: UserDefaults? = nil) throws -> FacetStore {
        let database = try FacetSQLiteDatabase(inMemoryNamed: ":memory:")
        let fixedInstant = try #require(ViewerCalendar.parseISO8601("2026-06-15T09:30:00Z"))
        let calendar = ViewerCalendar(today: "2026-06-15", timeZone: .gmt, instant: fixedInstant)
        let suite = "red.sjer.facet.wave5.\(UUID().uuidString)"
        let isolatedDefaults = try defaults ?? #require(UserDefaults(suiteName: suite))
        return FacetStore(
            localStore: FacetLocalStore(database: database),
            tokenStore: InMemoryTokenStore(token: "test-token"),
            serverConfig: FacetServerConfiguration(suiteName: suite),
            defaults: isolatedDefaults,
            calendar: calendar,
            isIsolatedLaunch: true
        )
    }

    @Test("Quick Add chip display strips single and double # and @ prefixes cleanly")
    func quickAddStripsDoublePrefixes() {
        #expect(
            FacetCaptureForm.chipDisplayText(
                for: FacetCaptureChip(kind: .project, text: "# #Home")
            ) == "Home"
        )
        #expect(
            FacetCaptureForm.chipDisplayText(
                for: FacetCaptureChip(kind: .label, text: "@ @phone")
            ) == "phone"
        )
        #expect(
            FacetCaptureForm.chipDisplayText(
                for: FacetCaptureChip(kind: .project, text: "#Work")
            ) == "Work"
        )
        #expect(
            FacetCaptureForm.chipDisplayText(
                for: FacetCaptureChip(kind: .label, text: "@errands")
            ) == "errands"
        )
    }

    @Test(
        "FacetSwipeActionPreference persists leading and trailing actions and guards invalid data")
    func swipeActionPreferencePersistence() throws {
        let suiteName = "red.sjer.facet.swipe.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))

        let initial = FacetSwipeActionPreference(defaults: defaults)
        #expect(initial.leading == .complete)
        #expect(initial.trailing == .schedule)
        #expect(initial.error == nil)

        initial.setLeading(.priority)
        initial.setTrailing(.delete)
        #expect(initial.leading == .priority)
        #expect(initial.trailing == .delete)

        let reloaded = FacetSwipeActionPreference(defaults: defaults)
        #expect(reloaded.leading == .priority)
        #expect(reloaded.trailing == .delete)
        #expect(reloaded.error == nil)

        defaults.set("corrupt_action", forKey: FacetSwipeActionPreference.leadingKey)
        let invalid = FacetSwipeActionPreference(defaults: defaults)
        #expect(invalid.leading == .complete)
        #expect(invalid.error != nil)
    }

    @Test(
        "Display Show Completed toggle persists per view and includes completed tasks below open ones"
    )
    func displayShowCompletedPersistence() throws {
        let suiteName = "red.sjer.facet.display.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        let store = try Self.makeStore(defaults: defaults)
        let project = store.createProject(name: "Errands", color: "moss", isFavorite: false)
        let openTask = store.localStore.addTask(
            FacetTaskDraft(title: "Open task", projectId: project.id)
        )
        let doneTask = store.localStore.addTask(
            FacetTaskDraft(title: "Finished task", projectId: project.id)
        )
        store.localStore.completeTask(id: doneTask.id, at: store.calendar.instant)

        let dest = FacetDestination.project(id: project.id)
        #expect(store.showsCompleted(for: dest) == false)
        #expect(
            store.displayedProjectGroups(
                project.id,
                tasks: store.tasksForListPresentation(destination: dest)
            ).flatMap(\.tasks).map(\.id) == [openTask.id]
        )

        store.setShowsCompleted(true, for: dest)
        #expect(store.showsCompleted(for: dest) == true)
        #expect(
            store.displayedProjectGroups(
                project.id,
                tasks: store.tasksForListPresentation(destination: dest)
            ).flatMap(\.tasks).map(\.id) == [openTask.id, doneTask.id]
        )

        let relaunched = try Self.makeStore(defaults: defaults)
        #expect(relaunched.showsCompleted(for: dest) == true)
    }

    @Test("Today date subtitle formats abbreviated date and weekday in viewer timezone")
    func todayShortDateSubtitle() throws {
        let store = try Self.makeStore()
        #expect(store.todayShortDateSubtitle == "Jun 15 · Monday")
    }

    @Test("processIntentCaptures ingests Share Extension description and widget task completions")
    func processShareCaptureAndWidgetCompletion() async throws {
        let store = try Self.makeStore()
        let project = store.createProject(name: "Reading", color: "teal", isFavorite: false)
        let existing = store.localStore.addTask(
            FacetTaskDraft(title: "Widget task", projectId: project.id, dueDate: "2026-06-15")
        )

        let scratch = try TemporaryDirectory()
        let queue = try FacetIntentQueue(
            directory: scratch.url.appending(path: "FacetIntentActions"))
        _ = try queue.enqueue(
            title: "Read architecture essay #Reading p2",
            description: "https://example.com/essay",
            at: store.calendar.instant,
            timeZone: store.calendar.timeZone
        )
        _ = try queue.enqueueCompletion(taskId: existing.id, at: store.calendar.instant)

        await store.processIntentCaptures(queue)

        let sharedTask = try #require(
            store.localStore.tasks.first(where: { $0.title == "Read architecture essay" })
        )
        #expect(sharedTask.project_id == project.id)
        #expect(sharedTask.priority == .p2)
        #expect(sharedTask.description == "https://example.com/essay")
        #expect(store.task(for: existing.id)?.completed == true)
        #expect(try queue.pending().isEmpty)
        #expect(try queue.pendingCompletions().isEmpty)
    }

    @Test(
        "processIntentCaptures deduplicates queued widget completions for a recurring task"
    )
    func processDuplicateWidgetCompletionsForRecurringTask() async throws {
        let store = try Self.makeStore()
        let project = store.createProject(name: "Habits", color: "teal", isFavorite: false)
        let recurring = store.localStore.addTask(
            FacetTaskDraft(
                title: "Daily review",
                projectId: project.id,
                dueDate: "2026-06-15",
                recurrenceRule: "FREQ=DAILY"
            )
        )

        let scratch = try TemporaryDirectory()
        let queue = try FacetIntentQueue(
            directory: scratch.url.appending(path: "FacetIntentActions"))
        _ = try queue.enqueueCompletion(taskId: recurring.id, at: store.calendar.instant)
        _ = try queue.enqueueCompletion(
            taskId: recurring.id,
            at: store.calendar.instant.addingTimeInterval(2)
        )

        await store.processIntentCaptures(queue)

        let updated = try #require(store.task(for: recurring.id))
        #expect(updated.completed == false)
        #expect(updated.due_date == "2026-06-16")
        #expect(try queue.pendingCompletions().isEmpty)
    }
}
