import Foundation
import OSLog
import SwiftUI
import TaskNotesKit
import WidgetKit

private let watchComplicationBrand = Color(
    .sRGB,
    red: FacetDesignTokens.dark.brand.red,
    green: FacetDesignTokens.dark.brand.green,
    blue: FacetDesignTokens.dark.brand.blue,
    opacity: FacetDesignTokens.dark.brand.alpha
)

private let watchComplicationOverdue = Color(
    .sRGB,
    red: FacetDesignTokens.dark.dueDate.overdue.red,
    green: FacetDesignTokens.dark.dueDate.overdue.green,
    blue: FacetDesignTokens.dark.dueDate.overdue.blue,
    opacity: FacetDesignTokens.dark.dueDate.overdue.alpha
)

internal struct FacetWatchComplicationEntry: TimelineEntry {
    let date: Date
    let data: FacetWidgetDay
    let isStale: Bool
}

internal struct FacetWatchComplicationProvider: TimelineProvider {
    private static let logger = Logger(subsystem: "red.sjer.facet", category: "WatchComplication")
    private static let appGroupIdentifier = "group.com.tasksforobsidian"

    func placeholder(in context: Context) -> FacetWatchComplicationEntry {
        FacetWatchComplicationEntry(date: .now, data: Self.placeholderDay, isStale: false)
    }

    func getSnapshot(
        in context: Context,
        completion: @escaping (FacetWatchComplicationEntry) -> Void
    ) {
        let now = Date.now
        if context.isPreview {
            completion(
                FacetWatchComplicationEntry(date: now, data: Self.placeholderDay, isStale: false)
            )
            return
        }
        let projection = loadEnvelope()?.projection(for: now)
        completion(
            FacetWatchComplicationEntry(
                date: now,
                data: projection ?? Self.emptyDay,
                isStale: projection == nil
            )
        )
    }

    func getTimeline(
        in context: Context,
        completion: @escaping (Timeline<FacetWatchComplicationEntry>) -> Void
    ) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let now = Date.now

        guard let envelope = loadEnvelope() else {
            let entry = FacetWatchComplicationEntry(date: now, data: Self.emptyDay, isStale: true)
            let nextRefresh = calendar.date(byAdding: .minute, value: 30, to: now) ?? now
            completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
            return
        }

        let start = calendar.startOfDay(for: now)
        var entries: [FacetWatchComplicationEntry] = []
        for offset in 0...32 {
            guard let day = calendar.date(byAdding: .day, value: offset, to: start) else {
                break
            }
            let entryDate = offset == 0 ? now : day
            guard let data = envelope.projection(for: day, timeZone: calendar.timeZone) else {
                let stale = FacetWatchComplicationEntry(
                    date: entryDate,
                    data: Self.emptyDay,
                    isStale: true
                )
                if offset == 0 {
                    let nextRefresh = calendar.date(byAdding: .minute, value: 30, to: now) ?? now
                    completion(Timeline(entries: [stale], policy: .after(nextRefresh)))
                    return
                }
                entries.append(stale)
                break
            }
            entries.append(
                FacetWatchComplicationEntry(date: entryDate, data: data, isStale: false)
            )
        }
        completion(Timeline(entries: entries, policy: .atEnd))
    }

    private func loadEnvelope() -> FacetWidgetEnvelope? {
        let groupURL = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier
        )
        let store = FacetWatchSnapshotStore(
            directory: groupURL,
            suiteName: Self.appGroupIdentifier
        )
        do {
            return try store.loadEnvelope()
        } catch {
            Self.logger.error(
                "Watch complication envelope load failed: \(error.localizedDescription, privacy: .public)"
            )
            return nil
        }
    }

    private static var emptyDay: FacetWidgetDay {
        FacetWidgetDay(
            todayTasks: [],
            stats: FacetWidgetStats(total: 0, overdue: 0, today: 0)
        )
    }

    private static var placeholderDay: FacetWidgetDay {
        FacetWidgetDay(
            todayTasks: [
                FacetWidgetTask(
                    id: "sample-1",
                    title: "Review design proof",
                    priority: "P2",
                    completed: false,
                    due: nil,
                    dateLabel: "Today",
                    project: "Studio"
                ),
                FacetWidgetTask(
                    id: "sample-2",
                    title: "Buy groceries",
                    priority: "P3",
                    completed: false,
                    due: nil,
                    dateLabel: "Today",
                    project: "Home"
                ),
            ],
            stats: FacetWidgetStats(total: 6, overdue: 1, today: 2)
        )
    }
}

