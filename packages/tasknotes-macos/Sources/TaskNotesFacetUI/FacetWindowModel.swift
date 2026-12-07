public import Foundation
public import Observation
public import TaskNotesKit

/// Per-window navigation, selection, and transient presentation state for a Facet workspace.
///
/// Multiple macOS windows share one `FacetStore` (SQLite persistence, sync engine, and undo stack)
/// while each window owns an independent `FacetWindowModel` so `⌘N` windows navigate, inspect,
/// search, and multi-select independently.
@Observable
@MainActor
public final class FacetWindowModel {
    internal weak var store: FacetStore?

    private var navigationTarget: FacetDestination = .section(.today)
    public var destination: FacetDestination {
        get { resolvedDestination(navigationTarget) }
        set { navigationTarget = newValue }
    }

    private var inspectorTaskId: String?
    public var selectedTaskId: String? {
        get { inspectorTaskId.map(resolveID) }
        set { inspectorTaskId = newValue }
    }

    private var rawSelectedTaskIds: Set<String> = []
    public var selectedTaskIds: Set<String> {
        get { Set(rawSelectedTaskIds.map(resolveID)) }
        set { rawSelectedTaskIds = newValue }
    }

    public var selectionAnchorTaskId: String?
    public var showsInspector: Bool = false
    public var showsCapture: Bool = false
    public var showsCommandPalette: Bool = false
    public var showsSettings: Bool = false
    public var showsDisplaySheet: Bool = false
    public var sidebarCollapsed: Bool = false
    public var searchQuery: String = ""
    public var searchFocusedRequest: Int = 0
    public var browseFocusedRequest: Int = 0
    public var pendingCaptureText: String?
    public var pendingSearchQuery: String?
    public var upcomingSelectedDate: String?
    internal var captureDestination: FacetDestination?
    internal var captureSectionId: String?

    public var upcomingSelectedDayOffset: Int {
        get {
            let calendar = activeCalendar
            guard let upcomingSelectedDate,
                let date = ViewerCalendar.date(
                    fromCivil: upcomingSelectedDate,
                    timeZone: calendar.timeZone
                )
            else { return 0 }
            return calendar.gregorianCalendar.dateComponents(
                [.day],
                from: calendar.gregorianCalendar.startOfDay(for: calendar.instant),
                to: date
            ).day ?? 0
        }
        set { upcomingSelectedDate = activeCalendar.addingDays(newValue) }
    }

    public init(store: FacetStore? = nil) {
        self.store = store
    }

    internal func attach(to owner: FacetStore) {
        store = owner
    }

    private var activeCalendar: ViewerCalendar {
        store?.calendar ?? ViewerCalendar()
    }

    private func resolveID(_ id: String) -> String {
        store?.localStore.resolvedID(id) ?? id
    }

    internal func resolvedDestination(_ target: FacetDestination) -> FacetDestination {
        switch target {
        case .project(let id): .project(id: resolveID(id))
        case .label(let id): .label(id: resolveID(id))
        case .filter(let id): .filter(id: resolveID(id))
        case .section, .board: target
        }
    }

    public var destinationTitle: String {
        switch destination {
        case .section(let section):
            return section.title
        case .board:
            return "Board"
        case .project(let projectId):
            return store?.project(for: projectId)?.name ?? "Project"
        case .label(let labelId):
            if let found = store?.label(for: labelId) {
                return "@\(found.name)"
            }
            return "Label"
        case .filter(let filterId):
            return store?.filter(for: filterId)?.name ?? "Filter"
        }
    }

    public func selectTask(_ id: String?, openInspector: Bool = false) {
        selectedTaskIds = []
        selectedTaskId = id
        selectionAnchorTaskId = id
        showsInspector = openInspector && id != nil
    }

    public func toggleMultiSelect(
        taskId: String,
        orderedTaskIds: [String],
        extendRange: Bool,
        toggleSingle: Bool
    ) {
        let resolved = resolveID(taskId)
        if extendRange,
            let anchorRaw = selectionAnchorTaskId ?? selectedTaskId,
            let anchorIdx = orderedTaskIds.firstIndex(of: resolveID(anchorRaw)),
            let targetIdx = orderedTaskIds.firstIndex(of: resolved)
        {
            let lower = min(anchorIdx, targetIdx)
            let upper = max(anchorIdx, targetIdx)
            let slice = orderedTaskIds[lower...upper]
            if toggleSingle {
                selectedTaskIds = selectedTaskIds.union(slice)
            } else {
                selectedTaskIds = Set(slice)
            }
            selectedTaskId = resolved
            showsInspector = false
            return
        }

        if toggleSingle {
            var updated = selectedTaskIds
            if updated.contains(resolved) {
                updated.remove(resolved)
            } else {
                updated.insert(resolved)
            }
            selectedTaskIds = updated
            selectionAnchorTaskId = resolved
            selectedTaskId = updated.isEmpty ? nil : resolved
            showsInspector = false
            return
        }

        selectTask(resolved, openInspector: true)
    }

    public func clearMultiSelection() {
        selectedTaskIds = []
        selectionAnchorTaskId = nil
    }

    public func handleURL(_ url: URL) {
        guard let parsed = TaskNotesURL(url) else { return }
        switch parsed.target {
        case .destination(let target):
            destination = target
        case .task(let taskId):
            selectedTaskId = taskId
            showsInspector = true
        case .action(let action):
            handleURLAction(action, parsed: parsed)
        }
    }

    private func handleURLAction(_ action: FacetURLAction, parsed: TaskNotesURL) {
        switch action {
        case .quickAdd:
            if let text = parsed.text {
                pendingCaptureText = text
            }
            showsCapture = true
        case .queuedCapture:
            break
        case .search:
            if let query = parsed.query {
                pendingSearchQuery = query
            }
            showsInspector = false
            searchFocusedRequest &+= 1
        case .settings:
            showsSettings = true
        case .browse:
            browseFocusedRequest &+= 1
        }
    }

    internal func defaultProjectId(for target: FacetDestination? = nil) -> String {
        if case .project(let projectId) = resolvedDestination(target ?? destination) {
            return projectId
        }
        return store?.inboxProject?.id ?? ""
    }

    internal func defaultDueDate(for target: FacetDestination? = nil) -> String? {
        let current = target ?? destination
        if case .section(.upcoming) = current {
            return upcomingSelectedDate ?? activeCalendar.today
        }
        if case .section(.today) = current {
            return activeCalendar.today
        }
        return nil
    }

    internal func matchesSearch(_ task: Task) -> Bool {
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        let needle = trimmed.lowercased()
        return task.title.lowercased().contains(needle)
            || task.description.lowercased().contains(needle)
            || (task.comments ?? []).contains { $0.body.localizedStandardContains(needle) }
    }

    /// Reconciles destination and selection after deletions in the shared store.
    internal func reconcileWithStore() {
        guard let store else { return }
        switch destination {
        case .project(let id) where store.project(for: id) == nil:
            destination = .section(.today)
        case .label(let id) where store.label(for: id) == nil:
            destination = .section(.today)
        case .filter(let id) where store.filter(for: id) == nil:
            destination = .section(.today)
        case .section, .board, .project, .label, .filter:
            break
        }
        if let selectedId = selectedTaskId, store.task(for: selectedId) == nil {
            selectedTaskId = nil
            showsInspector = false
        }
        if !selectedTaskIds.isEmpty {
            let liveIds = Set(selectedTaskIds.filter { store.task(for: $0) != nil })
            if liveIds != selectedTaskIds {
                selectedTaskIds = liveIds
            }
        }
    }
}
