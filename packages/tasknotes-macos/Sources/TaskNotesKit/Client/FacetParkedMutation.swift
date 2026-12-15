public import Foundation

/// A queued sync command rejected by the server and parked for explicit user retry or discard.
public struct ParkedMutation: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public var command: QueuedCommand
    public var rejectionReason: String
    public var commandDescription: String
    public var targetTitle: String?
    public var parkedAt: String
    public var dependsOnParkedTempID: String?

    public init(
        command: QueuedCommand,
        rejectionReason: String,
        commandDescription: String,
        targetTitle: String? = nil,
        parkedAt: String = ISO8601DateFormatter().string(from: Date()),
        dependsOnParkedTempID: String? = nil
    ) {
        self.id = command.uuid
        self.command = command
        self.rejectionReason = rejectionReason
        self.commandDescription = commandDescription
        self.targetTitle = targetTitle
        self.parkedAt = parkedAt
        self.dependsOnParkedTempID = dependsOnParkedTempID
    }

    internal func remapping(ids mapping: [String: String]) -> ParkedMutation {
        let mappedDependency = dependsOnParkedTempID.flatMap { depID in
            mapping[depID] == nil ? depID : nil
        }
        return ParkedMutation(
            command: command.remapping(ids: mapping),
            rejectionReason: rejectionReason,
            commandDescription: commandDescription,
            targetTitle: targetTitle,
            parkedAt: parkedAt,
            dependsOnParkedTempID: mappedDependency
        )
    }
}

extension SyncCommand {
    /// Returns every client-generated `tmp-*` identifier referenced by this command's arguments.
    internal var referencedTempIDs: Set<String> {
        var refs = taskReferencedTempIDs
        refs.formUnion(organizationReferencedTempIDs)
        return refs.filter { $0.hasPrefix("tmp-") }
    }

    private var taskReferencedTempIDs: Set<String> {
        switch self {
        case .taskAdd(let args):
            var ids: Set<String> = [args.project_id]
            if let section = args.section_id { ids.insert(section) }
            if let parent = args.parent_id { ids.insert(parent) }
            if let labels = args.label_ids { ids.formUnion(labels) }
            return ids
        case .taskUpdate(let args):
            var ids: Set<String> = [args.id]
            if let project = args.project_id { ids.insert(project) }
            if let section = args.section_id { ids.insert(section) }
            if let parent = args.parent_id { ids.insert(parent) }
            if let labels = args.label_ids { ids.formUnion(labels) }
            return ids
        case .taskMove(let args):
            var ids: Set<String> = []
            for entry in args.tasks {
                ids.insert(entry.id)
                ids.insert(entry.project_id)
                if let section = entry.section_id { ids.insert(section) }
                if let parent = entry.parent_id { ids.insert(parent) }
            }
            return ids
        case .taskReschedule(let args):
            return Set(args.tasks.map(\.id))
        case .taskDelete(let args):
            return [args.id]
        case .taskComplete(let args):
            return [args.id]
        case .taskUncomplete(let args):
            return [args.id]
        case .taskReorder(let args):
            return [args.id]
        case .projectAdd, .projectUpdate, .projectDelete, .sectionAdd, .sectionUpdate,
            .sectionDelete, .labelAdd, .labelUpdate, .labelDelete,
            .filterAdd, .filterUpdate, .filterDelete, .voiceNoteUpdate, .voiceNoteDelete:
            return []
        }
    }

    private var organizationReferencedTempIDs: Set<String> {
        switch self {
        case .projectAdd(let args):
            return args.parent_id.map { [$0] } ?? []
        case .projectUpdate(let args):
            var ids: Set<String> = [args.id]
            if let parent = args.parent_id { ids.insert(parent) }
            return ids
        case .projectDelete(let args):
            return [args.id]
        case .sectionAdd(let args):
            return [args.project_id]
        case .sectionUpdate(let args):
            return [args.id]
        case .sectionDelete(let args):
            return [args.id]
        case .labelAdd:
            return []
        case .labelUpdate(let args):
            return [args.id]
        case .labelDelete(let args):
            return [args.id]
        case .filterAdd:
            return []
        case .filterUpdate(let args):
            return [args.id]
        case .filterDelete(let args):
            return [args.id]
        case .voiceNoteUpdate(let args):
            return [args.id]
        case .voiceNoteDelete(let args):
            return [args.id]
        case .taskAdd, .taskUpdate, .taskDelete, .taskComplete, .taskUncomplete, .taskReorder,
            .taskReschedule, .taskMove:
            return []
        }
    }
}

