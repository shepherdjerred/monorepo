import SwiftUI
import VitalsCore

private struct ProcessRowIdentity: Hashable {
    let pid: Int
    let startedAt: Date?
}

struct ProcessesView: View {
    let host: Host
    let fleet: Fleet
    let ranking: ActivityRanking
    @State private var search = ""
    @State private var selected: ProcessRowIdentity?
    @State private var sorting: [KeyPathComparator<Row>]
    @State private var ioMetric = IOMetric.total

    init(host: Host, fleet: Fleet, ranking: ActivityRanking = .cpu) {
        self.host = host
        self.fleet = fleet
        self.ranking = ranking
        _sorting = State(initialValue: Self.order(for: ranking))
    }

    private struct Row: Identifiable {
        let sample: ProcessSample

        var id: ProcessRowIdentity { ProcessRowIdentity(pid: pid, startedAt: sample.startedAt) }
        var pid: Int { sample.pid }
        var name: String { sample.name }
        var cpu: Double { sample.cpu ?? -1 }
        var memory: Double { sample.memory ?? -1 }
        var state: String { sample.state ?? "" }
        var threads: Int { sample.threads ?? -1 }
        var handles: Int { sample.handles ?? -1 }
        var read: Double { sample.read ?? -1 }
        var write: Double { sample.write ?? -1 }
        var totalIO: Double? {
            guard let readRate = sample.read, let writeRate = sample.write else { return nil }
            return readRate + writeRate
        }
        var io: Double { totalIO ?? -1 }
        var blocked: Int { state == "Blocked" ? 1 : 0 }
    }

    private enum IOMetric: CaseIterable {
        case total, read, write

        var title: String {
            switch self {
            case .total: "I/O total"
            case .read: "I/O read"
            case .write: "I/O write"
            }
        }

        var key: KeyPath<Row, Double> & Sendable {
            switch self {
            case .total: \.io
            case .read: \.read
            case .write: \.write
            }
        }
    }

    private var rows: [Row] {
        (fleet.processes[host] ?? []).filter {
            search.isEmpty || $0.name.localizedStandardContains(search)
                || String($0.pid).contains(search)
        }.map(Row.init).sorted(using: sorting + [KeyPathComparator(\Row.pid)])
    }

