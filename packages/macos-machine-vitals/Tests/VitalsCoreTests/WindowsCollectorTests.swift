import Foundation
import Testing

@testable import VitalsCore

@Test func windowsHostNormalizesVolumeAndPeripheralReadings() throws {
    let data = Data(
        """
        {
          "sampledAt": 1700001000, "bootedAt": 1700000000, "cpu": 24,
          "memoryTotal": 64000, "memoryAvailable": 16000,
          "volumes": [{"name":"C:","size":1000,"free":220}],
          "disks": [{"name":"0 C:","read":10,"write":100,"idle":82,"queue":3}],
          "network": [
            {"name":"Ethernet","receive":1024,"send":512,"packetErrors":3},
            {"name":"Tailscale Tunnel","receive":512,"send":256,"packetErrors":5}
          ],
          "handles": 1784, "threads": 95, "runQueue": 2
        }
        """.utf8)
    let result = try WindowsCollector.decodeHost(data)

    #expect(result.memory?.percent == 75)
    #expect(result.fullestVolume?.capacity.percent == 78)
    #expect(result.disks.first?.busy == 18)
    #expect(result.disks.first?.queue == 3)
    #expect(result.historyPoint.receive == 1024)
    #expect(result.historyPoint.send == 512)
    #expect(result.facts.first(where: { $0.name == "Handles" })?.value == 1784)
    #expect(
        result.facts.first(where: { $0.name == "Network packet errors since reset" })?.value == 3)
}

@Test func windowsProcessesKeepTheCreationTimestampAndOmitUnavailableCounters() throws {
    let data = Data(
        """
        [
          {"pid":142,"name":"worker.exe","startedAt":1700000001.123,"cpu":3.5,"memory":512000,
           "threads":7,"handles":61,"read":100,"write":400},
          {"pid":4,"name":"System","startedAt":null,"cpu":null,"memory":32768,"threads":14}
        ]
        """.utf8)
    let result = try WindowsCollector.decodeProcesses(data)
    let worker = try #require(result.first?.identity(on: .windows))
    #expect(worker.startedAt == Date(timeIntervalSince1970: 1_700_000_001.123))
    #expect(result.first?.handles == 61)
    #expect(result.first?.read == 100)
    #expect(result.last?.cpu == nil)
    #expect(result.last?.identity(on: .windows) == nil)
}
