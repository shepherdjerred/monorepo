import Charts
import SwiftUI

struct TrendSeries {
    let name: String
    let readings: [(Date, Double?)]

    func segments(maxGap: TimeInterval) -> [[Point]] {
        var segments: [[Point]] = []
        var active: [Point] = []
        for (date, value) in readings {
            let finite = value.flatMap { $0.isFinite ? $0 : nil }
            let discontinuity =
                active.last.map { date.timeIntervalSince($0.date) > maxGap } ?? false
            if finite == nil || discontinuity, !active.isEmpty {
                segments.append(active)
                active = []
            }
            if let finite { active.append(Point(date: date, value: finite)) }
        }
        if !active.isEmpty { segments.append(active) }
        return segments
    }

    struct Point: Identifiable {
        var id: Date { date }
        let date: Date
        let value: Double
    }
}

struct TrendChart: View {
    enum Scale {
        case percent, processCPU, bytes, rate, count, milliseconds

        func label(_ value: Double) -> String {
            switch self {
            case .percent, .processCPU: Display.percent(value)
            case .bytes: Display.bytes(value)
            case .rate: Display.rate(value)
            case .count: Display.number(value)
            case .milliseconds: "\(Display.number(value)) ms"
            }
        }
    }

    let title: String
    let series: [TrendSeries]
    let scale: Scale
    let maxGap: TimeInterval
    var domain: ClosedRange<Date>?
    var selection: Binding<Date?>?
    var height: CGFloat = 148
    @State private var localSelection: Date?
    @FocusState private var focused: Bool

    private var cursor: Binding<Date?> { selection ?? $localSelection }
    private var dates: [Date] {
        Set(series.flatMap { $0.readings.map(\.0) })
            .filter { domain?.contains($0) ?? true }.sorted()
    }

    var body: some View {
        let timestamps = dates
        let selectedDate = cursor.wrappedValue.flatMap { selected in
            let nearest = timestamps.min {
                abs($0.timeIntervalSince(selected)) < abs($1.timeIntervalSince(selected))
            }
            return nearest.flatMap {
                abs($0.timeIntervalSince(selected)) <= maxGap / 2 ? $0 : nil
            }
        }
        let values = series.flatMap { $0.readings.compactMap(\.1).filter(\.isFinite) }
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline.weight(.semibold))
            if values.isEmpty {
                Text("Waiting for samples")
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: height)
            } else {
                chart(timestamps, selectedDate: selectedDate, maximum: values.max() ?? 1)
                if let selectedDate {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(selectedDate.formatted(date: .abbreviated, time: .standard))
                            .fontWeight(.medium)
                        Text(readout(at: selectedDate)).foregroundStyle(.secondary)
                    }
                    .font(.caption.monospacedDigit())
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .padding(13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.27), in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(focused ? Color.accentColor : .primary.opacity(0.09))
                .allowsHitTesting(false)
        }
    }

    private func chart(_ timestamps: [Date], selectedDate: Date?, maximum: Double) -> some View {
        let yMax = scale == .percent ? 100 : max(1, maximum * 1.05)
        let latest = timestamps.last ?? Date.now
        let earliest = timestamps.first ?? latest.addingTimeInterval(-60)
        let start = earliest == latest ? earliest.addingTimeInterval(-30) : earliest
        let end = earliest == latest ? latest.addingTimeInterval(30) : latest
        let xDomain = domain ?? (start...end)
        return chartPlot(selectedDate: selectedDate)
            .chartLegend(series.count > 1 ? .visible : .hidden)
            .chartXScale(domain: xDomain)
            .chartYScale(domain: 0...yMax)
            .chartXSelection(value: cursor)
            .chartYAxis {
                AxisMarks(values: .automatic(desiredCount: 3)) { value in
                    AxisGridLine()
                    AxisValueLabel {
                        if let number = value.as(Double.self) { Text(scale.label(number)) }
                    }
                }
            }
            .frame(height: height)
            .focusable()
            .focused($focused)
            .onKeyPress(.leftArrow) {
                step(-1, timestamps: timestamps)
                return .handled
            }
            .onKeyPress(.rightArrow) {
                step(1, timestamps: timestamps)
                return .handled
            }
            .accessibilityLabel("\(title) history")
            .accessibilityValue(selectedDate.map { readout(at: $0) } ?? "No sample selected")
            .accessibilityHint("Use left and right arrow keys to inspect samples")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: step(1, timestamps: timestamps)
                case .decrement: step(-1, timestamps: timestamps)
                @unknown default: break
                }
            }
    }

    private func chartPlot(selectedDate: Date?) -> some View {
        Chart {
            ForEach(Array(series.enumerated()), id: \.offset) { idx, line in
                ForEach(Array(line.segments(maxGap: maxGap).enumerated()), id: \.offset) {
                    segIdx, seg in
                    ForEach(seg) { pt in
                        LineMark(
                            x: .value("Time", pt.date), y: .value(title, pt.value),
                            series: .value("Segment", "\(idx)-\(segIdx)")
                        )
                        .foregroundStyle(by: .value("Metric", line.name))
                        if seg.count == 1 || pt.date == selectedDate {
                            PointMark(x: .value("Time", pt.date), y: .value(title, pt.value))
                                .foregroundStyle(by: .value("Metric", line.name))
                                .symbolSize(19)
                        }
                    }
                }
            }
            if let selectedDate {
                RuleMark(x: .value("Selected time", selectedDate))
                    .foregroundStyle(.secondary.opacity(0.65))
            }
        }
    }

    private func step(_ direction: Int, timestamps: [Date]) {
        guard let first = timestamps.first, let last = timestamps.last else { return }
        guard let date = cursor.wrappedValue else {
            cursor.wrappedValue = last
            return
        }
        cursor.wrappedValue =
            direction < 0
            ? timestamps.last(where: { $0 < date }) ?? first
            : timestamps.first(where: { $0 > date }) ?? last
    }

    private func readout(at date: Date) -> String {
        series.map { line in
            let value = line.readings.first { $0.0 == date }?.1
            return "\(line.name) \(value.map(scale.label) ?? "Unavailable")"
        }.joined(separator: "  ·  ")
    }
}

struct Sparkline: View {
    let series: [TrendSeries]
    var maxGap: TimeInterval = 65
    var domain: ClosedRange<Date>?
    var tint: Color?
    var yMaximum: Double = 100

    @ViewBuilder var body: some View {
        if let domain {
            plot.chartXScale(domain: domain)
        } else {
            plot
        }
    }

    private var plot: some View {
        Chart {
            ForEach(Array(series.enumerated()), id: \.offset) { lineIndex, line in
                ForEach(Array(line.segments(maxGap: maxGap).enumerated()), id: \.offset) {
                    segmentIndex, segment in
                    ForEach(segment) { point in
                        LineMark(
                            x: .value("Time", point.date), y: .value("Usage", point.value),
                            series: .value("Segment", "\(lineIndex)-\(segmentIndex)")
                        )
                        .foregroundStyle(by: .value("Metric", line.name))
                        if segment.count == 1 {
                            PointMark(
                                x: .value("Time", point.date), y: .value("Usage", point.value)
                            )
                            .foregroundStyle(by: .value("Metric", line.name))
                            .symbolSize(10)
                        }
                    }
                }
            }
        }
        .chartForegroundStyleScale(range: tint.map { [$0] } ?? [.blue, .indigo, .teal, .purple])
        .chartYScale(domain: 0...max(1, yMaximum))
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        .accessibilityHidden(true)
    }
}
