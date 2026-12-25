import Foundation

package struct WindowsCollector: Sendable {
    package init() {}

    package func sample() async throws -> HostSample {
        try Self.decodeHost(await fetch(mode: "host"))
    }

    package func processes(pids: [Int]? = nil) async throws -> [ProcessSample] {
        guard let pids else { return try Self.decodeProcesses(await fetch(mode: "processes")) }
        let ids = Set(pids).sorted()
        guard ids.allSatisfy({ $0 > 0 && $0 <= UInt32.max }) else {
            throw Failure.invalidProcessID
        }
        // The encoded Windows command has room for at least 24 full-width IDs.
        let batchSize = 24
        var result: [ProcessSample] = []
        for start in stride(from: 0, to: ids.count, by: batchSize) {
            let batch = ids[start..<min(start + batchSize, ids.count)]
            let data = try await fetch(mode: "processes", ids: batch)
            result.append(contentsOf: try Self.decodeProcesses(data))
        }
        return result
    }

    private func fetch(mode: String, ids: ArraySlice<Int> = []) async throws -> Data {
        let script = try Self.compressedScript.get()
        let processIDs = ids.map(String.init).joined(separator: ",")
        // Compress before UTF-16/Base64 encoding to fit the Windows command line.
        // Sending the complete command lets both SSH hops run with stdin closed.
        let launcher = """
            $ErrorActionPreference = 'Stop'
            $ProgressPreference = 'SilentlyContinue'
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
            try {
                $bytes = [Convert]::FromBase64String('\(script)')
                $buffer = [IO.MemoryStream]::new($bytes)
                $stream = [IO.Compression.DeflateStream]::new($buffer, [IO.Compression.CompressionMode]::Decompress)
                $reader = [IO.StreamReader]::new($stream)
                & ([ScriptBlock]::Create($reader.ReadToEnd())) '\(mode)' '\(processIDs)'
            } catch {
                @{ error = $_.ToString() } | ConvertTo-Json -Compress
            }
            """
        let bytes = launcher.utf16.flatMap { [UInt8(truncatingIfNeeded: $0), UInt8($0 >> 8)] }
        let command =
            "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand "
            + Data(bytes).base64EncodedString()
        guard command.utf8.count < 8_000 else { throw Failure.commandTooLong }

        // Karpathy already has the desktop's restricted OpenSSH key and pinned host key.
        let relay =
            "/usr/bin/ssh \(CommandRunner.sshArguments.joined(separator: " ")) desktop \(command)"
        let data = try await CommandRunner.run(
            "/usr/bin/ssh", arguments: CommandRunner.sshArguments + ["karpathy", relay])
        if let error = try? JSONDecoder().decode(RemoteFailure.self, from: data) {
            throw error
        }
        return data
    }

    private static let compressedScript = Result<String, any Error> {
        let bundle: Bundle
        if Bundle.main.bundleURL.pathExtension == "app" {
            guard
                let url = Bundle.main.url(
                    forResource: "MachineVitals_VitalsCore", withExtension: "bundle"),
                let packaged = Bundle(url: url)
            else { throw Failure.missingScript }
            bundle = packaged
        } else {
            bundle = .module
        }
        guard let url = bundle.url(forResource: "windows-vitals", withExtension: "ps1") else {
            throw Failure.missingScript
        }
        let contents = try Data(contentsOf: url)
        return try (contents as NSData).compressed(using: .zlib).base64EncodedString()
    }

    static func decodeHost(_ data: Data) throws -> HostSample {
        let raw = try decode(HostReading.self, from: data)
        guard raw.bootedAt <= raw.sampledAt, raw.memoryTotal > 0,
            raw.memoryAvailable >= 0, raw.memoryAvailable <= raw.memoryTotal,
            raw.cpu.map({ (0...100).contains($0) }) ?? true,
            raw.volumes.allSatisfy({ $0.size > 0 && $0.free >= 0 && $0.free <= $0.size })
        else {
            throw Failure.invalidHostSample
        }
        let volumes = raw.volumes.sorted { $0.name < $1.name }.map {
            Volume(name: $0.name, capacity: Capacity(used: $0.size - $0.free, total: $0.size))
        }
        let disks = raw.disks.sorted { $0.name < $1.name }.map {
            Disk(
                name: $0.name, read: $0.read, write: $0.write,
                busy: $0.idle.flatMap { (0...100).contains($0) ? 100 - $0 : nil },
                queue: $0.queue)
        }
        let network = raw.network.sorted { $0.name < $1.name }
        let interfaces = network.map {
            NetworkInterface(
                name: $0.name, receive: $0.receive, send: $0.send,
                includeInTotal: isPhysicalInterface($0.name), errorCount: $0.packetErrors)
        }
        let interfaceErrors = network.filter { isPhysicalInterface($0.name) }.compactMap(
            \.packetErrors)
        let cumulativeErrors = interfaceErrors.isEmpty ? nil : interfaceErrors.reduce(0, +)
        let measurements: [(String, Double?, Fact.Unit)] = [
            ("CPU run queue", raw.runQueue, .count),
            ("Processes", raw.processes, .count),
            ("Threads", raw.threads, .count),
            ("Handles", raw.handles, .count),
            ("Committed memory", raw.committed, .bytes),
            ("Memory commit limit", raw.commitLimit, .bytes),
            ("Page file used", raw.pageUsed, .bytes),
            ("Page file allocated", raw.pageTotal, .bytes),
            ("Network packet errors since reset", cumulativeErrors, .count),
        ]
        let facts = measurements.compactMap { name, value, unit in
            value.map { Fact(name: name, value: $0, unit: unit) }
        }
        return HostSample(
            host: .windows, sampledAt: raw.sampledAt, bootedAt: raw.bootedAt, cpu: raw.cpu,
            memory: Capacity(used: raw.memoryTotal - raw.memoryAvailable, total: raw.memoryTotal),
            volumes: volumes, disks: disks, interfaces: interfaces, facts: facts,
            elevatedMemoryPressure: raw.memoryAvailable / raw.memoryTotal < 0.05)
    }

    static func decodeProcesses(_ data: Data) throws -> [ProcessSample] {
        try decode([ProcessSample].self, from: data)
    }

    private static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try decoder.decode(type, from: data)
    }

    private static func isPhysicalInterface(_ name: String) -> Bool {
        name.range(
            of: "Tailscale|Wintun|Loopback|Hyper-V|VirtualBox|VMware|Npcap",
            options: [.regularExpression, .caseInsensitive]) == nil
    }

    private struct HostReading: Decodable {
        struct Drive: Decodable {
            let name: String
            let size: Double
            let free: Double
        }

        struct DiskReading: Decodable {
            let name: String
            let read: Double?
            let write: Double?
            let idle: Double?
            let queue: Double?
        }

        struct InterfaceReading: Decodable {
            let name: String
            let receive: Double?
            let send: Double?
            let packetErrors: Double?
        }

        let sampledAt: Date
        let bootedAt: Date
        let cpu: Double?
        let memoryTotal: Double
        let memoryAvailable: Double
        let committed: Double?
        let commitLimit: Double?
        let volumes: [Drive]
        let disks: [DiskReading]
        let network: [InterfaceReading]
        let handles: Double?
        let processes: Double?
        let threads: Double?
        let runQueue: Double?
        let pageUsed: Double?
        let pageTotal: Double?
    }

    private enum Failure: LocalizedError {
        case missingScript
        case commandTooLong
        case invalidHostSample
        case invalidProcessID

        var errorDescription: String? {
            switch self {
            case .missingScript: "The Windows collector resource is missing."
            case .commandTooLong: "The Windows collection command is too long."
            case .invalidHostSample:
                "Windows returned an invalid CPU, memory, disk, or uptime reading."
            case .invalidProcessID: "Windows received an invalid process ID."
            }
        }
    }

    private struct RemoteFailure: Decodable, LocalizedError {
        let error: String
        var errorDescription: String? { "Windows telemetry command failed. \(error)" }
    }
}
