import Foundation
public import TaskNotesKit

extension FacetStore {
    public var todayShortDateSubtitle: String {
        let monthDay = calendar.instant.formatted(
            Date.FormatStyle(timeZone: calendar.timeZone).month(.abbreviated).day()
        )
        let weekday = calendar.instant.formatted(
            Date.FormatStyle(timeZone: calendar.timeZone).weekday(.wide)
        )
        return "\(monthDay) · \(weekday)"
    }

    public func upcomingWeekSlots(for windowModel: FacetWindowModel) -> [FacetUpcomingDaySlot] {
        var slots: [FacetUpcomingDaySlot] = []
        let gregorian = calendar.gregorianCalendar
        let start = gregorian.startOfDay(for: calendar.instant)
        let weekdayFormatter = DateFormatter()
        weekdayFormatter.calendar = gregorian
        weekdayFormatter.timeZone = calendar.timeZone
        weekdayFormatter.locale = Locale(identifier: "en_US_POSIX")
        weekdayFormatter.dateFormat = "EEE"

        let selected = windowModel.upcomingSelectedDayOffset
        let first = selected - (selected % 7 + 7) % 7
        for offset in first..<(first + 7) {
            guard let day = gregorian.date(byAdding: .day, value: offset, to: start) else {
                continue
            }
            let civil = ViewerCalendar.civilDateString(for: day, timeZone: calendar.timeZone)
            let dayNum = String(gregorian.component(.day, from: day))
            let count = topLevelOpenTasks.count { task in
                calendar.effectiveCivilDay(
                    dueDate: task.due_date,
                    dueDatetime: task.due_datetime
                ) == civil
            }
            slots.append(
                FacetUpcomingDaySlot(
                    offset: offset,
                    civilDate: civil,
                    weekdayShort: weekdayFormatter.string(from: day),
                    dayNumber: dayNum,
                    taskCount: count
                )
            )
        }
        return slots
    }

    internal func upcomingGroups(
        from openTasks: [Task],
        windowModel: FacetWindowModel,
        days: Range<Int>? = nil
    ) -> [FacetTaskGroup] {
        let first = windowModel.upcomingSelectedDayOffset
        let window = days ?? first..<(first + 28)
        var byDate: [String: [Task]] = [:]
        var overdue: [Task] = []
        let startCivil = calendar.addingDays(window.lowerBound)
        let endCivil = calendar.addingDays(window.upperBound)
        for task in openTasks where windowModel.matchesSearch(task) {
            guard
                let dueKey = calendar.effectiveCivilDay(
                    dueDate: task.due_date,
                    dueDatetime: task.due_datetime
                )
            else { continue }
            if window.lowerBound == 0 && dueKey < calendar.today {
                overdue.append(task)
            } else if dueKey >= startCivil && (days == nil || dueKey < endCivil) {
                byDate[dueKey, default: []].append(task)
            }
        }
        let backlog =
            overdue.isEmpty
            ? []
            : [
                FacetTaskGroup(
                    id: "overdue",
                    title: "Overdue",
                    isOverdue: true,
                    tasks: overdue.sorted(by: sortByDueThenOrder)
                )
            ]
        let dates = Set(window.map { calendar.addingDays($0) }).union(byDate.keys).sorted()
        return backlog
            + dates.map { civil in
                FacetTaskGroup(
                    id: "upcoming.\(civil)",
                    title: humanDateHeading(for: civil),
                    civilDate: civil,
                    tasks: (byDate[civil] ?? []).sorted(by: Self.sortTasks)
                )
            }
    }

    /// Groups completed tasks descending by their viewer-calendar completion day
    /// (`Today`, `Yesterday`, or formatted date heading).
    public var completedTaskGroups: [FacetTaskGroup] {
        completedTaskGroups(from: localStore.tasks)
    }

    public func completedTaskGroups(from allTasks: [Task]) -> [FacetTaskGroup] {
        let items = completedTasks(from: allTasks)
        var byDay: [String: [Task]] = [:]
        for task in items {
            let timestamp = task.completed_at ?? task.updated_at
            let civil =
                ViewerCalendar.parseISO8601(timestamp).map {
                    ViewerCalendar.civilDateString(for: $0, timeZone: calendar.timeZone)
                } ?? calendar.today
            byDay[civil, default: []].append(task)
        }
        let sortedDays = byDay.keys.sorted(by: >)
        return sortedDays.map { civil in
            FacetTaskGroup(
                id: "completed.\(civil)",
                title: completedDayHeading(for: civil),
                civilDate: civil,
                tasks: byDay[civil] ?? []
            )
        }
    }

    internal func completedDayHeading(for civil: String) -> String {
        if civil == calendar.today { return "Today" }
        if civil == calendar.addingDays(-1) { return "Yesterday" }
        guard let date = ViewerCalendar.date(fromCivil: civil, timeZone: calendar.timeZone) else {
            return civil
        }
        let style = Date.FormatStyle(timeZone: calendar.timeZone)
            .weekday(.wide)
            .month(.abbreviated)
            .day()
        return date.formatted(
            civil.prefix(4) == calendar.today.prefix(4) ? style : style.year()
        )
    }

    /// Returns the ordered list of visible top-level task IDs for a destination,
    /// enabling prev/next navigation in Task Detail and Shift-click range selection.
    internal func orderedVisibleTaskIDs(for windowModel: FacetWindowModel) -> [String] {
        switch windowModel.destination {
        case .section(.inbox):
            return inboxTasks(from: openListPresentationTasks).map(\.id)
        case .section(.today):
            return todayGroups(from: openListPresentationTasks).flatMap { $0.tasks.map(\.id) }
        case .section(.upcoming):
            return upcomingGroups(from: openListPresentationTasks, windowModel: windowModel)
                .flatMap { $0.tasks.map(\.id) }
        case .section(.completed):
            return completedTaskGroups(from: completedListPresentationTasks)
                .flatMap { $0.tasks.map(\.id) }
        case .section(.voiceNotes):
            return []
        case .project(let projectId):
            return displayedProjectGroups(projectId, tasks: openListPresentationTasks)
                .flatMap { $0.tasks.map(\.id) }
        case .label(let labelId):
            return tasks(forLabel: labelId, from: openListPresentationTasks).map(\.id)
        case .filter(let filterId):
            return tasks(forFilter: filterId, from: listPresentationTasks).map(\.id)
        case .board:
            return priorityBoardColumns.flatMap { $0.tasks.map(\.id) }
        }
    }
}
