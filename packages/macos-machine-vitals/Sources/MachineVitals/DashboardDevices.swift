import SwiftUI
import VitalsCore

struct StorageDashboard: View {
    let sample: HostSample?
    @Binding var resource: DashboardResource?
    let plots: DashboardPlots
    let openActivity: (ActivityRanking) -> Void

    private var volumes: [Volume] { sample?.volumes ?? [] }
    private var disks: [Disk] { sample?.disks ?? [] }

    private var selection: DashboardResource? {
        if let resource {
            switch resource {
            case .volume, .disk: return resource
            case .interface: break
            }
        }
        return volumes.first.map { .volume($0.name) } ?? disks.first.map { .disk($0.name) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if resource == nil { ioPressure }
            selectedCharts
            if sample?.host == .windows {
                Button {
                    openActivity(.io)
                } label: {
                    Label("I/O by process", systemImage: "arrow.up.right")
                }
            }
            if !volumes.isEmpty {
                DevicePanel(title: "Volumes") {
                    ForEach(volumes, id: \.name) { volume in
                        DeviceRow(
                            name: volume.name, icon: "folder",
                            measurements: [
                                "Free \(Display.bytes(volume.capacity.total - volume.capacity.used))",
                                "\(Display.percent(volume.capacity.percent)) used",
                            ], selected: selection == .volume(volume.name)
                        ) { resource = .volume(volume.name) }
                    }
                }
            }
            if !disks.isEmpty {
                DevicePanel(title: "Disks") {
                    ForEach(disks, id: \.name) { disk in
                        DeviceRow(
                            name: disk.name, icon: "internaldrive",
                            measurements: [
                                "Read \(Display.rate(disk.read))",
                                "Write \(Display.rate(disk.write))",
                            ], selected: selection == .disk(disk.name)
                        ) { resource = .disk(disk.name) }
                    }
                }
            }
            if resource != nil { ioPressure }
        }
    }

    @ViewBuilder private var selectedCharts: some View {
        switch selection {
        case .volume(let name):
            if !volumes.contains(where: { $0.name == name }) {
                DeviceUnavailable(message: "\(name) is missing from the latest volume readings")
            }
            volumeChart(name)
        case .disk(let name):
            if !disks.contains(where: { $0.name == name }) {
                DeviceUnavailable(message: "\(name) is missing from the latest disk readings")
            }
            diskCharts(name)
        case .interface, nil:
            DeviceUnavailable(message: "No storage readings available")
        }
    }

    @ViewBuilder private var ioPressure: some View {
        if sample?.host.usesPrometheus == true {
            plots.factChart(
                "I/O pressure", names: ["I/O pressure", "Full I/O stalls", "CPU I/O wait"],
                scale: .percent)
        }
    }

    private func volumeChart(_ name: String) -> some View {
        plots.diagnosticChart(
            "\(name) capacity used",
            series: [
                plots.diagnosticSeries("Used") {
                    $0.volumes.first { $0.name == name }?.capacity.percent
                }
            ],
            scale: .percent
        )
    }

    private func diskCharts(_ name: String) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            if let disk = disks.first(where: { $0.name == name }) {
                DiskMeasurements(name: name, disk: disk)
            }
            plots.diagnosticChart(
                "\(name) throughput",
                series: [diskSeries("Read", name, \.read), diskSeries("Write", name, \.write)],
                scale: .rate
            )
            let busy = diskSeries("Busy", name, \.busy)
            let queue = diskSeries("Queue depth", name, \.queue)
            let latency = diskSeries("Latency", name, \.latency)
            if busy.hasReadings {
                plots.diagnosticChart("\(name) busy time", series: [busy], scale: .percent)
            }
            if queue.hasReadings {
                plots.diagnosticChart("\(name) queue depth", series: [queue], scale: .count)
            }
            if latency.hasReadings {
                plots.diagnosticChart(
                    "\(name) mean request latency", series: [latency], scale: .milliseconds)
            }
        }
    }

    private func diskSeries(
        _ label: String, _ name: String, _ measurement: KeyPath<Disk, Double?>
    ) -> TrendSeries {
        plots.diagnosticSeries(label) { $0.disks.first { $0.name == name }?[keyPath: measurement] }
    }
}

