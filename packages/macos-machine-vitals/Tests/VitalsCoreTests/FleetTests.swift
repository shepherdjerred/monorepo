import Foundation
import Testing

@testable import VitalsCore

@Test func sustainedCPUAndSourceRecovery() throws {
    let now = Date()
    var status = HostStatus()
    let tracker = FindingTracker()
    for elapsed in [0.0, 30] {
        let time = now.addingTimeInterval(elapsed)
        try status.accept(healthySample(at: time), receivedAt: time)
        #expect(tracker.findings(for: status, now: time).isEmpty)
    }
    let third = healthySample(at: now.addingTimeInterval(60))
    try status.accept(third, receivedAt: third.sampledAt)
    #expect(tracker.findings(for: status, now: third.sampledAt).map(\.kind) == [.cpu])
    status.fail("SSH connection refused")
    #expect(
        tracker.findings(for: status, now: third.sampledAt).first?.evidence
            == "SSH connection refused")
    try status.accept(third, receivedAt: third.sampledAt)
    #expect(tracker.findings(for: status, now: third.sampledAt).isEmpty)
    #expect(
        tracker.findings(for: status, now: third.sampledAt.addingTimeInterval(91)).map(\.kind) == [
            .stale
        ])
}

@Test func futureSampleDoesNotAdvanceTheOrderingWatermark() throws {
    let now = Date()
    var status = HostStatus()
    try status.accept(healthySample(at: now), receivedAt: now)
    #expect(throws: HostStatus.FutureSample.self) {
        try status.accept(healthySample(at: now.addingTimeInterval(600)), receivedAt: now)
    }
    #expect(status.sample?.sampledAt == now)
    #expect(status.consecutiveHighCPU == 1)
    let next = now.addingTimeInterval(30)
    #expect(try status.accept(healthySample(at: next), receivedAt: next))
    #expect(status.sample?.sampledAt == next)
}

@Test func dockAndTunnelCountersDoNotDoubleCountTraffic() {
    let sample = HostSample(
        host: .macbook, sampledAt: .now, cpu: nil, memory: nil, volumes: [], disks: [],
        interfaces: [
            NetworkInterface(name: "en0", receive: 0, send: 4),
            NetworkInterface(name: "utun0", receive: 16, send: 21, includeInTotal: false),
        ], facts: []
    )
    #expect(sample.historyPoint.receive == 0)
    #expect(sample.historyPoint.send == 4)
    #expect(Rate.perSecond(previous: 200, current: 10, elapsed: 2) == nil)
    #expect(Rate.perSecond(previous: 10, current: 14, elapsed: 2) == 2)
}

@Test func historyUpgradePreservesAndPrunesSamplesByAgeAndProcessIdentity() async throws {
    let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
    defer {
        do {
            try FileManager.default.removeItem(at: file)
        } catch let removeError as NSError {
            Issue.record("Failed to clean up temp directory: \(removeError)")
        }
    }
    let path = file.appending(path: "history.sqlite3").path
    let now = Date()
    let firstSample = ProcessSample(pid: 42, name: "work", startedAt: now, cpu: 8, memory: 64)
    let reused = ProcessSample(
        pid: 42, name: "work", startedAt: now.addingTimeInterval(1), cpu: 9, memory: 100
    )
    let first = try #require(firstSample.identity(on: .windows))
    let second = try #require(reused.identity(on: .windows))
    do {
        let storage = try HistoryStore(path: path)
        try storage.record(healthySample(at: now).historyPoint, for: .macbook)
        try storage.record(
            healthySample(at: now.addingTimeInterval(-86_401)).historyPoint, for: .macbook)
        try storage.track(first)
        try storage.record(ProcessPoint(sampledAt: now, process: firstSample), for: first)
        try storage.record(
            ProcessPoint(sampledAt: now.addingTimeInterval(-3601), process: firstSample), for: first
        )
    }
    // Reproduce the shipped database, which has no diagnostic_history table.
    _ = try await CommandRunner.run(
        "/usr/bin/sqlite3", arguments: [path, "DROP TABLE diagnostic_history;"])
    let reopened = try HistoryStore(path: path)
    let diagnostic = DiagnosticPoint(sample: healthySample(at: now), previous: nil)
    try reopened.record(diagnostic, for: .macbook)
    try reopened.record(DiagnosticPoint(gapAt: now.addingTimeInterval(-86_401)), for: .macbook)
    try reopened.prune(now: now)
    #expect(try reopened.history(.macbook, now: now).count == 1)
    #expect(try reopened.history(first, now: now).count == 1)
    #expect(try reopened.history(second, now: now).isEmpty)
    #expect(try reopened.tracked() == [first])
    #expect(try reopened.diagnostics(.macbook, now: now).map(\.sampledAt) == [now])
    #expect(try reopened.diagnostics(.macbook, now: now).first?.interfaces.first?.send == 0)
}

@Test func subprocessReadsInputAndDrainsLargeOutput() async throws {
    let output = try await CommandRunner.run(
        "/bin/sh", arguments: ["-c", "cat; head -c 150000 /dev/zero"], input: Data("prefix".utf8)
    )
    #expect(output.count == 150_006)
    #expect(output.prefix(6) == Data("prefix".utf8))
}

@Test func subprocessTimesOutAndCancels() async throws {
    await #expect(throws: CommandRunner.Failure.self) {
        try await CommandRunner.run("/bin/sleep", arguments: ["10"], timeout: .milliseconds(50))
    }
    let task = Task {
        try await CommandRunner.run("/bin/sleep", arguments: ["10"])
    }
    try await Task.sleep(for: .milliseconds(50))
    task.cancel()
    await #expect(throws: CancellationError.self) { try await task.value }
}

@Test(arguments: ["", " >&2"])
func subprocessBoundsEachStreamWhileRunning(_ redirect: String) async {
    await #expect(throws: CommandRunner.Failure.outputLimit) {
        try await CommandRunner.run(
            "/bin/sh",
            arguments: ["-c", "head -c 4194305 /dev/zero\(redirect); exec /bin/sleep 10"],
            timeout: .seconds(3)
        )
    }
}

private func healthySample(at time: Date) -> HostSample {
    HostSample(
        host: .macbook, sampledAt: time, cpu: 95, memory: Capacity(used: 10, total: 20),
        volumes: [Volume(name: "/", capacity: Capacity(used: 10, total: 20))], disks: [],
        interfaces: [NetworkInterface(name: "en0", receive: 0, send: 0)], facts: []
    )
}
