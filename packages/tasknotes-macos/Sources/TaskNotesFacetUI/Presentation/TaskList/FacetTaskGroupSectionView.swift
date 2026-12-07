import Foundation
import SwiftUI
import TaskNotesKit

#if os(macOS)
    import AppKit
#endif

internal struct FacetTaskGroupSectionView: View {
    let group: FacetTaskGroup
    let showProjectBadge: Bool
    let store: FacetStore
    let windowModel: FacetWindowModel
    let orderedTaskIds: [String]
    let allowInlineAdd: Bool
    let onSelectTask: (Task) -> Void
    let onPresentModal: (FacetPresentedEntityModal) -> Void

    @State private var expanded = true
    @State private var addingInline = false
    @State private var inlineTitle = ""
    @FocusState private var inlineFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    init(
        group: FacetTaskGroup,
        showProjectBadge: Bool,
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        orderedTaskIds: [String] = [],
        allowInlineAdd: Bool = true,
        onSelectTask: @escaping (Task) -> Void,
        onPresentModal: @escaping (FacetPresentedEntityModal) -> Void
    ) {
        self.group = group
        self.showProjectBadge = showProjectBadge
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.orderedTaskIds = orderedTaskIds
        self.allowInlineAdd = allowInlineAdd
        self.onSelectTask = onSelectTask
        self.onPresentModal = onPresentModal
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if group.isOverdue {
                FacetOverdueHeader(store: store, group: group, expanded: $expanded)
            } else {
                FacetTaskGroupHeader(
                    group: group,
                    store: store,
                    windowModel: windowModel,
                    allowQuickAddButton: allowInlineAdd,
                    onPresentModal: onPresentModal
                )
            }

            Divider()

            if expanded {
                groupRowsContent
                #if os(macOS)
                    if allowInlineAdd && !group.isOverdue {
                        groupInlineAddRow
                    }
                #endif
            }
        }
        .dropDestination(for: String.self) { ids, _ in
            guard let day = group.civilDate else { return false }
            let tasks = ids.compactMap(store.task(for:))
            guard !tasks.isEmpty else { return false }
            store.rescheduleGroup(tasks, to: day)
            return true
        }
    }

    @ViewBuilder
    private var groupRowsContent: some View {
        if !group.tasks.isEmpty {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(group.tasks) { task in
                    VStack(spacing: 0) {
                        FacetTaskRowView(
                            task: task,
                            store: store,
                            windowModel: windowModel,
                            showProjectBadge: showProjectBadge,
                            isSelected: windowModel.selectedTaskId == task.id,
                            isMultiSelected: windowModel.selectedTaskIds.contains(task.id),
                            onSelect: { handleRowTap(task) },
                            onOpenTask: onSelectTask
                        )
                        .draggable(task.id)
                        .dropDestination(for: String.self) { droppedIds, _ in
                            handleDrop(droppedIds, onto: task)
                        }
                        Divider()
                    }
                    .transition(
                        FacetSlideFadeTransition(edge: .top, reducedMotion: reducedMotion)
                    )
                }
            }
        } else if !allowInlineAdd {
            Text("No tasks in \(group.title)")
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.vertical, 4)
        }
    }

    private func handleDrop(_ droppedIds: [String], onto task: Task) -> Bool {
        guard let draggedId = droppedIds.first else { return false }
        if group.tasks.contains(where: { $0.id == store.localStore.resolvedID(draggedId) }) {
            store.reorderTask(
                draggedId: draggedId,
                beforeTargetId: task.id,
                inGroup: group.tasks
            )
            return true
        }
        if let day = group.civilDate {
            let tasks = droppedIds.compactMap(store.task(for:))
            guard !tasks.isEmpty else { return false }
            store.rescheduleGroup(tasks, to: day)
            return true
        }
        return false
    }

    private func handleRowTap(_ task: Task) {
        #if os(macOS)
            let modifiers = NSEvent.modifierFlags
            let shift = modifiers.contains(.shift)
            let cmd = modifiers.contains(.command)
            if shift || cmd {
                windowModel.toggleMultiSelect(
                    taskId: task.id,
                    orderedTaskIds: orderedTaskIds.isEmpty ? group.tasks.map(\.id) : orderedTaskIds,
                    extendRange: shift,
                    toggleSingle: cmd
                )
                return
            }
        #endif
        windowModel.clearMultiSelection()
        onSelectTask(task)
    }

    #if os(macOS)
        @ViewBuilder
        private var groupInlineAddRow: some View {
            if addingInline {
                HStack(spacing: 8) {
                    Image(systemName: "plus")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.brand)
                    TextField("Task name", text: $inlineTitle)
                        .textFieldStyle(.plain)
                        .focused($inlineFocused)
                        .onSubmit { submitGroupTask() }
                        .onExitCommand {
                            inlineTitle = ""
                            addingInline = false
                        }
                    if !inlineTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Button("Add") { submitGroupTask() }
                            .controlSize(.small)
                            .buttonStyle(.borderedProminent)
                            .tint(FacetNativeStyle.actionFill)
                    }
                    Button("Cancel") {
                        inlineTitle = ""
                        addingInline = false
                    }
                    .controlSize(.small)
                    .buttonStyle(.borderless)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
            } else {
                Button {
                    addingInline = true
                    inlineFocused = true
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "plus")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(FacetNativeStyle.brand)
                        Text("Add task")
                            .font(.subheadline)
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                        Spacer()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }

        private func submitGroupTask() {
            let trimmed = inlineTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                addingInline = false
                return
            }
            store.createQuickTask(
                rawInput: trimmed,
                overrideSectionId: group.sectionId,
                overrideDueDate: group.civilDate,
                windowModel: windowModel
            )
            inlineTitle = ""
            inlineFocused = true
        }
    #endif
}

