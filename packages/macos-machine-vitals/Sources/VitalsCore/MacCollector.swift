import Foundation

package struct MacCollector: Sendable {
    package init() {}

    package func sample(_ host: Host) async throws -> HostSample {
        let output = try await run(Self.hostProbe, on: host)
        return try Self.parseHostSample(output, host: host)
    }

    package func processes(_ host: Host, pids: [Int]? = nil) async throws -> [ProcessSample] {
        let selected = Set(pids ?? []).filter { $0 > 0 }.sorted()
        if pids != nil && selected.isEmpty { return [] }

        let psSelection =
            pids == nil ? "-ax" : "-p " + selected.map(String.init).joined(separator: ",")
        let topSelection = selected.map { "-pid \($0)" }.joined(separator: " ")
        let limit = pids == nil ? 100_000 : selected.count
        let script = """
            set -eu
            export LC_ALL=C TZ=UTC

            identities() {
              /bin/ps \(psSelection) -ww -c -o pid= -o lstart= -o state= -o rss= -o comm=
            }

            # A tracked process can exit before either call to ps. An empty selection is valid.
            printf 'VITALS_PS_BEFORE\\n'
            identities \(pids == nil ? "" : "|| :")
            printf 'VITALS_TOP\\n'
            /usr/bin/top -F -R -l 2 -s 1 -n \(limit) \(topSelection) -stats pid,cpu,th
            printf 'VITALS_PS_AFTER\\n'
            identities \(pids == nil ? "" : "|| :")
            """
        return try Self.parseProcesses(try await run(script, on: host))
    }

    package func fileDescriptors(_ host: Host, process: ProcessSample) async throws -> Int? {
        guard process.pid > 0, let startedAt = process.startedAt else { return nil }
        let script = """
            set -eu
            export LC_ALL=C TZ=UTC

            before=$(/bin/ps -p \(process.pid) -o lstart=) || exit 0
            printf '%s\\n' "$before"
            records=$(/usr/sbin/lsof -nPw -p \(process.pid) -F f) || exit 0
            printf '%s\\n' "$records" | /usr/bin/awk '
              /^p\(process.pid)$/ { found = 1 }
              /^f[0-9]+$/ { count++ }
              END { if (found) print count + 0 }
            '
            /bin/ps -p \(process.pid) -o lstart= || :
            """
        let output = try await run(script, on: host)
        return Self.parseFileDescriptors(output, startedAt: startedAt)
    }

    private func run(_ script: String, on host: Host) async throws -> String {
        let input = Data((script + "\n").utf8)
        let output: Data
        switch host {
        case .macbook:
            output = try await CommandRunner.run("/bin/sh", arguments: ["-s"], input: input)
        case .karpathy, .jobs:
            output = try await CommandRunner.run(
                "/usr/bin/ssh",
                arguments: CommandRunner.sshArguments + [host.rawValue, "/bin/sh", "-s"],
                input: input
            )
        case .windows, .torvalds, .liskov:
            preconditionFailure("The macOS collector requires a Mac.")
        }
        return String(decoding: output, as: UTF8.self)
    }

    // Counter samples are timed on the target. Only machine counters and
    // interface/disk names are emitted by netstat and ioreg.
    private static let hostProbe = #"""
        set -eu
        export LC_ALL=C

        counters() {
          printf 'VITALS_COUNTERS %s\n' "$(/bin/date +%s.%N)"
          rows=$(/usr/sbin/netstat -ibn)
          printf '%s\n' "$rows" | /usr/bin/awk '
            $3 ~ /^<Link#/ {
              sub(/\*$/, "", $1)
              print "Network", $1, $(NF-4), $(NF-1), $(NF-5), $(NF-2)
            }
          '
          rows=$(/usr/sbin/ioreg -rl -c IOBlockStorageDriver -d 2 -w 0)
          printf '%s\n' "$rows" | /usr/bin/awk '
            /^\+-o IOBlockStorageDriver / || /"Statistics" = / || /"BSD Name" = / || /"Whole" = /
          '
          printf 'VITALS_END_COUNTERS\n'
        }

        additional_volumes() {
          mounts=$(/sbin/mount)
          writable=$(printf '%s\n' "$mounts" | /usr/bin/awk '
            $1 ~ /^\/dev\/disk[0-9]+(s[0-9]+)*$/ && $2 == "on" && $3 ~ /^\/Volumes\// {
              flags = $0
              sub(/^.* \(/, "", flags)
              sub(/\)$/, "", flags)
              count = split(flags, options, ", ")
              local = excluded = 0
              for (i = 1; i <= count; i++) {
                if (options[i] == "local") local = 1
                if (options[i] == "read-only" || options[i] == "nobrowse") excluded = 1
              }
              if (local && !excluded) print $1
            }
          ')
          [ -n "$writable" ] || return 0
          printf '%s\n' "$writable" | while IFS= read -r device; do
            # The disk may be ejected after mount discovery.
            if volume=$(/bin/df -lkP "$device"); then
              printf 'VITALS_WRITABLE %s\n%s\n' "$device" "$volume"
            fi
          done
          printf 'VITALS_PHYSICAL_DISKS\n'
          /usr/sbin/diskutil list -plist physical || :
          printf 'VITALS_APFS_VOLUMES\n'
          /usr/sbin/diskutil apfs list -plist || :
          printf 'VITALS_END_VOLUMES\n'
        }

        printf 'VITALS_MAC\n'
        /usr/sbin/sysctl hw.memsize kern.num_files kern.maxfiles kern.boottime vm.loadavg vm.swapusage
        /usr/sbin/sysctl -i kern.memorystatus_vm_pressure_level
        /usr/bin/vm_stat
        /bin/df -kP /System/Volumes/Data
        counters
        /usr/bin/top -F -R -l 2 -s 1 -n 0
        counters
        additional_volumes
        """#

    static func parseHostSample(_ output: String, host: Host, sampledAt: Date = .now) throws
        -> HostSample
    {
        let lines = output.split(whereSeparator: \.isNewline)
        guard lines.contains("VITALS_MAC") else { throw MacSampleError.unrecognizedHost }
        var values: [String: Substring] = [:]
        for line in lines {
            let pair = line.split(separator: ":", maxSplits: 1)
            if pair.count == 2 {
                values[String(pair[0])] = pair[1].drop(while: \.isWhitespace)
            }
        }

        var cpu: Double?
        if lines.filter({ $0.hasPrefix("CPU usage:") }).count == 2,
            let match = values["CPU usage"]?.firstMatch(of: #/([0-9.]+)% idle/#),
            let idle = Double(match.1), (0...100).contains(idle)
        {
            cpu = 100 - idle
        }

        let pageSize = values["Mach Virtual Memory Statistics"]?
            .firstMatch(of: #/page size of (\d+) bytes/#).flatMap { Double($0.1) }
        let wired = pages(values["Pages wired down"])
        let compressed = pages(values["Pages occupied by compressor"])
        var memory: Capacity?
        if let pageSize, pageSize > 0, let wired, let compressed,
            let anonymous = pages(values["Anonymous pages"]),
            let purgeable = pages(values["Pages purgeable"]),
            let total = values["hw.memsize"].flatMap(Double.init), total.isFinite, total > 0
        {
            // File cache is reclaimable. Count resident anonymous, wired, and
            // physical compressor pages, letting purgeable memory remain available.
            memory = Capacity(
                used: min(total, (max(0, anonymous - purgeable) + wired + compressed) * pageSize),
                total: total
            )
        }

        let bootedAt = values["kern.boottime"]?.firstMatch(of: #/\bsec = (\d+)/#)
            .flatMap { Double($0.1) }.map(Date.init(timeIntervalSince1970:))

        var facts: [Fact] = []
        func add(_ name: String, _ value: Double?, _ unit: Fact.Unit) {
            if let value, value.isFinite && value >= 0 {
                facts.append(Fact(name: name, value: value, unit: unit))
            }
        }

        if let pageSize, let wired, let compressed {
            add("Wired memory", wired * pageSize, .bytes)
            add("Compressed memory", compressed * pageSize, .bytes)
        }
        add("Open files", values["kern.num_files"].flatMap(Double.init), .count)
        add("Open-file limit", values["kern.maxfiles"].flatMap(Double.init), .count)
        if let summary = values["Processes"] {
            let counts = processSummary(summary)
            if let total = counts["total"] {
                add("Processes", total, .count)
                add("Stuck processes", counts["stuck"] ?? 0, .count)
            }
            add("Running processes", counts["running"], .count)
            add("Threads", counts["threads"], .count)
        }

        if let load = values["vm.loadavg"]?.split(whereSeparator: \.isWhitespace).compactMap({
            Double($0)
        }),
            load.count == 3
        {
            add("Load average (1 min)", load[0], .scalar)
            add("Load average (5 min)", load[1], .scalar)
            add("Load average (15 min)", load[2], .scalar)
        }

        if let swap = values["vm.swapusage"]?.firstMatch(
            of: #/total = ([0-9.]+[BKMGT])\s+used = ([0-9.]+[BKMGT])/#)
        {
            add("Swap used", bytes(swap.2), .bytes)
            add("Swap allocated", bytes(swap.1), .bytes)
        }

        let samples = output.components(separatedBy: "\nVITALS_COUNTERS ").dropFirst()
            .compactMap(MacCounters.init)
        if let bootedAt, let last = samples.last {
            add("Uptime", last.timestamp - bootedAt.timeIntervalSince1970, .seconds)
        }
        let before = samples.count == 2 ? samples[0] : nil
        let after = samples.count == 2 ? samples[1] : nil
        let disks = after?.disks(from: before) ?? []
        let interfaces = after?.interfaces(from: before) ?? []
        let pressure = values["kern.memorystatus_vm_pressure_level"].flatMap { Int($0) }
        return HostSample(
            host: host, sampledAt: sampledAt, bootedAt: bootedAt, cpu: cpu, memory: memory,
            volumes: volumes(lines, output: output), disks: disks, interfaces: interfaces,
            facts: facts, elevatedMemoryPressure: pressure == 2 || pressure == 4
        )
    }

    private static func volumes(_ lines: [Substring], output: String) -> [Volume] {
        var volumes: [Volume] = []
        let writable = Set(
            lines.compactMap { line in
                line.hasPrefix("VITALS_WRITABLE ")
                    ? String(line.dropFirst("VITALS_WRITABLE ".count)) : nil
            })
        let physical = Self.plist(
            "VITALS_PHYSICAL_DISKS", until: "VITALS_APFS_VOLUMES", in: output,
            as: MacPhysicalDisks.self)
        let apfs = Self.plist(
            "VITALS_APFS_VOLUMES", until: "VITALS_END_VOLUMES", in: output, as: MacAPFSVolumes.self)
        let dataDisks = physical?.identifiers ?? []
        let allowed = dataDisks.union(apfs?.dataVolumes(on: dataDisks) ?? [])
        var includedMounts: Set<Substring> = []
        for line in lines where line.hasPrefix("/dev/disk") {
            let fields = line.split(maxSplits: 5, whereSeparator: \.isWhitespace)
            guard fields.count == 6, let capacity = Double(fields[1]), capacity.isFinite,
                capacity > 0,
                let available = Double(fields[3]), (0...capacity).contains(available)
            else { continue }

            let mount = fields[5].drop(while: \.isWhitespace)
            let name: String
            if mount == "/System/Volumes/Data" {
                name = "Startup disk"
            } else {
                let device = String(fields[0])
                guard mount.hasPrefix("/Volumes/"), writable.contains(device),
                    allowed.contains(String(device.dropFirst("/dev/".count)))
                else { continue }
                name = String(mount.dropFirst("/Volumes/".count))
            }

            // APFS volumes share a container. Use the available space rather than
            // local allocations to show the remaining headroom for new writes.
            if includedMounts.insert(mount).inserted {
                volumes.append(
                    Volume(
                        name: name,
                        capacity: Capacity(
                            used: (capacity - available) * 1_024, total: capacity * 1_024)
                    ))
            }
        }
        return volumes
    }

    private static func plist<T: Decodable>(
        _ beginning: String, until end: String, in output: String, as type: T.Type
    ) -> T? {
        guard let start = output.range(of: "\n\(beginning)\n")?.upperBound,
            let stop = output.range(of: "\n\(end)\n", range: start..<output.endIndex)?.lowerBound
        else { return nil }
        return try? PropertyListDecoder().decode(type, from: Data(output[start..<stop].utf8))
    }

    private static func pages(_ text: Substring?) -> Double? {
        guard let text,
            let count = UInt64(text.trimmingCharacters(in: CharacterSet(charactersIn: ".")))
        else { return nil }
        return Double(count)
    }

    private static func bytes(_ field: Substring) -> Double? {
        let units: [Character: Double] = [
            "B": 1, "K": 1_024, "M": 1_048_576, "G": 1_073_741_824, "T": 1_099_511_627_776,
            "P": 1_125_899_906_842_624,
        ]
        guard let unit = field.last, let scale = units[unit], let value = Double(field.dropLast()),
            value.isFinite, value >= 0
        else { return nil }
        return value * scale
    }

    private static func processSummary(_ summary: Substring) -> [Substring: Double] {
        var counts: [Substring: Double] = [:]
        for entry in summary.split(separator: ",") {
            let fields = entry.split(whereSeparator: \.isWhitespace)
            if fields.count == 2, let count = Double(fields[0]) {
                counts[fields[1]] = count
            }
        }
        return counts
    }

    static func parseProcesses(_ output: String) throws -> [ProcessSample] {
        let sections = output.components(separatedBy: "\nVITALS_PS_AFTER\n")
        guard sections.count == 2 else { throw MacSampleError.unrecognizedProcesses }
        let sampled = sections[0].components(separatedBy: "\nVITALS_TOP\n")
        guard sampled.count == 2 else { throw MacSampleError.unrecognizedProcesses }
        let before = identities(sampled[0])
        let after = identities(sections[1])
        let formatter = startTimeFormatter()
        let topRows = sampled[1].split(whereSeparator: \.isNewline)
        let frames = topRows.indices.filter { topRows[$0].hasPrefix("Processes:") }
        let header =
            frames.count == 2
            ? topRows[frames[1]...].firstIndex {
                $0.split(whereSeparator: \.isWhitespace).first == "PID"
            } : nil
        var stats: [Int: (cpu: Double?, threads: Int?)] = [:]
        if let header {
            for row in topRows.suffix(from: header + 1) {
                let fields = row.split(whereSeparator: \.isWhitespace)
                if fields.count == 3, let pid = Int(fields[0]) {
                    let cpu = Double(fields[1]).flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }
                    stats[pid] = (
                        cpu, fields[2].split(separator: "/").first.flatMap { Int($0) }
                    )
                }
            }
        }
        return after.keys.sorted().compactMap { pid in
            guard let identity = after[pid] else { return nil }
            // top's two-sample usage can belong to the previous owner of a reused PID.
            let reading = before[pid]?.start == identity.start ? stats[pid] : nil
            return ProcessSample(
                pid: pid, name: identity.name, startedAt: formatter.date(from: identity.start),
                cpu: reading?.cpu, memory: identity.memory, state: stateName(identity.state),
                threads: reading?.threads
            )
        }
    }

    static func parseFileDescriptors(_ output: String, startedAt: Date) -> Int? {
        let lines = output.split(whereSeparator: \.isNewline)
        guard lines.count == 3 else { return nil }
        let formatter = startTimeFormatter()
        guard formatter.date(from: normalizedDate(lines[0])) == startedAt,
            formatter.date(from: normalizedDate(lines[2])) == startedAt,
            let count = Int(lines[1]), count >= 0
        else { return nil }
        return count
    }

    private static func identities(_ output: String) -> [Int: (
        start: String, state: String, memory: Double?, name: String
    )] {
        var identities: [Int: (start: String, state: String, memory: Double?, name: String)] = [:]
        for row in output.split(whereSeparator: \.isNewline) {
            let fields = row.split(maxSplits: 8, whereSeparator: \.isWhitespace)
            if fields.count == 9, let pid = Int(fields[0]), pid > 0 {
                identities[pid] = (
                    fields[1...5].joined(separator: " "), String(fields[6]),
                    UInt64(fields[7]).map { Double($0) * 1_024 },
                    fields[8].trimmingCharacters(in: .whitespaces)
                )
            }
        }
        return identities
    }

    private static func stateName(_ code: String) -> String {
        switch code.first {
        case "I": "Idle"
        case "R": "Runnable"
        case "S": "Sleeping"
        case "T": "Stopped"
        case "U": "Blocked"
        case "Z": "Zombie"
        default: code
        }
    }

    private static func normalizedDate(_ text: Substring) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func startTimeFormatter() -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .gmt
        formatter.dateFormat = "EEE MMM d HH:mm:ss yyyy"
        return formatter
    }
}

private struct MacCounters {
    let timestamp: Double
    private var links: [String: [UInt64?]] = [:]
    private var devices: [String: (name: String, stats: [String: UInt64])] = [:]

    init?(_ block: String) {
        let lines = block.split(whereSeparator: \.isNewline)
        guard let first = lines.first, let timestamp = Double(first), timestamp.isFinite,
            lines.contains("VITALS_END_COUNTERS")
        else { return nil }
        self.timestamp = timestamp

        var diskID: String?
        var stats: [String: UInt64] = [:]
        var whole = false
        var name: String?
        func recordDisk() {
            if let diskID, let name, whole && !stats.isEmpty {
                self.devices[diskID] = (name, stats)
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
                // IOKit accumulates one duration in nanoseconds per completed transfer.
                latency = (readTime + writeTime) / (reads + writes) / 1_000_000
            }
            return Disk(
                name: device.name, read: delta("Bytes (Read)").map { $0 / elapsed },
                write: delta("Bytes (Write)").map { $0 / elapsed }, latency: latency
            )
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
                includeInTotal: name.wholeMatch(of: #/en\d+/#) != nil
            )
        }.sorted { $0.name < $1.name }
    }

    private static func delta(_ first: UInt64?, _ second: UInt64?) -> Double? {
        guard let first, let second, second >= first else { return nil }
        return Double(second - first)
    }
}

private enum MacSampleError: LocalizedError {
    case unrecognizedHost
    case unrecognizedProcesses

    var errorDescription: String? {
        switch self {
        case .unrecognizedHost: "The macOS host sample could not be recognized."
        case .unrecognizedProcesses: "The macOS process list could not be recognized."
        }
    }
}
