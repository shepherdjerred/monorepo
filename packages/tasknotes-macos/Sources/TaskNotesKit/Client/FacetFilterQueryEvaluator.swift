import Foundation

/// Successful evaluation of a Todoist-style filter query.
public struct FacetFilterEvaluation: Sendable, Equatable {
    public let tasks: [Task]
    public let includesCompleted: Bool

    public init(tasks: [Task], includesCompleted: Bool) {
        self.tasks = tasks
        self.includesCompleted = includesCompleted
    }
}

/// Evaluates Todoist-style filter query strings (`Protocol.Filter.query`) against local tasks.
public enum FacetFilterQueryEvaluator {
    public static func validationError(for query: String) -> String? {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        var parser = FacetFilterParser(trimmed)
        do {
            _ = try parser.parse()
            return nil
        } catch {
            return error.message
        }
    }

    public static func evaluate(
        _ tasks: [Task],
        query: String,
        projects: [Project],
        sections: [Section],
        labels: [Label],
        calendar: ViewerCalendar = ViewerCalendar()
    ) -> Result<FacetFilterEvaluation, FacetFilterError> {
        let inactive = inactiveProjectIDs(from: projects)
        let eligibleTasks = tasks.filter {
            !$0.is_deleted && $0.parent_id == nil && !inactive.contains($0.project_id)
        }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .success(
                FacetFilterEvaluation(
                    tasks: eligibleTasks.filter { !$0.completed },
                    includesCompleted: false
                )
            )
        }
        let activeProjects = projects.filter { !inactive.contains($0.id) }
        let activeSections = sections.filter {
            !$0.is_deleted && !$0.is_archived && !inactive.contains($0.project_id)
        }
        let activeLabels = labels.filter { !$0.is_deleted }
        let context = Context(
            projectsByID: Dictionary(uniqueKeysWithValues: activeProjects.map { ($0.id, $0) }),
            sectionsByID: Dictionary(uniqueKeysWithValues: activeSections.map { ($0.id, $0) }),
            labelsByID: Dictionary(uniqueKeysWithValues: activeLabels.map { ($0.id, $0) }),
            calendar: calendar
        )
        var parser = FacetFilterParser(trimmed)
        do {
            let expression = try parser.parse()
            let includesCompleted = expression.includesCompleted
            let matched = eligibleTasks.filter { task in
                (includesCompleted || !task.completed)
                    && expression.evaluate { matchesAtom(task: task, atom: $0, context: context) }
            }
            return .success(
                FacetFilterEvaluation(tasks: matched, includesCompleted: includesCompleted)
            )
        } catch {
            return .failure(error)
        }
    }

    public static func filterTasks(
        _ tasks: [Task],
        query: String,
        projects: [Project],
        sections: [Section],
        labels: [Label],
        calendar: ViewerCalendar = ViewerCalendar()
    ) -> [Task] {
        switch evaluate(
            tasks,
            query: query,
            projects: projects,
            sections: sections,
            labels: labels,
            calendar: calendar
        ) {
        case .success(let evaluation):
            evaluation.tasks
        case .failure:
            []
        }
    }

    private static func inactiveProjectIDs(from projects: [Project]) -> Set<String> {
        var inactive = Set(projects.filter { $0.is_archived || $0.is_deleted }.map(\.id))
        let children = Dictionary(grouping: projects, by: \.parent_id)
        var pending = Array(inactive)
        while let currentID = pending.popLast() {
            for child in children[currentID, default: []] where inactive.insert(child.id).inserted {
                pending.append(child.id)
            }
        }
        return inactive
    }

    private struct Context {
        let projectsByID: [String: Project]
        let sectionsByID: [String: Section]
        let labelsByID: [String: Label]
        let calendar: ViewerCalendar
    }

    private enum AtomMatch {
        case matched
        case unmatched
        case unhandled

        static func from(_ flag: Bool) -> Self {
            flag ? .matched : .unmatched
        }
    }

    private static func matchesAtom(task: Task, atom: String, context: Context) -> Bool {
        let lower = atom.lowercased()
        let dueCivil = context.calendar.effectiveCivilDay(
            dueDate: task.due_date,
            dueDatetime: task.due_datetime
        )
        if lower == "no deadline" { return task.deadline == nil }
        if lower == "deadline" { return task.deadline != nil }
        if lower.hasPrefix("deadline before:") || lower.hasPrefix("deadline after:") {
            let comparison = "due" + lower.dropFirst("deadline".count)
            return matchesRangeDateAtom(
                lower: comparison, dueCivil: task.deadline, calendar: context.calendar) == .matched
        }
        let dateMatch = matchesDateAtom(
            lower: lower, dueCivil: dueCivil, calendar: context.calendar)
        if dateMatch != .unhandled {
            return dateMatch == .matched
        }
        let flagMatch = matchesFlagOrPriority(lower: lower, task: task)
        if flagMatch != .unhandled {
            return flagMatch == .matched
        }
        let prefixMatch = matchesPrefixedTaxonomy(atom: atom, task: task, context: context)
        if prefixMatch != .unhandled {
            return prefixMatch == .matched
        }
        return task.title.localizedCaseInsensitiveContains(atom)
            || task.description.localizedCaseInsensitiveContains(atom)
    }

    private static func matchesFlagOrPriority(lower: String, task: Task) -> AtomMatch {
        if lower == "recurring" { return .from(task.is_recurring) }
        if lower == "completed" { return .from(task.completed) }
        let priorityByToken: [String: Priority] = ["p1": .p1, "p2": .p2, "p3": .p3, "p4": .p4]
        if let wanted = priorityByToken[lower] {
            return .from(task.priority == wanted)
        }
        return .unhandled
    }

    private static func matchesPrefixedTaxonomy(
        atom: String,
        task: Task,
        context: Context
    ) -> AtomMatch {
        if atom.hasPrefix("#") {
            let wanted = String(atom.dropFirst()).lowercased()
            let projectName = context.projectsByID[task.project_id]?.name.lowercased() ?? ""
            return .from(projectName == wanted || projectName.contains(wanted))
        }
        if atom.hasPrefix("@") {
            let wanted = String(atom.dropFirst()).lowercased()
            return .from(
                task.label_ids.contains { labelID in
                    context.labelsByID[labelID]?.name.lowercased() == wanted
                }
            )
        }
        if atom.hasPrefix("/") {
            let wanted = String(atom.dropFirst()).lowercased()
            guard let sectionID = task.section_id else { return .unmatched }
            let sectionName = context.sectionsByID[sectionID]?.name.lowercased() ?? ""
            return .from(sectionName == wanted || sectionName.contains(wanted))
        }
        return .unhandled
    }

    private static func matchesDateAtom(
        lower: String,
        dueCivil: String?,
        calendar: ViewerCalendar
    ) -> AtomMatch {
        let named = matchesNamedDateAtom(lower: lower, dueCivil: dueCivil, calendar: calendar)
        if named != .unhandled { return named }
        return matchesRangeDateAtom(lower: lower, dueCivil: dueCivil, calendar: calendar)
    }

    private static func matchesNamedDateAtom(
        lower: String,
        dueCivil: String?,
        calendar: ViewerCalendar
    ) -> AtomMatch {
        if lower == "today" {
            return .from(dueCivil == calendar.today)
        }
        if lower == "tomorrow" { return .from(dueCivil == calendar.addingDays(1)) }
        if lower == "nodate" || lower == "no date" {
            return .from(dueCivil == nil)
        }
        if lower == "overdue" {
            guard let dueCivil else { return .unmatched }
            return .from(dueCivil < calendar.today)
        }
        if lower == "upcoming" {
            guard let dueCivil else { return .unmatched }
            return .from(dueCivil >= calendar.today)
        }
        return .unhandled
    }

    private static func matchesRangeDateAtom(
        lower: String,
        dueCivil: String?,
        calendar: ViewerCalendar
    ) -> AtomMatch {
        if lower == "7 days" || lower == "next 7 days" {
            guard let dueCivil else { return .unmatched }
            let end = calendar.addingDays(7)
            return .from(dueCivil >= calendar.today && dueCivil < end)
        }
        if lower.hasPrefix("due before:") {
            let limit = String(lower.dropFirst("due before:".count))
                .trimmingCharacters(in: .whitespaces)
            guard let dueCivil else { return .unmatched }
            return .from(dueCivil < limit)
        }
        if lower.hasPrefix("due after:") {
            let floorDate = String(lower.dropFirst("due after:".count))
                .trimmingCharacters(in: .whitespaces)
            guard let dueCivil else { return .unmatched }
            return .from(dueCivil > floorDate)
        }
        return .unhandled
    }
}
