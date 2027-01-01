import SwiftUI
import VitalsCore

struct MachineDashboard: View {
    let fleet: Fleet
    let host: Host
    let now: Date
    @Binding var section: DashboardSection
    @Binding var resource: DashboardResource?
    let ranking: ActivityRanking
    let open: (FindingDestination) -> Void

    @State private var span = HistorySpan.quarterHour
    @State private var cursor: Date?

    private var sample: HostSample? { fleet.statuses[host]?.sample }

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            header
            Picker("Dashboard section", selection: $section) {
                ForEach(DashboardSection.allCases) { section in
                    Text(section.label(for: host)).tag(section)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            if section == .activity {
                if host.usesPrometheus {
                    WorkloadsView(host: host, fleet: fleet, ranking: ranking)
                } else {
                    ProcessesView(host: host, fleet: fleet, ranking: ranking)
                }
            } else {
                content
            }

            if let error = fleet.backfillErrors[host], section != .activity {
                Label(error, systemImage: "clock.badge.exclamationmark")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(22)
        .onChange(of: span) { _, _ in cursor = nil }
        .onChange(of: section) { _, _ in cursor = nil }
        .onChange(of: resource) { _, _ in cursor = nil }
    }

    private var header: some View {
        let findings = fleet.findings(for: host, at: now)
        return HStack(spacing: 13) {
            Image(systemName: host.machineSymbol)
                .font(.title.weight(.medium))
                .frame(width: 52, height: 52)
                .foregroundStyle(Color.accentColor)
                .background(Color.accentColor.opacity(0.12), in: .rect(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(host.name).font(.largeTitle.weight(.semibold))
                HStack(spacing: 7) {
                    Text(host.sourceLabel)
                    if let sample {
                        Text("·").accessibilityHidden(true)
                        Text("Sample \(Display.age(sample.sampledAt, now: now))")
                        if let bootedAt = sample.bootedAt {
                            Text("·").accessibilityHidden(true)
                            Text(
                                "Up \(Display.duration(sample.sampledAt.timeIntervalSince(bootedAt)))"
                            )
                        }
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            Spacer()
            DashboardHealth(finding: Finding.primary(in: findings))
                .font(.subheadline.weight(.semibold))
                .lineLimit(2)
        }
    }

    private var content: some View {
        let plots = DashboardPlots(
            history: fleet.histories[host] ?? [],
            diagnostics: fleet.diagnosticHistories[host] ?? [],
            domain: span.domain(ending: now), maxGap: host.historyMaxGap,
            cursor: $cursor
        )
        return ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 17) {
                    if section != .overview {
                        Picker("History range", selection: $span) {
                            ForEach(HistorySpan.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .id(section)
                    }
                    switch section {
                    case .overview:
                        findingsPanel
                        summaryCards
                        DashboardFacts(
                            facts: sample?.facts ?? [],
                            matching: [
                                "CPU I/O wait", "Full I/O stalls", "Blocked tasks", "CPU run queue",
                                "Stuck processes", "Handles", "Open files",
                                "Allocated file handles", "Swap used",
                            ]
                        )
                    case .cpu:
                        cpu(plots)
                    case .memory:
                        memory(plots)
                    case .storage:
                        StorageDashboard(sample: sample, resource: $resource, plots: plots) {
                            open(.activity($0))
                        }
                    case .network:
                        NetworkDashboard(sample: sample, resource: $resource, plots: plots)
                    case .activity:
                        EmptyView()
                    }
                }
                .padding(.vertical, 2)
                .padding(.horizontal, 1)
            }
            .defaultScrollAnchor(.top)
            .onChange(of: resource) { _, _ in scroll.scrollTo(section, anchor: .top) }
        }
        .id(section)
    }

    @ViewBuilder private var findingsPanel: some View {
        let findings = fleet.findings(for: host, at: now)
        if !findings.isEmpty {
            VStack(alignment: .leading, spacing: 7) {
                Text("What stands out").font(.title3.weight(.semibold))
                ForEach(findings) { finding in
                    findingRow(finding)
                }
            }
        }
    }

    @ViewBuilder private func findingRow(_ finding: Finding) -> some View {
        if case .overview = finding.destination {
            findingContent(finding, linked: false)
        } else {
            Button {
                open(finding.destination)
            } label: {
                findingContent(finding, linked: true)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Open related diagnostics")
        }
    }

    private func findingContent(_ finding: Finding, linked: Bool) -> some View {
        HStack(alignment: .center, spacing: 10) {
            DashboardHealth(finding: finding, showsText: false)
                .font(.title3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(finding.title).font(.subheadline.weight(.semibold))
                Text(finding.evidence).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            if linked {
                Image(systemName: "chevron.right")
                    .font(.caption)
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(11)
        .dashboardPanel()
        .contentShape(.rect(cornerRadius: 14))
    }
}

extension MachineDashboard {
    private struct MetricCardSpec {
        let section: DashboardSection
        let value: String
        let detail: String
        let history: [HistoryPoint]
        let measurement: KeyPath<HistoryPoint, Double?>
        var chartMaximum: Double = 100
    }

    private var summaryCards: some View {
        let history = fleet.recentHistory[host] ?? []
        let point = sample?.historyPoint
        let memory = sample?.memory
        let volume = sample?.fullestVolume
        return LazyVGrid(
            columns: [GridItem(.flexible(), spacing: 13), GridItem(.flexible())], spacing: 13
        ) {
            metricCard(
                MetricCardSpec(
                    section: .cpu, value: Display.percent(point?.cpu),
                    detail: "Total host utilization", history: history, measurement: \.cpu)
            ) { open(.cpu) }
            metricCard(
                MetricCardSpec(
                    section: .memory, value: Display.percent(point?.memory),
                    detail: memory.map {
                        "\(Display.bytes($0.used)) used of \(Display.bytes($0.total))"
                    } ?? "Memory reading unavailable",
                    history: history, measurement: \.memory)
            ) { open(.memory) }
            metricCard(
                MetricCardSpec(
                    section: .storage,
                    value: Display.bytes(volume.map { $0.capacity.total - $0.capacity.used }),
                    detail: volume.map {
                        "\($0.name) · \(Display.percent($0.capacity.percent)) used"
                    } ?? "Volume reading unavailable",
                    history: history, measurement: \.disk)
            ) { open(.storage(volume: volume?.name, disk: nil)) }
            metricCard(
                MetricCardSpec(
                    section: .network, value: Display.rate(point?.receive),
                    detail: "Receiving · \(Display.rate(point?.send)) sending",
                    history: history, measurement: \.receive,
                    chartMaximum: max(1, history.compactMap(\.receive).max() ?? 0))
            ) { open(.network(interface: nil)) }
        }
    }

    private func metricCard(
        _ spec: MetricCardSpec,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Label(spec.section.rawValue, systemImage: spec.section.symbol)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(spec.section.tint)
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption)
                        .foregroundStyle(.tertiary).accessibilityHidden(true)
                }
                Text(spec.value).font(.system(size: 29, weight: .medium)).monospacedDigit()
                Text(spec.detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                Sparkline(
                    series: [
                        TrendSeries(
                            name: spec.section.rawValue,
                            readings: spec.history.map {
                                ($0.sampledAt, $0[keyPath: spec.measurement])
                            })
                    ],
                    maxGap: host.historyMaxGap, domain: HistorySpan.quarterHour.domain(ending: now),
                    tint: spec.section.tint,
                    yMaximum: spec.chartMaximum
                )
                .frame(height: 29)
            }
            .padding(15)
            .dashboardPanel()
            .contentShape(.rect(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Open \(spec.section.rawValue) details")
    }

    private func cpu(_ plots: DashboardPlots) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            plots.hostChart("Host CPU", series: [plots.hostSeries("CPU", \.cpu)], scale: .percent)
            plots.factChart(
                "CPU pressure and I/O wait", names: ["CPU pressure", "CPU I/O wait"],
                scale: .percent)
            plots.factChart(
                "Task states", names: ["Blocked tasks", "Stuck processes", "Runnable tasks"],
                scale: .count)
            DashboardFacts(
                facts: sample?.facts ?? [],
                matching: [
                    "Uptime", "CPU I/O wait", "CPU pressure", "Blocked tasks", "Stuck processes",
                    "Runnable tasks",
                    "Running processes", "CPU run queue", "Processes", "Threads",
                    "Load average (1 min)", "Load average (5 min)", "Load average (15 min)",
                    "Open files", "Open-file limit", "Allocated file handles", "File handle limit",
                    "Handles",
                ])
            HStack {
                Button {
                    open(.activity(.cpu))
                } label: {
                    Label(
                        host.usesPrometheus ? "CPU by workload" : "CPU by process",
                        systemImage: "arrow.up.right")
                }
                if host == .windows {
                    Button {
                        open(.activity(.handles))
                    } label: {
                        Label("Handles by process", systemImage: "arrow.up.right")
                    }
                }
                if !host.usesPrometheus && host != .windows {
                    Button {
                        open(.activity(.blocked))
                    } label: {
                        Label("Blocked processes", systemImage: "arrow.up.right")
                    }
                }
            }
        }
    }

    private func memory(_ plots: DashboardPlots) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            plots.hostChart(
                "Host memory", series: [plots.hostSeries("Used", \.memory)], scale: .percent)
            plots.factChart(
                "Memory pressure", names: ["Memory pressure", "Full memory stalls"], scale: .percent
            )
            plots.factChart(
                "Memory and swap",
                names: ["Swap used", "Page file used", "Wired memory", "Compressed memory"],
                scale: .bytes
            )
            DashboardFacts(
                facts: sample?.facts ?? [],
                matching: [
                    "Memory pressure", "Full memory stalls", "Wired memory", "Compressed memory",
                    "Swap used",
                    "Swap allocated", "Swap capacity", "Committed memory", "Memory commit limit",
                    "Page file used",
                    "Page file allocated",
                ])
            Button {
                open(.activity(.memory))
            } label: {
                Label(
                    host.usesPrometheus ? "Memory by workload" : "Memory by process",
                    systemImage: "arrow.up.right")
            }
        }
    }
}
