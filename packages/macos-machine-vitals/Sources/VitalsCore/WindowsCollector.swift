import Foundation

package struct WindowsCollector: Sendable {
    package init() {}

    package func sample() async throws -> HostSample {
        try Self.decodeHost(await fetch(mode: "host"))
    }

    package func processes(pids: [Int] = []) async throws -> [ProcessSample] {
        guard !pids.isEmpty else {
            return try Self.decodeProcesses(await fetch(mode: "processes"))
        }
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
        do {
            let remoteError = try JSONDecoder().decode(RemoteFailure.self, from: data)
            throw remoteError
        } catch is DecodingError {
            return data
        }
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
        let measurements: [WindowsMeasurement] = [
            WindowsMeasurement(name: "CPU run queue", value: raw.runQueue, unit: .count),
            WindowsMeasurement(name: "Processes", value: raw.processes, unit: .count),
            WindowsMeasurement(name: "Threads", value: raw.threads, unit: .count),
            WindowsMeasurement(name: "Handles", value: raw.handles, unit: .count),
            WindowsMeasurement(name: "Committed memory", value: raw.committed, unit: .bytes),
            WindowsMeasurement(name: "Memory commit limit", value: raw.commitLimit, unit: .bytes),
            WindowsMeasurement(name: "Page file used", value: raw.pageUsed, unit: .bytes),
            WindowsMeasurement(name: "Page file allocated", value: raw.pageTotal, unit: .bytes),
            WindowsMeasurement(
                name: "Network packet errors since reset", value: cumulativeErrors, unit: .count),
        ]
        let facts = measurements.compactMap { item in
            item.value.map { Fact(name: item.name, value: $0, unit: item.unit) }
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
        let sampledAt: Date
        let bootedAt: Date
        let cpu: Double?
        let memoryTotal: Double
        let memoryAvailable: Double
        let committed: Double?
        let commitLimit: Double?
        let volumes: [WindowsDrive]
        let disks: [WindowsDiskReading]
        let network: [WindowsInterfaceReading]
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

/// Fetches workstation overview vitals from Hub's `agents` dispatch status
/// endpoint (`toolkit` push pipeline) in a single HTTP request, eliminating
/// background SSH polling for MacBook, Karpathy, Jobs, and Windows.
package struct ToolkitVitalsCollector: Sendable {
    package static let defaultEndpoint =
        "https://hub.tailnet-1a49.ts.net/api/agents/trpc/dispatch.status"

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        config.timeoutIntervalForResource = 8
        return URLSession(configuration: config)
    }()

    private static let maxAgeSeconds: TimeInterval = 120

    package struct WorkerPayload: Decodable, Sendable {
        package let id: String
        package let label: String
        package let online: Bool
        package let cpuUtilPct: Double?
        package let cpuCores: Int?
        package let memoryUsedPct: Double?
        package let freeMemoryMb: Int?
        package let memoryPressure: String?
        package let loadAvg1m: Double?
        package let iowaitPct: Double?
        package let diskUsedPct: Double?
        package let diskFreeGb: Double?
        package let inodeUsedPct: Double?
        package let processCount: Int?
        package let vitalsObservedAt: String?
        package let activeAgents: Int?
    }

    private struct TrpcEnvelope: Decodable {
        let result: TrpcResultBody
    }

    private let endpoint: String

    package init(endpoint: String = ToolkitVitalsCollector.defaultEndpoint) {
        self.endpoint = endpoint
    }

    package func sampleAll(now: Date = .now) async throws -> [Host: HostSample] {
        guard let url = URL(string: endpoint) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return try Self.decodeSamples(from: data, now: now)
    }

    package static func decodeSamples(
        from data: Data, now: Date = .now
    ) throws -> [Host: HostSample] {
        let envelope = try JSONDecoder().decode(TrpcEnvelope.self, from: data)
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let fallbackIso = ISO8601DateFormatter()
        var out: [Host: HostSample] = [:]
        for worker in envelope.result.data.workers {
            guard worker.online, let host = mapHost(worker) else { continue }
            let observed: Date
            if let raw = worker.vitalsObservedAt,
                let parsed = iso.date(from: raw) ?? fallbackIso.date(from: raw)
            {
                guard now.timeIntervalSince(parsed) <= maxAgeSeconds else { continue }
                observed = parsed
            } else {
                observed = now
            }
            if let sample = makeHostSample(host: host, worker: worker, sampledAt: observed) {
                out[host] = sample
            }
        }
        return out
    }

    private static func mapHost(_ worker: WorkerPayload) -> Host? {
        let keys = [worker.id, worker.label].map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
                .replacingOccurrences(of: ".local", with: "")
        }
        for key in keys {
            switch key {
            case "macbook", "jerreds-macbook-pro", "macbook-pro-m4": return .macbook
            case "karpathy", "mac-mini", "karpathy-linux": return .karpathy
            case "jobs", "jerreds-mac-mini": return .jobs
            case "desktop", "jerred-desktop", "windows": return .windows
            case _: continue
            }
        }
        return nil
    }

    private static func makeHostSample(
        host: Host, worker: WorkerPayload, sampledAt: Date
    ) -> HostSample? {
        guard let cpu = worker.cpuUtilPct else { return nil }
        var sample = HostSample(
            host: host,
            sampledAt: sampledAt,
            cpu: cpu,
            memory: makeMemoryCapacity(worker),
            volumes: makeVolumes(host: host, worker: worker),
            disks: [],
            interfaces: [],
            facts: makeFacts(worker)
        )
        sample.elevatedMemoryPressure =
            worker.memoryPressure == "warn" || worker.memoryPressure == "critical"
        return sample
    }

    private static func makeMemoryCapacity(_ worker: WorkerPayload) -> Capacity? {
        guard let usedPct = worker.memoryUsedPct else { return nil }
        if let freeMb = worker.freeMemoryMb, usedPct < 100 {
            let freeBytes = Double(freeMb) * 1024 * 1024
            let totalBytes = freeBytes / max(0.01, (100 - usedPct) / 100)
            return Capacity(used: max(0, totalBytes - freeBytes), total: totalBytes)
        }
        return Capacity(used: usedPct, total: 100)
    }

    private static func makeVolumes(host: Host, worker: WorkerPayload) -> [Volume] {
        guard let diskPct = worker.diskUsedPct else { return [] }
        let totalBytes: Double
        let usedBytes: Double
        if let freeGb = worker.diskFreeGb, diskPct < 100 {
            let freeBytes = freeGb * 1024 * 1024 * 1024
            totalBytes = freeBytes / max(0.01, (100 - diskPct) / 100)
            usedBytes = max(0, totalBytes - freeBytes)
        } else {
            totalBytes = 100
            usedBytes = diskPct
        }
        return [
            Volume(
                name: host == .windows ? "C:" : "/",
                capacity: Capacity(used: usedBytes, total: totalBytes))
        ]
    }

    private static func makeFacts(_ worker: WorkerPayload) -> [Fact] {
        var facts: [Fact] = []
        if let load1m = worker.loadAvg1m {
            facts.append(Fact(name: "Load (1m)", value: load1m, unit: .scalar))
        }
        if let inodes = worker.inodeUsedPct {
            facts.append(Fact(name: "Inodes used", value: inodes, unit: .percent))
        }
        if let iowait = worker.iowaitPct {
            facts.append(Fact(name: "I/O wait", value: iowait, unit: .percent))
        }
        if let procs = worker.processCount {
            facts.append(Fact(name: "Processes", value: Double(procs), unit: .count))
        }
        if let agents = worker.activeAgents {
            facts.append(Fact(name: "Active agents", value: Double(agents), unit: .count))
        }
        return facts
    }
}

private struct WindowsMeasurement {
    let name: String
    let value: Double?
    let unit: Fact.Unit
}

private struct WindowsDrive: Decodable {
    let name: String
    let size: Double
    let free: Double
}

private struct WindowsDiskReading: Decodable {
    let name: String
    let read: Double?
    let write: Double?
    let idle: Double?
    let queue: Double?
}

private struct WindowsInterfaceReading: Decodable {
    let name: String
    let receive: Double?
    let send: Double?
    let packetErrors: Double?
}

private struct TrpcDataBody: Decodable {
    let workers: [ToolkitVitalsCollector.WorkerPayload]
}

private struct TrpcResultBody: Decodable {
    let data: TrpcDataBody
}
