import Foundation
import SwiftUI
import TaskNotesKit

#if os(macOS)
    import AppKit
#endif

extension FacetTaskListView {
    #if os(macOS)
        internal func desktopFlatList(_ spec: FacetFlatListSpec) -> some View {
            let orderedIds = spec.tasks.map(\.id)
            return ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    listHeadingRow(
                        heading: spec.heading,
                        subtitle: spec.subtitle,
                        count: spec.tasks.count
                    )

                    if spec.tasks.isEmpty {
                        emptyPlaceholder(title: spec.emptyTitle, message: spec.emptyMessage)
                    } else {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(spec.tasks) { task in
                                desktopFlatRow(task, spec: spec, orderedIds: orderedIds)
                            }
                        }
                    }
                    if spec.allowInlineCompose {
                        inlineQuickAddBar(sectionId: nil)
                    }
                }
                .padding(20)
            }
            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.list)
        }

        private func desktopFlatRow(
            _ task: Task,
            spec: FacetFlatListSpec,
            orderedIds: [String]
        ) -> some View {
            VStack(spacing: 0) {
                FacetTaskRowView(
                    task: task,
                    store: store,
                    windowModel: windowModel,
                    showProjectBadge: spec.showProjectBadge,
                    isSelected: windowModel.selectedTaskId == task.id,
                    isMultiSelected: windowModel.selectedTaskIds.contains(task.id),
                    onSelect: { handleFlatRowTap(task, orderedIds: orderedIds) },
                    onOpenTask: onSelectTask
                )
                .draggable(task.id)
                .dropDestination(for: String.self) { droppedIds, _ in
                    guard let draggedId = droppedIds.first else { return false }
                    store.reorderTask(
                        draggedId: draggedId,
                        beforeTargetId: task.id,
                        inGroup: spec.tasks
                    )
                    return true
                }
                Divider()
            }
            .transition(
                FacetSlideFadeTransition(edge: .top, reducedMotion: reducedMotion)
            )
        }

        private func handleFlatRowTap(_ task: Task, orderedIds: [String]) {
            let modifiers = NSEvent.modifierFlags
            let shift = modifiers.contains(.shift)
            let cmd = modifiers.contains(.command)
            if shift || cmd {
                windowModel.toggleMultiSelect(
                    taskId: task.id,
                    orderedTaskIds: orderedIds,
                    extendRange: shift,
                    toggleSingle: cmd
                )
                return
            }
            windowModel.clearMultiSelection()
            onSelectTask(task)
        }

        internal func desktopGroupedList(_ spec: FacetGroupedListSpec, totalTasks: Int) -> some View
        {
            let orderedIds = spec.groups.flatMap { $0.tasks.map(\.id) }
            return ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let heading = spec.heading {
                        listHeadingRow(
                            heading: heading,
                            subtitle: spec.subtitle ?? "",
                            count: totalTasks
                        )
                    }

                    if spec.showWeekStrip {
                        FacetUpcomingWeekStripView(store: store, windowModel: windowModel)
                    }

                    if totalTasks == 0 && !spec.showWeekStrip && spec.projectIdForSections == nil {
                        emptyPlaceholder(title: spec.emptyTitle, message: spec.emptyMessage)
                    } else {
                        ForEach(spec.groups) { group in
                            FacetTaskGroupSectionView(
                                group: group,
                                showProjectBadge: spec.showProjectBadge,
                                store: store,
                                windowModel: windowModel,
                                orderedTaskIds: orderedIds,
                                allowInlineAdd: spec.allowInlineCompose,
                                onSelectTask: onSelectTask,
                                onPresentModal: onPresentModal
                            )
                        }
                    }
                    if spec.allowInlineCompose && spec.groups.isEmpty {
                        inlineQuickAddBar(sectionId: nil)
                    }
                }
                .padding(20)
            }
            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.list)
        }
    #endif

    internal func listHeadingRow(heading: String, subtitle: String, count: Int) -> some View {
        let stacked = textSize.isAccessibilitySize
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
        return layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(heading)
                    .font(.title2.weight(.bold))
                    .accessibilityAddTraits(.isHeader)
                    .focusable()
                    .modifier(FacetTaskFocus(target: .heading))
                    .accessibilityIdentifier(AccessibilityIdentifier.TaskList.heading)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.primary.opacity(0.72))
                }
            }
            if !stacked { Spacer() }
            Text(count == 1 ? "1 task" : "\(count) tasks")
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(.primary.opacity(0.72))
                .fixedSize(horizontal: true, vertical: true)
                .accessibilityIdentifier(AccessibilityIdentifier.TaskList.count)
        }
    }

    internal func inlineQuickAddBar(sectionId: String?) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "plus")
                .foregroundStyle(FacetNativeStyle.brand)
            TextField("Add task", text: $inlineComposeText)
                .textFieldStyle(.plain)
                .focused($composingInline)
                .onSubmit { submitInlineTask(sectionId: sectionId) }
                .accessibilityIdentifier(AccessibilityIdentifier.TaskList.composeField)

            if !inlineComposeText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("Add") { submitInlineTask(sectionId: sectionId) }
                    .controlSize(.small)
                    .buttonStyle(.borderedProminent)
                    .tint(FacetNativeStyle.actionFill)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
    }

    private func submitInlineTask(sectionId: String?) {
        let trimmed = inlineComposeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        store.createQuickTask(
            rawInput: trimmed,
            overrideSectionId: sectionId,
            windowModel: windowModel
        )
        inlineComposeText = ""
    }

    internal func emptyPlaceholder(title: String, message: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: "checkmark.seal")
                .font(.largeTitle)
                .foregroundStyle(.secondary)
            Text(title)
                .font(.headline)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.empty)
    }
}
