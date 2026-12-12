import Foundation
import SwiftUI
import TaskNotesKit

extension FacetTaskRowView {
    #if os(macOS)
        internal func inlineSubtaskList(_ children: [Task]) -> some View {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(children) { child in
                    let childChecked =
                        store.completionRow(for: child.id).map { !$0.previous.completed }
                        ?? child.completed
                    HStack(spacing: 8) {
                        Button {
                            store.toggleTaskCompletion(child, animateListRemoval: !reducedMotion)
                        } label: {
                            FacetPriorityCheckboxView(
                                priority: child.priority,
                                isChecked: childChecked,
                                size: 15
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(
                            childChecked ? "Reopen \(child.title)" : "Complete \(child.title)"
                        )

                        Button {
                            if let onOpenTask {
                                onOpenTask(child)
                            } else {
                                windowModel.selectTask(child.id, openInspector: true)
                            }
                        } label: {
                            Text(child.title)
                                .font(.subheadline)
                                .strikethrough(childChecked)
                                .foregroundStyle(
                                    childChecked
                                        ? FacetNativeStyle.textSecondary : FacetNativeStyle.text
                                )
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.vertical, 4)
                    .padding(.leading, 34)
                    .padding(.trailing, 8)
                }
            }
            .padding(.bottom, 4)
        }
    #endif

    private var effectiveRowDueCivil: String? {
        let dueDay = store.calendar.effectiveCivilDay(
            dueDate: task.due_date,
            dueDatetime: task.due_datetime
        )
        switch windowModel.destination {
        case .section(.today) where dueDay == store.calendar.today: return nil
        case .section(.upcoming):
            guard let dueDay, dueDay < store.calendar.today else { return nil }
            return dueDay
        case .section, .board, .project, .filter, .label: return dueDay
        }
    }

    private var formattedDueTime: String? {
        task.due_datetime.flatMap(ViewerCalendar.parseISO8601).map { instant in
            instant.formatted(
                Date.FormatStyle(
                    date: .omitted, time: .shortened, timeZone: store.calendar.timeZone)
            )
        }
    }

    @ViewBuilder
    internal func metadataRow(subtaskList: [Task]) -> some View {
        let dueCivil = effectiveRowDueCivil
        let formattedTime = formattedDueTime
        let commentCount = FacetTaskCommentsView.count(for: task)
        let taskLabels = task.label_ids.compactMap { store.label(for: $0) }
        let projectObj = showProjectBadge ? store.project(for: task.project_id) : nil

        let hasLeftMeta =
            dueCivil != nil || formattedTime != nil || task.is_recurring || !subtaskList.isEmpty
            || !taskLabels.isEmpty || commentCount > 0 || task.deadline != nil

        if hasLeftMeta || projectObj != nil {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    dueMetadataItem(dueCivil: dueCivil, formattedTime: formattedTime)
                    deadlineMetadataItem(hasLeadingDue: false)
                    subtasksMetadataItem(subtaskList: subtaskList)
                    commentMetadataItem(commentCount: commentCount)
                    ForEach(taskLabels) { item in
                        Text("@\(item.name)")
                            .font(.caption)
                            .foregroundStyle(FacetNativeStyle.swatchColor(item.color))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let projectObj {
                        projectTrailingIndicator(projectObj)
                    }
                }
            } else {
                HStack(spacing: 8) {
                    dueMetadataItem(dueCivil: dueCivil, formattedTime: formattedTime)
                    deadlineMetadataItem(hasLeadingDue: dueCivil != nil || formattedTime != nil)
                    subtasksMetadataItem(subtaskList: subtaskList)
                    commentMetadataItem(commentCount: commentCount)
                    ForEach(taskLabels) { item in
                        Text("@\(item.name)")
                            .font(.caption)
                            .foregroundStyle(FacetNativeStyle.swatchColor(item.color))
                            .lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    if let projectObj {
                        projectTrailingIndicator(projectObj)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func deadlineMetadataItem(hasLeadingDue: Bool) -> some View {
        if let deadline = task.deadline {
            if hasLeadingDue {
                Text("·")
                    .font(.caption)
                    .foregroundStyle(FacetNativeStyle.textTertiary)
            }
            HStack(spacing: 3) {
                Image(systemName: "flag.checkered")
                Text(dueBadgeLabel(for: deadline))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.caption)
            .foregroundStyle(FacetNativeStyle.textSecondary)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Deadline \(deadline)")
        }
    }

    @ViewBuilder
    private func commentMetadataItem(commentCount: Int) -> some View {
        if commentCount > 0 {
            HStack(spacing: 3) {
                Image(systemName: "bubble.left")
                Text(String(commentCount))
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)
            .accessibilityLabel(
                commentCount == 1 ? "1 comment" : "\(commentCount) comments")
        }
    }

    private func projectTrailingIndicator(_ projectObj: Project) -> some View {
        HStack(spacing: 3) {
            Text(projectObj.name)
                .font(.caption)
                .foregroundStyle(FacetNativeStyle.textSecondary)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                .fixedSize(horizontal: false, vertical: true)
            if projectObj.is_inbox {
                Image(systemName: "tray")
                    .font(.caption2)
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            } else {
                Text("#")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(FacetNativeStyle.swatchColor(projectObj.color))
            }
        }
    }

    @ViewBuilder
    private func dueMetadataItem(dueCivil: String?, formattedTime: String?) -> some View {
        if let dueCivil {
            let dueColor = FacetNativeStyle.dueDateColor(
                for: dueCivil,
                calendar: store.calendar,
                completed: task.completed
            )
            let label =
                if let formattedTime {
                    "\(dueBadgeLabel(for: dueCivil)) \(formattedTime)"
                } else {
                    dueBadgeLabel(for: dueCivil)
                }
            HStack(spacing: 3) {
                Image(systemName: task.is_recurring ? "repeat" : "calendar")
                Text(label)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.caption)
            .foregroundStyle(dueColor)
        } else if let formattedTime {
            HStack(spacing: 3) {
                Image(systemName: task.is_recurring ? "repeat" : "clock")
                Text(formattedTime)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.caption)
            .foregroundStyle(FacetNativeStyle.dueDateColor(.today))
        } else if task.is_recurring {
            Image(systemName: "repeat")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private func subtasksMetadataItem(subtaskList: [Task]) -> some View {
        if !subtaskList.isEmpty {
            let doneCount = subtaskList.count(where: \.completed)
            HStack(spacing: 3) {
                Image(systemName: "checklist")
                Text("\(doneCount)/\(subtaskList.count)")
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
    }

    private func dueBadgeLabel(for civil: String) -> String {
        FacetNativeStyle.dueBadgeLabel(for: civil, calendar: store.calendar)
    }
}
