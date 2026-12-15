import AppIntents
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

private let widgetActionFillColor = widgetAdaptiveColor(
    light: FacetDesignTokens.light.brandAction,
    dark: FacetDesignTokens.dark.brandAction
)

private let widgetBrandPillColor = widgetAdaptiveColor(
    light: FacetDesignTokens.light.brandPill,
    dark: FacetDesignTokens.dark.brandPill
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

private var widgetQuickAddURL: URL? {
    URL(string: "tasknotes://quick-add")
}

private struct QuickAddHeaderLink: View {
    var body: some View {
        if let url = widgetQuickAddURL {
            Link(destination: url) {
                Image(systemName: "plus")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 24, height: 24)
                    .background(widgetActionFillColor, in: .circle)
            }
            .accessibilityLabel("Quick Add Task")
        }
    }
}

private struct SmallWidgetView: View {
    let data: FacetWidgetDay

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(widgetBrandColor)
                    .accessibilityHidden(true)
                Spacer()
                QuickAddHeaderLink()
            }

            Spacer()

            if data.stats.overdue > 0 {
                HStack(spacing: 4) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .foregroundStyle(widgetOverdueColor)
                        .font(.caption)
                    Text("\(data.stats.overdue) overdue")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(widgetOverdueColor)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(data.stats.overdue) overdue tasks")
            }

            Text("\(data.stats.today) today")
                .font(.headline)
                .accessibilityLabel("\(data.stats.today) tasks due today")

            Text("\(data.stats.total) open")
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityLabel("\(data.stats.total) total open tasks")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct TaskRowView: View {
    let task: FacetWidgetTask
    let showProject: Bool

    var body: some View {
        HStack(spacing: 8) {
            if task.completed {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(widgetBrandColor)
                    .font(.body)
                    .accessibilityLabel("Completed \(task.title)")
            } else {
                Button(intent: CompleteTaskWidgetIntent(taskId: task.id)) {
                    Image(systemName: "circle")
                        .foregroundStyle(priorityColor(task.priority))
                        .font(.body)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Complete \(task.title)")
            }

            VStack(alignment: .leading, spacing: 1) {
                Text(task.title)
                    .font(.subheadline)
                    .strikethrough(task.completed)
                    .opacity(task.completed ? 0.5 : 1)
                    .lineLimit(1)

                if showProject, let project = task.project {
                    Text("# \(project)")
                        .font(.caption2)
                        .foregroundStyle(widgetBrandColor)
                        .lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(rowAccessibilityLabel)

            Spacer()

            if let dateLabel = task.dateLabel ?? task.due {
                Text(dateLabel)
                    .font(.caption2.weight(dateLabel == "Overdue" ? .semibold : .regular))
                    .foregroundStyle(dateLabel == "Overdue" ? widgetOverdueColor : .secondary)
                    .accessibilityLabel(dateLabel == "Overdue" ? "Overdue" : "Due \(dateLabel)")
            }
        }
    }

    private var rowAccessibilityLabel: String {
        if let project = task.project {
            return "\(task.title), project \(project)"
        }
        return task.title
    }
}

private struct MediumWidgetView: View {
    let data: FacetWidgetDay

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text("Today")
                    .font(.headline)
                    .foregroundStyle(widgetBrandColor)
                if data.stats.overdue > 0 {
                    Text("\(data.stats.overdue) overdue")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(widgetOverdueColor)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(widgetOverdueColor.opacity(0.12), in: .capsule)
                }
                Spacer()
                Text("\(data.stats.today)")
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("\(data.stats.today) due today")
                QuickAddHeaderLink()
            }
            .padding(.bottom, 2)

            if data.todayTasks.isEmpty {
                Spacer()
                HStack {
                    Spacer()
                    Text("All caught up!")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                Spacer()
            } else {
                ForEach(data.todayTasks.prefix(3)) { task in
                    TaskRowView(task: task, showProject: false)
                }
                Spacer(minLength: 0)
            }
        }
    }
}

private struct LargeWidgetView: View {
    let data: FacetWidgetDay

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                Text("Today")
                    .font(.headline)
                    .foregroundStyle(widgetBrandColor)
                Spacer()
                if data.stats.overdue > 0 {
                    Text("\(data.stats.overdue) overdue")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(widgetOverdueColor)
                        .accessibilityLabel("\(data.stats.overdue) overdue")
                }
                Text("\(data.stats.today) today")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("\(data.stats.today) due today")
                QuickAddHeaderLink()
            }
            .padding(.bottom, 4)

            if data.todayTasks.isEmpty {
                Spacer()
                HStack {
                    Spacer()
                    VStack(spacing: 8) {
                        ZStack {
                            Circle()
                                .fill(widgetBrandPillColor)
                                .frame(width: 44, height: 44)
                            Image(systemName: "checkmark.seal.fill")
                                .font(.title2)
                                .foregroundStyle(widgetSuccessColor)
                        }
                        Text("All caught up!")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                }
                Spacer()
            } else {
                let rows = Array(data.todayTasks.prefix(7))
                ForEach(rows) { task in
                    TaskRowView(task: task, showProject: true)
                    if task.id != rows.last?.id {
                        Divider()
                    }
                }
                Spacer(minLength: 0)
            }
        }
    }
}

private struct AccessoryRectangularWidgetView: View {
    let data: FacetWidgetDay

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle")
                    .font(.caption2.weight(.semibold))
                Text(headerTitle)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .widgetAccentable()

            if data.todayTasks.isEmpty {
                Text("All clear for today")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else {
                ForEach(data.todayTasks.prefix(2)) { task in
                    HStack(spacing: 4) {
                        Image(systemName: task.completed ? "checkmark.circle.fill" : "circle")
                            .font(.caption2)
                        Text(task.title)
                            .font(.caption2)
                            .strikethrough(task.completed)
                            .lineLimit(1)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(lockScreenAccessibilityLabel)
    }

    private var headerTitle: String {
        if data.stats.overdue > 0 {
            return "Today · \(data.stats.today) (\(data.stats.overdue) overdue)"
        }
        return "Today · \(data.stats.today)"
    }

    private var lockScreenAccessibilityLabel: String {
        let topTitles = data.todayTasks.prefix(2).map(\.title).joined(separator: ", ")
        if topTitles.isEmpty {
            return "Facet Today. All clear for today."
        }
        return "Facet \(headerTitle). \(topTitles)"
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
        .description("View and complete tasks scheduled for today or overdue in Facet.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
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
                    .foregroundStyle(widgetBrandColor)
                Text("Open Facet to refresh")
                    .font(.caption)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Facet widget data needs refresh. Open Facet to update.")
        } else if family == .accessoryRectangular {
            AccessoryRectangularWidgetView(data: entry.data)
        } else if family == .systemSmall {
            SmallWidgetView(data: entry.data)
        } else if family == .systemLarge {
            LargeWidgetView(data: entry.data)
        } else {
            MediumWidgetView(data: entry.data)
        }
    }
}
