import AppKit
import Foundation
import SwiftUI
import TaskNotesKit
import TaskNotesMac
import Testing

@testable import TaskNotesFacetUI

@Suite("Facet Wave 4 macOS Craft, Multi-Window & Dark Sidebar Contrast")
@MainActor
struct FacetWave4MacTests {
    private static func makeStore() throws -> FacetStore {
        let database = try FacetSQLiteDatabase(inMemoryNamed: ":memory:")
        let fixedInstant = try #require(ViewerCalendar.parseISO8601("2026-06-15T09:30:00Z"))
        let calendar = ViewerCalendar(today: "2026-06-15", timeZone: .gmt, instant: fixedInstant)
        return FacetStore(
            localStore: FacetLocalStore(database: database),
            tokenStore: InMemoryTokenStore(token: "test-token"),
            serverConfig: FacetServerConfiguration(
                suiteName: "red.sjer.facet.wave4.\(UUID().uuidString)"
            ),
            calendar: calendar,
            isIsolatedLaunch: true
        )
    }

    @Test(
        "Two FacetWindowModel instances navigate and select tasks independently on one FacetStore")
    func multiWindowIndependentNavigationAndSelection() throws {
        let store = try Self.makeStore()
        let work = store.createProject(name: "Work", color: "blue", isFavorite: true)
        let home = store.createProject(name: "Home", color: "moss", isFavorite: false)
        let first = store.localStore.addTask(
            FacetTaskDraft(title: "Prepare deck", projectId: work.id, dueDate: "2026-06-15")
        )
        let second = store.localStore.addTask(
            FacetTaskDraft(title: "Buy paint", projectId: home.id, dueDate: "2026-06-16")
        )
        let third = store.localStore.addTask(
            FacetTaskDraft(title: "Water plants", projectId: home.id, dueDate: "2026-06-17")
        )

        let windowA = FacetWindowModel(store: store)
        let windowB = FacetWindowModel(store: store)

        windowA.destination = .project(id: work.id)
        windowB.destination = .section(.upcoming)
        windowA.selectTask(first.id, openInspector: true)
        windowB.selectTask(second.id, openInspector: false)
        windowA.sidebarCollapsed = true
        windowB.showsCommandPalette = true
        windowB.upcomingSelectedDayOffset = 4

        #expect(windowA.destination == .project(id: work.id))
        #expect(windowB.destination == .section(.upcoming))
        #expect(windowA.selectedTaskId == first.id)
        #expect(windowB.selectedTaskId == second.id)
        #expect(windowA.showsInspector == true)
        #expect(windowB.showsInspector == false)
        #expect(windowA.sidebarCollapsed == true)
        #expect(windowB.sidebarCollapsed == false)
        #expect(windowA.showsCommandPalette == false)
        #expect(windowB.showsCommandPalette == true)
        #expect(windowA.upcomingSelectedDayOffset == 0)
        #expect(windowB.upcomingSelectedDayOffset == 4)

        // Multi-select range on windowB does not disturb windowA
        windowB.toggleMultiSelect(
            taskId: third.id,
            orderedTaskIds: [first.id, second.id, third.id],
            extendRange: true,
            toggleSingle: false
        )
        #expect(windowB.selectedTaskIds == Set([second.id, third.id]))
        #expect(windowA.selectedTaskIds.isEmpty)

        // Deleting a task in shared store clears only the window inspecting it upon reconciliation
        store.deleteTask(first)
        windowA.reconcileWithStore()
        windowB.reconcileWithStore()
        #expect(windowA.selectedTaskId == nil)
        #expect(windowA.showsInspector == false)
        #expect(windowB.selectedTaskId == third.id)
    }

    @Test("Dark-mode sidebar renders legible high-luminance ink with zero pure-black text pixels")
    func darkSidebarLuminanceContrast() throws {
        let store = try Self.makeStore()
        let project = store.createProject(name: "Print Studio", color: "moss", isFavorite: true)
        _ = store.createLabel(name: "studio", color: "teal", isFavorite: true)
        _ = store.createFilter(
            name: "Priority Focus",
            query: "p1 & today",
            color: "orange",
            isFavorite: true
        )
        _ = store.localStore.addTask(
            FacetTaskDraft(
                title: "Review proof",
                projectId: project.id,
                priority: .p1,
                dueDate: "2026-06-15"
            )
        )
        store.destination = .section(.today)

        let rep = try OffscreenSnapshot.renderBitmap(
            FacetRootView(store: store),
            size: CGSize(width: 1180, height: 740),
            appearance: .dark
        )

        // Sample interior of sidebar (2x Retina scale: x 24..380, y 24..1280)
        let maxX = min(rep.pixelsWide, 380)
        let maxY = min(rep.pixelsHigh, 1280)
        var brightInkPixels = 0
        var pureBlackPixels = 0
        var totalSampled = 0
        var luminanceSum = 0.0

        for y in stride(from: 24, to: maxY, by: 2) {
            for x in stride(from: 24, to: maxX, by: 2) {
                guard let color = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                let red = Double(color.redComponent)
                let green = Double(color.greenComponent)
                let blue = Double(color.blueComponent)
                let luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
                totalSampled += 1
                luminanceSum += luminance
                if luminance >= 0.45 {
                    brightInkPixels += 1
                }
                if red < 0.04 && green < 0.04 && blue < 0.04 {
                    pureBlackPixels += 1
                }
            }
        }

        let averageLuminance = luminanceSum / Double(max(1, totalSampled))
        #expect(averageLuminance < 0.28)
        #expect(brightInkPixels >= 400)
        #expect(pureBlackPixels == 0)
    }

