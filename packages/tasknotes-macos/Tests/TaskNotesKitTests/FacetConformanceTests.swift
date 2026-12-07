import Foundation
import TaskNotesKit
import Testing

@testable import TaskNotesFacetUI

@Suite("Facet Cross-Platform Conformance Vectors")
struct FacetConformanceTests {
    @Test("Passes 100% of capture.vectors.json (23 vectors)")
    func captureConformanceVectors() throws {
        let doc = try Self.load("capture.vectors.json", as: CaptureVectorsDocument.self)
        #expect(doc.vectors.count == 23)
        let calendar = try Self.makeCalendar(
            today: doc.context.today, timeZoneId: doc.context.timeZone)
        let projects = doc.fixtures.projects.map { $0.toProtocolProject() }
        let sections = doc.fixtures.sections.map { $0.toProtocolSection() }
        let labels = doc.fixtures.labels.map { $0.toProtocolLabel() }

        for vector in doc.vectors {
            let literalTokens = Set(
                vector.literalSpans.map { span in
                    FacetCaptureToken(
                        range: NSRange(location: span.start, length: span.end - span.start),
                        text: span.text
                    )
                })
            let actual = FacetQuickCaptureParser.parse(
                vector.input,
                projects: projects,
                sections: sections,
                labels: labels,
                defaultProjectId: doc.context.defaultProjectId,
                calendar: calendar,
                literalTokens: literalTokens
            )
            Self.assertCaptureMatch(actual: actual, expected: vector.expected, vectorId: vector.id)
        }
    }

    @Test("Passes 100% of filters.vectors.json (37 vectors) plus recursion depth guard")
    func filterConformanceVectors() throws {
        let doc = try Self.load("filters.vectors.json", as: FilterVectorsDocument.self)
        #expect(doc.vectors.count == 37)
        let calendar = try Self.makeCalendar(
            today: doc.context.today, timeZoneId: doc.context.timeZone)
        let projects = doc.fixtures.projects.map { $0.toProtocolProject() }
        let sections = doc.fixtures.sections.map { $0.toProtocolSection() }
        let labels = doc.fixtures.labels.map { $0.toProtocolLabel() }
        let tasks = doc.fixtures.tasks.map { $0.toProtocolTask() }

        for vector in doc.vectors {
            let result = FacetFilterQueryEvaluator.evaluate(
                tasks,
                query: vector.query,
                projects: projects,
                sections: sections,
                labels: labels,
                calendar: calendar
            )
            try Self.assertFilterMatch(result: result, vector: vector)
        }

        let deepQuery =
            String(repeating: "(", count: 70) + "today" + String(repeating: ")", count: 70)
        #expect(FacetFilterQueryEvaluator.validationError(for: deepQuery) != nil)
    }

    @Test("Passes 100% of recurrence.vectors.json (6 effective_civil_day + 26 next_occurrence)")
    func recurrenceConformanceVectors() throws {
        let doc = try Self.load("recurrence.vectors.json", as: RecurrenceVectorsDocument.self)
        #expect(doc.effectiveCivilDay.count == 6)
        #expect(doc.nextOccurrence.count == 26)

        for vector in doc.effectiveCivilDay {
            let zone = try #require(TimeZone(identifier: vector.input.viewerTimeZone))
            let calendar = ViewerCalendar(today: "2026-12-05", timeZone: zone, instant: .now)
            let actual = calendar.effectiveCivilDay(
                dueDate: vector.input.dueDate,
                dueDatetime: vector.input.dueDatetime
            )
            #expect(actual == vector.expected, "effective_civil_day \(vector.id)")
        }

        for vector in doc.nextOccurrence {
            try Self.assertNextOccurrenceMatch(vector)
        }
    }

    @Test("Passes 100% of views.vectors.json (10 views) including Completed archived history")
    @MainActor
    func viewConformanceVectors() throws {
        let doc = try Self.load("views.vectors.json", as: ViewVectorsDocument.self)
        #expect(doc.views.count == 10)
        let store = try Self.makeViewConformanceStore(from: doc)

        for viewCase in doc.views {
            let actual = Self.evaluateView(viewCase.request, in: store)
            Self.assertViewMatch(actual: actual, viewCase: viewCase)
        }

        let uiCompleted = store.completedTasks(from: store.completedListPresentationTasks)
        #expect(uiCompleted.map(\.id) == ["t-done-archived", "t-done-active"])
    }
}

