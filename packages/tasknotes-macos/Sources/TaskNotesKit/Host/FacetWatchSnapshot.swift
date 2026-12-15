public import Foundation

/// Companion snapshot transferred from iPhone to Apple Watch over WatchConnectivity.
public struct FacetWatchSnapshot: Codable, Sendable, Equatable {
    public static let currentSchemaVersion: UInt32 = 1
    public static let maximumPayloadBytes = 256 * 1_024

    public let schemaVersion: UInt32
    public let generatedAt: String
    public let envelope: FacetWidgetEnvelope
    public let inboxTasks: [FacetWidgetTask]
    public let projectNames: [String]
    public let labelNames: [String]

    public init(
        schemaVersion: UInt32 = FacetWatchSnapshot.currentSchemaVersion,
        generatedAt: String,
        envelope: FacetWidgetEnvelope,
        inboxTasks: [FacetWidgetTask],
        projectNames: [String] = [],
        labelNames: [String] = []
    ) {
        self.schemaVersion = schemaVersion
        self.generatedAt = generatedAt
        self.envelope = envelope
        self.inboxTasks = inboxTasks
        self.projectNames = projectNames
        self.labelNames = labelNames
    }

    public static func build(
        tasks: [Task],
        projects: [Project],
        labels: [Label] = [],
        now: Date = .now,
        viewerTimeZone: TimeZone = .current
    ) -> FacetWatchSnapshot {
        let builtEnvelope = FacetWidgetProjection.buildEnvelope(
            tasks: tasks,
            projects: projects,
            now: now,
            viewerTimeZone: viewerTimeZone
        )
        let inboxID = projects.first(where: { $0.is_inbox && !$0.is_deleted })?.id ?? ""
        let viewer = ViewerCalendar(instant: now, timeZone: viewerTimeZone)
        let openInbox = buildInboxTasks(from: tasks, inboxID: inboxID, viewer: viewer)
        let activeProjects =
            projects
            .filter { !$0.is_deleted && !$0.is_archived && !$0.is_inbox }
            .sorted { $0.child_order < $1.child_order }
            .prefix(24)
            .map(\.name)
        let activeLabels =
            labels
            .filter { !$0.is_deleted }
            .sorted { $0.item_order < $1.item_order }
            .prefix(24)
            .map(\.name)

        return FacetWatchSnapshot(
            generatedAt: builtEnvelope.generatedAt,
            envelope: builtEnvelope,
            inboxTasks: openInbox,
            projectNames: Array(activeProjects),
            labelNames: Array(activeLabels)
        )
    }

    public func projection(for date: Date = .now, timeZone: TimeZone = .current) -> FacetWidgetDay?
    {
        envelope.projection(for: date, timeZone: timeZone)
    }

    /// Marks `taskId` completed optimistically across both Today/Overdue projections and Inbox.
    public func completing(taskId: String) -> FacetWatchSnapshot {
        FacetWatchSnapshot(
            schemaVersion: schemaVersion,
            generatedAt: generatedAt,
            envelope: envelope.completing(taskId: taskId),
            inboxTasks: updatingInboxCompletion(taskId: taskId, completed: true),
            projectNames: projectNames,
            labelNames: labelNames
        )
    }

    /// Reopens `taskId` optimistically for Watch Undo actions.
    public func reopening(taskId: String) -> FacetWatchSnapshot {
        FacetWatchSnapshot(
            schemaVersion: schemaVersion,
            generatedAt: generatedAt,
            envelope: envelope.reopening(taskId: taskId),
            inboxTasks: updatingInboxCompletion(taskId: taskId, completed: false),
            projectNames: projectNames,
            labelNames: labelNames
        )
    }

    /// Builds lightweight synthetic `Project` and `Label` catalogs for Watch Quick Capture parsing.
    public func captureCatalog() -> (projects: [Project], labels: [Label]) {
        let syntheticProjects = projectNames.enumerated().map { index, name in
            Project(
                id: "watch-project-\(index)",
                user_id: "",
                name: name,
                color: "moss",
                parent_id: nil,
                child_order: Double(index),
                is_inbox: false,
                is_favorite: false,
                is_archived: false,
                is_deleted: false,
                created_at: generatedAt,
                updated_at: generatedAt
            )
        }
        let syntheticLabels = labelNames.enumerated().map { index, name in
            Label(
                id: "watch-label-\(index)",
                user_id: "",
                name: name,
                color: "moss",
                item_order: Double(index),
                is_favorite: false,
                is_deleted: false
            )
        }
        return (syntheticProjects, syntheticLabels)
    }

