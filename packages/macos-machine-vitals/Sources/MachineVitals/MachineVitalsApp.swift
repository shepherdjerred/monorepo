import AppKit
import Observation
import ServiceManagement
import SwiftUI
import VitalsCore

typealias Host = VitalsCore.Host

@main
enum MachineVitalsApp {
    @MainActor static func main() {
        let app = NSApplication.shared
        let controller = MachineVitalsController()
        app.setActivationPolicy(.accessory)
        app.delegate = controller
        withExtendedLifetime(controller) { app.run() }
    }
}

@MainActor
final class MachineVitalsController: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let fleet = Fleet()
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let popover = NSPopover()
    private let selection = DashboardSelection()
    private var dashboard: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        MachineVitalsErrorReporting.start()
        configureMenus()
        statusItem.button?.target = self
        statusItem.button?.action = #selector(togglePopover(_:))
        statusItem.button?.toolTip = "Machine Vitals"

        let controller = NSHostingController(
            rootView: Overview(fleet: fleet) { [weak self] host in
                self?.openDashboard(host)
            }
        )
        controller.sizingOptions = .preferredContentSize
        popover.contentViewController = controller
        popover.behavior = .transient

        updateStatusItem()
        fleet.start()
    }

    private func configureMenus() {
        let mainMenu = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(
            withTitle: "Quit Machine Vitals", action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q")
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(
            withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(
            withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(
            withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)),
            keyEquivalent: "w")
        for menu in [appMenu, editMenu, windowMenu] {
            let item = NSMenuItem()
            mainMenu.addItem(item)
            mainMenu.setSubmenu(menu, for: item)
        }
        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = windowMenu
    }

    private func updateStatusItem() {
        let warnings = withObservationTracking {
            Host.allCases.filter {
                !fleet.findings(for: $0, at: .now).isEmpty
            }.count
        } onChange: { [weak self] in
            Task { @MainActor in self?.updateStatusItem() }
        }

        let label =
            switch warnings {
            case 0: "Machine Vitals, all machines healthy"
            case 1: "Machine Vitals, 1 machine needs attention"
            default: "Machine Vitals, \(warnings) machines need attention"
            }
        statusItem.button?.image = warnings == 0 ? StatusIcon.healthy : StatusIcon.attention
        statusItem.button?.setAccessibilityLabel(label)
    }

    @objc private func togglePopover(_ button: NSStatusBarButton) {
        if popover.isShown {
            popover.performClose(button)
        } else {
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        }
    }

    private func openDashboard(_ host: Host?) {
        popover.performClose(nil)
        selection.host = host
        let window = dashboard ?? makeDashboard()
        dashboard = window
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }

    private func makeDashboard() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1_120, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false
        )
        window.title = "Machine Vitals"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentViewController = NSHostingController(
            rootView: DashboardContent(fleet: fleet, selection: selection)
        )
        window.center()
        window.setFrameAutosaveName("Machine Vitals Dashboard")
        return window
    }

    func windowWillClose(_ notification: Notification) {
        fleet.showActivity(nil)
        fleet.inspect(nil)
        dashboard = nil
    }
}

@Observable
private final class DashboardSelection {
    var host: Host?
}

private struct DashboardContent: View {
    let fleet: Fleet
    @Bindable var selection: DashboardSelection

    var body: some View {
        Inspector(fleet: fleet, selection: $selection.host)
    }
}