internal struct FacetTaskGroupHeader: View {
    let group: FacetTaskGroup
    let store: FacetStore
    let windowModel: FacetWindowModel
    var allowQuickAddButton: Bool = true
    let onPresentModal: (FacetPresentedEntityModal) -> Void

    init(
        group: FacetTaskGroup,
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        allowQuickAddButton: Bool = true,
        onPresentModal: @escaping (FacetPresentedEntityModal) -> Void
    ) {
        self.group = group
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.allowQuickAddButton = allowQuickAddButton
        self.onPresentModal = onPresentModal
    }

    var body: some View {
        HStack {
            Text(group.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(group.isOverdue ? .red : .primary)
                .accessibilityAddTraits(.isHeader)
            if !group.tasks.isEmpty {
                Text(group.tasks.count == 1 ? "1 task" : "\(group.tasks.count) tasks")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if allowQuickAddButton && (group.civilDate != nil || group.sectionId != nil) {
                Button(action: openCapture) {
                    Image(systemName: "plus")
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                        .frame(minWidth: 28, minHeight: 28)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Add task")
                .buttonStyle(.borderless)
            }
            if let secId = group.sectionId, let sectionObj = store.section(for: secId) {
                Menu {
                    Button("Rename Section…") {
                        onPresentModal(.renameSection(sectionObj))
                    }
                    Button("Delete Section", role: .destructive) {
                        store.deleteSection(id: sectionObj.id)
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .foregroundStyle(.secondary)
                }
                .menuStyle(.borderlessButton)
                .frame(width: 24)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.group(group.title))
        .facetCaptureTarget(
            group.civilDate.map(FacetCaptureTarget.day)
                ?? group.sectionId.map(FacetCaptureTarget.section))
    }

    private func openCapture() {
        if let civil = group.civilDate { windowModel.upcomingSelectedDate = civil }
        windowModel.captureSectionId = group.sectionId
        windowModel.showsCapture = true
    }
}
