/// Five-tier Todoist due-date urgency classification backed by `FacetDesignTokens`.
public enum FacetDueDateTier: String, Sendable, Equatable, Hashable, CaseIterable {
    case overdue
    case today
    case tomorrow
    case thisWeek
    case later

    /// Classifies an ISO `YYYY-MM-DD` civil date relative to the viewer's calendar day.
    ///
    /// - Overdue: strictly before `calendar.today` (unless already completed, which renders muted as `.later`).
    /// - Today: equal to `calendar.today`.
    /// - Tomorrow: equal to `calendar.addingDays(1)`.
    /// - This Week: next 2–7 days (`calendar.addingDays(2)...calendar.addingDays(7)`).
    /// - Later: more than 7 days out (or completed past dates).
    public static func classify(
        dueCivil: String,
        calendar: ViewerCalendar,
        completed: Bool = false
    ) -> FacetDueDateTier {
        if dueCivil < calendar.today {
            return completed ? .later : .overdue
        }
        if dueCivil == calendar.today {
            return .today
        }
        if dueCivil == calendar.addingDays(1) {
            return .tomorrow
        }
        if dueCivil <= calendar.addingDays(7) {
            return .thisWeek
        }
        return .later
    }

    public func color(in palette: FacetDesignTokens.ThemePalette) -> FacetDesignTokens.RGBColor {
        switch self {
        case .overdue: palette.dueDate.overdue
        case .today: palette.dueDate.today
        case .tomorrow: palette.dueDate.tomorrow
        case .thisWeek: palette.dueDate.thisWeek
        case .later: palette.dueDate.later
        }
    }
}