internal struct FacetWatchComplication: Widget {
    let kind = "FacetWatchComplication"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: FacetWatchComplicationProvider()) { entry in
            FacetWatchComplicationEntryView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Facet Today")
        .description("Today count, overdue badge, and next task from Facet.")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryCorner])
    }
}

private struct FacetWatchComplicationEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: FacetWatchComplicationEntry

    private var openActionableCount: UInt64 {
        entry.data.stats.today + entry.data.stats.overdue
    }

    private var nextOpenTask: FacetWidgetTask? {
        entry.data.todayTasks.first(where: { !$0.completed })
    }

    var body: some View {
        switch family {
        case .accessoryCircular:
            circularView
        case .accessoryCorner:
            cornerView
        case .accessoryRectangular:
            rectangularView
        case .accessoryInline:
            inlineFallbackView
        @unknown default:
            rectangularView
        }
    }

    private var circularView: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 1) {
                Text("\(openActionableCount)")
                    .font(.system(.title3, design: .rounded).weight(.bold).monospacedDigit())
                    .foregroundStyle(
                        entry.data.stats.overdue > 0
                            ? watchComplicationOverdue : watchComplicationBrand
                    )
                    .widgetAccentable()
                Text(entry.data.stats.overdue > 0 ? "DUE" : "TODAY")
                    .font(.system(size: 8, weight: .semibold, design: .rounded))
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(summaryAccessibilityLabel)
    }

    private var cornerView: some View {
        Text("\(openActionableCount)")
            .font(.system(.title3, design: .rounded).weight(.bold).monospacedDigit())
            .foregroundStyle(
                entry.data.stats.overdue > 0 ? watchComplicationOverdue : watchComplicationBrand
            )
            .widgetAccentable()
            .widgetCurvesContent()
            .widgetLabel {
                if entry.data.stats.overdue > 0 {
                    Text("\(entry.data.stats.overdue) overdue")
                        .foregroundStyle(watchComplicationOverdue)
                } else if let next = nextOpenTask {
                    Text(next.title)
                } else {
                    Text("All clear")
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(summaryAccessibilityLabel)
    }

    private var rectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(watchComplicationBrand)
                Text(rectangularHeader)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .widgetAccentable()

            if entry.isStale {
                Text("Open Facet on iPhone")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else if let next = nextOpenTask {
                ForEach(entry.data.todayTasks.filter { !$0.completed }.prefix(2)) { task in
                    HStack(spacing: 4) {
                        Image(systemName: "circle")
                            .font(.caption2)
                            .foregroundStyle(
                                task.dateLabel == "Overdue"
                                    ? watchComplicationOverdue : watchComplicationBrand
                            )
                        Text(task.title)
                            .font(.caption2)
                            .lineLimit(1)
                    }
                }
                if entry.data.todayTasks.filter({ !$0.completed }).count == 1,
                    let project = next.project
                {
                    Text("#\(project)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            } else {
                Text("All clear for today")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(summaryAccessibilityLabel)
    }

    private var inlineFallbackView: some View {
        Text(rectangularHeader)
            .accessibilityLabel(summaryAccessibilityLabel)
    }

    private var rectangularHeader: String {
        if entry.data.stats.overdue > 0 {
            return "Today · \(entry.data.stats.today) (\(entry.data.stats.overdue) late)"
        }
        return "Today · \(entry.data.stats.today)"
    }

    private var summaryAccessibilityLabel: String {
        if entry.isStale {
            return "Facet Watch complication needs refresh. Open Facet on iPhone."
        }
        var parts = ["Facet Today, \(entry.data.stats.today) due today"]
        if entry.data.stats.overdue > 0 {
            parts.append("\(entry.data.stats.overdue) overdue")
        }
        if let next = nextOpenTask {
            parts.append("Next task: \(next.title)")
        } else {
            parts.append("All clear")
        }
        return parts.joined(separator: ". ")
    }
}
