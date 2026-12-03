import Foundation

package enum Host: String, CaseIterable, Codable, Sendable, Identifiable {
  case macbook, karpathy, jobs, windows, torvalds, liskov

  package var id: Self { self }
  package var name: String { self == .macbook ? "MacBook" : rawValue.capitalized }
  package var usesPrometheus: Bool { self == .torvalds || self == .liskov }
}

package struct Capacity: Codable, Sendable {
  package let used: Double
  package let total: Double
  package var percent: Double? { total > 0 ? 100 * used / total : nil }
}

package struct Volume: Codable, Sendable {
  package let name: String
  package let capacity: Capacity
}

package struct Disk: Codable, Sendable {
  package let name: String
  package let read: Double?
  package let write: Double?
  package var busy: Double? = nil
  package var queue: Double? = nil
  package var latency: Double? = nil
}

package struct NetworkInterface: Codable, Sendable {
  package let name: String
  package let receive: Double?
  package let send: Double?
  package var errors: Double? = nil
  package var includeInTotal: Bool = true
  package var errorCount: Double? = nil
}

package struct Fact: Codable, Sendable {
  package enum Unit: String, Codable, Sendable {
    case count, percent, bytes, bytesPerSecond, seconds, milliseconds, scalar
  }

  package let name: String
  package let value: Double
  package let unit: Unit
}

package struct HostSample: Sendable {
  package let host: Host
  package let sampledAt: Date
  package var bootedAt: Date? = nil
  package let cpu: Double?
  package let memory: Capacity?
  package let volumes: [Volume]
  package let disks: [Disk]
  package let interfaces: [NetworkInterface]
  package let facts: [Fact]
  package var elevatedMemoryPressure = false

  package var fullestVolume: Volume? {
    volumes.filter { $0.capacity.percent != nil }.max {
      ($0.capacity.percent ?? 0) < ($1.capacity.percent ?? 0)
    }
  }

  package var historyPoint: HistoryPoint {
    let physical = interfaces.filter(\.includeInTotal)
    return HistoryPoint(
      sampledAt: sampledAt, cpu: cpu, memory: memory?.percent,
      disk: fullestVolume?.capacity.percent, receive: sum(physical.compactMap(\.receive)),
      send: sum(physical.compactMap(\.send))
    )
  }

  private func sum(_ values: [Double]) -> Double? {
    values.isEmpty ? nil : values.reduce(0, +)
  }
}

package struct HistoryPoint: Codable, Sendable {
  package let sampledAt: Date
  package let cpu: Double?
  package let memory: Double?
  package let disk: Double?
  package let receive: Double?
  package let send: Double?
}

package struct DiagnosticPoint: Codable, Sendable {
  package let sampledAt: Date
  package let volumes: [Volume]
  package let disks: [Disk]
  package let interfaces: [NetworkInterface]
  package let facts: [Fact]

  init(sample: HostSample, previous: HostSample?) {
    sampledAt = sample.sampledAt
    volumes = sample.volumes
    disks = sample.disks
    facts = sample.facts
    let continuous = previous?.bootedAt == sample.bootedAt ? previous : nil
    interfaces = sample.interfaces.map { interface in
      guard interface.errors == nil, let continuous,
        let prior = continuous.interfaces.first(where: { $0.name == interface.name })
      else { return interface }
      var reading = interface
      reading.errors = interface.errorRate(
        since: prior, elapsed: sample.sampledAt.timeIntervalSince(continuous.sampledAt)
      )
      return reading
    }
  }

  init(gapAt time: Date) {
    sampledAt = time
    volumes = []
    disks = []
    interfaces = []
    facts = []
  }
}

package struct ProcessSample: Codable, Sendable {
  package let pid: Int
  package let name: String
  package let startedAt: Date?
  package let cpu: Double?
  package let memory: Double?
  package var state: String? = nil
  package var threads: Int? = nil
  package var handles: Int? = nil
  package var read: Double? = nil
  package var write: Double? = nil

  package func identity(on host: Host) -> TrackedProcess? {
    startedAt.map { TrackedProcess(host: host, pid: pid, startedAt: $0, name: name) }
  }
}

package struct Workload: Sendable {
  package let namespace: String
  package let name: String
  package let cpu: Double?
  package let memory: Double?
  package var id: String { "\(namespace)/\(name)" }
}

package struct TrackedProcess: Codable, Hashable, Identifiable, Sendable {
  package let host: Host
  package let pid: Int
  package let startedAt: Date
  package let name: String

  package var id: String {
    "\(host.rawValue)/\(pid)/\(startedAt.timeIntervalSince1970)"
  }

  package static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.host == rhs.host && lhs.pid == rhs.pid && lhs.startedAt == rhs.startedAt
  }

  package func hash(into hasher: inout Hasher) {
    hasher.combine(host)
    hasher.combine(pid)
    hasher.combine(startedAt)
  }
}

package struct ProcessPoint: Codable, Sendable {
  package let sampledAt: Date
  package let process: ProcessSample
}

package struct HostStatus: Sendable {
  struct FutureSample: LocalizedError {
    var errorDescription: String? { "The machine reported a reading more than 30 seconds ahead." }
  }

  package var sample: HostSample?
  package var error: String?
  package var consecutiveHighCPU = 0

  package init() {}

  @discardableResult
  package mutating func accept(_ newSample: HostSample, receivedAt: Date) throws -> Bool {
    guard newSample.sampledAt.timeIntervalSince(receivedAt) <= 30 else { throw FutureSample() }
    if let previous = sample {
      guard newSample.sampledAt >= previous.sampledAt else { return false }
      if newSample.sampledAt == previous.sampledAt {
        error = nil
        return false
      }
      if newSample.sampledAt.timeIntervalSince(previous.sampledAt) > 60
        || (previous.bootedAt != nil && newSample.bootedAt != previous.bootedAt)
      {
        consecutiveHighCPU = 0
      }
    }
    consecutiveHighCPU = (newSample.cpu ?? 0) >= 90 ? min(consecutiveHighCPU + 1, 3) : 0
    sample = newSample
    error = nil
    return true
  }

  package mutating func fail(_ description: String) {
    error = description
    consecutiveHighCPU = 0
  }

}

package enum Rate {
  package static func perSecond(previous: Double, current: Double, elapsed: TimeInterval) -> Double?
  {
    guard elapsed > 0, current >= previous else { return nil }
    let rate = (current - previous) / elapsed
    return rate.isFinite ? rate : nil
  }
}
