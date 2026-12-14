import Foundation
import TaskNotesKit
import Testing

@testable import TaskNotesFacetUI

@Suite("Facet Wave 6 iPadOS Multi-Window & Shared Keyboard Command Routing")
@MainActor
struct FacetWave6iPadAndWatchTests {
    private static func makeStore() throws -> FacetStore {
        let database = try FacetSQLiteDatabase(inMemoryNamed: ":memory:")
        let fixedInstant = try #require(ViewerCalendar.parseISO8601("2026-06-15T09:30:00Z"))
        let calendar = ViewerCalendar(today: "2026-06-15", timeZone: .gmt, instant: fixedInstant)
        let suite = "red.sjer.facet.wave6.\(UUID().uuidString)"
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

    private static func actions(
        store: FacetStore,
        window: FacetWindowModel,
        find: @escaping @MainActor () -> Void = {}
    ) -> FacetWindowCommandActions {
        FacetKeyboardCommands.makeWindowActions(
            store: store,
            windowModel: window,
            reducedMotion: true,
            find: find
        )
    }

    private static func seedTasks(in store: FacetStore) -> (first: String, second: String) {
        let work = store.createProject(name: "Work", color: "moss", isFavorite: true)
        let first = store.localStore.addTask(
            FacetTaskDraft(title: "Review iPad layout", projectId: work.id, dueDate: "2026-06-15")
        )
        let second = store.localStore.addTask(
            FacetTaskDraft(title: "Verify Watch sync", projectId: work.id, dueDate: "2026-06-15")
        )
        return (first.id, second.id)
    }

    @Test("Navigation shortcuts target only their own FacetWindowModel")
    func navigationShortcutsRoutePerWindow() throws {
        let store = try Self.makeStore()
        let windowA = FacetWindowModel(store: store)
        let windowB = FacetWindowModel(store: store)
        let actionsA = Self.actions(store: store, window: windowA)
        let actionsB = Self.actions(store: store, window: windowB)

        actionsA.navigate("inbox")
        actionsB.navigate("board")
        #expect(windowA.destination == .section(.inbox))
        #expect(windowB.destination == .board)

        actionsA.navigate("upcoming")
        actionsB.navigate("completed")
        #expect(windowA.destination == .section(.upcoming))
        #expect(windowB.destination == .section(.completed))

        actionsA.navigate("today")
        #expect(windowA.destination == .section(.today))
    }

    @Test("Quick Add, Command Palette, sidebar, and Find stay isolated per window")
    func overlayShortcutsStayIsolated() throws {
        let store = try Self.makeStore()
        let windowA = FacetWindowModel(store: store)
        let windowB = FacetWindowModel(store: store)
        var findCountA = 0
        var findCountB = 0
        let actionsA = Self.actions(store: store, window: windowA, find: { findCountA += 1 })
        _ = Self.actions(store: store, window: windowB, find: { findCountB += 1 })

        actionsA.newTask()
        actionsA.toggleCommandPalette()
        actionsA.toggleSidebar()
        actionsA.find()
        #expect(windowA.showsCapture == true)
        #expect(windowA.showsCommandPalette == true)
        #expect(windowA.sidebarCollapsed == true)
        #expect(findCountA == 1)
        #expect(windowB.showsCapture == false)
        #expect(windowB.showsCommandPalette == false)
        #expect(windowB.sidebarCollapsed == false)
        #expect(findCountB == 0)
    }

    @Test("Selection, inspector, completion, shared Undo, and delete stay per window")
    func selectionCompletionUndoAndDelete() throws {
        let store = try Self.makeStore()
        let tasks = Self.seedTasks(in: store)
        let windowA = FacetWindowModel(store: store)
        let windowB = FacetWindowModel(store: store)
        windowA.selectTask(tasks.first, openInspector: false)
        windowB.selectTask(tasks.second, openInspector: true)

        let actionsA = Self.actions(store: store, window: windowA)
        let actionsB = Self.actions(store: store, window: windowB)
        #expect(actionsA.hasSelection == true)
        #expect(actionsA.inspectorPresented == false)
        #expect(actionsB.inspectorPresented == true)

        actionsA.toggleInspector()
        #expect(windowA.showsInspector == true)
        #expect(windowB.showsInspector == true)

        actionsA.complete()
        #expect(store.task(for: tasks.first)?.completed == true)
        #expect(store.task(for: tasks.second)?.completed == false)
        #expect(store.canUndo == true)
        store.undoLast()
        #expect(store.task(for: tasks.first)?.completed == false)

        windowB.selectedTaskIds = [tasks.second]
        actionsB.delete()
        #expect(store.task(for: tasks.second) == nil)
        #expect(store.task(for: tasks.first) != nil)
        #expect(windowB.selectedTaskIds.isEmpty)
    }

    @Test("Independent iPadOS windows preserve separate display sheets, URL routing, and search")
    func multiWindowIndependentModalsAndDeepLinks() throws {
        let store = try Self.makeStore()
        let windowA = FacetWindowModel(store: store)
        let windowB = FacetWindowModel(store: store)

        windowA.showsDisplaySheet = true
        windowA.handleURL(try #require(URL(string: "tasknotes://search?q=design")))
        windowB.handleURL(try #require(URL(string: "tasknotes://quick-add?text=Draft%20notes")))

        #expect(windowA.showsDisplaySheet == true)
        #expect(windowB.showsDisplaySheet == false)
        #expect(windowA.pendingSearchQuery == "design")
        #expect(windowA.searchFocusedRequest == 1)
        #expect(windowB.pendingSearchQuery == nil)
        #expect(windowB.pendingCaptureText == "Draft notes")
        #expect(windowB.showsCapture == true)
        #expect(windowA.showsCapture == false)
    }
}