    var body: some View {
        let sampledAt = fleet.activitySampledAt[host]
        let error = fleet.inspectorErrors[host]
        let visibleRows = rows
        VStack(alignment: .leading, spacing: 12) {
            ActivityHeader(
                title: "Processes", sampledAt: sampledAt, error: error
            )
            HStack {
                ActivitySearch(placeholder: "Search by process name or PID", text: $search)
                Menu("Rank by", systemImage: "arrow.up.arrow.down") {
                    Button("CPU") { applyRanking(.cpu) }
                    Button("Resident memory") { applyRanking(.memory) }
                    if host == .windows {
                        ForEach(IOMetric.allCases, id: \.self) { metric in
                            Button(metric.title) {
                                ioMetric = metric
                                sorting = [KeyPathComparator(metric.key, order: .reverse)]
                            }
                        }
                        Button("Handles") { applyRanking(.handles) }
                    } else {
                        Button("Blocked processes") { applyRanking(.blocked) }
                    }
                }
                .fixedSize()
            }
            if host == .windows {
                Text("Process I/O includes file, network, and device activity.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else if sorting.first?.keyPath == \Row.blocked, let processes = fleet.processes[host]
            {
                let count = processes.lazy.filter { $0.state == "Blocked" }.count
                Text("\(count) blocked processes in this sample")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Table(visibleRows, selection: $selected, sortOrder: $sorting) {
                TableColumn("Process", value: \.name) { Text($0.name).help($0.name) }
                    .width(min: 110, ideal: 165)
                TableColumn("CPU", value: \.cpu) {
                    ActivityValue(Display.percent($0.sample.cpu))
                        .help(
                            host == .windows
                                ? "Share of all logical CPUs" : "100% is one logical CPU")
                }
                .width(min: 55, ideal: 65)
                TableColumn("Memory", value: \.memory) {
                    ActivityValue(Display.bytes($0.sample.memory))
                        .help("Resident memory")
                }
                .width(min: 68, ideal: 82)
                if host == .windows {
                    TableColumn(ioMetric.title, value: ioMetric.key) {
                        let value = $0[keyPath: ioMetric.key]
                        ActivityValue(Display.rate(value >= 0 ? value : nil))
                            .help(
                                "Read \(Display.rate($0.sample.read)) · Write \(Display.rate($0.sample.write))"
                            )
                    }
                    .width(min: 65, ideal: 85)
                    TableColumn("Handles", value: \.handles) {
                        ActivityValue(Display.count($0.sample.handles))
                    }
                    .width(min: 55, ideal: 65)
                } else {
                    TableColumn("State", value: \.blocked) {
                        Text($0.state.isEmpty ? "—" : $0.state)
                            .foregroundStyle($0.blocked == 1 ? Color.orange : Color.primary)
                    }
                    .width(min: 60, ideal: 85)
                }
                TableColumn("PID", value: \.pid) { ActivityValue(String($0.pid)) }
                    .width(min: 48, ideal: 56)
                TableColumn("Threads", value: \.threads) {
                    ActivityValue(Display.count($0.sample.threads))
                }
                .width(min: 55, ideal: 61)
            }
            .frame(minHeight: 220)
            .overlay {
                if visibleRows.isEmpty {
                    ActivityEmpty(
                        entity: "processes", received: sampledAt != nil, hasError: error != nil,
                        search: search)
                }
            }
            if let selected, let process = visibleRows.first(where: { $0.id == selected })?.sample,
                let sampledAt
            {
                SelectedProcess(host: host, process: process, sampledAt: sampledAt, fleet: fleet)
                    .id(selected)
            }
            TrackedProcesses(host: host, fleet: fleet)
        }
        .onChange(of: ranking) { _, next in
            search = ""
            selected = nil
            applyRanking(next)
        }
    }

    private func applyRanking(_ ranking: ActivityRanking) {
        if ranking == .io { ioMetric = .total }
        sorting = Self.order(for: ranking)
    }

    private static func order(for ranking: ActivityRanking) -> [KeyPathComparator<Row>] {
        let first: KeyPathComparator<Row> =
            switch ranking {
            case .cpu: KeyPathComparator(\Row.cpu, order: .reverse)
            case .memory: KeyPathComparator(\Row.memory, order: .reverse)
            case .io: KeyPathComparator(\Row.io, order: .reverse)
            case .handles: KeyPathComparator(\Row.handles, order: .reverse)
            case .blocked: KeyPathComparator(\Row.blocked, order: .reverse)
            }
        return ranking == .blocked
            ? [first, KeyPathComparator(\Row.cpu, order: .reverse)] : [first]
    }
}

private struct SelectedProcess: View {
    let host: Host
    let process: ProcessSample
    let sampledAt: Date
    let fleet: Fleet
    @State private var lookup: Task<Void, Never>?
    @State private var descriptorText: String?
    @State private var loading = false

    var body: some View {
        GroupBox {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(process.name).font(.callout.weight(.semibold)).lineLimit(1)
                    Text("PID \(process.pid)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if host != .windows {
                    if let descriptorText { Text(descriptorText).foregroundStyle(.secondary) }
                    Button("Check File Descriptors") { checkDescriptors() }.disabled(loading)
                } else {
                    Text(
                        "Read \(Display.rate(process.read)) · Write \(Display.rate(process.write))"
                    )
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                }
                let identity = process.identity(on: host)
                let isTracked = identity.map(fleet.tracked.contains) ?? false
                Button(isTracked ? "Tracking" : "Track Process") {
                    fleet.track(process, on: host, sampledAt: sampledAt)
                }
                .disabled(identity == nil || isTracked)
                if identity == nil { Text("Start time unavailable").foregroundStyle(.secondary) }
            }
            .padding(4)
        }
        .onDisappear { lookup?.cancel() }
    }

    private func checkDescriptors() {
        loading = true
        descriptorText = nil
        lookup = Task {
            defer { loading = false }
            do {
                let count = try await fleet.fileDescriptors(process, on: host)
                descriptorText =
                    count.map { "\($0.formatted()) open descriptors" }
                    ?? "Descriptor count unavailable"
            } catch is CancellationError {
                return
            } catch {
                descriptorText = error.localizedDescription
            }
        }
    }
}

private struct TrackedProcesses: View {
    let host: Host
    let fleet: Fleet
    @State private var selected: TrackedProcess?
    @State private var expanded = false

    var body: some View {
        let tracked = fleet.tracked.filter { $0.host == host }
        Group {
            if !tracked.isEmpty {
                DisclosureGroup("Tracked processes · \(tracked.count)", isExpanded: $expanded) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Picker("Process", selection: $selected) {
                                    Text("Choose a process").tag(nil as TrackedProcess?)
                                    ForEach(tracked) { process in
                                        let suffix = fleet.ended.contains(process) ? " (ended)" : ""
                                        Text("\(process.name) · \(process.pid)\(suffix)")
                                            .tag(Optional(process))
                                    }
                                }
                                if let selected, tracked.contains(selected) {
                                    Button("Stop Tracking") {
                                        fleet.stopTracking(selected)
                                        self.selected = nil
                                    }
                                }
                            }
                            if let selected, tracked.contains(selected) {
                                charts(fleet.processHistory[selected] ?? [])
                            }
                        }
                        .padding(.top, 8)
                    }
                    .frame(maxHeight: 300)
                }
            }
        }
        .onChange(of: tracked, initial: true) { previous, current in
            if let added = current.last(where: { !previous.contains($0) }) {
                selected = added
                expanded = true
            } else {
                if let selected, current.contains(selected) { return }
                selected = current.last
            }
        }
    }

    @ViewBuilder private func charts(_ points: [ProcessPoint]) -> some View {
        VStack(spacing: 10) {
            HStack {
                trend("CPU", points, \.cpu, scale: .processCPU)
                trend("Resident memory", points, \.memory, scale: .bytes)
            }
            if host == .windows {
                HStack {
                    TrendChart(
                        title: "Process I/O",
                        series: [
                            series("Read", points, \.read), series("Write", points, \.write),
                        ], scale: .rate, maxGap: 60)
                    let handleReadings = points.map {
                        ($0.sampledAt, $0.process.handles.map(Double.init))
                    }
                    TrendChart(
                        title: "Handles",
                        series: [TrendSeries(name: "Handles", readings: handleReadings)],
                        scale: .count, maxGap: 60)
                }
            }
        }
    }

    private func trend(
        _ title: String, _ points: [ProcessPoint], _ key: KeyPath<ProcessSample, Double?>,
        scale: TrendChart.Scale
    ) -> some View {
        TrendChart(title: title, series: [series(title, points, key)], scale: scale, maxGap: 60)
    }

    private func series(
        _ name: String, _ points: [ProcessPoint], _ key: KeyPath<ProcessSample, Double?>
    ) -> TrendSeries {
        TrendSeries(name: name, readings: points.map { ($0.sampledAt, $0.process[keyPath: key]) })
    }
}
