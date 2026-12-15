import Foundation
import SwiftUI
import TaskNotesKit

extension FacetTaskInspectorView {
    var priorityChip: some View {
        Menu {
            Picker(
                "Priority",
                selection: Binding(
                    get: { task.priority },
                    set: {
                        store.patchTask(id: task.id, patch: FacetTaskPatch(priority: $0))
                    })
            ) {
                ForEach(Priority.allCases, id: \.self) { level in
                    Label(FacetNativeStyle.priorityFullTitle(level), systemImage: "flag.fill")
                        .tint(FacetNativeStyle.priorityColor(level)).tag(level)
                }
            }
        } label: {
            Label(
                task.priority == .p4
                    ? "Priority" : FacetNativeStyle.priorityFullTitle(task.priority),
                systemImage: "flag")
        }
        .accessibilityIdentifier(AccessibilityIdentifier.Inspector.priority)
    }

    var labelsButton: some View {
        let names = task.label_ids.compactMap { store.label(for: $0)?.name }
        return Button {
            showingLabels = true
        } label: {
            Label(names.isEmpty ? "Add label" : names.joined(separator: ", "), systemImage: "tag")
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityIdentifier(AccessibilityIdentifier.Inspector.labels)
    }

    var labelsPropertyRow: some View {
        let items = task.label_ids.compactMap { store.label(for: $0) }
        return railSection("Labels") {
            Button {
                showingLabels = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "tag")
                        .font(.caption)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                    if items.isEmpty {
                        Text("Add labels")
                            .font(.subheadline)
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                    } else {
                        Text(items.map { "@\($0.name)" }.joined(separator: ", "))
                            .font(.subheadline)
                            .foregroundStyle(FacetNativeStyle.text)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(.quinary, in: .rect(cornerRadius: 6))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(AccessibilityIdentifier.Inspector.labels)
        }
    }

    var projectPickerRow: some View {
        propertyRow("Project") {
            Picker(
                "Project",
                selection: Binding(
                    get: {
                        task.project_id.isEmpty ? store.inboxProject?.id ?? "" : task.project_id
                    },
                    set: { newProjId in
                        store.moveTaskTrees([task.id], to: newProjId)
                    }
                )
            ) {
                if store.inboxProject == nil, task.project_id.isEmpty { Text("Inbox").tag("") }
                ForEach(store.activeProjects) { proj in
                    Text(proj.name).tag(proj.id)
                }
            }
            .labelsHidden()
            .frame(
                maxWidth: dynamicTypeSize.isAccessibilitySize ? .infinity : 150,
                alignment: dynamicTypeSize.isAccessibilitySize ? .leading : .trailing
            )
            .accessibilityIdentifier(AccessibilityIdentifier.Inspector.project)
        }
    }

    @ViewBuilder
    var sectionPickerRow: some View {
        let availableSections = store.sections(in: task.project_id)
        if !availableSections.isEmpty {
            propertyRow("Section") {
                Picker(
                    "Section",
                    selection: Binding(
                        get: { task.section_id ?? "" },
                        set: { newSecId in
                            store.moveTaskTrees(
                                [task.id], to: task.project_id,
                                sectionId: newSecId.isEmpty ? nil : newSecId)
                        }
                    )
                ) {
                    Text("No section").tag("")
                    ForEach(availableSections) { sec in
                        Text(sec.name).tag(sec.id)
                    }
                }
                .labelsHidden()
                .frame(
                    maxWidth: dynamicTypeSize.isAccessibilitySize ? .infinity : 150,
                    alignment: dynamicTypeSize.isAccessibilitySize ? .leading : .trailing
                )
                .accessibilityIdentifier(AccessibilityIdentifier.Inspector.section)
            }
        }
    }

    var priorityPickerRow: some View {
        propertyRow("Priority") {
            Picker(
                "Priority",
                selection: Binding(
                    get: { task.priority },
                    set: { newPriority in
                        store.patchTask(
                            id: task.id,
                            patch: FacetTaskPatch(priority: newPriority)
                        )
                    }
                )
            ) {
                ForEach(Priority.allCases, id: \.self) { level in
                    Text(level == .p4 ? "None" : FacetNativeStyle.priorityFullTitle(level))
                        .tag(level)
                }
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .accessibilityIdentifier(AccessibilityIdentifier.Inspector.priority)
        }
    }

    var deadlineControl: some View {
        FacetDeadlineControl(task: task, store: store)
    }

    var deadlinePropertyRow: some View {
        railSection("Deadline") {
            FacetDeadlineControl(task: task, store: store, railStyle: true)
        }
    }

    var recurrenceRow: some View {
        Button {
            showingRecurrenceSheet = true
        } label: {
            Label(recurrenceSummary, systemImage: "repeat")
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityIdentifier(AccessibilityIdentifier.Inspector.recurrenceEdit)
    }

    var recurrencePropertyRow: some View {
        let hasRule = !(task.recurrence_rule ?? "").isEmpty
        return railSection("Repeat") {
            Button {
                showingRecurrenceSheet = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "repeat")
                        .font(.caption)
                        .foregroundStyle(
                            hasRule ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary
                        )
                    Text(recurrenceSummary)
                        .font(.subheadline)
                        .foregroundStyle(
                            hasRule ? FacetNativeStyle.text : FacetNativeStyle.textSecondary
                        )
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(.quinary, in: .rect(cornerRadius: 6))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(AccessibilityIdentifier.Inspector.recurrenceEdit)
        }
    }

    var dueDateRow: some View {
        let dueCivil = store.calendar.effectiveCivilDay(
            dueDate: task.due_date,
            dueDatetime: task.due_datetime
        )
        let color: Color =
            if let dueCivil {
                FacetNativeStyle.dueDateColor(
                    for: dueCivil,
                    calendar: store.calendar,
                    completed: task.completed
                )
            } else {
                FacetNativeStyle.textSecondary
            }

        return railSection("Due date") {
            Button {
                showingSchedule = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "calendar")
                        .font(.caption)
                        .foregroundStyle(color)
                    Text(scheduleTitle)
                        .font(.subheadline)
                        .foregroundStyle(dueCivil != nil ? color : FacetNativeStyle.textSecondary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(.quinary, in: .rect(cornerRadius: 6))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(AccessibilityIdentifier.Inspector.due)
            .popover(isPresented: $showingSchedule) {
                FacetSchedulePopoverView(task: task, store: store) { showingSchedule = false }
            }
        }
    }

    private var scheduleTitle: String {
        let zone = store.calendar.timeZone
        if let timestamp = task.due_datetime, let date = ViewerCalendar.parseISO8601(timestamp) {
            return date.formatted(
                Date.FormatStyle(date: .abbreviated, time: .shortened, timeZone: zone))
        }
        if let civil = task.due_date {
            return FacetNativeStyle.dueBadgeLabel(for: civil, calendar: store.calendar)
        }
        return "Add date"
    }

    private func railSection<Content: View>(_ title: String, @ViewBuilder control: () -> Content)
        -> some View
    {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(FacetNativeStyle.textSecondary)
            control()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func propertyRow<Content: View>(_ title: String, @ViewBuilder control: () -> Content)
        -> some View
    {
        let stacked = dynamicTypeSize.isAccessibilitySize
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout())
        return layout {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(
                FacetNativeStyle.textSecondary)
            if !stacked { Spacer() }
            control()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var recurrenceSummary: String {
        guard let rule = task.recurrence_rule, !rule.isEmpty else {
            return "Add repeat"
        }
        return FacetRecurrenceCodec.summary(for: rule)
    }
}
