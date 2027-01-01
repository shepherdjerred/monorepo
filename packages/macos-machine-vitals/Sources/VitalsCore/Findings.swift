import Foundation

package enum FindingKind: String, Hashable, Sendable {
    case cpu, memory, capacity, diskIO, network, fileHandles, stuckTasks
    case waiting, stale, partial, unavailable
}

package enum FindingSeverity: Int, Comparable, Sendable {
    case notice, warning, unavailable

    package static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

package enum ActivityRanking: String, Hashable, Sendable {
    case cpu, memory, io, handles, blocked
}

package enum FindingDestination: Hashable, Sendable {
    case overview
    case cpu
    case memory
    case storage(volume: String?, disk: String?)
    case network(interface: String?)
    case activity(ActivityRanking)
}

package struct Finding: Identifiable, Equatable, Sendable {
    package let kind: FindingKind
    package let title: String
    package let evidence: String
    package let destination: FindingDestination
    package let severity: FindingSeverity

    package static func primary(in findings: [Self]) -> Self? {
        findings.max { $0.severity < $1.severity }
    }

    package init(
        kind: FindingKind, title: String, evidence: String,
        destination: FindingDestination = .overview,
        severity: FindingSeverity = .warning
    ) {
        self.kind = kind
        self.title = title
        self.evidence = evidence
        self.destination = destination
        self.severity = severity
    }

    package var id: String {
        switch destination {
        case .storage(let volume?, _): "\(kind.rawValue):volume:\(volume)"
        case .storage(_, let disk?): "\(kind.rawValue):disk:\(disk)"
        case .network(let interface?): "\(kind.rawValue):interface:\(interface)"
        case .overview, .cpu, .memory, .storage(nil, nil), .network(nil), .activity: kind.rawValue
        }
    }
}

package struct FindingTracker: Sendable {
    private var latestSample: HostSample?
    private var continuesRun = false
    private var consecutiveIO: [Finding.ID: Int] = [:]
    private var observed: [Finding] = []

    package init() {}

    package mutating func accept(_ sample: HostSample, now: Date = .now) {
        if let latestSample, latestSample.host == sample.host,
            sample.sampledAt <= latestSample.sampledAt
        {
            return
        }
        let previous = latestSample
        latestSample = sample
        guard now.timeIntervalSince(sample.sampledAt) <= 90 else {
            fail()
            return
        }

        let elapsed = previous.map { sample.sampledAt.timeIntervalSince($0.sampledAt) }
        let continuous =
            continuesRun && previous?.host == sample.host && previous?.bootedAt == sample.bootedAt
            && (elapsed.map { $0 > 0 && $0 <= 60 } ?? false)
        let previousRun = continuous ? consecutiveIO : [:]
        let io = Self.ioFindings(in: sample)
        consecutiveIO = Dictionary(
            io.map { ($0.id, min(previousRun[$0.id, default: 0] + 1, 3)) },
            uniquingKeysWith: max
        )
        observed = io.filter { consecutiveIO[$0.id] == 3 }
        observed += Self.networkFindings(
            in: sample, after: continuous ? previous : nil, elapsed: continuous ? elapsed : nil
        )
        continuesRun = true
    }

    package mutating func fail() {
        continuesRun = false
        consecutiveIO.removeAll()
        observed.removeAll()
    }

    package func findings(for status: HostStatus, now: Date) -> [Finding] {
        if let error = status.error {
            return [
                Finding(
                    kind: .unavailable, title: "Collection unavailable", evidence: error,
                    severity: .unavailable
                )
            ]
        }
        guard let sample = status.sample else {
            return [
                Finding(
                    kind: .waiting, title: "Waiting for a sample",
                    evidence: "Collection has started.",
                    severity: .notice
                )
            ]
        }
        guard now.timeIntervalSince(sample.sampledAt) <= 90 else {
            return [
                Finding(
                    kind: .stale, title: "Readings are stale",
                    evidence: "The last sample is more than 90 seconds old.", severity: .unavailable
                )
            ]
        }

        var findings: [Finding] = []
        if let partial = Self.partialFinding(in: sample) { findings.append(partial) }
        findings += Self.capacityFindings(in: sample)
        if sample.elevatedMemoryPressure { findings.append(Self.memoryFinding(in: sample)) }
        if status.consecutiveHighCPU >= 3, let cpu = sample.cpu {
            findings.append(
                Finding(
                    kind: .cpu, title: "Sustained CPU load",
                    evidence: "\(Self.percent(cpu)) CPU now, at least 90% for three samples.",
                    destination: .activity(.cpu)
                )
            )
        }
        if latestSample?.host == sample.host, latestSample?.sampledAt == sample.sampledAt {
            findings += observed.filter { $0.severity == .warning }
        }
        if let handles = Self.handleFinding(in: sample) { findings.append(handles) }
        if let stuck = Self.stuckTaskFinding(in: sample) { findings.append(stuck) }
        if latestSample?.host == sample.host, latestSample?.sampledAt == sample.sampledAt {
            findings += observed.filter { $0.severity == .notice }
        }
        return findings
    }

    private static func partialFinding(in sample: HostSample) -> Finding? {
        let summary = sample.historyPoint
        let available = [
            ("CPU", summary.cpu), ("memory", summary.memory), ("disk capacity", summary.disk),
            ("network receive", summary.receive), ("network send", summary.send),
        ]
        let missing = available.filter { $0.1 == nil }.map(\.0)
        guard !missing.isEmpty else { return nil }
        return Finding(
            kind: .partial, title: "Some readings are unavailable",
            evidence: "Missing \(missing.formatted(.list(type: .and))).", severity: .notice
        )
    }

    private static func capacityFindings(in sample: HostSample) -> [Finding] {
        let highestFirst = sample.volumes.sorted {
            let left = $0.capacity.percent ?? 0
            let right = $1.capacity.percent ?? 0
            return left == right ? $0.name < $1.name : left > right
        }
        return highestFirst.compactMap { volume in
            guard let used = volume.capacity.percent, used >= 90 else { return nil }
            let bytes = ByteCountFormatter()
            bytes.countStyle = .binary
            let available =
                bytes.string(for: max(0, volume.capacity.total - volume.capacity.used)) ?? "—"
            return Finding(
                kind: .capacity, title: "\(volume.name) is nearly full",
                evidence: "\(percent(used)) used · \(available) available.",
                destination: .storage(volume: volume.name, disk: nil)
            )
        }
    }

    private static func memoryFinding(in sample: HostSample) -> Finding {
        let evidence: String
        if sample.host.usesPrometheus,
            let stalled = DiagnosticFact.memoryStalled.value(in: sample)
        {
            evidence =
                "Full memory stalls accounted for \(percent(stalled)) of the sampling window."
        } else if sample.host == .windows, let used = sample.memory?.percent {
            evidence = "Only \(percent(100 - used)) of physical memory is available."
        } else if sample.host != .windows && !sample.host.usesPrometheus {
            evidence = "macOS reports elevated memory pressure."
        } else {
            evidence = "The source reports elevated memory pressure."
        }
        return Finding(
            kind: .memory, title: "Elevated memory pressure", evidence: evidence,
            destination: .activity(.memory)
        )
    }

    private static func ioFindings(in sample: HostSample) -> [Finding] {
        if sample.host.usesPrometheus {
            guard let stalled = DiagnosticFact.ioStalled.value(in: sample), stalled >= 5 else {
                return []
            }
            return [
                Finding(
                    kind: .diskIO, title: "Sustained I/O stalls",
                    evidence:
                        "Full I/O stalls accounted for \(percent(stalled)) of the latest sampling window.",
                    destination: .storage(volume: nil, disk: nil)
                )
            ]
        }
        return sample.disks.compactMap { disk in
            if sample.host == .windows {
                guard let busy = disk.busy, busy >= 90, let queue = disk.queue, queue >= 2 else {
                    return nil
                }
                return Finding(
                    kind: .diskIO, title: "\(disk.name) is busy with queued I/O",
                    evidence: "\(percent(busy)) busy · queue depth \(number(queue)).",
                    destination: .storage(volume: nil, disk: disk.name)
                )
            }
            guard let latency = disk.latency, latency >= 20,
                (disk.read ?? 0) > 0 || (disk.write ?? 0) > 0
            else { return nil }
            return Finding(
                kind: .diskIO, title: "\(disk.name) has elevated I/O latency",
                evidence: "\(number(latency)) ms mean request latency during active transfers.",
                destination: .storage(volume: nil, disk: disk.name)
            )
        }
    }

    private static func networkFindings(
        in sample: HostSample, after previous: HostSample?, elapsed: TimeInterval?
    ) -> [Finding] {
        sample.interfaces.compactMap { interface in
            let prior = previous?.interfaces.first { $0.name == interface.name }
            guard let rate = interface.errorRate(since: prior, elapsed: elapsed), rate > 0 else {
                return nil
            }
            return Finding(
                kind: .network, title: "\(interface.name) is reporting errors",
                evidence:
                    "\(rate.formatted(.number.precision(.significantDigits(1...3)))) errors/s.",
                destination: .network(interface: interface.name), severity: .notice
            )
        }
    }

    private static func handleFinding(in sample: HostSample) -> Finding? {
        guard let used = DiagnosticFact.fileHandles.value(in: sample),
            let limit = DiagnosticFact.fileHandleLimit.value(in: sample), limit > 0,
            used / limit > 0.80
        else { return nil }
        return Finding(
            kind: .fileHandles, title: "Open files near limit",
            evidence:
                "\(number(used)) of \(number(limit)) allocated (\(percent(100 * used / limit)))."
        )
    }

    private static func stuckTaskFinding(in sample: HostSample) -> Finding? {
        guard let count = DiagnosticFact.stuckTasks.value(in: sample), count > 0 else { return nil }
        return Finding(
            kind: .stuckTasks, title: "Stuck processes",
            evidence: "\(number(count)) reported in uninterruptible sleep.",
            destination: .activity(.blocked),
            severity: .notice
        )
    }

    private static func percent(_ value: Double) -> String {
        (value / 100).formatted(.percent.precision(.fractionLength(1)))
    }

    private static func number(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)))
    }
}

package enum DiagnosticFact {
    case ioStalled, memoryStalled, fileHandles, fileHandleLimit, stuckTasks

    package func value(in sample: HostSample) -> Double? {
        let name: String
        switch self {
        case .ioStalled: name = "Full I/O stalls"
        case .memoryStalled: name = "Full memory stalls"
        case .fileHandles:
            name = sample.host.usesPrometheus ? "Allocated file handles" : "Open files"
        case .fileHandleLimit:
            name = sample.host.usesPrometheus ? "File handle limit" : "Open-file limit"
        case .stuckTasks: name = "Stuck processes"
        }
        guard let value = sample.facts.first(where: { $0.name == name })?.value, value.isFinite,
            value >= 0
        else { return nil }
        return value
    }
}

extension NetworkInterface {
    package func errorRate(since previous: Self?, elapsed: TimeInterval?) -> Double? {
        if let errors, errors.isFinite, errors >= 0 { return errors }
        guard let elapsed, elapsed > 0, elapsed <= 60,
            let previous, name == previous.name,
            let prior = previous.errorCount, prior.isFinite, prior >= 0,
            let current = errorCount, current.isFinite, current >= prior
        else { return nil }
        return Rate.perSecond(previous: prior, current: current, elapsed: elapsed)
    }
}
