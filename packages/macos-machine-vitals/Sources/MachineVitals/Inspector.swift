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
