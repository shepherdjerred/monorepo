import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetKanbanBoardView: View {
    let columns: [FacetBoardColumn]
    let projectId: String?
    let store: FacetStore
    let windowModel: FacetWindowModel
    let onSelectTask: (Task) -> Void
    let onAddSection: ((String) -> Void)?

    @State private var targetedColumnId: String?
    @State private var inlineComposeColumnId: String?
    @State private var inlineTitle = ""

    init(
        columns: [FacetBoardColumn],
        projectId: String?,
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        onSelectTask: @escaping (Task) -> Void,
        onAddSection: ((String) -> Void)?
    ) {
        self.columns = columns
        self.projectId = projectId
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.onSelectTask = onSelectTask
        self.onAddSection = onAddSection
    }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 18) {
                ForEach(columns) { column in
                    boardColumnView(column)
                }

                if let projectId, store.projectGrouping(projectId) == .section, let onAddSection {
                    Button {
                        onAddSection(projectId)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "plus")
                                .foregroundStyle(FacetNativeStyle.brand)
                            Text("Add section")
                                .foregroundStyle(FacetNativeStyle.textSecondary)
                        }
                        .font(.subheadline.weight(.medium))
                        .frame(width: 260, height: 42)
                        .background(.quinary.opacity(0.6), in: .rect(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(20)
        }
        .tint(FacetNativeStyle.brand)
        .accessibilityIdentifier(AccessibilityIdentifier.Board.board)
    }

    private func boardColumnView(_ column: FacetBoardColumn) -> some View {
        let isTargeted = targetedColumnId == column.id
        return VStack(alignment: .leading, spacing: 10) {
            columnHeader(column)

            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 8) {
                    columnCardsList(column)
                    columnAddControl(column)
                }
            }
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 6)
        .frame(width: 280)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(
            isTargeted ? FacetNativeStyle.brand.opacity(0.08) : Color.clear,
            in: .rect(cornerRadius: 10)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(
                    isTargeted ? FacetNativeStyle.brand : Color.clear,
                    lineWidth: isTargeted ? 1.5 : 0
                )
        )
        .dropDestination(for: String.self) { droppedIds, _ in
            guard let firstId = droppedIds.first else { return false }
            store.moveTaskOnBoard(taskId: firstId, to: column.target)
            return true
        } isTargeted: { hovering in
            if hovering && targetedColumnId != column.id {
                store.feedback.triggerSelection()
            }
            targetedColumnId =
                hovering ? column.id : (targetedColumnId == column.id ? nil : targetedColumnId)
        }
        .accessibilityIdentifier(AccessibilityIdentifier.Board.column(column.id))
    }

    @ViewBuilder
    private func columnAddControl(_ column: FacetBoardColumn) -> some View {
        if inlineComposeColumnId == column.id {
            inlineColumnComposer(column)
        } else {
            Button {
                inlineComposeColumnId = column.id
                inlineTitle = ""
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.brand)
                    Text("Add task")
                        .font(.subheadline)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                    Spacer()
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private func columnHeader(_ column: FacetBoardColumn) -> some View {
        HStack(spacing: 8) {
            if let colorName = column.color {
                Circle()
                    .fill(FacetNativeStyle.swatchColor(colorName))
                    .frame(width: 8, height: 8)
            }
            Text(column.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(FacetNativeStyle.text)
                .lineLimit(1)
            Text("\(column.tasks.count)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(FacetNativeStyle.textSecondary)
            Spacer()
            Button {
                inlineComposeColumnId = column.id
                inlineTitle = ""
            } label: {
                Image(systemName: "plus")
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            }
            .buttonStyle(.borderless)
            .help("Add task to \(column.title)")
        }
        .padding(.horizontal, 4)
        .accessibilityIdentifier(AccessibilityIdentifier.Board.columnHeader(column.id))
    }

    @ViewBuilder
    private func columnCardsList(_ column: FacetBoardColumn) -> some View {
        if column.tasks.isEmpty {
            Text("No tasks")
                .font(.caption)
                .foregroundStyle(FacetNativeStyle.textTertiary)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.horizontal, 6)
                .accessibilityIdentifier(AccessibilityIdentifier.Board.columnEmpty(column.id))
        } else {
            ForEach(column.tasks) { task in
                FacetKanbanCardView(
                    task: task,
                    allColumns: columns,
                    showProjectName: projectId == nil,
                    store: store,
                    windowModel: windowModel,
                    onSelect: { onSelectTask(task) }
                )
            }
        }
    }

    private func inlineColumnComposer(_ column: FacetBoardColumn) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField("Task title", text: $inlineTitle)
                .textFieldStyle(.roundedBorder)
                .onSubmit { submitInline(to: column) }
            HStack {
                Button("Add") { submitInline(to: column) }
                    .buttonStyle(.borderedProminent)
                    .tint(FacetNativeStyle.actionFill)
                    .controlSize(.small)
                    .disabled(
                        inlineTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                Button("Cancel") { inlineComposeColumnId = nil }
                    .controlSize(.small)
            }
        }
        .padding(8)
        .background(FacetNativeStyle.elevatedSurface, in: .rect(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .strokeBorder(FacetNativeStyle.separator, lineWidth: 1)
        )
    }

    private func submitInline(to column: FacetBoardColumn) {
        let trimmed = inlineTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        switch column.target {
        case .projectNoSection(let projId):
            store.createQuickTask(
                rawInput: trimmed, overrideProjectId: projId, windowModel: windowModel)
        case .projectSection(let projId, let secId):
            store.createQuickTask(
                rawInput: trimmed,
                overrideProjectId: projId,
                overrideSectionId: secId,
                windowModel: windowModel
            )
        case .priority(let level):
            store.createQuickTask(
                rawInput: trimmed,
                overrideProjectId: projectId,
                overridePriority: level,
                windowModel: windowModel
            )
        }
        inlineTitle = ""
        inlineComposeColumnId = nil
    }
}

private struct FacetKanbanCardView: View {
    let task: Task
    let allColumns: [FacetBoardColumn]
    let showProjectName: Bool
    let store: FacetStore
    let windowModel: FacetWindowModel
    let onSelect: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiateWithoutColor

    private var isChecked: Bool {
        store.completionRow(for: task.id).map { !$0.previous.completed } ?? task.completed
    }

    private var checkboxAccessibilityLabel: String {
        let action = isChecked ? "Reopen \(task.title)" : "Complete \(task.title)"
        guard task.priority != .p4 else { return action }
        return "\(action), \(FacetNativeStyle.priorityFullTitle(task.priority))"
    }

    var body: some View {
        let isSelected = windowModel.selectedTaskId == task.id
        let dueCivil = store.calendar.effectiveCivilDay(
            dueDate: task.due_date,
            dueDatetime: task.due_datetime
        )

        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 8) {
                Button {
                    store.toggleTaskCompletion(task, animateListRemoval: !reducedMotion)
                } label: {
                    FacetPriorityCheckboxView(priority: task.priority, isChecked: isChecked)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(checkboxAccessibilityLabel)

                Button(action: onSelect) {
                    Text(task.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(FacetNativeStyle.text)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
            }

            if !task.description.isEmpty {
                Text(task.description)
                    .font(.caption)
                    .foregroundStyle(FacetNativeStyle.textSecondary)
                    .lineLimit(2)
            }

            HStack(spacing: 6) {
                if differentiateWithoutColor && task.priority != .p4 {
                    Text(FacetNativeStyle.priorityTitle(task.priority))
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.priorityColor(task.priority))
                }
                if let dueCivil {
                    HStack(spacing: 3) {
                        Image(systemName: task.is_recurring ? "repeat" : "calendar")
                        Text(
                            FacetNativeStyle.dueBadgeLabel(for: dueCivil, calendar: store.calendar)
                        )
                    }
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(
                        FacetNativeStyle.dueDateColor(
                            for: dueCivil,
                            calendar: store.calendar,
                            completed: task.completed
                        )
                    )
                }
                Spacer()
                if showProjectName, let proj = store.project(for: task.project_id), !proj.is_inbox {
                    HStack(spacing: 2) {
                        Text(proj.name)
                            .font(.caption2)
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                            .lineLimit(1)
                        Text("#")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(FacetNativeStyle.swatchColor(proj.color))
                    }
                }
            }
        }
        .padding(10)
        .background(FacetNativeStyle.elevatedSurface, in: .rect(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(
                    isSelected ? FacetNativeStyle.brand : FacetNativeStyle.separator,
                    lineWidth: isSelected ? 1.5 : 1
                )
        )
        .draggable(task.id)
        .contextMenu {
            Button("Edit Details…", action: onSelect)
            Button(task.completed ? "Reopen" : "Complete") {
                store.toggleTaskCompletion(task, animateListRemoval: !reducedMotion)
            }
            Menu("Move to") {
                ForEach(allColumns) { destinationColumn in
                    Button(destinationColumn.title) {
                        store.moveTaskOnBoard(taskId: task.id, to: destinationColumn.target)
                    }
                    .accessibilityIdentifier(
                        AccessibilityIdentifier.Board.moveTo(destinationColumn.id)
                    )
                }
            }
            Divider()
            Button("Delete Task", role: .destructive) {
                store.deleteTask(task)
            }
        }
        .accessibilityIdentifier(AccessibilityIdentifier.Board.card(task.id))
    }
}
