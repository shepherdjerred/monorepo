import SwiftUI
import TaskNotesKit
import UIKit
import WidgetKit

private func widgetAdaptiveColor(
    light: FacetDesignTokens.RGBColor,
    dark: FacetDesignTokens.RGBColor
) -> Color {
    Color(
        uiColor: UIColor { @Sendable traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: rgb.red, green: rgb.green, blue: rgb.blue, alpha: rgb.alpha)
        })
}

private let widgetBrandColor = widgetAdaptiveColor(
    light: FacetDesignTokens.light.brand,
    dark: FacetDesignTokens.dark.brand
)

private let widgetOverdueColor = widgetAdaptiveColor(
    light: FacetDesignTokens.light.dueDate.overdue,
    dark: FacetDesignTokens.dark.dueDate.overdue
)

private let widgetSuccessColor = widgetAdaptiveColor(
    light: FacetDesignTokens.light.semantic.success,
    dark: FacetDesignTokens.dark.semantic.success
)

private let widgetP1Color = widgetAdaptiveColor(
    light: FacetDesignTokens.light.priority.p1,
    dark: FacetDesignTokens.dark.priority.p1
)

private let widgetP2Color = widgetAdaptiveColor(
    light: FacetDesignTokens.light.priority.p2,
    dark: FacetDesignTokens.dark.priority.p2
)

private let widgetP3Color = widgetAdaptiveColor(
    light: FacetDesignTokens.light.priority.p3,
    dark: FacetDesignTokens.dark.priority.p3
)

private let widgetP4Color = widgetAdaptiveColor(
    light: FacetDesignTokens.light.priority.p4,
    dark: FacetDesignTokens.dark.priority.p4
)

private let widgetPriorityColors: [String: Color] = [
    "P1": widgetP1Color,
    "P2": widgetP2Color,
    "P3": widgetP3Color,
    "P4": widgetP4Color,
    "highest": widgetP1Color,
    "high": widgetP2Color,
    "medium": widgetP3Color,
    "low": widgetP4Color,
]

private func priorityColor(_ priority: String) -> Color {
    widgetPriorityColors[priority] ?? widgetP4Color
}

private struct SmallWidgetView: View {
    let data: WidgetData

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: "checkmark.circle")
                    .font(.title2)
                    .foregroundStyle(widgetBrandColor)
                Spacer()
            }

            Spacer()

            if data.stats.overdue > 0 {
                HStack(spacing: 4) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .foregroundStyle(widgetOverdueColor)
                        .font(.caption)
                    Text("\(data.stats.overdue) overdue")
                        .font(.caption)
                        .foregroundStyle(widgetOverdueColor)
                }
            }

            Text("\(data.stats.today) today")
                .font(.headline)

            Text("\(data.stats.total) open")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct TaskRowView: View {
    let task: WidgetTask
    let showProject: Bool

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: task.completed ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(
                    task.completed ? widgetBrandColor : priorityColor(task.priority)
                )
                .font(.body)

            VStack(alignment: .leading, spacing: 1) {
                Text(task.title)
                    .font(.subheadline)
                    .strikethrough(task.completed)
                    .opacity(task.completed ? 0.5 : 1)
                    .lineLimit(1)

                if showProject, let project = task.project {
                    Text(project)
                        .font(.caption2)
                        .foregroundStyle(widgetBrandColor)
                }
            }

            Spacer()

            if let dateLabel = task.dateLabel ?? task.due {
                Text(dateLabel)
                    .font(.caption2)
                    .foregroundStyle(dateLabel == "Overdue" ? widgetOverdueColor : .secondary)
            }
        }
    }
}

private struct MediumWidgetView: View {
    let data: WidgetData

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Today")
                    .font(.headline)
                Spacer()
                Text("\(data.stats.today)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.bottom, 2)

            if data.todayTasks.isEmpty {
                Spacer()
                HStack {
                    Spacer()
                    Text("All caught up!")
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                Spacer()
            } else {
                ForEach(data.todayTasks.prefix(4)) { task in
                    TaskRowView(task: task, showProject: false)
                }
            }
        }
    }
}

private struct LargeWidgetView: View {
    let data: WidgetData

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Today")
                    .font(.headline)
                Spacer()
                if data.stats.overdue > 0 {
                    Text("\(data.stats.overdue) overdue")
                        .font(.caption)
                        .foregroundStyle(widgetOverdueColor)
                }
                Text("\(data.stats.today) today")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(.bottom, 4)

            if data.todayTasks.isEmpty {
                Spacer()
                HStack {
                    Spacer()
                    VStack(spacing: 8) {
                        Image(systemName: "checkmark.circle")
                            .font(.largeTitle)
                            .foregroundStyle(widgetSuccessColor)
                        Text("All caught up!")
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                }
                Spacer()
            } else {
                ForEach(data.todayTasks.prefix(8)) { task in
                    TaskRowView(task: task, showProject: true)
                    if task.id != data.todayTasks.prefix(8).last?.id {
                        Divider()
                    }
                }
                Spacer(minLength: 0)
            }
        }
    }
}

struct TodayTasksWidget: Widget {
    let kind = "TodayTasksWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TodayTasksProvider()) { entry in
            TodayTasksEntryView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Today's Tasks")
        .description("View tasks scheduled for today or overdue in Facet.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

private struct TodayTasksEntryView: View {
    @Environment(\.widgetFamily) var family
    let entry: TodayTasksEntry

    var body: some View {
        if entry.isStale {
            VStack(spacing: 8) {
                Image(systemName: "arrow.clockwise.circle")
                    .font(.title2)
                    .foregroundStyle(.secondary)
                Text("Open Facet to refresh")
                    .font(.caption)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if family == .systemSmall {
            SmallWidgetView(data: entry.data)
        } else if family == .systemLarge {
            LargeWidgetView(data: entry.data)
        } else {
            MediumWidgetView(data: entry.data)
        }
    }
}