struct Overview: View {
    let fleet: Fleet
    let openDashboard: (Host?) -> Void
    @State private var loginStatus = SMAppService.mainApp.status
    @State private var loginError: String?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 5)) { context in
            let rows = Host.allCases.map { host in
                (
                    host: host,
                    finding: Finding.primary(in: fleet.findings(for: host, at: context.date))
                )
            }
            let ordered = rows.sorted {
                ($0.finding?.severity.rawValue ?? -1) > ($1.finding?.severity.rawValue ?? -1)
            }
            VStack(alignment: .leading, spacing: 11) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Machine Vitals").font(.title3.weight(.semibold))
                    Spacer()
                    Button("Open Dashboard") { openDashboard(nil) }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                }
                VStack(spacing: 0) {
                    ForEach(ordered, id: \.host) { item in
                        row(item.host, finding: item.finding, now: context.date)
                        if item.host != ordered.last?.host {
                            Divider().padding(.horizontal, 10)
                        }
                    }
                }
                .background(.quaternary.opacity(0.25), in: RoundedRectangle(cornerRadius: 10))
                .overlay {
                    RoundedRectangle(cornerRadius: 10).strokeBorder(.primary.opacity(0.09))
                        .allowsHitTesting(false)
                }
                HStack {
                    Button("Refresh Now") { Task { await fleet.refresh() } }
                        .disabled(fleet.isRefreshing)
                    Toggle("Launch at Login", isOn: loginToggle)
                        .toggleStyle(.checkbox)
                    Spacer()
                    Button("Quit") { NSApp.terminate(nil) }
                }
                if let loginError { Text(loginError).font(.caption).foregroundStyle(.secondary) }
                if let error = fleet.historyError {
                    Text(error).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(13)
            .onAppear { loginStatus = SMAppService.mainApp.status }
        }
        .frame(width: 410)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ host: Host, finding: Finding?, now: Date) -> some View {
        let sample = fleet.statuses[host]?.sample
        let point = sample?.historyPoint
        let volume = sample?.fullestVolume
        let free = volume.map { $0.capacity.total - $0.capacity.used }
        return Button {
            openDashboard(host)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    DashboardHealth(finding: finding, showsText: false)
                        .accessibilityHidden(true)
                    Text(host.name).fontWeight(.semibold)
                    Spacer()
                    if let sample {
                        Text(Display.age(sample.sampledAt, now: now))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    Image(systemName: "chevron.right")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
                HStack(spacing: 10) {
                    metric("CPU", Display.percent(point?.cpu, fractionDigits: 0))
                    metric("RAM", Display.percent(point?.memory, fractionDigits: 0))
                    metric("Free", Display.compactBytes(free))
                    Spacer(minLength: 2)
                    transfer(point?.receive, incoming: true)
                    transfer(point?.send, incoming: false)
                }
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
                if let finding {
                    Text(finding.kind == .unavailable ? finding.evidence : finding.title)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(FleetRowStyle())
        .accessibilityHint(
            finding == nil ? "Healthy. Open machine dashboard" : "Open machine dashboard")
    }

    private func metric(_ title: String, _ reading: String) -> some View {
        Text("\(title) \(reading)").lineLimit(1)
    }

    private func transfer(_ bytes: Double?, incoming: Bool) -> some View {
        let text = bytes.map { "\(Display.compactBytes($0))/s" } ?? "—"
        return Text("\(incoming ? "↓" : "↑") \(text)")
            .fixedSize(horizontal: true, vertical: false)
            .accessibilityLabel("\(incoming ? "Receive" : "Send") \(text)")
    }

    private var loginToggle: Binding<Bool> {
        Binding(
            get: { loginStatus == .enabled || loginStatus == .requiresApproval },
            set: { enabled in
                do {
                    if enabled {
                        try SMAppService.mainApp.register()
                    } else {
                        try SMAppService.mainApp.unregister()
                    }
                    loginError =
                        SMAppService.mainApp.status == .requiresApproval
                        ? "Approve Machine Vitals in System Settings → Login Items." : nil
                } catch {
                    loginError = error.localizedDescription
                }
                loginStatus = SMAppService.mainApp.status
            })
    }
}

private struct FleetRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background {
            if configuration.isPressed {
                RoundedRectangle(cornerRadius: 8).fill(.tint.opacity(0.12))
            }
        }
    }
}

enum Display {
    static func percent(_ value: Double?, fractionDigits: Int = 1) -> String {
        value.map { ($0 / 100).formatted(.percent.precision(.fractionLength(fractionDigits))) }
            ?? "—"
    }

    static func bytes(_ value: Double?) -> String {
        guard let value, value.isFinite, value >= 0, value < Double(Int64.max) else { return "—" }
        return ByteCountFormatter.string(fromByteCount: Int64(value), countStyle: .binary)
    }

    static func compactBytes(_ value: Double?) -> String {
        guard var amount = value, amount.isFinite, amount >= 0 else { return "—" }
        let units = ["B", "KiB", "MiB", "GiB", "TiB"]
        var unit = 0
        while amount >= 1_024 && unit < units.count - 1 {
            amount /= 1_024
            unit += 1
        }
        let number = amount.formatted(.number.grouping(.never).precision(.significantDigits(1...3)))
        return "\(number) \(units[unit])"
    }

    static func rate(_ value: Double?) -> String {
        guard let value else { return "—" }
        return value == 0 ? "0 B/s" : "\(bytes(value))/s"
    }

    static func age(_ date: Date, now: Date) -> String {
        let seconds = min(max(now.timeIntervalSince(date), 0), Double(Int32.max))
        if seconds < 60 { return "\(Int(seconds))s ago" }
        if seconds < 3600 { return "\(Int(seconds / 60))m ago" }
        return "\(Int(seconds / 3600))h ago"
    }

    static func count(_ value: Int?) -> String { value?.formatted() ?? "—" }

    static func number(_ value: Double?) -> String {
        value?.formatted(.number.precision(.fractionLength(0...2))) ?? "—"
    }

    static func duration(_ value: Double) -> String {
        Duration.seconds(max(0, value)).formatted(
            .units(
                allowed: [.days, .hours, .minutes, .seconds], width: .abbreviated,
                maximumUnitCount: 2)
        )
    }

    static func fact(_ fact: Fact) -> String {
        switch fact.unit {
        case .count, .scalar: number(fact.value)
        case .percent: percent(fact.value)
        case .bytes: bytes(fact.value)
        case .bytesPerSecond: rate(fact.value)
        case .milliseconds: "\(number(fact.value)) ms"
        case .seconds: duration(fact.value)
        }
    }
}
