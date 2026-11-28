import AppKit
import ServiceManagement
import SwiftUI
import VitalsCore

typealias Host = VitalsCore.Host

@main
struct MachineVitalsApp: App {
  @State private var fleet: Fleet
  @State private var selected: Host?

  init() {
    let fleet = Fleet()
    fleet.start()
    _fleet = State(initialValue: fleet)
  }

  var body: some Scene {
    MenuBarExtra {
      Overview(fleet: fleet, selection: $selected)
    } label: {
      let warnings = Host.allCases.filter {
        !fleet.findings(for: $0, at: .now).isEmpty
      }
      Image(systemName: warnings.isEmpty ? "waveform.path" : "exclamationmark.circle")
        .accessibilityLabel(
          warnings.isEmpty
            ? "Machine Vitals, all machines healthy"
            : "Machine Vitals, \(warnings.count) machines need attention"
        )
    }
    .menuBarExtraStyle(.window)

    Window("Machine Vitals", id: "inspector") {
      Inspector(fleet: fleet, selection: $selected)
    }
    .defaultSize(width: 1_120, height: 800)
    .defaultLaunchBehavior(.suppressed)
    .restorationBehavior(.disabled)
  }
}

struct Overview: View {
  let fleet: Fleet
  @Binding var selection: Host?
  @Environment(\.openWindow) private var openWindow
  @State private var loginStatus = SMAppService.mainApp.status
  @State private var loginError: String?

  var body: some View {
    TimelineView(.periodic(from: .now, by: 5)) { context in
      let rows = Host.allCases.map { host in
        (host: host, finding: fleet.findings(for: host, at: context.date).first)
      }
      let ordered = rows.sorted {
        ($0.finding?.severity.rawValue ?? -1) > ($1.finding?.severity.rawValue ?? -1)
      }
      VStack(alignment: .leading, spacing: 11) {
        HStack(alignment: .firstTextBaseline) {
          Text("Machine Vitals").font(.title3.weight(.semibold))
          Spacer()
          Button("Open Dashboard") { open(nil) }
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
        if let error = fleet.historyError { Text(error).font(.caption).foregroundStyle(.secondary) }
      }
      .padding(13)
      .onAppear { loginStatus = SMAppService.mainApp.status }
    }
    .frame(width: 410)
    .fixedSize(horizontal: false, vertical: true)
    .background(Color(nsColor: .windowBackgroundColor), ignoresSafeAreaEdges: .all)
  }

  private func row(_ host: Host, finding: Finding?, now: Date) -> some View {
    let sample = fleet.statuses[host]?.sample
    let point = sample?.historyPoint
    let volume = sample?.fullestVolume
    let free = volume.map { $0.capacity.total - $0.capacity.used }
    return Button {
      open(host)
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

  private func open(_ host: Host?) {
    selection = host
    openWindow(id: "inspector")
    NSApp.activate()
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
    value.map { ($0 / 100).formatted(.percent.precision(.fractionLength(fractionDigits))) } ?? "—"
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
        allowed: [.days, .hours, .minutes, .seconds], width: .abbreviated, maximumUnitCount: 2)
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
