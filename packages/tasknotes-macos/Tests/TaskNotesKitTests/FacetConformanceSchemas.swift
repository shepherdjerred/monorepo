import Foundation
import TaskNotesKit

struct CaptureContext: Decodable {
    let today: String
    let timeZone: String
    let defaultProjectId: String
}

struct CaptureFixtures: Decodable {
    let projects: [ConformanceFixtureProject]
    let sections: [ConformanceFixtureSection]
    let labels: [ConformanceFixtureLabel]
}

struct CaptureLiteralSpan: Decodable {
    let start: Int
    let end: Int
    let text: String
}

struct CaptureExpected: Decodable {
    let title: String
    let projectId: String
    let sectionId: String?
    let priority: Priority
    let dueDate: String?
    let dueDatetime: String?
    let dueTimezone: String?
    let dueString: String?
    let deadline: String?
    let recurrenceRule: String?
    let recurrenceBasis: RecurrenceBasis?
    let labelIds: [String]
    let newLabels: [String]
    let unresolvedProject: String?

    enum CodingKeys: String, CodingKey {
        case title
        case projectId = "project_id"
        case sectionId = "section_id"
        case priority
        case dueDate = "due_date"
        case dueDatetime = "due_datetime"
        case dueTimezone = "due_timezone"
        case dueString = "due_string"
        case deadline
        case recurrenceRule = "recurrence_rule"
        case recurrenceBasis = "recurrence_basis"
        case labelIds = "label_ids"
        case newLabels = "new_labels"
        case unresolvedProject = "unresolved_project"
    }
}

struct CaptureVector: Decodable {
    let id: String
    let input: String
    let literalSpans: [CaptureLiteralSpan]
    let expected: CaptureExpected

    enum CodingKeys: String, CodingKey {
        case id
        case input
        case literalSpans = "literal_spans"
        case expected
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        input = try container.decode(String.self, forKey: .input)
        literalSpans =
            try container.decodeIfPresent([CaptureLiteralSpan].self, forKey: .literalSpans) ?? []
        expected = try container.decode(CaptureExpected.self, forKey: .expected)
    }
}

struct CaptureVectorsDocument: Decodable {
    let context: CaptureContext
    let fixtures: CaptureFixtures
    let vectors: [CaptureVector]
}

struct CalendarContext: Decodable {
    let today: String
    let timeZone: String
}

struct FilterFixtures: Decodable {
    let projects: [ConformanceFixtureProject]
    let sections: [ConformanceFixtureSection]
    let labels: [ConformanceFixtureLabel]
    let tasks: [ConformanceFixtureTask]
}

struct FilterExpected: Decodable {
    let status: String
    let taskIds: [String]
    let includesCompleted: Bool
    let errorKind: String?

    enum CodingKeys: String, CodingKey {
        case status
        case taskIds = "task_ids"
        case includesCompleted = "includes_completed"
        case errorKind = "error_kind"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        status = try container.decode(String.self, forKey: .status)
        taskIds = try container.decodeIfPresent([String].self, forKey: .taskIds) ?? []
        includesCompleted =
            try container.decodeIfPresent(Bool.self, forKey: .includesCompleted) ?? false
        errorKind = try container.decodeIfPresent(String.self, forKey: .errorKind)
    }
}

struct FilterVector: Decodable {
    let id: String
    let query: String
    let expected: FilterExpected
}

struct FilterVectorsDocument: Decodable {
    let context: CalendarContext
    let fixtures: FilterFixtures
    let vectors: [FilterVector]
}

struct EffectiveCivilDayInput: Decodable {
    let dueDate: String?
    let dueDatetime: String?
    let viewerTimeZone: String

    enum CodingKeys: String, CodingKey {
        case dueDate = "due_date"
        case dueDatetime = "due_datetime"
        case viewerTimeZone
    }
}

struct EffectiveCivilDayVector: Decodable {
    let id: String
    let input: EffectiveCivilDayInput
    let expected: String?
}

