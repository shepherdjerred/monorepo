import SwiftUI
import VitalsCore

@MainActor
struct DashboardPlots {
    let history: [HistoryPoint]
    let diagnostics: [DiagnosticPoint]
    let domain: ClosedRange<Date>
    let maxGap: TimeInterval
    let cursor: Binding<Date?>

    func hostSeries(_ name: String, _ measurement: KeyPath<HistoryPoint, Double?>) -> TrendSeries {
        TrendSeries(
            name: name,
            readings: history.filter { domain.contains($0.sampledAt) }.map {
                ($0.sampledAt, $0[keyPath: measurement])
            }
        )
    }

    func diagnosticSeries(
        _ name: String, _ measurement: (DiagnosticPoint) -> Double?
    ) -> TrendSeries {
        TrendSeries(
            name: name,
            readings: diagnostics.filter { domain.contains($0.sampledAt) }.map {
                ($0.sampledAt, measurement($0))
            }
        )
    }

    func hostChart(
        _ title: String, series: [TrendSeries], scale: TrendChart.Scale
    ) -> some View {
        chart(title, series: series, scale: scale, gap: maxGap)
    }

    func diagnosticChart(
        _ title: String, series: [TrendSeries], scale: TrendChart.Scale
    ) -> some View {
        chart(title, series: series, scale: scale, gap: 65)
    }

    @ViewBuilder func factChart(
        _ title: String, names: [String], scale: TrendChart.Scale
    ) -> some View {
        let series = names.map { name in
            diagnosticSeries(name) { $0.facts.first { $0.name == name }?.value }
        }
        .filter(\.hasReadings)
        if !series.isEmpty {
            diagnosticChart(title, series: series, scale: scale)
        }
    }

    private func chart(
        _ title: String, series: [TrendSeries], scale: TrendChart.Scale, gap: TimeInterval
    ) -> some View {
        TrendChart(
            title: title, series: series, scale: scale, maxGap: gap,
            domain: domain, selection: cursor, height: 170
        )
    }
}

extension TrendSeries {
    var hasReadings: Bool {
        readings.contains { _, value in value?.isFinite == true }
    }
}

struct DashboardFacts: View {
    let facts: [Fact]
    let matching: Set<String>

    var body: some View {
        let visible = facts.filter { matching.contains($0.name) }
        if !visible.isEmpty {
            VStack(alignment: .leading, spacing: 11) {
                Text("Latest readings").font(.headline)
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 155), spacing: 14)], alignment: .leading,
                    spacing: 13
                ) {
                    ForEach(visible, id: \.name) { fact in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(fact.name).font(.caption).foregroundStyle(.secondary)
                            Text(Display.fact(fact)).font(.body.weight(.medium)).monospacedDigit()
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(15)
            .dashboardPanel()
        }
    }
}