    /// Applies an optimistic wrist Quick Capture immediately to Today and/or Inbox lists.
    public func addingOptimisticCapture(
        rawInput: String,
        id: String = UUID().uuidString.lowercased(),
        now: Date = .now,
        timeZone: TimeZone = .current
    ) -> FacetWatchSnapshot {
        let calendar = ViewerCalendar(instant: now, timeZone: timeZone)
        let catalog = captureCatalog()
        let parsed = FacetQuickCaptureParser.parse(
            rawInput,
            projects: catalog.projects,
            sections: [],
            labels: catalog.labels,
            defaultProjectId: "",
            calendar: calendar
        )
        guard !parsed.isEmpty else { return self }

        let matchedProjectName = catalog.projects.first(where: { $0.id == parsed.projectId })?.name
        let dueCivil = calendar.effectiveCivilDay(
            dueDate: parsed.dueDate,
            dueDatetime: parsed.dueDatetime
        )
        let newTask = FacetWidgetTask(
            id: id,
            title: parsed.title,
            priority: parsed.priority.rawValue,
            completed: false,
            due: dueCivil,
            dateLabel: Self.dateLabel(for: dueCivil, today: calendar.today),
            project: matchedProjectName
        )

        let updatedProjections = insertingOptimisticTask(
            newTask,
            dueCivil: dueCivil,
            todayKey: calendar.today
        )
        var nextInbox = inboxTasks
        if matchedProjectName == nil {
            nextInbox.insert(newTask, at: 0)
            nextInbox = Array(nextInbox.prefix(20))
        }
        return FacetWatchSnapshot(
            schemaVersion: schemaVersion,
            generatedAt: generatedAt,
            envelope: FacetWidgetEnvelope(
                generatedAt: envelope.generatedAt,
                projections: updatedProjections
            ),
            inboxTasks: nextInbox,
            projectNames: projectNames,
            labelNames: labelNames
        )
    }

    public func encodeData() throws -> Data {
        guard schemaVersion == Self.currentSchemaVersion else {
            throw FacetWatchTransferError.unsupportedSchemaVersion(schemaVersion)
        }
        let encoded = try JSONEncoder().encode(self)
        guard encoded.count <= Self.maximumPayloadBytes else {
            throw FacetWatchTransferError.payloadTooLarge
        }
        return encoded
    }

    public static func decodeData(_ data: Data) throws -> FacetWatchSnapshot {
        guard data.count <= Self.maximumPayloadBytes else {
            throw FacetWatchTransferError.payloadTooLarge
        }
        let decoded = try JSONDecoder().decode(FacetWatchSnapshot.self, from: data)
        guard decoded.schemaVersion == Self.currentSchemaVersion else {
            throw FacetWatchTransferError.unsupportedSchemaVersion(decoded.schemaVersion)
        }
        return decoded
    }
}

extension FacetWatchSnapshot {
    fileprivate static func buildInboxTasks(
        from tasks: [Task],
        inboxID: String,
        viewer: ViewerCalendar
    ) -> [FacetWidgetTask] {
        let openInbox =
            tasks
            .filter {
                !$0.is_deleted && !$0.completed && $0.parent_id == nil
                    && ($0.project_id == inboxID || (inboxID.isEmpty && $0.project_id.isEmpty))
            }
            .sorted { left, right in
                if left.priority != right.priority {
                    return priorityRank(left.priority) < priorityRank(right.priority)
                }
                return left.child_order < right.child_order
            }
            .prefix(20)

        return openInbox.map { task in
            let dueCivil = viewer.effectiveCivilDay(
                dueDate: task.due_date,
                dueDatetime: task.due_datetime
            )
            return FacetWidgetTask(
                id: task.id,
                title: task.title,
                priority: task.priority.rawValue,
                completed: task.completed,
                due: dueCivil,
                dateLabel: dateLabel(for: dueCivil, today: viewer.today),
                project: nil
            )
        }
    }

    fileprivate static func dateLabel(for dueCivil: String?, today: String) -> String? {
        guard let dueCivil else { return nil }
        if dueCivil < today { return "Overdue" }
        if dueCivil == today { return "Today" }
        return dueCivil
    }

    fileprivate static func priorityRank(_ priority: Priority) -> Int {
        switch priority {
        case .p1: 1
        case .p2: 2
        case .p3: 3
        case .p4: 4
        }
    }

    fileprivate func updatingInboxCompletion(taskId: String, completed: Bool) -> [FacetWidgetTask] {
        inboxTasks.map { item in
            guard item.id == taskId else { return item }
            return FacetWidgetTask(
                id: item.id,
                title: item.title,
                priority: item.priority,
                completed: completed,
                due: item.due,
                dateLabel: item.dateLabel,
                project: item.project
            )
        }
    }

    fileprivate func insertingOptimisticTask(
        _ newTask: FacetWidgetTask,
        dueCivil: String?,
        todayKey: String
    ) -> [String: FacetWidgetDay] {
        var updatedProjections = envelope.projections
        if let dueCivil, dueCivil <= todayKey {
            let existing =
                updatedProjections[todayKey]
                ?? FacetWidgetDay(
                    todayTasks: [],
                    stats: FacetWidgetStats(total: 0, overdue: 0, today: 0)
                )
            let isOverdue = dueCivil < todayKey
            let nextStats = FacetWidgetStats(
                total: existing.stats.total + 1,
                overdue: existing.stats.overdue + (isOverdue ? 1 : 0),
                today: existing.stats.today + (isOverdue ? 0 : 1)
            )
            var nextRows = existing.todayTasks
            nextRows.insert(newTask, at: 0)
            updatedProjections[todayKey] = FacetWidgetDay(
                todayTasks: Array(nextRows.prefix(20)),
                stats: nextStats
            )
        } else if let existing = updatedProjections[todayKey] {
            updatedProjections[todayKey] = FacetWidgetDay(
                todayTasks: existing.todayTasks,
                stats: FacetWidgetStats(
                    total: existing.stats.total + 1,
                    overdue: existing.stats.overdue,
                    today: existing.stats.today
                )
            )
        }
        return updatedProjections
    }
}
