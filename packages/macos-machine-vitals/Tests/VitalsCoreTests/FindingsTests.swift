import Foundation
import Testing

@testable import VitalsCore

struct FindingsTests {
    private let start = Date(timeIntervalSince1970: 10_000)
    private let boot = Date(timeIntervalSince1970: 100)
    private var tracker = FindingTracker()
    private var status = HostStatus()

    @Test func availabilityLeadsSimultaneousWarningsAndNoticeDestinations() {
        var fixture = self
        fixture.accept(
            .macbook, at: 0, cpu: nil, elevatedMemoryPressure: true,
            volumes: [
                Volume(name: "Data", capacity: Capacity(used: 90, total: 100)),
                Volume(name: "Scratch", capacity: Capacity(used: 95, total: 100)),
            ],
            interfaces: [NetworkInterface(name: "en0", receive: 4, send: 6, errors: 0.1)],
            facts: [
                Fact(name: "Open files", value: 801, unit: .count),
                Fact(name: "Open-file limit", value: 1_000, unit: .count),
                Fact(name: "Stuck processes", value: 2, unit: .count),
            ]
        )
        let findings = fixture.findings(at: 0)
        #expect(Finding.primary(in: findings)?.kind == .capacity)
        #expect(
            findings.map(\.kind) == [
                .partial, .capacity, .capacity, .memory, .fileHandles, .stuckTasks, .network,
            ])
        #expect(
            findings.map(\.destination) == [
                .overview, .storage(volume: "Scratch", disk: nil),
                .storage(volume: "Data", disk: nil),
                .activity(.memory), .overview, .activity(.blocked), .network(interface: "en0"),
            ])
        #expect(Set(findings.map(\.id)).count == findings.count)
        #expect(fixture.findings(at: 91).map(\.kind) == [.stale])
        fixture.fail()
        #expect(fixture.findings(at: 91).map(\.kind) == [.unavailable])
    }

    @Test func currentCPUAndFileLimitsKeepExistingBoundaries() {
        var fixture = self
        for offset in [0.0, 30, 60] {
            fixture.accept(
                .liskov, at: offset, cpu: 90,
                facts: [
                    Fact(name: "Allocated file handles", value: 80, unit: .count),
                    Fact(name: "File handle limit", value: 100, unit: .count),
                    Fact(name: "Full memory stalls", value: 1, unit: .percent),
                ]
            )
        }
        let findings = fixture.findings(at: 60)
        #expect(findings.map(\.kind) == [.cpu])
        #expect(findings.first?.destination == .activity(.cpu))
        fixture.accept(.liskov, at: 90, cpu: 89.99)
        #expect(fixture.findings(at: 90).isEmpty)
    }

    @Test func windowsIORequiresThreeDistinctSamplesOnTheSameDisk() {
        var fixture = self
        let diskA = Disk(name: "A", read: 10, write: 0, busy: 90, queue: 2)
        let diskB = Disk(name: "B", read: 10, write: 0, busy: 95, queue: 3)
        let shortQueue = Disk(name: "B", read: 10, write: 0, busy: 95, queue: 1.99)
        fixture.accept(.windows, at: 0, disks: [diskA, shortQueue])
        fixture.accept(.windows, at: 0, disks: [diskA, diskB])
        fixture.accept(.windows, at: 30, disks: [diskA, diskB])
        fixture.accept(.windows, at: 10, disks: [diskA, diskB])
        #expect(fixture.findings(at: 30).isEmpty)
        fixture.accept(.windows, at: 60, disks: [diskA, diskB])
        #expect(fixture.findings(at: 60).map(\.destination) == [.storage(volume: nil, disk: "A")])
        fixture.accept(.windows, at: 90, disks: [diskB])
        #expect(fixture.findings(at: 90).map(\.destination) == [.storage(volume: nil, disk: "B")])
        fixture.accept(.windows, at: 151, disks: [diskB])
        #expect(fixture.findings(at: 151).isEmpty)
    }

    @Test func platformSpecificIOConditionsUseMeasuredEvidence() {
        var linux = self
        let fullStalls = Fact(name: "Full I/O stalls", value: 5, unit: .percent)
        for offset in [0.0, 30, 60] {
            linux.accept(.torvalds, at: offset, facts: [fullStalls])
        }
        #expect(linux.findings(at: 60).map(\.destination) == [.storage(volume: nil, disk: nil)])
        linux.accept(
            .torvalds, at: 90, facts: [Fact(name: "Full I/O stalls", value: 4.99, unit: .percent)])
        #expect(linux.findings(at: 90).isEmpty)

        var mac = self
        let disk = Disk(name: "disk0", read: 10, write: 0, latency: 20)
        for offset in [0.0, 30, 60] {
            mac.accept(.jobs, at: offset, disks: [disk])
        }
        #expect(mac.findings(at: 60).map(\.destination) == [.storage(volume: nil, disk: "disk0")])
        mac.accept(.jobs, at: 90, disks: [Disk(name: "disk0", read: 0, write: 0, latency: 25)])
        #expect(mac.findings(at: 90).isEmpty)
    }

    @Test func failureStaleArrivalAndBootResetTheSustainedRun() {
        var fixture = self
        let disk = Disk(name: "disk0", read: 20, write: 0, latency: 20)
        fixture.accept(.macbook, at: 0, disks: [disk])
        fixture.accept(.macbook, at: 30, disks: [disk])
        fixture.fail()
        fixture.accept(.macbook, at: 30, disks: [disk])
        fixture.accept(.macbook, at: 60, disks: [disk], arrivedAt: 151)
        fixture.accept(.macbook, at: 150, disks: [disk])
        fixture.accept(.macbook, at: 180, disks: [disk])
        fixture.accept(.macbook, at: 210, disks: [disk], bootedAt: start.addingTimeInterval(195))
        #expect(fixture.findings(at: 210).isEmpty)
        fixture.accept(.macbook, at: 240, disks: [disk], bootedAt: start.addingTimeInterval(195))
        fixture.accept(.macbook, at: 270, disks: [disk], bootedAt: start.addingTimeInterval(195))
        #expect(fixture.findings(at: 270).map(\.kind) == [.diskIO])
    }

    @Test func windowsInterfaceRateIgnoresResetBootGapAndUnavailableBaseline() {
        var fixture = self
        func nic(_ errors: Double) -> NetworkInterface {
            NetworkInterface(name: "Ethernet", receive: 2, send: 4, errorCount: errors)
        }
        fixture.accept(.windows, at: 0, interfaces: [nic(100)])
        #expect(fixture.findings(at: 0).isEmpty)
        fixture.accept(.windows, at: 30, interfaces: [nic(130)])
        #expect(fixture.findings(at: 30).map(\.destination) == [.network(interface: "Ethernet")])
        fixture.accept(.windows, at: 60, interfaces: [nic(1)])
        #expect(fixture.findings(at: 60).isEmpty)
        fixture.accept(.windows, at: 90, interfaces: [nic(31)])
        #expect(fixture.findings(at: 90).map(\.kind) == [.network])
        fixture.accept(.windows, at: 151, interfaces: [nic(61)])
        #expect(fixture.findings(at: 151).isEmpty)
        fixture.accept(
            .windows, at: 180, interfaces: [nic(100)], bootedAt: start.addingTimeInterval(155))
        #expect(fixture.findings(at: 180).isEmpty)
        fixture.fail()
        fixture.accept(
            .windows, at: 210, interfaces: [nic(130)], bootedAt: start.addingTimeInterval(155))
        #expect(fixture.findings(at: 210).isEmpty)
        #expect(nic(30).errorRate(since: nic(0), elapsed: 30) == 1)
        #expect(nic(30).errorRate(since: nic(30), elapsed: 30) == 0)
    }

    private mutating func accept(
        _ host: VitalsCore.Host, at offset: TimeInterval, cpu: Double? = 45,
        elevatedMemoryPressure: Bool = false,
        volumes: [Volume] = [Volume(name: "Data", capacity: Capacity(used: 50, total: 100))],
        disks: [Disk] = [],
        interfaces: [NetworkInterface] = [NetworkInterface(name: "eth0", receive: 0, send: 0)],
        facts: [Fact] = [], arrivedAt: TimeInterval? = nil, bootedAt: Date? = nil
    ) {
        let sample = HostSample(
            host: host, sampledAt: start.addingTimeInterval(offset), bootedAt: bootedAt ?? boot,
            cpu: cpu,
            memory: Capacity(used: 45, total: 100), volumes: volumes, disks: disks,
            interfaces: interfaces,
            facts: facts, elevatedMemoryPressure: elevatedMemoryPressure
        )
        let receivedAt = start.addingTimeInterval(arrivedAt ?? offset)
        #expect(throws: Never.self) { try status.accept(sample, receivedAt: receivedAt) }
        tracker.accept(sample, now: receivedAt)
    }

    private mutating func fail() {
        status.fail("Connection lost.")
        tracker.fail()
    }

    private func findings(at offset: TimeInterval) -> [Finding] {
        tracker.findings(for: status, now: start.addingTimeInterval(offset))
    }
}
