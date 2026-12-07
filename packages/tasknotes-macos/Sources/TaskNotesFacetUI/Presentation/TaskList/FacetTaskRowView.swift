import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetTaskRowView: View {
    let task: Task
    let store: FacetStore
    let windowModel: FacetWindowModel
    let showProjectBadge: Bool
    let isSelected: Bool
    var isMultiSelected: Bool = false
    let onSelect: () -> Void
    var onOpenTask: ((Task) -> Void)?

    @State private var hovering = false
    @State private var showingSchedulePopover = false
    @State private var showingPriorityDialog = false
    @State private var subtasksExpanded = false
    @Environment(\.accessibilityReduceMotion) var reducedMotion
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiateWithoutColor
    @Environment(\.dynamicTypeSize) internal var dynamicTypeSize

    init(
        task: Task,
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        showProjectBadge: Bool,
        isSelected: Bool,
        isMultiSelected: Bool = false,
        onSelect: @escaping () -> Void,
        onOpenTask: ((Task) -> Void)? = nil
    ) {
        self.task = task
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.showProjectBadge = showProjectBadge
        self.isSelected = isSelected
        self.isMultiSelected = isMultiSelected
        self.onSelect = onSelect
        self.onOpenTask = onOpenTask
    }

    var body: some View {
        let receipt = store.completionRow(for: task.id)
        let childTasks = store.subtasks(of: task.id)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                #if os(macOS)
                    if !childTasks.isEmpty {
                        subtaskDisclosureButton
                    }
                #endif

                Button {
                    toggleCompletion()
                } label: {
                    checkbox
                        #if os(iOS)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                        #endif
                }
                .buttonStyle(.plain)
                .modifier(FacetTaskFocus(target: .completion(task.id)))
                .padding(.top, 2)
                .accessibilityLabel(checkboxAccessibilityLabel)
                .accessibilityIdentifier(AccessibilityIdentifier.TaskList.rowToggle(task.id))

                rowMainButton(childTasks: childTasks)
                    .modifier(FacetTaskFocus(target: .title(task.id)))
                    #if os(macOS)
                        .onKeyPress(.return) {
                            onSelect()
                            return .handled
                        }
                        .onKeyPress(.space) {
                            toggleCompletion()
                            return .handled
                        }
                        .onKeyPress(keys: ["e"]) { press in
                            guard press.modifiers.isEmpty else { return .ignored }
                            onSelect()
                            return .handled
                        }
                    #endif
                #if os(macOS)
                    trailingActions
                #endif
            }
            #if os(iOS)
                .padding(.vertical, CGFloat(FacetNativeStyle.tokens.mobile.rowVerticalPadding))
            #else
                .padding(.vertical, CGFloat(FacetNativeStyle.tokens.desktop.rowVerticalPadding))
            #endif
            .padding(.horizontal, 6)
            .background(rowBackground, in: .rect(cornerRadius: 8))
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .strokeBorder(
                        isMultiSelected ? FacetNativeStyle.brand.opacity(0.45) : Color.clear,
                        lineWidth: 1
                    )
            )
            .animation(hoverAnimation, value: hovering)
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
            .allowsHitTesting(receipt == nil)
            .contextMenu { rowContextMenu }

            #if os(macOS)
                if subtasksExpanded && !childTasks.isEmpty {
                    inlineSubtaskList(childTasks)
                }
            #endif
        }
        #if os(iOS)
            .swipeActions(edge: .leading) {
                swipeActionButton(for: FacetSwipeActionPreference.shared.leading)
            }
            .swipeActions(edge: .trailing) {
                swipeActionButton(for: FacetSwipeActionPreference.shared.trailing)
            }
            .sheet(isPresented: $showingSchedulePopover) {
                FacetSchedulePopoverView(task: task, store: store) {
                    showingSchedulePopover = false
                }
            }
            .confirmationDialog(
                "Set Priority",
                isPresented: $showingPriorityDialog,
                titleVisibility: .visible
            ) {
                ForEach(Priority.allCases, id: \.self) { level in
                    Button(FacetNativeStyle.priorityFullTitle(level)) {
                        store.patchTask(id: task.id, patch: FacetTaskPatch(priority: level))
                    }
                }
                Button("Cancel", role: .cancel) {}
            }
        #endif
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.row(task.id))
    }

    #if os(macOS)
        private var subtaskDisclosureButton: some View {
            Button {
                withAnimation(hoverAnimation) {
                    subtasksExpanded.toggle()
                }
            } label: {
                Image(systemName: subtasksExpanded ? "chevron.down" : "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(FacetNativeStyle.textSecondary)
                    .frame(width: 14, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.top, 2)
            .help(subtasksExpanded ? "Collapse subtasks" : "Expand subtasks")
            .accessibilityLabel(
                subtasksExpanded
                    ? "Collapse subtasks for \(task.title)"
                    : "Expand subtasks for \(task.title)"
            )
        }
    #endif

    private func toggleCompletion() {
        store.toggleTaskCompletion(task, animateListRemoval: !reducedMotion)
    }

    private var isChecked: Bool {
        store.completionRow(for: task.id).map { !$0.previous.completed } ?? task.completed
    }

    private func rowMainButton(childTasks: [Task]) -> some View {
        Button(action: onSelect) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(task.title)
                        .font(.body)
                        .strikethrough(isChecked)
                        .foregroundStyle(isChecked ? .secondary : .primary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)

                    if differentiateWithoutColor && task.priority != .p4 {
                        Text(FacetNativeStyle.priorityTitle(task.priority))
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(
                                FacetNativeStyle.priorityColor(task.priority).opacity(0.15),
                                in: .capsule
                            )
                            .foregroundStyle(FacetNativeStyle.priorityColor(task.priority))
                    }
                }

                if !task.description.isEmpty {
                    Text(task.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
                        .fixedSize(horizontal: false, vertical: true)
                }

                metadataRow(subtaskList: childTasks)
            }
            #if os(iOS)
                .frame(minHeight: 44, alignment: .center)
            #endif
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var hoverAnimation: Animation? {
        guard !reducedMotion else { return nil }
        return .easeOut(duration: FacetNativeStyle.tokens.motion.milliseconds.hover / 1_000)
    }

    private var rowBackground: Color {
        if isMultiSelected {
            return FacetNativeStyle.brand.opacity(0.16)
        }
        if isSelected {
            return FacetNativeStyle.brand.opacity(0.12)
        }
        #if os(macOS)
            if hovering {
                return Color.primary.opacity(0.04)
            }
        #endif
        return Color.clear
    }

    private var checkboxAccessibilityLabel: String {
        let action = isChecked ? "Reopen \(task.title)" : "Complete \(task.title)"
        guard task.priority != .p4 else { return action }
        return "\(action), \(FacetNativeStyle.priorityFullTitle(task.priority))"
    }

    private var checkbox: some View {
        FacetPriorityCheckboxView(priority: task.priority, isChecked: isChecked)
    }
}

extension FacetTaskRowView {
    #if os(iOS)
        @ViewBuilder
        fileprivate func swipeActionButton(for action: FacetSwipeAction) -> some View {
            switch action {
            case .complete:
                Button(task.completed ? "Reopen" : "Complete", systemImage: "checkmark") {
                    toggleCompletion()
                }
                .tint(FacetNativeStyle.success)
            case .schedule:
                Button("Schedule", systemImage: "calendar") {
                    showingSchedulePopover = true
                }
                .tint(FacetNativeStyle.brand)
            case .priority:
                Button("Priority", systemImage: "flag") {
                    showingPriorityDialog = true
                }
                .tint(FacetNativeStyle.warning)
            case .delete:
                Button("Delete", systemImage: "trash", role: .destructive) {
                    store.deleteTask(task)
                }
            case .none:
                EmptyView()
            }
        }
    #endif
    @ViewBuilder
    fileprivate var trailingActions: some View {
        #if os(macOS)
            HStack(spacing: 4) {
                Button {
                    onSelect()
                } label: {
                    Image(systemName: "pencil")
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                }
                .help("Edit task (E)")
                .accessibilityLabel("Edit \(task.title)")

                Button {
                    showingSchedulePopover = true
                } label: {
                    Image(systemName: "calendar")
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                }
                .help("Schedule")
                .accessibilityIdentifier(AccessibilityIdentifier.TaskList.rowSchedule(task.id))
                .popover(isPresented: $showingSchedulePopover) {
                    FacetSchedulePopoverView(task: task, store: store) {
                        showingSchedulePopover = false
                    }
                }

                Menu {
                    rowContextMenu
                } label: {
                    Image(systemName: "ellipsis")
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("More actions")
                .accessibilityLabel("More actions for \(task.title)")
            }
            .buttonStyle(.borderless)
            .opacity(hovering || isSelected ? 1 : 0)
            .animation(hoverAnimation, value: hovering || isSelected)
        #else
            EmptyView()
        #endif
    }

    @ViewBuilder
    fileprivate var rowContextMenu: some View {
        Button(task.completed ? "Reopen" : "Complete") {
            toggleCompletion()
        }
        Button("Edit Details…", action: onSelect)
        Divider()
        Menu("Priority") {
            ForEach(Priority.allCases, id: \.self) { level in
                Button(FacetNativeStyle.priorityFullTitle(level)) {
                    store.patchTask(id: task.id, patch: FacetTaskPatch(priority: level))
                }
            }
        }
        Menu("Move to Project") {
            ForEach(store.activeProjects) { proj in
                Button(proj.name) {
                    store.moveTaskTrees([task.id], to: proj.id)
                }
            }
        }
        Button("Schedule…") { showingSchedulePopover = true }
        if task.due_date != nil || task.due_datetime != nil {
            Button("Clear Due Date") { store.reschedule(task, to: nil) }
        }
        Divider()
        Button("Delete Task", role: .destructive) {
            store.deleteTask(task)
        }
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.rowDelete(task.id))
    }
}
