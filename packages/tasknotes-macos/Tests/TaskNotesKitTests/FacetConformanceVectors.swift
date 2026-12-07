import Foundation
import TaskNotesKit

struct ConformanceFixtureProject: Decodable {
    let id: String
    let name: String
    let color: String
    let parentId: String?
    let childOrder: Double
    let isInbox: Bool
    let isArchived: Bool
    let isDeleted: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case name
        case color
        case parentId = "parent_id"
        case childOrder = "child_order"
        case isInbox = "is_inbox"
        case isArchived = "is_archived"
        case isDeleted = "is_deleted"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        color = try container.decodeIfPresent(String.self, forKey: .color) ?? "charcoal"
        parentId = try container.decodeIfPresent(String.self, forKey: .parentId)
        childOrder = try container.decodeIfPresent(Double.self, forKey: .childOrder) ?? 0
        isInbox = try container.decodeIfPresent(Bool.self, forKey: .isInbox) ?? false
        isArchived = try container.decodeIfPresent(Bool.self, forKey: .isArchived) ?? false
        isDeleted = try container.decodeIfPresent(Bool.self, forKey: .isDeleted) ?? false
    }

    func toProtocolProject() -> Project {
        Project(
            id: id,
            user_id: "u-conformance",
            name: name,
            color: color,
            parent_id: parentId,
            child_order: childOrder,
            is_inbox: isInbox,
            is_favorite: false,
            is_archived: isArchived,
            is_deleted: isDeleted,
            created_at: "2026-12-01T00:00:00.000Z",
            updated_at: "2026-12-01T00:00:00.000Z"
        )
    }
}

struct ConformanceFixtureSection: Decodable {
    let id: String
    let projectId: String
    let name: String
    let sectionOrder: Double
    let isArchived: Bool
    let isDeleted: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case projectId = "project_id"
        case name
        case sectionOrder = "section_order"
        case isArchived = "is_archived"
        case isDeleted = "is_deleted"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        projectId = try container.decode(String.self, forKey: .projectId)
        name = try container.decode(String.self, forKey: .name)
        sectionOrder = try container.decodeIfPresent(Double.self, forKey: .sectionOrder) ?? 0
        isArchived = try container.decodeIfPresent(Bool.self, forKey: .isArchived) ?? false
        isDeleted = try container.decodeIfPresent(Bool.self, forKey: .isDeleted) ?? false
    }

    func toProtocolSection() -> Section {
        Section(
            id: id,
            project_id: projectId,
            user_id: "u-conformance",
            name: name,
            section_order: sectionOrder,
            is_archived: isArchived,
            is_deleted: isDeleted,
            created_at: "2026-12-01T00:00:00.000Z",
            updated_at: "2026-12-01T00:00:00.000Z"
        )
    }
}

struct ConformanceFixtureLabel: Decodable {
    let id: String
    let name: String
    let color: String
    let itemOrder: Double
    let isDeleted: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case name
        case color
        case itemOrder = "item_order"
        case isDeleted = "is_deleted"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        color = try container.decodeIfPresent(String.self, forKey: .color) ?? "charcoal"
        itemOrder = try container.decodeIfPresent(Double.self, forKey: .itemOrder) ?? 0
        isDeleted = try container.decodeIfPresent(Bool.self, forKey: .isDeleted) ?? false
    }

    func toProtocolLabel() -> Label {
        Label(
            id: id,
            user_id: "u-conformance",
            name: name,
            color: color,
            item_order: itemOrder,
            is_favorite: false,
            is_deleted: isDeleted
        )
    }
}

struct ConformanceFixtureFilter: Decodable {
    let id: String
    let name: String
    let query: String
    let color: String
    let itemOrder: Double

    enum CodingKeys: String, CodingKey {
        case id
        case name
        case query
        case color
        case itemOrder = "item_order"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        query = try container.decode(String.self, forKey: .query)
        color = try container.decodeIfPresent(String.self, forKey: .color) ?? "charcoal"
        itemOrder = try container.decodeIfPresent(Double.self, forKey: .itemOrder) ?? 0
    }