extension FacetLocalStore {
    internal func describeCommand(_ command: SyncCommand) -> (
        description: String, targetTitle: String?
    ) {
        if let taskSummary = describeTaskCommand(command) {
            return taskSummary
        }
        return describeOrganizationCommand(command)
    }

    private func describeTaskCommand(_ command: SyncCommand) -> (String, String?)? {
        switch command {
        case .taskAdd(let args):
            return ("Create task", args.title)
        case .taskUpdate(let args):
            let kind = args.append_comment == nil ? "Update task" : "Add comment"
            return (kind, args.title ?? taskTitle(for: args.id))
        case .taskComplete(let args):
            return ("Complete task", taskTitle(for: args.id))
        case .taskUncomplete(let args):
            return ("Reopen task", taskTitle(for: args.id))
        case .taskDelete(let args):
            return ("Delete task", taskTitle(for: args.id))
        case .taskReorder(let args):
            return ("Reorder task", taskTitle(for: args.id))
        case .taskMove(let args):
            let count = args.tasks.count
            let label = count == 1 ? "Move task" : "Move \(count) tasks"
            return (label, args.tasks.first.flatMap { taskTitle(for: $0.id) })
        case .taskReschedule(let args):
            let count = args.tasks.count
            let label = count == 1 ? "Reschedule task" : "Reschedule \(count) tasks"
            return (label, args.tasks.first.flatMap { taskTitle(for: $0.id) })
        case .projectAdd, .projectUpdate, .projectDelete, .sectionAdd, .sectionUpdate,
            .sectionDelete, .labelAdd, .labelUpdate, .labelDelete,
            .filterAdd, .filterUpdate, .filterDelete, .voiceNoteUpdate, .voiceNoteDelete:
            return nil
        }
    }

    private func describeOrganizationCommand(_ command: SyncCommand) -> (String, String?) {
        if let hierarchy = describeHierarchyCommand(command) {
            return hierarchy
        }
        return describeMetadataCommand(command)
    }

    private func describeHierarchyCommand(_ command: SyncCommand) -> (String, String?)? {
        switch command {
        case .projectAdd(let args):
            return ("Create project", args.name)
        case .projectUpdate(let args):
            return ("Update project", args.name ?? projectName(for: args.id))
        case .projectDelete(let args):
            return ("Delete project", projectName(for: args.id))
        case .sectionAdd(let args):
            return ("Create section", args.name)
        case .sectionUpdate(let args):
            return ("Update section", args.name ?? sectionName(for: args.id))
        case .sectionDelete(let args):
            return ("Delete section", sectionName(for: args.id))
        case .labelAdd, .labelUpdate, .labelDelete, .filterAdd, .filterUpdate, .filterDelete,
            .voiceNoteUpdate, .voiceNoteDelete, .taskAdd, .taskUpdate, .taskDelete, .taskComplete,
            .taskUncomplete, .taskReorder, .taskReschedule, .taskMove:
            return nil
        }
    }

    private func describeMetadataCommand(_ command: SyncCommand) -> (String, String?) {
        switch command {
        case .labelAdd(let args):
            return ("Create label", args.name)
        case .labelUpdate(let args):
            return ("Update label", args.name ?? labelName(for: args.id))
        case .labelDelete(let args):
            return ("Delete label", labelName(for: args.id))
        case .filterAdd(let args):
            return ("Create filter", args.name)
        case .filterUpdate(let args):
            return ("Update filter", args.name ?? filterName(for: args.id))
        case .filterDelete(let args):
            return ("Delete filter", filterName(for: args.id))
        case .voiceNoteUpdate(let args):
            return ("Update voice note", args.title ?? voiceNoteTitle(for: args.id))
        case .voiceNoteDelete(let args):
            return ("Delete voice note", voiceNoteTitle(for: args.id))
        case .taskAdd, .taskUpdate, .taskDelete, .taskComplete, .taskUncomplete, .taskReorder,
            .taskReschedule, .taskMove, .projectAdd, .projectUpdate, .projectDelete,
            .sectionAdd, .sectionUpdate, .sectionDelete:
            return ("Sync change", nil)
        }
    }

    private func taskTitle(for id: String) -> String? {
        tasks.first(where: { $0.id == id })?.title
    }

    private func projectName(for id: String) -> String? {
        projects.first(where: { $0.id == id })?.name
    }

    private func sectionName(for id: String) -> String? {
        sections.first(where: { $0.id == id })?.name
    }

    private func labelName(for id: String) -> String? {
        labels.first(where: { $0.id == id })?.name
    }

    private func filterName(for id: String) -> String? {
        filters.first(where: { $0.id == id })?.name
    }

    private func voiceNoteTitle(for id: String) -> String? {
        voiceNotes.first(where: { $0.id == id })?.title
    }
}