extension FacetConformanceTests {
    private static func conformanceDirectory() -> URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appending(path: "facet-protocol/conformance")
    }

    private static func load<Document: Decodable>(_ filename: String, as type: Document.Type) throws
        -> Document
    {
        let fileURL = conformanceDirectory().appending(path: filename)
        let data = try Data(contentsOf: fileURL)
        return try JSONDecoder().decode(type, from: data)
    }

    private static func makeCalendar(today: String, timeZoneId: String) throws -> ViewerCalendar {
        let timeZone = try #require(TimeZone(identifier: timeZoneId))
        let instant = try #require(ViewerCalendar.date(fromCivil: today, timeZone: timeZone))
        return ViewerCalendar(today: today, timeZone: timeZone, instant: instant)
    }

    private static func assertCaptureMatch(
        actual: FacetParsedCapture,
        expected: CaptureExpected,
        vectorId: String
    ) {
        #expect(actual.title == expected.title, "vector \(vectorId): title")
        #expect(actual.projectId == expected.projectId, "vector \(vectorId): project_id")
        #expect(actual.sectionId == expected.sectionId, "vector \(vectorId): section_id")
        #expect(actual.priority == expected.priority, "vector \(vectorId): priority")
        #expect(actual.dueDate == expected.dueDate, "vector \(vectorId): due_date")
        #expect(
            actual.dueDatetime.flatMap(ViewerCalendar.parseISO8601)
                == expected.dueDatetime.flatMap(ViewerCalendar.parseISO8601),
            "vector \(vectorId): due_datetime"
        )
        #expect(actual.dueTimezone == expected.dueTimezone, "vector \(vectorId): due_timezone")
        #expect(actual.dueString == expected.dueString, "vector \(vectorId): due_string")
        #expect(actual.deadline == expected.deadline, "vector \(vectorId): deadline")
        #expect(
            actual.recurrenceRule == expected.recurrenceRule,
            "vector \(vectorId): recurrence_rule")
        #expect(
            actual.recurrenceBasis == expected.recurrenceBasis,
            "vector \(vectorId): recurrence_basis")
        #expect(actual.labelIds == expected.labelIds, "vector \(vectorId): label_ids")
        #expect(actual.unmatchedLabels == expected.newLabels, "vector \(vectorId): new_labels")
        #expect(
            actual.unresolvedProject == expected.unresolvedProject,
            "vector \(vectorId): unresolved_project")
    }

    private static func assertFilterMatch(
        result: Result<FacetFilterEvaluation, FacetFilterError>,
        vector: FilterVector
    ) throws {
        if vector.expected.status == "ok" {
            let evaluation = try result.get()
            #expect(
                evaluation.tasks.map(\.id) == vector.expected.taskIds,
                "vector \(vector.id): task_ids")
            #expect(
                evaluation.includesCompleted == vector.expected.includesCompleted,
                "vector \(vector.id): includes_completed")
            #expect(
                FacetFilterQueryEvaluator.validationError(for: vector.query) == nil,
                "vector \(vector.id): validationError")
            return
        }
        guard case .failure(let filterError) = result else {
            Issue.record("vector \(vector.id): expected parse error")
            return
        }
        #expect(
            filterError.kind.rawValue == vector.expected.errorKind,
            "vector \(vector.id): error_kind")
        #expect(
            FacetFilterQueryEvaluator.validationError(for: vector.query) != nil,
            "vector \(vector.id): validationError")
    }

    private static func assertNextOccurrenceMatch(_ vector: NextOccurrenceVector) throws {
        let zone = vector.input.dueTimezone.flatMap(TimeZone.init(identifier:)) ?? .gmt
        let completedAt = vector.input.completedAt.flatMap(ViewerCalendar.parseISO8601)
        let reference =
            completedAt
            ?? vector.input.dueDatetime.flatMap(ViewerCalendar.parseISO8601)
            ?? vector.input.dueDate.flatMap { ViewerCalendar.date(fromCivil: $0, timeZone: .gmt) }
            ?? Date(timeIntervalSince1970: 0)
        let actual = FacetRecurrenceCodec.nextOccurrence(
            rule: vector.input.rule,
            dueDate: vector.input.dueDate,
            dueDatetime: vector.input.dueDatetime,
            referenceDate: reference,
            completedAt: completedAt,
            timeZone: zone,
            basis: vector.input.basis ?? .scheduled
        )
        if vector.expected.ended {
            #expect(actual == .ended, "next_occurrence \(vector.id): expected ended")
            return
        }
        guard case .advanced(let nextDate, let updatedRule) = actual else {
            Issue.record("next_occurrence \(vector.id): expected advanced")
            return
        }
        let expectedDate = try #require(
            vector.expected.nextDate.flatMap(ViewerCalendar.parseISO8601))
        #expect(nextDate == expectedDate, "next_occurrence \(vector.id): next_date")
        #expect(
            updatedRule == vector.expected.updatedRule,
            "next_occurrence \(vector.id): updated_rule")
        let civilZone = vector.input.dueDatetime == nil ? TimeZone.gmt : zone
        #expect(
            ViewerCalendar.civilDateString(for: nextDate, timeZone: civilZone)
                == vector.expected.expectedDueDate,
            "next_occurrence \(vector.id): expected_due_date")
    }

    @MainActor
    private static func assertViewMatch(actual: [FacetTaskGroup], viewCase: ViewCase) {
        if let expectedTotal = viewCase.expected.totalGroups {
            #expect(actual.count == expectedTotal, "view \(viewCase.id): total_groups")
        }
        let compared =
            viewCase.expected.nonEmptyOnly
            ? actual.filter { !$0.tasks.isEmpty }
            : actual
        #expect(
            compared.count == viewCase.expected.groups.count,
            "view \(viewCase.id): group count")
        for (actualGroup, expectedGroup) in zip(compared, viewCase.expected.groups) {
            #expect(actualGroup.id == expectedGroup.id, "view \(viewCase.id): group id")
            #expect(
                actualGroup.isOverdue == expectedGroup.overdue,
                "view \(viewCase.id): overdue")
            if let civilDate = expectedGroup.civilDate {
                #expect(actualGroup.civilDate == civilDate, "view \(viewCase.id): civil_date")
            }
            if expectedGroup.sectionId != nil {
                #expect(
                    actualGroup.sectionId == expectedGroup.sectionId,
                    "view \(viewCase.id): section_id")
            }
            #expect(
                actualGroup.tasks.map(\.id) == expectedGroup.taskIds,
                "view \(viewCase.id) group \(expectedGroup.id): task_ids")
        }
    }

    @MainActor
    private static func makeViewConformanceStore(from doc: ViewVectorsDocument) throws -> FacetStore
    {
        let calendar = try makeCalendar(
            today: doc.context.today, timeZoneId: doc.context.timeZone)
        let local = FacetLocalStore()
        local.projects = doc.fixtures.projects.map { $0.toProtocolProject() }
        local.sections = doc.fixtures.sections.map { $0.toProtocolSection() }
        local.labels = doc.fixtures.labels.map { $0.toProtocolLabel() }
        local.filters = doc.fixtures.filters.map { $0.toProtocolFilter() }
        local.tasks = doc.fixtures.tasks.map { $0.toProtocolTask() }
        return FacetStore(
            localStore: local,
            defaults: try #require(UserDefaults(suiteName: "conformance.\(UUID().uuidString)")),
            calendar: calendar,
            isIsolatedLaunch: true
        )
    }

    @MainActor
    private static func evaluateView(_ request: ViewRequest, in store: FacetStore)
        -> [FacetTaskGroup]
    {
        switch request.view {
        case .today:
            return store.todayGroups
        case .inbox:
            return [FacetTaskGroup(id: "inbox", title: "Inbox", tasks: store.inboxTasks)]
        case .upcoming:
            store.upcomingSelectedDayOffset = request.offset ?? 0
            return store.upcomingGroups
        case .project:
            return evaluateProjectView(request, in: store)
        case .label:
            let labelId = request.labelId ?? ""
            let title = store.label(for: labelId)?.name ?? ""
            return [
                FacetTaskGroup(
                    id: "label.\(labelId)", title: title, tasks: store.tasks(forLabel: labelId))
            ]
        case .filter:
            let filterId = request.filterId ?? ""
            let title = store.filter(for: filterId)?.name ?? ""
            return [
                FacetTaskGroup(
                    id: "filter.\(filterId)", title: title, tasks: store.tasks(forFilter: filterId))
            ]
        case .completed:
            return [
                FacetTaskGroup(id: "completed", title: "Completed", tasks: store.completedTasks)
            ]
        case .board:
            return evaluateBoardView(request, in: store)
        }
    }

    @MainActor
    private static func evaluateProjectView(_ request: ViewRequest, in store: FacetStore)
        -> [FacetTaskGroup]
    {
        let projectId = request.projectId ?? ""
        store.projectGroups[projectId] =
            request.grouping == "priority"
            ? FacetProjectGrouping.priority.rawValue : FacetProjectGrouping.section.rawValue
        store.projectSorts[projectId] =
            request.sort == "priority"
            ? FacetProjectSort.priority.rawValue : FacetProjectSort.manual.rawValue
        return store.displayedProjectGroups(projectId, tasks: store.topLevelOpenTasks)
    }

    @MainActor
    private static func evaluateBoardView(_ request: ViewRequest, in store: FacetStore)
        -> [FacetTaskGroup]
    {
        if request.boardScope == "global_priority" {
            return store.priorityBoardColumns.map { column in
                FacetTaskGroup(id: column.id, title: column.title, tasks: column.tasks)
            }
        }
        let projectId = request.projectId ?? ""
        store.projectGroups[projectId] = FacetProjectGrouping.section.rawValue
        store.projectSorts[projectId] = FacetProjectSort.manual.rawValue
        return store.boardColumns(forProject: projectId).map { column in
            let sectionId: String?
            let groupId: String
            switch column.target {
            case .projectNoSection:
                sectionId = nil
                groupId = "project.\(projectId).none"
            case .projectSection(_, let secId):
                sectionId = secId
                groupId = "project.\(projectId).section.\(secId)"
            case .priority(let priority):
                sectionId = nil
                groupId = "project.\(projectId).\(priority.rawValue)"
            }
            return FacetTaskGroup(
                id: groupId, title: column.title, sectionId: sectionId, tasks: column.tasks)
        }
    }
}
