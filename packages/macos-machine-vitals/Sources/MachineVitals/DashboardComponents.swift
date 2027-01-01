import SwiftUI
import VitalsCore

enum DashboardSection: String, CaseIterable, Identifiable {
    case overview = "Overview"
    case cpu = "CPU"
    case memory = "Memory"
    case storage = "Storage"
    case network = "Network"
    case activity = "Activity"

    var id: Self { self }

    func label(for host: Host) -> String {
        self == .activity ? (host.usesPrometheus ? "Workloads" : "Processes") : rawValue
    }

    var symbol: String {
        switch self {
        case .overview: "rectangle.grid.2x2"
        case .cpu: "cpu"
        case .memory: "memorychip"
        case .storage: "internaldrive"
        case .network: "network"
        case .activity: "list.bullet"
        }
    }

    var tint: Color {
        switch self {
        case .cpu: .blue
        case .memory: .indigo
        case .storage: .purple
        case .network: .teal
        case .overview, .activity: .accentColor
        }
    }
}

enum HistorySpan: Int, CaseIterable, Identifiable {
    case quarterHour = 15
    case hour = 60
    case sixHours = 360
    case day = 1440

    var id: Self { self }

    var title: String {
        switch self {
        case .quarterHour: "15 min"
        case .hour: "1 hour"
        case .sixHours: "6 hours"
        case .day: "24 hours"
        }
    }

    func domain(ending now: Date) -> ClosedRange<Date> {
        now.addingTimeInterval(-Double(rawValue) * 60)...now
    }
}

enum DashboardResource: Hashable {
    case volume(String)
    case disk(String)
    case interface(String)
}

extension Host {
    var historyMaxGap: TimeInterval { usesPrometheus ? 340 : 65 }

    var machineSymbol: String {
        switch self {
        case .macbook: "laptopcomputer"
        case .karpathy, .jobs: "macmini"
        case .windows: "desktopcomputer"
        case .torvalds, .liskov: "server.rack"
        }
    }

    var sourceLabel: String {
        switch self {
        case .macbook: "Local"
        case .karpathy, .jobs: "SSH"
        case .windows: "SSH via Karpathy"
        case .torvalds, .liskov: "Prometheus"
        }
    }
}

extension View {
    func dashboardPanel() -> some View {
        self
            .background(.background, in: .rect(cornerRadius: 14))
            .overlay {
                RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(.quaternary, lineWidth: 1)
                    .allowsHitTesting(false)
            }
    }
}

struct DashboardHealth: View {
    let finding: Finding?
    var showsText = true

    var body: some View {
        Group {
            if showsText {
                Label {
                    Text(finding?.title ?? "Healthy")
                } icon: {
                    Image(systemName: symbol).foregroundStyle(tint)
                }
            } else {
                Image(systemName: symbol).foregroundStyle(tint)
            }
        }
        .accessibilityLabel(finding?.title ?? "Healthy")
    }

    private var symbol: String {
        switch finding?.kind {
        case nil: "checkmark.circle.fill"
        case .some(.waiting): "clock"
        case .some(.unavailable): "exclamationmark.circle.fill"
        case .some(.stale): "clock.badge.exclamationmark"
        case .some(.partial): "exclamationmark.circle"
        case .some: "exclamationmark.triangle.fill"
        }
    }

    private var tint: Color {
        switch finding?.kind {
        case nil: .green
        case .some(.waiting): .secondary
        case .some(.unavailable): .red
        case .some: finding?.severity == .notice ? .secondary : .orange
        }
    }
}

struct FleetDashboard: View {
    let fleet: Fleet
    let now: Date
    let select: (Host) -> Void

