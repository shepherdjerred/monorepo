public import ErrorsClient
import Foundation
import Synchronization

/// First-party Errors client helper for MachineVitals (`hub` / macOS menu-bar utility).
public enum MachineVitalsErrorReporting {
    public static let canonicalDsn =
        "https://2a8abe289fff4fe183bb9c642f9f12fd@logging.sjer.red/40"

    private static let activeReporter = Mutex<ErrorsReporter?>(nil)

    public static var shared: ErrorsReporter? {
        activeReporter.withLock { $0 }
    }

    public static func makeClient(
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) throws -> ErrorsEnvelopeClient {
        let raw = dsnOverride ?? ErrorsEnvelopeClient.resolveDsn() ?? canonicalDsn
        let parsed = try ParsedErrorsDsn(rawValue: raw)
        let resolvedRelease =
            release
            ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
        return ErrorsEnvelopeClient(
            dsn: parsed,
            service: "macos-machine-vitals",
            environment: environment,
            release: resolvedRelease
        )
    }

    /// Start offline-queued error and crash reporting for Machine Vitals.
    @discardableResult
    public static func start(
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) -> ErrorsReporter? {
        if let existing = activeReporter.withLock({ $0 }) {
            return existing
        }
        let client: ErrorsEnvelopeClient
        do {
            client = try makeClient(
                dsnOverride: dsnOverride,
                environment: environment,
                release: release
            )
        } catch is ErrorsDsnError {
            return nil
        } catch {
            return nil
        }
        let reporter = ErrorsReporter(client: client, component: "macos-app")
        activeReporter.withLock { $0 = reporter }
        reporter.start()
        return reporter
    }
}

struct MacCounters {
    let timestamp: Double
    private var links: [String: [UInt64?]] = [:]
    private var devices: [String: (name: String, stats: [String: UInt64])] = [:]

    init?(_ block: String) {
        let lines = block.split(whereSeparator: \.isNewline)
        guard let first = lines.first, let parsedTimestamp = Double(first),
            parsedTimestamp.isFinite, lines.contains("VITALS_END_COUNTERS")
        else { return nil }
        timestamp = parsedTimestamp

        var diskID: String?
        var stats: [String: UInt64] = [:]
        var whole = false
        var name: String?
        func recordDisk() {
            if let diskID, let name, whole && !stats.isEmpty {
                devices[diskID] = (name, stats)
            }
        }
        for line in lines.dropFirst().prefix(while: { $0 != "VITALS_END_COUNTERS" }) {
            if line.hasPrefix("Network ") {
                let fields = line.split(separator: " ")
                if fields.count == 6 && fields[1] != "lo0" {
                    links[String(fields[1])] = fields[2...].map { UInt64($0) }
                }
            } else if line.hasPrefix("+-o ") {
                recordDisk()
                diskID = line.firstMatch(of: #/\bid (0x[0-9a-f]+),/#).map { String($0.1) }
                stats = [:]
                whole = false
                name = nil
            } else if line.contains("\"Statistics\" = ") {
                for match in line.matches(of: #/"([A-Za-z ]+ \([A-Za-z]+\))"=(\d+)/#) {
                    stats[String(match.1)] = UInt64(match.2)
                }
            } else if line.contains("\"Whole\" = Yes") {
                whole = true
            } else if let match = line.firstMatch(of: #/"BSD Name" = "(disk\d+)"/#) {
                name = String(match.1)
            }
        }
        recordDisk()
    }

    func disks(from previous: Self?) -> [Disk] {
        guard let previous else { return [] }
        let elapsed = timestamp - previous.timestamp
        guard (0.5...20).contains(elapsed) else { return [] }
        return devices.compactMap { id, device -> Disk? in
            guard let prior = previous.devices[id], prior.name == device.name else { return nil }
            func delta(_ key: String) -> Double? { Self.delta(prior.stats[key], device.stats[key]) }
            var latency: Double?
            if let reads = delta("Operations (Read)"), let writes = delta("Operations (Write)"),
                reads + writes > 0, let readTime = delta("Total Time (Read)"),
                let writeTime = delta("Total Time (Write)")
            {
                latency = (readTime + writeTime) / (reads + writes) / 1_000_000
            }
            return Disk(
                name: device.name, read: delta("Bytes (Read)").map { $0 / elapsed },
                write: delta("Bytes (Write)").map { $0 / elapsed }, latency: latency)
        }.sorted { $0.name < $1.name }
    }

    func interfaces(from previous: Self?) -> [NetworkInterface] {
        guard let previous else { return [] }
        let elapsed = timestamp - previous.timestamp
        guard (0.5...20).contains(elapsed) else { return [] }
        return links.compactMap { name, current -> NetworkInterface? in
            guard let prior = previous.links[name] else { return nil }
            let rates = zip(prior, current).map { Self.delta($0, $1).map { $0 / elapsed } }
            let errors = rates[2...3].compactMap { $0 }
            return NetworkInterface(
                name: name, receive: rates[0], send: rates[1],
                errors: errors.count == 2 ? errors.reduce(0, +) : nil,
                includeInTotal: name.wholeMatch(of: #/en\d+/#) != nil)
        }.sorted { $0.name < $1.name }
    }

    private static func delta(_ first: UInt64?, _ second: UInt64?) -> Double? {
        guard let first, let second, second >= first else { return nil }
        return Double(second - first)
    }
}

enum MacSampleError: LocalizedError {
    case unrecognizedHost
    case unrecognizedProcesses

    var errorDescription: String? {
        switch self {
        case .unrecognizedHost: "The macOS host sample could not be recognized."
        case .unrecognizedProcesses: "The macOS process list could not be recognized."
        }
    }
}
