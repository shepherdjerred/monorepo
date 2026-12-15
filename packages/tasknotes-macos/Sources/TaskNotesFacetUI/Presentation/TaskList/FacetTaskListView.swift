import Foundation
import SwiftUI
import TaskNotesKit

#if os(macOS)
    import AppKit
#endif

internal struct FacetTaskListView: View {
    let store: FacetStore
    let windowModel: FacetWindowModel
    let onSelectTask: (Task) -> Void
    let onPresentModal: (FacetPresentedEntityModal) -> Void
    var onOpenSettings: (() -> Void)?

    var inspectorDismissals = 0

    @FocusState internal var composingInline: Bool
    @State internal var inlineComposeText = ""
    @Environment(\.dynamicTypeSize) internal var textSize
    @Environment(\.accessibilityReduceMotion) internal var reducedMotion
    @FocusState private var keyboardFocus: FacetTaskFocusTarget?
    @AccessibilityFocusState private var accessibilityFocus: FacetTaskFocusTarget?

    init(
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        onSelectTask: @escaping (Task) -> Void,
        onPresentModal: @escaping (FacetPresentedEntityModal) -> Void,
        onOpenSettings: (() -> Void)? = nil,
        inspectorDismissals: Int = 0
    ) {
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.onSelectTask = onSelectTask
        self.onPresentModal = onPresentModal
        self.onOpenSettings = onOpenSettings
        self.inspectorDismissals = inspectorDismissals
    }

    private var listFocus: FacetTaskListFocus {
        FacetTaskListFocus(keyboard: $keyboardFocus, accessibility: $accessibilityFocus)
    }

    var body: some View {
        VStack(spacing: 0) {
            FacetSyncStatusBanners(store: store, onOpenSettings: onOpenSettings)

            switch windowModel.destination {
            case .board:
                boardHeader(title: "Priority Board", subtitle: "Drag tasks across P1–P4")
                FacetKanbanBoardView(
                    columns: store.priorityBoardColumns,
                    projectId: nil,
                    store: store,
                    windowModel: windowModel,
                    onSelectTask: onSelectTask,
                    onAddSection: nil
                )
            case .project(let projectId) where store.layout(forProject: projectId) == .board:
                FacetProjectHeaderBar(
                    projectId: projectId,
                    store: store,
                    windowModel: windowModel,
                    onPresentModal: onPresentModal
                )
                FacetKanbanBoardView(
                    columns: store.boardColumns(forProject: projectId),
                    projectId: projectId,
                    store: store,
                    windowModel: windowModel,
                    onSelectTask: onSelectTask,
                    onAddSection: { targetProj in
                        onPresentModal(.addSection(projectId: targetProj))
                    }
                )
            case .section(let section):
                sectionListContent(section)
            case .project(let projectId):
                FacetProjectHeaderBar(
                    projectId: projectId,
                    store: store,
                    windowModel: windowModel,
                    onPresentModal: onPresentModal
                )
                groupedListContent(
                    FacetGroupedListSpec(
                        heading: nil,
                        subtitle: nil,
                        groups: store.displayedProjectGroups(
                            projectId, tasks: store.openListPresentationTasks),
                        showProjectBadge: false,
                        showWeekStrip: false,
                        projectIdForSections: projectId,
                        emptyTitle: "This project has no open tasks",
                        emptyMessage: "Add a task or create sections to organize this project."
                    )
                )
            case .label(let labelId):
                flatListContent(
                    FacetFlatListSpec(
                        heading: windowModel.destinationTitle,
                        subtitle: "Tagged tasks",
                        tasks: store.tasks(
                            forLabel: labelId, from: store.openListPresentationTasks),
                        showProjectBadge: true,
                        emptyTitle: "No tasks with this label",
                        emptyMessage:
                            "Tag any task with \(windowModel.destinationTitle) to see it here."
                    )
                )
            case .filter(let filterId):
                let filterObj = store.filter(for: filterId)
                flatListContent(
                    FacetFlatListSpec(
                        heading: filterObj?.name ?? "Filter",
                        subtitle: filterObj?.query ?? "",
                        tasks: store.tasks(forFilter: filterId, from: store.listPresentationTasks),
                        showProjectBadge: true,
                        emptyTitle: filterObj.flatMap {
                            FacetFilterQueryEvaluator.validationError(for: $0.query)
                        } == nil ? "No matching tasks" : "Invalid filter",
                        emptyMessage: filterObj.flatMap {
                            FacetFilterQueryEvaluator.validationError(for: $0.query)
                        } ?? "No tasks currently match this filter query."
                    )
                )
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccessibilityIdentifier.detail(windowModel.destination))
        .environment(\.facetTaskListFocus, listFocus)
        #if os(macOS)
            .onKeyPress(keys: ["q"]) { press in
                guard press.modifiers.isEmpty, !composingInline, !windowModel.showsInspector,
                    !windowModel.showsCommandPalette
                else {
                    return .ignored
                }
                windowModel.showsCapture = true
                return .handled
            }
            .onKeyPress(keys: ["m"]) { press in
                guard press.modifiers.isEmpty, !composingInline, !windowModel.showsInspector,
                    !windowModel.showsCommandPalette,
                    !(NSApp.keyWindow?.firstResponder is NSTextView)
                else {
                    return .ignored
                }
                windowModel.sidebarCollapsed.toggle()
                return .handled
            }
            .onKeyPress(.escape) {
                guard !windowModel.selectedTaskIds.isEmpty else { return .ignored }
                windowModel.clearMultiSelection()
                return .handled
            }
            .onChange(of: inspectorDismissals) {
                if let id = windowModel.selectedTaskId { keyboardFocus = .title(id) }
            }
            .onChange(of: keyboardFocus) {
                guard let keyboardFocus, !windowModel.showsInspector else { return }
                switch keyboardFocus {
                case .title(let id), .completion(let id): windowModel.selectedTaskId = id
                case .heading: windowModel.selectedTaskId = nil
                }
            }
        #endif
    }

    @ViewBuilder
    private func sectionListContent(_ section: FacetSection) -> some View {
        switch section {
        case .inbox:
            flatListContent(inboxSpec)
        case .today:
            groupedListContent(todaySpec)
        case .upcoming:
            #if os(iOS)
                FacetMobileAgenda(
                    store: store, onSelectTask: onSelectTask, onPresentModal: onPresentModal)
            #else
                groupedListContent(upcomingSpec)
            #endif
        case .completed:
            groupedListContent(completedGroupsSpec)
        case .voiceNotes:
            FacetVoiceNotesView(store: store)
        }
    }

    private func flatListContent(_ spec: FacetFlatListSpec) -> some View {
        let ids = focusableIDs(in: spec.tasks)
        return flatList(spec)
            .onChange(of: ids, listFocus.preserve)
            #if os(macOS)
                .environment(\.facetKeyboardTaskIDs, ids)
            #endif
    }

    private func focusableIDs(in tasks: [Task]) -> [String] {
        tasks.compactMap { store.completionRow(for: $0.id) == nil ? $0.id : nil }
    }

    private func flatList(_ spec: FacetFlatListSpec) -> some View {
        #if os(iOS)
            List {
                listHeadingRow(
                    heading: spec.heading, subtitle: spec.subtitle, count: spec.tasks.count
                )
                .listRowSeparator(.hidden)
                if spec.tasks.isEmpty {
                    emptyPlaceholder(title: spec.emptyTitle, message: spec.emptyMessage)
                        .listRowSeparator(.hidden)
                }
                mobileRows(spec.tasks, badges: spec.showProjectBadge)
            }
            .listStyle(.plain)
            .contentMargins(.bottom, FacetNativeStyle.mobileListBottomMargin, for: .scrollContent)
            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.list)
        #else
            desktopFlatList(spec)
        #endif
    }

