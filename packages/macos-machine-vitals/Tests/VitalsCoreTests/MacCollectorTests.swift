import Foundation
import Testing

@testable import VitalsCore

private let macHostSampleFixture: String = {
    let statsFirst =
        #"{"Operations (Write)"=2,"Bytes (Read)"=100,"Total Time (Read)"=2000000,"#
        + #""Total Time (Write)"=1000000,"Bytes (Write)"=100,"Operations (Read)"=5}"#
    let statsSecond =
        #"{"Operations (Write)"=3,"Bytes (Read)"=300,"Total Time (Read)"=5000000,"#
        + #""Total Time (Write)"=2000000,"Bytes (Write)"=100,"Operations (Read)"=6}"#
    return """
        VITALS_MAC
        hw.memsize: 1638400
        kern.num_files: 40
        kern.maxfiles: 400
        kern.boottime: { sec = 100, usec = 0 }
        kern.memorystatus_vm_pressure_level: 2
        vm.swapusage: total = 1024.00M  used = 256.00M  free = 768.00M
        Mach Virtual Memory Statistics: (page size of 16384 bytes)
        Pages wired down: 12.
        Pages occupied by compressor: 8.
        Anonymous pages: 40.
        Pages purgeable: 10.
        /dev/disk3s5 10000 2000 7000 23% /System/Volumes/Data
        VITALS_COUNTERS 200.0
        Network en0 100 200 5 10
        Network utun4 500 600 0 0
        +-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0xab, registered>
            "Statistics" = \(statsFirst)
            "Whole" = Yes
            "BSD Name" = "disk0"
        VITALS_END_COUNTERS
        CPU usage: 0% user, 0% sys, 100% idle
        CPU usage: 5% user, 20% sys, 75% idle
        Processes: 12 total, 1 stuck, 60 threads
        VITALS_COUNTERS 202.0
        Network en0 300 100 6 11
        Network utun4 700 800 0 0
        +-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0xab, registered>
            "Statistics" = \(statsSecond)
            "Whole" = Yes
            "BSD Name" = "disk0"
        VITALS_END_COUNTERS
        """
}()

@Test func macHostUsesIntervalAndSharedAPFSHeadroom() throws {
    let sample = try MacCollector.parseHostSample(macHostSampleFixture, host: .macbook)
    #expect(sample.cpu == 25)
    #expect(sample.memory?.percent == 50)
    #expect(sample.fullestVolume?.capacity.percent == 30)
    #expect(sample.elevatedMemoryPressure)
    #expect(sample.historyPoint.receive == 100)
    #expect(sample.historyPoint.send == nil)
    #expect(sample.interfaces.first { $0.name == "en0" }?.errors == 1)
    #expect(sample.disks.first?.name == "disk0")
    #expect(sample.disks.first?.read == 100)
    #expect(sample.disks.first?.write == 0)
    #expect(sample.disks.first?.latency == 2)
    #expect(sample.facts.first { $0.name == "Stuck processes" }?.value == 1)
}

@Test func macProcessParserKeepsIdentityAcrossTheCPUInterval() throws {
    let output = """
        VITALS_PS_BEFORE
        14 Mon Nov  2 22:45:34 2026 Ss 12000 Worker
        42 Mon Nov  2 22:45:34 2026 Ss 120 Old name
        VITALS_TOP
        Processes: 2 total
        PID %CPU #TH
        14 0.0 8/3
        42 0.0 1
        Processes: 2 total
        PID %CPU #TH
        14 110.0 8/3
        42 20.0 1
        VITALS_PS_AFTER
        14 Mon Nov  2 22:45:34 2026 Ss 14000 Worker
        42 Mon Nov  2 22:45:35 2026 U   280   New name with spaces
        """
    let rows = try MacCollector.parseProcesses(output)
    #expect(rows.map(\.pid) == [14, 42])
    #expect(rows.first?.startedAt != nil)
    #expect(rows.first?.cpu == 110)
    #expect(rows.first?.memory == 14_336_000)
    #expect(rows.first?.threads == 8)
    #expect(rows.last?.startedAt != rows.first?.startedAt)
    #expect(rows.last?.name == "New name with spaces")
    #expect(rows.last?.state == "Blocked")
    #expect(rows.last?.cpu == nil)
    #expect(rows.last?.memory == 286_720)
    #expect(rows.last?.threads == nil)
}

