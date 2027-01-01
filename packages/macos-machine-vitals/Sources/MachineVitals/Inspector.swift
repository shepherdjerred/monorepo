import SwiftUI
import VitalsCore

struct Inspector: View {
    private enum Destination: Hashable {
        case fleet
        case machine(Host)

        var host: Host? {
            if case .machine(let host) = self { return host }
            return nil
        }
    }

    let fleet: Fleet
    @Binding var selection: Host?
    @State private var section = DashboardSection.overview
    @State private var resource: DashboardResource?
    @State private var ranking = ActivityRanking.cpu

    var body: some View {
        TimelineView(.periodic(from: .now, by: 5)) { context in
            NavigationSplitView {
                sidebar(now: context.date)
                    .navigationSplitViewColumnWidth(min: 153, ideal: 191, max: 230)
            } detail: {
                VStack(spacing: 0) {
                    if let host = selection {
                        MachineDashboard(
                            fleet: fleet, host: host, now: context.date, section: $section,
                            resource: $resource,
                            ranking: ranking, open: navigate
                        )
                        .id(host)
                    } else {
                        FleetDashboard(fleet: fleet, now: context.date) { selection = $0 }
                    }
                    if let error = fleet.historyError {
                        Divider()
                        Label(error, systemImage: "exclamationmark.circle")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .padding(10)
                    }
                }
                .background(Color(nsColor: .windowBackgroundColor))
            }
        }
        .frame(minWidth: 800, minHeight: 560)
        .onAppear {
            fleet.inspect(selection)
            fleet.showActivity(section == .activity ? selection : nil)
        }
        .onChange(of: selection) { _, host in
            section = .overview
            resource = nil
            ranking = .cpu
            fleet.showActivity(nil)
            fleet.inspect(host)
        }
        .onChange(of: section) { _, section in
            fleet.showActivity(section == .activity ? selection : nil)
        }
        .onDisappear {
            fleet.showActivity(nil)
            fleet.inspect(nil)
        }
    }

    private func sidebar(now: Date) -> some View {
        List(selection: sidebarSelection) {
            Label("Fleet", systemImage: "rectangle.grid.2x2")
                .tag(Destination.fleet)
            Section("Machines") {
                ForEach(Host.allCases) { host in
                    HStack {
                        Label(host.name, systemImage: host.machineSymbol)
                        Spacer()
                        DashboardHealth(
                            finding: Finding.primary(in: fleet.findings(for: host, at: now)),
                            showsText: false
                        )
                        .font(.caption)
                    }
                    .tag(Destination.machine(host))
                }
            }
        }
        .listStyle(.sidebar)
        .navigationTitle("Machine Vitals")
    }

    private var sidebarSelection: Binding<Destination?> {
        Binding(
            get: { selection.map(Destination.machine) ?? .fleet },
            set: { if let destination = $0 { selection = destination.host } }
        )
    }

    private func navigate(_ destination: FindingDestination) {
        switch destination {
        case .overview:
            section = .overview
        case .cpu:
            section = .cpu
        case .memory:
            section = .memory
        case .storage(let volume, let disk):
            resource = volume.map(DashboardResource.volume) ?? disk.map(DashboardResource.disk)
            section = .storage
        case .network(let interface):
            resource = interface.map(DashboardResource.interface)
            section = .network
        case .activity(let activityRanking):
            ranking = activityRanking
            section = .activity
        }
    }
}

struct WorkloadsView: View {
    let host: Host
    let fleet: Fleet
    let ranking: ActivityRanking
    @State private var search = ""
    @State private var sorting: [KeyPathComparator<Row>]

    init(host: Host, fleet: Fleet, ranking: ActivityRanking = .cpu) {
        self.host = host
        self.fleet = fleet
        self.ranking = ranking
        _sorting = State(initialValue: Self.order(for: ranking))
    }

    private struct Row: Identifiable {
        let workload: Workload

        var id: String { workload.id }
        var namespace: String { workload.namespace }
        var name: String { workload.name }
        var cpu: Double { workload.cpu ?? -1 }
        var memory: Double { workload.memory ?? -1 }
    }

    var body: some View {
        let sampledAt = fleet.activitySampledAt[host]
        let error = fleet.inspectorErrors[host]
        let visibleRows = rows
        VStack(alignment: .leading, spacing: 12) {
            ActivityHeader(title: "Kubernetes workloads", sampledAt: sampledAt, error: error)
            HStack {
                ActivitySearch(placeholder: "Search by pod or namespace", text: $search)
                Menu("Rank by", systemImage: "arrow.up.arrow.down") {
                    Button("CPU cores") { applyRanking(.cpu) }
                    Button("Memory working set") { applyRanking(.memory) }
                }
                .fixedSize()
            }
            Table(visibleRows, sortOrder: $sorting) {
                TableColumn("Pod", value: \.name) { Text($0.name).help($0.name) }
                    .width(min: 155, ideal: 295)
                TableColumn("Namespace", value: \.namespace) {
                    Text($0.namespace).help($0.namespace)
                }
                .width(min: 80, ideal: 120)
                TableColumn("CPU cores", value: \.cpu) {
                    ActivityValue(Display.number($0.workload.cpu))
                }
                .width(min: 70, ideal: 90)
                TableColumn("Working set", value: \.memory) {
                    ActivityValue(Display.bytes($0.workload.memory))
                }
                .width(min: 90, ideal: 140)
            }
            .frame(minHeight: 220)
            .overlay {
                if visibleRows.isEmpty {
                    ActivityEmpty(
                        entity: "workloads", received: sampledAt != nil, hasError: error != nil,
                        search: search)
                }
            }
        }
        .onChange(of: ranking) { _, next in
            search = ""
            applyRanking(next)
        }
    }

    private func applyRanking(_ ranking: ActivityRanking) {
        sorting = Self.order(for: ranking)
    }

    private static func order(for ranking: ActivityRanking) -> [KeyPathComparator<Row>] {
        [
            KeyPathComparator(ranking == .memory ? \Row.memory : \Row.cpu, order: .reverse)
        ]
    }

    private var rows: [Row] {
        (fleet.workloads[host] ?? []).filter {
            search.isEmpty || $0.name.localizedStandardContains(search)
                || $0.namespace.localizedStandardContains(search)
        }.map(Row.init).sorted(using: sorting + [KeyPathComparator(\Row.id)])
    }
}

struct ActivityHeader: View {
    let title: String
    let sampledAt: Date?
    let error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.title2.weight(.semibold))
                Spacer()
                if let sampledAt {
                    TimelineView(.periodic(from: .now, by: 5)) { context in
                        let time = sampledAt.formatted(.dateTime.hour().minute().second())
                        let label = error == nil ? "Sampled" : "Last good sample"
                        Text("\(label) \(time) · \(Display.age(sampledAt, now: context.date))")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
            }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

struct ActivitySearch: View {
    let placeholder: String
    @Binding var text: String

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(
                true)
            TextField(placeholder, text: $text).textFieldStyle(.plain)
            if !text.isEmpty {
                Button {
                    text = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 6)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.quaternary))
    }
}
