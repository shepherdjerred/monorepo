import ActivityKit
import SwiftUI
import WidgetKit

@main
struct IrisActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: IrisActivityAttributes.self) { context in
            IrisActivityView(context: context)
                .widgetURL(context.attributes.destination)
        } dynamicIsland: { context in
            let status = context.state.status
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text("Iris").font(.headline)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Label(status.title, systemImage: status.symbol)
                        .labelStyle(.titleAndIcon)
                }
            } compactLeading: {
                Text("Iris")
                    .font(.caption.weight(.semibold))
            } compactTrailing: {
                Image(systemName: status.symbol)
                    .accessibilityLabel(status.title)
            } minimal: {
                Image(systemName: status.symbol)
                    .accessibilityLabel(status.title)
            }
            .widgetURL(context.attributes.destination)
        }
        .supplementalActivityFamilies([.small, .medium])
    }
}

private struct IrisActivityView: View {
    let context: ActivityViewContext<IrisActivityAttributes>
    @Environment(\.activityFamily) private var family

    var body: some View {
        let status = context.state.status
        let title = context.isStale ? "Status unavailable" : status.title
        HStack(spacing: 12) {
            Image(systemName: context.isStale ? "clock" : status.symbol)
                .font(.title2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("Iris").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Text(title).font(.headline)
            }
            Spacer(minLength: 0)
        }
        .padding(family == .small ? 0 : 16)
    }
}

extension IrisActivityAttributes.Status {
    fileprivate var title: LocalizedStringKey {
        switch self {
        case .running: "Running"
        case .needsAttention: "Needs you"
        case .done: "Done"
        case .failed: "Failed"
        }
    }

    fileprivate var symbol: String {
        switch self {
        case .running: "waveform"
        case .needsAttention: "bell.badge"
        case .done: "checkmark.circle"
        case .failed: "exclamationmark.circle"
        }
    }
}