    var body: some View {
        let flagged = Host.allCases.filter { !fleet.findings(for: $0, at: now).isEmpty }.count
        let attention = flagged == 1 ? "needs attention" : "need attention"
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(alignment: .bottom) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Fleet").font(.largeTitle.weight(.semibold))
                        Text(
                            flagged == 0
                                ? "All six machines reporting normally"
                                : "\(flagged) of \(Host.allCases.count) machines \(attention)"
                        )
                        .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button {
                        Task { await fleet.refresh() }
                    } label: {
                        Label("Refresh", systemImage: "arrow.clockwise")
                    }
                    .disabled(fleet.isRefreshing)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 236), spacing: 14)], spacing: 14) {
                    ForEach(Host.allCases) { host in
                        Button {
                            select(host)
                        } label: {
                            card(host)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Open machine dashboard")
                    }
                }
            }
            .padding(24)
            .frame(maxWidth: 1250)
            .frame(maxWidth: .infinity)
        }
    }

    private func card(_ host: Host) -> some View {
        let status = fleet.statuses[host]
        let finding = Finding.primary(in: fleet.findings(for: host, at: now))
        let history = fleet.recentHistory[host] ?? []
        let sample = status?.sample
        let point = sample?.historyPoint
        let free = sample?.fullestVolume.map { $0.capacity.total - $0.capacity.used }
        return VStack(alignment: .leading, spacing: 12) {
            cardHeader(host: host, sampledAt: sample?.sampledAt)
            Divider()
            fleetTrend(
                FleetTrendSpec(
                    label: "CPU", value: sample?.cpu, history: history,
                    measurement: \.cpu, maxGap: host.historyMaxGap,
                    tint: DashboardSection.cpu.tint))
            fleetTrend(
                FleetTrendSpec(
                    label: "Memory", value: sample?.memory?.percent, history: history,
                    measurement: \.memory, maxGap: host.historyMaxGap,
                    tint: DashboardSection.memory.tint))
            HStack(spacing: 12) {
                Label("\(Display.compactBytes(free)) free", systemImage: "internaldrive")
                Spacer(minLength: 0)
                Label(Display.rate(point?.receive), systemImage: "arrow.down")
                    .accessibilityLabel("Receive \(Display.rate(point?.receive))")
            }
            .font(.caption2.monospacedDigit())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            DashboardHealth(finding: finding)
                .font(.caption.weight(.medium))
                .lineLimit(2)
        }
        .padding(15)
        .dashboardPanel()
        .contentShape(.rect(cornerRadius: 14))
        .accessibilityElement(children: .combine)
    }

    private func cardHeader(host: Host, sampledAt: Date?) -> some View {
        HStack(spacing: 9) {
            Image(systemName: host.machineSymbol)
                .font(.title3.weight(.medium))
                .foregroundStyle(.secondary)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(host.name).font(.headline)
                Text(sampledAt.map { Display.age($0, now: now) } ?? "No sample yet")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary).accessibilityHidden(true)
        }
    }

    private struct FleetTrendSpec {
        let label: String
        let value: Double?
        let history: [HistoryPoint]
        let measurement: KeyPath<HistoryPoint, Double?>
        let maxGap: TimeInterval
        let tint: Color
    }

    private func fleetTrend(_ spec: FleetTrendSpec) -> some View {
        HStack {
            Text(spec.label).foregroundStyle(.secondary)
            Sparkline(
                series: [
                    TrendSeries(
                        name: spec.label,
                        readings: spec.history.map { ($0.sampledAt, $0[keyPath: spec.measurement]) }
                    )
                ],
                maxGap: spec.maxGap, domain: HistorySpan.quarterHour.domain(ending: now),
                tint: spec.tint
            )
            .frame(height: 25)
            .padding(.horizontal, 4)
            Text(Display.percent(spec.value)).fontWeight(.medium).monospacedDigit()
                .frame(minWidth: 54, alignment: .trailing)
        }
        .font(.caption)
    }
}

struct ActivityValue: View {
    let value: String

    init(_ value: String) { self.value = value }

    var body: some View {
        Text(value)
            .monospacedDigit()
            .foregroundStyle(value == "—" ? Color.secondary : Color.primary)
    }
}

struct ActivityEmpty: View {
    let entity: String
    let received: Bool
    let hasError: Bool
    let search: String

    var body: some View {
        if !received && !hasError {
            ProgressView("Collecting \(entity)…")
        } else {
            ContentUnavailableView(
                search.isEmpty ? "No \(entity) available" : "No matching \(entity)",
                systemImage: search.isEmpty ? "list.bullet" : "magnifyingglass"
            )
        }
    }
}
