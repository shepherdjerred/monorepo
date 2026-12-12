#if os(macOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    /// Floating bulk action bar shown when one or more tasks are multi-selected via Shift/Cmd click.
    internal struct FacetBulkActionBar: View {
        let store: FacetStore
        let windowModel: FacetWindowModel

        @State private var showingScheduleMenu = false

        private var selectedTasks: [Task] {
            windowModel.selectedTaskIds.compactMap { store.task(for: $0) }
        }

        var body: some View {
            let count = selectedTasks.count
            if count > 0 {
                HStack(spacing: 10) {
                    Text("\(count) selected")
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(FacetNativeStyle.text)

                    Divider().frame(height: 16)

                    Menu {
                        Button("Today") {
                            store.rescheduleGroup(selectedTasks, to: store.calendar.today)
                            windowModel.clearMultiSelection()
                        }
                        Button("Tomorrow") {
                            store.rescheduleGroup(selectedTasks, to: store.calendar.addingDays(1))
                            windowModel.clearMultiSelection()
                        }
                        let weekday = store.calendar.gregorianCalendar.component(
                            .weekday, from: store.calendar.instant)
                        let nextMonday = store.calendar.addingDays((8 - weekday) % 7 + 1)
                        Button("Next Week") {
                            store.rescheduleGroup(selectedTasks, to: nextMonday)
                            windowModel.clearMultiSelection()
                        }
                    } label: {
                        Label("Schedule", systemImage: "calendar")
                            .font(.subheadline)
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()

                    Menu {
                        ForEach(store.activeProjects) { project in
                            Button(project.name) {
                                store.moveTaskTrees(windowModel.selectedTaskIds, to: project.id)
                                windowModel.clearMultiSelection()
                            }
                        }
                    } label: {
                        Label("Move", systemImage: "folder")
                            .font(.subheadline)
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()

                    Menu {
                        ForEach(Priority.allCases, id: \.self) { level in
                            Button(FacetNativeStyle.priorityFullTitle(level)) {
                                store.bulkSetPriority(windowModel.selectedTaskIds, priority: level)
                                windowModel.clearMultiSelection()
                            }
                        }
                    } label: {
                        Label("Priority", systemImage: "flag")
                            .font(.subheadline)
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()

                    Button {
                        store.bulkCompleteTasks(windowModel.selectedTaskIds)
                        windowModel.clearMultiSelection()
                    } label: {
                        Label("Complete", systemImage: "checkmark.circle")
                            .font(.subheadline)
                    }
                    .buttonStyle(.borderless)

                    Button(role: .destructive) {
                        store.bulkDeleteTasks(windowModel.selectedTaskIds)
                        windowModel.clearMultiSelection()
                    } label: {
                        Label("Delete", systemImage: "trash")
                            .font(.subheadline)
                            .foregroundStyle(FacetNativeStyle.error)
                    }
                    .buttonStyle(.borderless)

                    Divider().frame(height: 16)

                    Button {
                        windowModel.clearMultiSelection()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                    }
                    .buttonStyle(.plain)
                    .help("Clear selection (Esc)")
                    .accessibilityLabel("Clear selection")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(FacetNativeStyle.elevatedSurface, in: .capsule)
                .overlay(
                    Capsule()
                        .strokeBorder(FacetNativeStyle.separator, lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.18), radius: 12, y: 6)
                .tint(FacetNativeStyle.brand)
                .accessibilityIdentifier("facet.bulkActionBar")
            }
        }
    }
#endif