private struct DiskMeasurements: View {
    let name: String
    let disk: Disk

    var body: some View {
        let details: [String] = [
            disk.busy.map { "\(Display.percent($0)) busy" },
            disk.queue.map { "\(Display.number($0)) queued" },
            disk.latency.map { "\(Display.number($0)) ms mean latency" },
        ].compactMap { $0 }
        if !details.isEmpty {
            HStack(spacing: 12) {
                Text(name).fontWeight(.semibold)
                ForEach(details, id: \.self) { detail in
                    Text(detail).foregroundStyle(.secondary).monospacedDigit()
                }
            }
            .font(.subheadline)
            .padding(.horizontal, 3)
            .accessibilityElement(children: .combine)
        }
    }
}

struct NetworkDashboard: View {
    let sample: HostSample?
    @Binding var resource: DashboardResource?
    let plots: DashboardPlots

    private var interfaces: [NetworkInterface] { sample?.interfaces ?? [] }

    private var selection: String? {
        if case .interface(let name) = resource { return name }
        return interfaces.first(where: \.includeInTotal)?.name ?? interfaces.first?.name
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if resource != nil { interfaceCharts }
            plots.hostChart(
                "Host network throughput",
                series: [plots.hostSeries("Receive", \.receive), plots.hostSeries("Send", \.send)],
                scale: .rate
            )
            if interfaces.isEmpty {
                DeviceUnavailable(message: "No network interface readings available")
            } else {
                DevicePanel(title: "Interfaces") {
                    ForEach(interfaces, id: \.name) { interface in
                        DeviceRow(
                            name: interface.name,
                            icon: interface.includeInTotal
                                ? "network" : "point.3.connected.trianglepath.dotted",
                            measurements: [
                                "Down \(Display.rate(interface.receive))",
                                "Up \(Display.rate(interface.send))",
                            ],
                            selected: selection == interface.name
                        ) { resource = .interface(interface.name) }
                    }
                }
            }
            if resource == nil { interfaceCharts }
        }
    }

    @ViewBuilder private var interfaceCharts: some View {
        if let name = selection {
            if let current = interfaces.first(where: { $0.name == name }) {
                if let count = current.errorCount {
                    Text("\(name) · \(Display.number(count)) errors since reset")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } else {
                DeviceUnavailable(message: "\(name) is missing from the latest interface readings")
            }
            plots.diagnosticChart(
                "\(name) throughput",
                series: [
                    interfaceSeries("Receive", name, \.receive),
                    interfaceSeries("Send", name, \.send),
                ],
                scale: .rate
            )
            let errors = interfaceSeries("Errors/s", name, \.errors)
            if errors.hasReadings {
                plots.diagnosticChart("\(name) errors per second", series: [errors], scale: .count)
            }
        }
    }

    private func interfaceSeries(
        _ label: String, _ name: String, _ measurement: KeyPath<NetworkInterface, Double?>
    ) -> TrendSeries {
        plots.diagnosticSeries(label) {
            $0.interfaces.first { $0.name == name }?[keyPath: measurement]
        }
    }
}

private struct DevicePanel<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.headline).padding(.horizontal, 9)
            content
        }
        .padding(10)
        .dashboardPanel()
    }
}

private struct DeviceRow: View {
    let name: String
    let icon: String
    let measurements: [String]
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .frame(width: 19)
                    .foregroundStyle(selected ? Color.accentColor : .secondary)
                    .accessibilityHidden(true)
                Text(name).lineLimit(1)
                Spacer()
                ForEach(measurements, id: \.self) { value in
                    Text(value)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Image(systemName: selected ? "checkmark.circle.fill" : "chevron.right")
                    .font(.caption)
                    .foregroundStyle(selected ? Color.accentColor : .secondary)
                    .frame(width: 15)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .background(
                selected ? Color.accentColor.opacity(0.10) : .clear, in: .rect(cornerRadius: 6)
            )
            .contentShape(.rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct DeviceUnavailable: View {
    let message: String

    var body: some View {
        Label(message, systemImage: "questionmark.circle")
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(15)
            .dashboardPanel()
    }
}