private func plistXML(_ plist: [String: Any]) throws -> String {
    let data = try PropertyListSerialization.data(
        fromPropertyList: plist, format: .xml, options: 0)
    return try #require(String(bytes: data, encoding: .utf8))
}

@Test func macAdditionalVolumesRequireWritablePhysicalDataBacking() throws {
    let physical = try plistXML([
        "AllDisks": ["disk0", "disk0s2", "disk8", "disk8s1", "disk9", "disk9s1"]
    ])
    let apfs = try plistXML([
        "Containers": [
            [
                "PhysicalStores": [["DeviceIdentifier": "disk0s2"]],
                "Volumes": [["DeviceIdentifier": "disk3s5", "Roles": ["Recovery"]]],
            ],
            [
                "PhysicalStores": [["DeviceIdentifier": "disk8s1"]],
                "Volumes": [
                    ["DeviceIdentifier": "disk12s1", "Roles": ["Data"]],
                    ["DeviceIdentifier": "disk12s2", "Roles": []],
                ],
            ],
            [
                "PhysicalStores": [["DeviceIdentifier": "disk10s1"]],
                "Volumes": [["DeviceIdentifier": "disk13s1", "Roles": []]],
            ],
        ]
    ])
    let output = """
        VITALS_MAC
        /dev/disk3s1 10000 2000 7000 23% /System/Volumes/Data
        VITALS_WRITABLE /dev/disk3s5
        VITALS_WRITABLE /dev/disk12s1
        VITALS_WRITABLE /dev/disk13s1
        VITALS_WRITABLE /dev/disk9s1
        /dev/disk3s1 10000 2000 7000 23% /System/Volumes/Data
        /dev/disk3s5 10000 2000 7000 23% /Volumes/Recovery
        /dev/disk12s1 20000 8000 5000 62% /Volumes/External Storage (USB)
        /dev/disk12s2 20000 1000 5000 17% /Volumes/Read Only
        /dev/disk13s1 400 100 200 33% /Volumes/Virtual Image
        /dev/disk9s1 30000 10000 20000 33% /Volumes/exFAT Drive
        server:/share 30000 10000 20000 33% /Volumes/Network Share
        VITALS_PHYSICAL_DISKS
        \(physical)
        VITALS_APFS_VOLUMES
        \(apfs)
        VITALS_END_VOLUMES
        """ + "\n"

    let result = try MacCollector.parseHostSample(output, host: .macbook)
    #expect(
        result.volumes.map(\.name) == ["Startup disk", "External Storage (USB)", "exFAT Drive"])
    #expect(result.volumes[1].capacity.used == 15_360_000)
    #expect(result.volumes[2].capacity.used == 10_240_000)
}

@Test func macFileDescriptorParserRejectsExitedOrReusedProcess() throws {
    let started = try #require(ISO8601DateFormatter().date(from: "2026-11-02T22:45:34Z"))
    let expected = "Mon Nov  2 22:45:34 2026"
    let recycled = "Mon Nov  2 22:45:35 2026"
    #expect(
        MacCollector.parseFileDescriptors("\(expected)\n0\n\(expected)", startedAt: started) == 0)
    #expect(
        MacCollector.parseFileDescriptors("\(expected)\n6\n\(recycled)", startedAt: started) == nil)
    #expect(MacCollector.parseFileDescriptors("\(expected)\n6", startedAt: started) == nil)
}