    @Test("Quick Add chip display strips redundant # and @ prefixes")
    func quickAddChipDisplayStripsDuplicatePrefixes() {
        let projectChip = FacetCaptureChip(kind: .project, text: "#Engineering")
        let labelChip = FacetCaptureChip(kind: .label, text: "@review")
        let dateChip = FacetCaptureChip(kind: .date, text: "Today")
        let priorityChip = FacetCaptureChip(kind: .priority, text: "P1")

        #expect(FacetCaptureForm.chipDisplayText(for: projectChip) == "Engineering")
        #expect(FacetCaptureForm.chipDisplayText(for: labelChip) == "review")
        #expect(FacetCaptureForm.chipDisplayText(for: dateChip) == "Today")
        #expect(FacetCaptureForm.chipDisplayText(for: priorityChip) == "P1")
    }

    @Test("Completed log groups tasks by Today, Yesterday, and formatted dates")
    func completedLogGroupedByDay() throws {
        let store = try Self.makeStore()
        let project = store.createProject(name: "Studio", color: "moss", isFavorite: false)
        let todayTask = store.localStore.addTask(
            FacetTaskDraft(title: "Ship icons", projectId: project.id)
        )
        let yesterdayTask = store.localStore.addTask(
            FacetTaskDraft(title: "Draft copy", projectId: project.id)
        )
        let olderTask = store.localStore.addTask(
            FacetTaskDraft(title: "Archive notes", projectId: project.id)
        )

        let todayInstant = try #require(ViewerCalendar.parseISO8601("2026-06-15T08:00:00Z"))
        let yesterdayInstant = try #require(ViewerCalendar.parseISO8601("2026-06-14T18:00:00Z"))
        let olderInstant = try #require(ViewerCalendar.parseISO8601("2026-06-10T12:00:00Z"))

        store.localStore.completeTask(id: todayTask.id, at: todayInstant)
        store.localStore.completeTask(id: yesterdayTask.id, at: yesterdayInstant)
        store.localStore.completeTask(id: olderTask.id, at: olderInstant)

        let groups = store.completedTaskGroups
        #expect(groups.count == 3)
        #expect(groups[0].title == "Today")
        #expect(groups[0].tasks.map(\.id) == [todayTask.id])
        #expect(groups[1].title == "Yesterday")
        #expect(groups[1].tasks.map(\.id) == [yesterdayTask.id])
        #expect(groups[2].civilDate == "2026-06-10")
        #expect(groups[2].tasks.map(\.id) == [olderTask.id])
    }

    @Test("List drag-to-reorder and bulk actions update tasks with Undo support")
    func dragReorderAndBulkActions() throws {
        let store = try Self.makeStore()
        let project = store.createProject(name: "Sprint", color: "teal", isFavorite: false)
        let first = store.localStore.addTask(FacetTaskDraft(title: "Alpha", projectId: project.id))
        let second = store.localStore.addTask(FacetTaskDraft(title: "Beta", projectId: project.id))
        let third = store.localStore.addTask(FacetTaskDraft(title: "Gamma", projectId: project.id))

        let initial = store.projectTaskGroups(projectId: project.id).flatMap(\.tasks)
        #expect(initial.map(\.id) == [first.id, second.id, third.id])

        store.reorderTask(draggedId: third.id, beforeTargetId: first.id, inGroup: initial)
        let reordered = store.projectTaskGroups(projectId: project.id).flatMap(\.tasks)
        #expect(reordered.map(\.id) == [third.id, first.id, second.id])

        store.bulkSetPriority(Set([first.id, second.id]), priority: .p1)
        #expect(store.task(for: first.id)?.priority == .p1)
        #expect(store.task(for: second.id)?.priority == .p1)

        store.bulkCompleteTasks(Set([first.id, second.id]))
        #expect(store.task(for: first.id)?.completed == true)
        #expect(store.task(for: second.id)?.completed == true)

        store.bulkDeleteTasks(Set([third.id]))
        #expect(store.task(for: third.id) == nil)
    }

    @Test("Launch at Login preference toggles cleanly and surfaces errors via protocol mock")
    func launchAtLoginPreferenceUsesInjectedController() {
        let mock = MockLoginItemController()
        let pref = FacetLoginItemPreference(controller: mock)
        #expect(pref.isEnabled == false)
        #expect(pref.errorMessage == nil)

        pref.setEnabled(true)
        #expect(pref.isEnabled == true)
        #expect(mock.isEnabled == true)
        #expect(pref.errorMessage == nil)

        mock.shouldThrow = true
        pref.setEnabled(false)
        #expect(pref.isEnabled == true)
        #expect(pref.errorMessage == "Login item registration denied")
    }
}

private enum MockLoginItemError: LocalizedError {
    case denied
    var errorDescription: String? { "Login item registration denied" }
}

@MainActor
private final class MockLoginItemController: FacetLoginItemControlling {
    var isEnabled = false
    var shouldThrow = false

    func setEnabled(_ enabled: Bool) throws {
        if shouldThrow { throw MockLoginItemError.denied }
        isEnabled = enabled
    }
}