    private func groupedListContent(_ spec: FacetGroupedListSpec) -> some View {
        let totalTasks = spec.groups.reduce(0) { $0 + $1.tasks.count }
        let focusable = spec.groups.flatMap { focusableIDs(in: $0.tasks) }
        #if os(iOS)
            return mobileGroupedList(spec, totalTasks: totalTasks)
                .onChange(of: focusable, listFocus.preserve)
        #else
            return desktopGroupedList(spec, totalTasks: totalTasks)
                .environment(\.facetKeyboardTaskIDs, focusable)
                .onChange(of: focusable, listFocus.preserve)
        #endif
    }
}

#if os(iOS)
    extension FacetTaskListView {
        internal func mobileRows(_ tasks: [Task], badges: Bool) -> some View {
            ForEach(tasks) { task in
                FacetTaskRowView(
                    task: task,
                    store: store,
                    windowModel: windowModel,
                    showProjectBadge: badges,
                    isSelected: false
                ) {
                    onSelectTask(task)
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 6, bottom: 0, trailing: 12))
            }
        }

        internal func mobileGroupedList(_ spec: FacetGroupedListSpec, totalTasks: Int) -> some View
        {
            List {
                if spec.heading == "Today" {
                    Text(totalTasks == 1 ? "1 task" : "\(totalTasks) tasks")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.count)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        .listRowSeparator(.hidden)
                } else if let heading = spec.heading {
                    listHeadingRow(
                        heading: heading, subtitle: spec.subtitle ?? "", count: totalTasks
                    )
                    .listRowSeparator(.hidden)
                }
                if spec.showWeekStrip {
                    FacetUpcomingWeekStripView(store: store, windowModel: windowModel)
                        .listRowSeparator(.hidden)
                }
                if totalTasks == 0 && !spec.showWeekStrip && spec.projectIdForSections == nil {
                    emptyPlaceholder(title: spec.emptyTitle, message: spec.emptyMessage)
                        .listRowSeparator(.hidden)
                } else {
                    ForEach(spec.groups) { group in
                        FacetMobileTaskSection(
                            group: group, store: store, onPresentModal: onPresentModal,
                            showHeader: group.id != "today" || spec.groups.count > 1
                        ) {
                            mobileRows(group.tasks, badges: spec.showProjectBadge)
                        }
                    }
                }
            }
            .listStyle(.plain)
            .navigationTitle(spec.heading == "Today" ? "Today" : "")
            .listSectionSpacing(.compact)
            .environment(\.defaultMinListRowHeight, 24)
            .navigationBarTitleDisplayMode(.large)
            .contentMargins(.bottom, FacetNativeStyle.mobileListBottomMargin, for: .scrollContent)
            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.list)
        }
    }
#endif