struct NextOccurrenceInput: Decodable {
    let rule: String
    let dueDate: String?
    let dueDatetime: String?
    let dueTimezone: String?
    let basis: RecurrenceBasis?
    let completedAt: String?

    enum CodingKeys: String, CodingKey {
        case rule
        case dueDate = "due_date"
        case dueDatetime = "due_datetime"
        case dueTimezone = "due_timezone"
        case basis
        case completedAt = "completed_at"
    }
}

struct NextOccurrenceExpected: Decodable {
    let ended: Bool
    let nextDate: String?
    let updatedRule: String?
    let expectedDueDate: String?

    enum CodingKeys: String, CodingKey {
        case ended
        case nextDate = "next_date"
        case updatedRule = "updated_rule"
        case expectedDueDate = "expected_due_date"
    }
}

struct NextOccurrenceVector: Decodable {
    let id: String
    let input: NextOccurrenceInput
    let expected: NextOccurrenceExpected
}

struct RecurrenceVectorsDocument: Decodable {
    let effectiveCivilDay: [EffectiveCivilDayVector]
    let nextOccurrence: [NextOccurrenceVector]

    enum CodingKeys: String, CodingKey {
        case effectiveCivilDay = "effective_civil_day"
        case nextOccurrence = "next_occurrence"
    }
}

struct ViewFixtures: Decodable {
    let projects: [ConformanceFixtureProject]
    let sections: [ConformanceFixtureSection]
    let labels: [ConformanceFixtureLabel]
    let filters: [ConformanceFixtureFilter]
    let tasks: [ConformanceFixtureTask]
}

enum ConformanceViewKind: String, Decodable {
    case today
    case inbox
    case upcoming
    case project
    case label
    case filter
    case completed
    case board
}

struct ViewRequest: Decodable {
    let view: ConformanceViewKind
    let offset: Int?
    let projectId: String?
    let labelId: String?
    let filterId: String?
    let grouping: String?
    let sort: String?
    let boardScope: String?

    enum CodingKeys: String, CodingKey {
        case view
        case offset
        case projectId = "project_id"
        case labelId = "label_id"
        case filterId = "filter_id"
        case grouping
        case sort
        case boardScope = "board_scope"
    }
}

struct ViewExpectedGroup: Decodable {
    let id: String
    let title: String?
    let overdue: Bool
    let civilDate: String?
    let sectionId: String?
    let taskIds: [String]

    enum CodingKeys: String, CodingKey {
        case id
        case title
        case overdue
        case civilDate = "civil_date"
        case sectionId = "section_id"
        case taskIds = "task_ids"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        title = try container.decodeIfPresent(String.self, forKey: .title)
        overdue = try container.decodeIfPresent(Bool.self, forKey: .overdue) ?? false
        civilDate = try container.decodeIfPresent(String.self, forKey: .civilDate)
        sectionId = try container.decodeIfPresent(String.self, forKey: .sectionId)
        taskIds = try container.decode([String].self, forKey: .taskIds)
    }
}

struct ViewExpected: Decodable {
    let totalGroups: Int?
    let nonEmptyOnly: Bool
    let groups: [ViewExpectedGroup]

    enum CodingKeys: String, CodingKey {
        case totalGroups = "total_groups"
        case nonEmptyOnly = "non_empty_only"
        case groups
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        totalGroups = try container.decodeIfPresent(Int.self, forKey: .totalGroups)
        nonEmptyOnly = try container.decodeIfPresent(Bool.self, forKey: .nonEmptyOnly) ?? false
        groups = try container.decode([ViewExpectedGroup].self, forKey: .groups)
    }
}

struct ViewCase: Decodable {
    let id: String
    let request: ViewRequest
    let expected: ViewExpected
}

struct ViewVectorsDocument: Decodable {
    let context: CalendarContext
    let fixtures: ViewFixtures
    let views: [ViewCase]
}
