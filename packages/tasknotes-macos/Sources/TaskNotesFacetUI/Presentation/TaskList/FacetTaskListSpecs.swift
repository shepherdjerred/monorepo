import SwiftUI
import TaskNotesKit

extension FacetTaskListView {
    var inboxSpec: FacetFlatListSpec {
        FacetFlatListSpec(
            heading: "Inbox",
            subtitle: "",
            tasks: store.inboxTasks(
                from: store.tasksForListPresentation(destination: .section(.inbox))
            ),
            showProjectBadge: false,
            emptyIcon: "tray.fill",
            emptyTitle: "Your Inbox is clear",
            emptyMessage: "Capture ideas with Quick Add and organize them when you're ready."
        )
    }

    var todaySpec: FacetGroupedListSpec {
        FacetGroupedListSpec(
            heading: "Today",
            subtitle: store.calendar.instant.formatted(
                Date.FormatStyle(date: .complete, time: .omitted, timeZone: store.calendar.timeZone)
            ),
            groups: store.todayGroups(
                from: store.tasksForListPresentation(destination: .section(.today))
            ),
            showProjectBadge: true,
            showWeekStrip: false,
            projectIdForSections: nil,
            emptyIcon: "sun.max.fill",
            emptyTitle: "All clear for today",
            emptyMessage: "Take a breath, or add a task scheduled for today."
        )
    }

    var upcomingSpec: FacetGroupedListSpec {
        FacetGroupedListSpec(
            heading: "Upcoming",
            subtitle: "",
            groups: store.upcomingGroups(
                from: store.tasksForListPresentation(destination: .section(.upcoming)),
                windowModel: windowModel
            ),
            showProjectBadge: true,
            showWeekStrip: true,
            projectIdForSections: nil,
            emptyIcon: "calendar",
            emptyTitle: "Nothing scheduled ahead",
            emptyMessage: "Assign due dates to plan out your upcoming days."
        )
    }

    var completedGroupsSpec: FacetGroupedListSpec {
        FacetGroupedListSpec(
            heading: "Completed",
            subtitle: "Finished tasks",
            groups: store.completedTaskGroups(from: store.completedListPresentationTasks),
            showProjectBadge: true,
            showWeekStrip: false,
            projectIdForSections: nil,
            allowInlineCompose: false,
            emptyIcon: "checkmark.seal.fill",
            emptyTitle: "No completed tasks yet",
            emptyMessage: "Check off tasks as you go and your finished work will gather here."
        )
    }

    func boardHeader(title: String, subtitle: String) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.title2.bold())
                    .accessibilityIdentifier(AccessibilityIdentifier.TaskList.heading)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 4)
    }
}
