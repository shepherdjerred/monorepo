import Foundation
import TaskNotesTestSupport
import Testing

@testable import TaskNotesKit

@Suite("Facet Widget Projection & Shared Intent Queue (Wave 5)")
struct FacetWidgetAndQueueTests {
    @Test(
        "FacetWidgetProjection avoids overdue double-counting and excludes subtasks and archived-project tasks"
    )
    func widgetProjectionExcludesSubtasksArchivedAndDoubleCount() throws {
        let now = try #require(ViewerCalendar.parseISO8601("2026-06-15T10:00:00Z"))
        let fixture = makeProjectionFixture()
        let envelope = FacetWidgetProjection.buildEnvelope(
            tasks: fixture.tasks,
            projects: fixture.projects,
            now: now,
            viewerTimeZone: .gmt
        )
        let day = try #require(envelope.projection(for: now, timeZone: .gmt))

        // Strictly 1 overdue + 2 due today (NOT 3 in today!), 4 open top-level active tasks total.
        #expect(day.stats.overdue == 1)
        #expect(day.stats.today == 2)
        #expect(day.stats.total == 4)
        #expect(day.todayTasks.map(\.id) == ["t-overdue", "t-today-1", "t-today-2"])
        #expect(day.todayTasks.first?.dateLabel == "Overdue")
        #expect(day.todayTasks.last?.dateLabel == "Today")
    }

    private func makeProjectionFixture() -> (projects: [Project], tasks: [Task]) {
        let activeProject = makeProject(id: "proj-active", name: "Studio", archived: false)
        let archivedProject = makeProject(id: "proj-archived", name: "Old", archived: true)
        let deletedProject = makeProject(
            id: "proj-deleted", name: "Gone", archived: false, deleted: true)
        let tasks: [Task] = [
            makeTask(
                id: "t-overdue", projectId: activeProject.id, title: "Overdue item",
                due: "2026-06-13", priority: .p1),
            makeTask(
                id: "t-today-1", projectId: activeProject.id, title: "Today one",
                due: "2026-06-15", priority: .p2),
            makeTask(
                id: "t-today-2", projectId: activeProject.id, title: "Today two",
                due: "2026-06-15", priority: .p3),
            makeTask(
                id: "t-future", projectId: activeProject.id, title: "Later item", due: "2026-06-20"),
            makeTask(
                id: "t-subtask", projectId: activeProject.id, parentId: "t-today-1",
                title: "Subtask due today", due: "2026-06-15"),
            makeTask(
                id: "t-archived", projectId: archivedProject.id, title: "Archived project task",
                due: "2026-06-15"),
            makeTask(
                id: "t-deleted-proj", projectId: deletedProject.id, title: "Deleted project task",
                due: "2026-06-15"),
            makeTask(
                id: "t-completed", projectId: activeProject.id, title: "Already done",
                due: "2026-06-15", completed: true),
        ]
        return ([activeProject, archivedProject, deletedProject], tasks)
    }

    @Test("FacetWidgetEnvelope.completing decrements overdue or today counts accurately")
    func widgetEnvelopeOptimisticCompletion() throws {
        let now = try #require(ViewerCalendar.parseISO8601("2026-06-15T10:00:00Z"))
        let project = makeProject(id: "proj-active", name: "Studio", archived: false)
        let tasks = [
            makeTask(
                id: "t-overdue", projectId: project.id, title: "Overdue item", due: "2026-06-13"),
            makeTask(
                id: "t-today", projectId: project.id, title: "Today item", due: "2026-06-15"),
        ]
        let envelope = FacetWidgetProjection.buildEnvelope(
            tasks: tasks, projects: [project], now: now, viewerTimeZone: .gmt)

        let afterOverdue = envelope.completing(taskId: "t-overdue")
        let dayAfterOverdue = try #require(afterOverdue.projection(for: now, timeZone: .gmt))
        #expect(dayAfterOverdue.stats.overdue == 0)
        #expect(dayAfterOverdue.stats.today == 1)
        #expect(dayAfterOverdue.stats.total == 1)
        #expect(
            dayAfterOverdue.todayTasks.first(where: { $0.id == "t-overdue" })?.completed == true)

        let afterToday = afterOverdue.completing(taskId: "t-today")
        let dayAfterToday = try #require(afterToday.projection(for: now, timeZone: .gmt))
        #expect(dayAfterToday.stats.overdue == 0)
        #expect(dayAfterToday.stats.today == 0)
        #expect(dayAfterToday.stats.total == 0)
    }

    @Test(
        "FacetIntentQueue persists share capture descriptions and widget completions while quarantining corrupt files"
    )
    func intentQueueDescriptionsAndCompletions() throws {
        let scratch = try TemporaryDirectory()
        let queueDir = scratch.url.appending(path: "FacetIntentActions")
        let queue = try FacetIntentQueue(directory: queueDir)

        let capture = try queue.enqueue(
            title: "Read Swift 6 guide tomorrow p2",
            description: "https://swift.org/documentation/"
        )
        #expect(capture.description == "https://swift.org/documentation/")

        let pendingCaptures = try queue.pending()
        #expect(pendingCaptures.count == 1)
        #expect(pendingCaptures.first?.description == "https://swift.org/documentation/")

        // Write a corrupt completion file alongside a valid completion.
        let poisonURL = queueDir.appending(path: "completions/0000-corrupt.json")
        try Data("{bad-json".utf8).write(to: poisonURL)
        let completion = try queue.enqueueCompletion(taskId: "task-42")

        let pendingCompletions = try queue.pendingCompletions()
        #expect(pendingCompletions.map(\.id) == [completion.id])
        #expect(pendingCompletions.first?.taskId == "task-42")
        #expect(try queue.quarantinedFiles().count == 1)

        try queue.acknowledgeCompletion(id: completion.id)
        #expect(try queue.pendingCompletions().isEmpty)
    }

    private func makeProject(
        id: String,
        name: String,
        archived: Bool,
        deleted: Bool = false
    ) -> Project {
        Project(
            id: id,
            user_id: "u1",
            name: name,
            color: "moss",
            parent_id: nil,
            child_order: 1,
            is_inbox: false,
            is_favorite: false,
            is_archived: archived,
            is_deleted: deleted,
            created_at: "2026-06-01T00:00:00Z",
            updated_at: "2026-06-01T00:00:00Z"
        )
    }

    private func makeTask(
        id: String,
        projectId: String,
        parentId: String? = nil,
        title: String,
        due: String?,
        priority: Priority = .p4,
        completed: Bool = false
    ) -> Task {
        Task(
            id: id,
            user_id: "u1",
            project_id: projectId,
            section_id: nil,
            parent_id: parentId,
            title: title,
            description: "",
            priority: priority,
            child_order: 1,
            due_date: due,
            due_datetime: nil,
            due_timezone: nil,
            due_string: nil,
            is_recurring: false,
            recurrence_rule: nil,
            label_ids: [],
            completed: completed,
            completed_at: nil,
            is_deleted: false,
            created_at: "2026-06-01T00:00:00Z",
            updated_at: "2026-06-01T00:00:00Z"
        )
    }
}