    func toProtocolFilter() -> Filter {
        Filter(
            id: id,
            user_id: "u-conformance",
            name: name,
            query: query,
            color: color,
            item_order: itemOrder,
            is_favorite: false,
            is_deleted: false
        )
    }
}

struct ConformanceFixtureTask: Decodable {
    let id: String
    let projectId: String
    let sectionId: String?
    let parentId: String?
    let title: String
    let description: String
    let priority: Priority
    let childOrder: Double
    let dueDate: String?
    let dueDatetime: String?
    let dueTimezone: String?
    let deadline: String?
    let isRecurring: Bool
    let recurrenceRule: String?
    let recurrenceBasis: RecurrenceBasis?
    let labelIds: [String]
    let completed: Bool
    let completedAt: String?
    let isDeleted: Bool
    let createdAt: String
    let updatedAt: String

    enum CodingKeys: String, CodingKey {
        case id
        case projectId = "project_id"
        case sectionId = "section_id"
        case parentId = "parent_id"
        case title
        case description
        case priority
        case childOrder = "child_order"
        case dueDate = "due_date"
        case dueDatetime = "due_datetime"
        case dueTimezone = "due_timezone"
        case deadline
        case isRecurring = "is_recurring"
        case recurrenceRule = "recurrence_rule"
        case recurrenceBasis = "recurrence_basis"
        case labelIds = "label_ids"
        case completed
        case completedAt = "completed_at"
        case isDeleted = "is_deleted"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        projectId = try container.decode(String.self, forKey: .projectId)
        sectionId = try container.decodeIfPresent(String.self, forKey: .sectionId)
        parentId = try container.decodeIfPresent(String.self, forKey: .parentId)
        title = try container.decode(String.self, forKey: .title)
        description = try container.decodeIfPresent(String.self, forKey: .description) ?? ""
        priority = try container.decodeIfPresent(Priority.self, forKey: .priority) ?? .p4
        childOrder = try container.decodeIfPresent(Double.self, forKey: .childOrder) ?? 0
        dueDate = try container.decodeIfPresent(String.self, forKey: .dueDate)
        dueDatetime = try container.decodeIfPresent(String.self, forKey: .dueDatetime)
        dueTimezone = try container.decodeIfPresent(String.self, forKey: .dueTimezone)
        deadline = try container.decodeIfPresent(String.self, forKey: .deadline)
        isRecurring = try container.decodeIfPresent(Bool.self, forKey: .isRecurring) ?? false
        recurrenceRule = try container.decodeIfPresent(String.self, forKey: .recurrenceRule)
        recurrenceBasis = try container.decodeIfPresent(
            RecurrenceBasis.self, forKey: .recurrenceBasis)
        labelIds = try container.decodeIfPresent([String].self, forKey: .labelIds) ?? []
        completed = try container.decodeIfPresent(Bool.self, forKey: .completed) ?? false
        completedAt = try container.decodeIfPresent(String.self, forKey: .completedAt)
        isDeleted = try container.decodeIfPresent(Bool.self, forKey: .isDeleted) ?? false
        createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        updatedAt = try container.decodeIfPresent(String.self, forKey: .updatedAt) ?? ""
    }

    func toProtocolTask() -> Task {
        Task(
            id: id,
            user_id: "u-conformance",
            project_id: projectId,
            section_id: sectionId,
            parent_id: parentId,
            title: title,
            description: description,
            priority: priority,
            child_order: childOrder,
            due_date: dueDate,
            due_datetime: dueDatetime,
            due_timezone: dueTimezone,
            due_string: nil,
            is_recurring: isRecurring,
            recurrence_rule: recurrenceRule,
            label_ids: labelIds,
            completed: completed,
            completed_at: completedAt,
            is_deleted: isDeleted,
            created_at: createdAt,
            updated_at: updatedAt,
            comments: nil,
            deadline: deadline,
            recurrence_basis: recurrenceBasis
        )
    }
}
