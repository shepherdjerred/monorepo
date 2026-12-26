import Foundation

package struct PrometheusCollector: Sendable {
    typealias Transport = @Sendable (URLRequest) async throws -> Data

    private let transport: Transport
    private let now: @Sendable () -> Date

    package init() {
        self.init(transport: Self.fetch)
    }

    init(transport: @escaping Transport, now: @escaping @Sendable () -> Date = { Date() }) {
        self.transport = transport
        self.now = now
    }

    package func sample(_ host: Host) async throws -> HostSample {
        let queries = try HostQueries(host)
        let vector: [VectorSample] = try await query(queries.current, timeout: "5s")
        let exporter = vector.filter { $0.signal == .exporter }
            .compactMap { sample in sample.point.value.map { (sample: sample, scrapedAt: $0) } }
            .max { $0.scrapedAt < $1.scrapedAt }
        guard let exporter else { throw PrometheusError.exporterDown }
        try Self.checkFreshness(scrape: exporter.scrapedAt, evaluatedAt: exporter.sample.point.time)
        guard let instance = exporter.sample.labels["instance"],
            let pod = exporter.sample.labels["pod"]
        else { throw PrometheusError.invalidResponse }

        // Keep data from one scrape target when exporter pods or addresses change.
        let active = vector.filter { $0.labels["instance"] == instance && $0.labels["pod"] == pod }
        let values = try HostValues(active)
        let sampledAt = Date(timeIntervalSince1970: exporter.scrapedAt)
        let bootedAt = values[.boot].flatMap { seconds in
            seconds > 0 && seconds <= exporter.scrapedAt
                ? Date(timeIntervalSince1970: seconds) : nil
        }
        return HostSample(
            host: host, sampledAt: sampledAt, bootedAt: bootedAt, cpu: values[.cpu],
            memory: Self.capacity(total: values[.memoryTotal], free: values[.memoryAvailable]),
            volumes: values.volumes, disks: values.disks, interfaces: values.interfaces,
            facts: values.facts,
            elevatedMemoryPressure: (values[.memoryStalled] ?? 0) >= 1
        )
    }

    package func history(_ host: Host) async throws -> [HistoryPoint] {
        let queries = try HostQueries(host)
        let step = 300
        let end = Int(now().timeIntervalSince1970) / step * step
        let start = end - 86_400
        let matrix: [MatrixSeries] = try await query(
            queries.history, timeout: "12s", range: (start: start, end: end, step: step)
        )
        var byTime: [Int: [Signal: Double]] = [:]
        for series in matrix {
            guard let signal = series.signal else { throw PrometheusError.invalidResponse }
            for point in series.points {
                guard let value = point.value else { continue }
                guard let time = Int(exactly: point.time), time >= start, time <= end,
                    (time - start).isMultiple(of: step),
                    byTime[time, default: [:]].updateValue(value, forKey: signal) == nil
                else { throw PrometheusError.invalidResponse }
            }
        }

        guard !byTime.isEmpty else { return [] }
        return stride(from: start, through: end, by: step).map { time in
            let values = byTime[time] ?? [:]
            return HistoryPoint(
                sampledAt: Date(timeIntervalSince1970: Double(time)),
                cpu: values[.cpu], memory: values[.memoryPercent], disk: values[.volumePercent],
                receive: values[.receive], send: values[.send]
            )
        }
    }

    package func workloads(_ host: Host) async throws -> [Workload] {
        let query = try WorkloadQueries(host).current
        let vector: [VectorSample] = try await self.query(query, timeout: "5s")
        guard let exporter = vector.first(where: { $0.signal == .podExporter }),
            let scrape = exporter.point.value
        else { throw PrometheusError.podExporterDown }
        try Self.checkFreshness(scrape: scrape, evaluatedAt: exporter.point.time)

        var pods: [PodKey: [Signal: Double]] = [:]
        for sample in vector where sample.signal != .podExporter {
            guard let key = PodKey(sample.labels), let signal = sample.signal else {
                throw PrometheusError.invalidResponse
            }
            if let value = sample.point.value {
                guard pods[key, default: [:]].updateValue(value, forKey: signal) == nil else {
                    throw PrometheusError.invalidResponse
                }
            }
        }

        // Inventory identifies the current incarnation of a pod whose name was reused.
        var byName: [String: (timestamp: Double, workload: Workload)] = [:]
        for (key, metrics) in pods {
            guard let seenAt = metrics[.pod] else { continue }
            let workload = Workload(
                namespace: key.namespace, name: key.name, cpu: metrics[.podCPU],
                memory: metrics[.podMemory]
            )
            if let previous = byName[workload.id], previous.timestamp > seenAt { continue }
            byName[workload.id] = (timestamp: seenAt, workload: workload)
        }
        return byName.values.map(\.workload).sorted { $0.id < $1.id }
    }

    fileprivate static func capacity(total: Double?, free: Double?) -> Capacity? {
        guard let total, let free, total > 0, (0...total).contains(free) else { return nil }
        return Capacity(used: total - free, total: total)
    }

    private static func checkFreshness(scrape: Double, evaluatedAt: Double) throws {
        // The slower exporters refresh every 30 seconds.
        guard scrape > 0, (0...90).contains(evaluatedAt - scrape) else {
            throw PrometheusError.stale
        }
    }

    private func query<Result: Decodable>(
        _ expression: String, timeout: String, range: (start: Int, end: Int, step: Int)? = nil
    ) async throws -> Result {
        let api = range == nil ? "query" : "query_range"
        let formCharacters = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard let url = URL(string: "https://prometheus.tailnet-1a49.ts.net/api/v1/\(api)"),
            let encoded = expression.addingPercentEncoding(withAllowedCharacters: formCharacters)
        else { throw PrometheusError.invalidRequest }
        var form = "timeout=\(timeout)&query=\(encoded)"
        if let (start, end, step) = range { form += "&start=\(start)&end=\(end)&step=\(step)" }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(form.utf8)

        let bytes = try await transport(request)
        let response: PrometheusResponse<Result>
        do {
            response = try JSONDecoder().decode(PrometheusResponse<Result>.self, from: bytes)
        } catch is DecodingError {
            throw PrometheusError.invalidResponse
        }
        let expectedType = range == nil ? "vector" : "matrix"
        guard response.status == "success", response.data.resultType == expectedType else {
            throw PrometheusError.invalidResponse
        }
        return response.data.result
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 18
        return URLSession(configuration: configuration)
    }()

    private static func fetch(_ request: URLRequest) async throws -> Data {
        do {
            let (bytes, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw PrometheusError.invalidResponse
            }
            guard http.statusCode == 200 else { throw PrometheusError.httpStatus(http.statusCode) }
            return bytes
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        }
    }
}

private enum Signal: String {
    case exporter, boot, cpu, ioWait, cpuPressure, load1, load5, load15, runnable, blocked
    case memoryTotal, memoryAvailable, memoryPercent, memoryPressure, memoryStalled
    case swapTotal, swapFree, fileHandles, fileHandleLimit, ioPressure, ioStalled
    case volumeTotal, volumeFree, volumePercent, diskRead, diskWrite, diskBusy, diskQueue,
        diskLatency
    case receive, send, networkErrors, podExporter, pod, podCPU, podMemory

    var fact: (name: String, unit: Fact.Unit)? {
        switch self {
        case .ioWait: ("CPU I/O wait", .percent)
        case .cpuPressure: ("CPU pressure", .percent)
        case .load1: ("Load average (1 min)", .scalar)
        case .load5: ("Load average (5 min)", .scalar)
        case .load15: ("Load average (15 min)", .scalar)
        case .runnable: ("Runnable tasks", .count)
        case .blocked: ("Blocked tasks", .count)
        case .memoryPressure: ("Memory pressure", .percent)
        case .memoryStalled: ("Full memory stalls", .percent)
        case .fileHandles: ("Allocated file handles", .count)
        case .fileHandleLimit: ("File handle limit", .count)
        case .ioPressure: ("I/O pressure", .percent)
        case .ioStalled: ("Full I/O stalls", .percent)
        default: nil
        }
    }
}

private struct HostValues {
    private let scalars: [Signal: Double]
    private let resources: [String: [Signal: Double]]

    init(_ samples: [VectorSample]) throws {
        var scalars: [Signal: Double] = [:]
        var resources: [String: [Signal: Double]] = [:]
        for sample in samples {
            guard let signal = sample.signal else { throw PrometheusError.invalidResponse }
            guard let value = sample.point.value else { continue }
            if let resource = sample.labels["resource"] {
                guard resources[resource, default: [:]].updateValue(value, forKey: signal) == nil
                else {
                    throw PrometheusError.invalidResponse
                }
            } else {
                guard scalars.updateValue(value, forKey: signal) == nil else {
                    throw PrometheusError.invalidResponse
                }
            }
        }
        guard scalars.count > 1 || !resources.isEmpty else { throw PrometheusError.noReadings }
        self.scalars = scalars
        self.resources = resources
    }

    subscript(_ signal: Signal) -> Double? { scalars[signal] }

    var volumes: [Volume] {
        resources.keys.sorted().compactMap { name in
            guard let readings = resources[name],
                let capacity = PrometheusCollector.capacity(
                    total: readings[.volumeTotal], free: readings[.volumeFree]
                )
            else { return nil }
            return Volume(name: name, capacity: capacity)
        }
    }

    var disks: [Disk] {
        resources.keys.sorted().compactMap { name in
            guard let readings = resources[name] else { return nil }
            let tags: Set<Signal> = [.diskRead, .diskWrite, .diskBusy, .diskQueue, .diskLatency]
            guard readings.keys.contains(where: tags.contains) else { return nil }
            return Disk(
                name: name, read: readings[.diskRead], write: readings[.diskWrite],
                busy: readings[.diskBusy], queue: readings[.diskQueue],
                latency: readings[.diskLatency]
            )
        }
    }

    var interfaces: [NetworkInterface] {
        resources.keys.sorted().compactMap { name in
            guard let readings = resources[name] else { return nil }
            let tags: Set<Signal> = [.receive, .send, .networkErrors]
            guard readings.keys.contains(where: tags.contains) else { return nil }
            return NetworkInterface(
                name: name, receive: readings[.receive], send: readings[.send],
                errors: readings[.networkErrors], includeInTotal: name != "tailscale0"
            )
        }
    }

    var facts: [Fact] {
        let order: [Signal] = [
            .ioWait, .cpuPressure, .blocked, .runnable, .load1, .load5, .load15, .ioPressure,
            .ioStalled, .memoryPressure, .memoryStalled, .fileHandles, .fileHandleLimit,
        ]
        var facts = order.compactMap { key -> Fact? in
            guard let value = self[key], let fact = key.fact else { return nil }
            return Fact(name: fact.name, value: value, unit: fact.unit)
        }
        if let swapTotal = self[.swapTotal], let swapFree = self[.swapFree] {
            facts.append(Fact(name: "Swap used", value: swapTotal - swapFree, unit: .bytes))
            facts.append(Fact(name: "Swap capacity", value: swapTotal, unit: .bytes))
        }
        return facts
    }
}

private struct HostQueries {
    // Keep whole physical devices so totals exclude partitions and overlays.
    private let physicalDisks =
        #"device=~"nvme[0-9]+n[0-9]+|sd[a-z]+|vd[a-z]+|xvd[a-z]+|mmcblk[0-9]+""#
    private let physicalNICs = "en.*|eth.*|wl.*"
    private let target = "node,instance,pod"
    private let selector: String

    init(_ host: Host) throws {
        guard host.usesPrometheus else { throw PrometheusError.unsupportedHost }
        selector = #"job="node-exporter",node="\#(host.rawValue)""#
    }

    var current: String {
        let network = #"device=~"\#(physicalNICs)|tailscale0""#
        let metadata: [(Signal, String)] = [
            (.exporter, successfulScrape),
            (.boot, series("node_boot_time_seconds")),
            (.cpu, cpuUsage),
            (.ioWait, cpuPercent(#"mode="iowait""#)),
            (.cpuPressure, percent(rate("node_pressure_cpu_waiting_seconds_total"))),
            (.memoryTotal, memoryTotal),
            (.memoryAvailable, memoryAvailable),
            (.memoryPressure, percent(rate("node_pressure_memory_waiting_seconds_total"))),
            (.memoryStalled, percent(rate("node_pressure_memory_stalled_seconds_total"))),
            (.swapTotal, series("node_memory_SwapTotal_bytes")),
            (.swapFree, series("node_memory_SwapFree_bytes")),
            (.ioPressure, percent(rate("node_pressure_io_waiting_seconds_total"))),
            (.ioStalled, percent(rate("node_pressure_io_stalled_seconds_total"))),
            (.load1, series("node_load1")),
            (.load5, series("node_load5")),
            (.load15, series("node_load15")),
            (.runnable, series("node_procs_running")),
            (.blocked, series("node_procs_blocked")),
            (.fileHandles, series("node_filefd_allocated")),
            (.fileHandleLimit, series("node_filefd_maximum")),
            (.volumeTotal, volumeTotal),
            (.volumeFree, volumeFree),
        ]
        let disks: [(Signal, String)] = [
            (.diskRead, rate("node_disk_read_bytes_total", physicalDisks)),
            (.diskWrite, rate("node_disk_written_bytes_total", physicalDisks)),
            (.diskBusy, percent(rate("node_disk_io_time_seconds_total", physicalDisks))),
            (.diskQueue, rate("node_disk_io_time_weighted_seconds_total", physicalDisks)),
            (.diskLatency, diskLatency),
        ]
        let interfaces: [(Signal, String)] = [
            (.receive, rate("node_network_receive_bytes_total", network)),
            (.send, rate("node_network_transmit_bytes_total", network)),
            (.networkErrors, networkErrors(network)),
        ]
        return batch(
            metadata
                + currentDevices(
                    disks, present: series("node_disk_read_bytes_total", physicalDisks))
                + currentDevices(
                    interfaces, present: series("node_network_receive_bytes_total", network))
        )
    }

    private func currentDevices(_ metrics: [(Signal, String)], present: String) -> [(
        Signal, String
    )] {
        metrics.map { signal, expression in
            (
                signal,
                resource("(\(expression)) and on (\(target),device) (\(present))", from: "device")
            )
        }
    }

    var history: String {
        let network = #"device=~"\#(physicalNICs)""#
        let measurements: [(Signal, String)] = [
            (.cpu, cpuUsage),
            (.memoryPercent, percent("1 - (\(memoryAvailable)) / ((\(memoryTotal)) > 0)")),
            (.volumePercent, percent("1 - (\(volumeFree)) / ((\(volumeTotal)) > 0)")),
            (.receive, sumByTarget(rate("node_network_receive_bytes_total", network))),
            (.send, sumByTarget(rate("node_network_transmit_bytes_total", network))),
        ]
        let active = "topk by (node) (1, (\(successfulScrape)) >= time() - 90)"
        return batch(
            measurements.map { signal, expression in
                (signal, "max by (node) ((\(expression)) and on (\(target)) (\(active)))")
            })
    }

    private var cpuUsage: String { cpuPercent(#"mode!~"idle|iowait""#) }
    private var memoryTotal: String { series("node_memory_MemTotal_bytes") }
    private var memoryAvailable: String { series("node_memory_MemAvailable_bytes") }
    private var volumeTotal: String { volumes(filesystem: "size_bytes", pool: "size_bytes") }
    private var volumeFree: String { volumes(filesystem: "avail_bytes", pool: "free_bytes") }
    private var successfulScrape: String { successfulTimestamp(series("up")) }

    private var diskLatency: String {
        let time = diskRates("read_time_seconds_total", "write_time_seconds_total")
        let operations = diskRates("reads_completed_total", "writes_completed_total")
        return "1000 * (\(time)) / ((\(operations)) > 0)"
    }

    private func cpuPercent(_ mode: String) -> String {
        let total = sumByTarget(rate("node_cpu_seconds_total"))
        let matching = sumByTarget(rate("node_cpu_seconds_total", mode))
        return percent("(\(matching)) / ((\(total)) > 0)")
    }

    private func diskRates(_ a: String, _ b: String) -> String {
        "\(rate("node_disk_\(a)", physicalDisks)) + \(rate("node_disk_\(b)", physicalDisks))"
    }

    private func networkErrors(_ network: String) -> String {
        let receive = rate("node_network_receive_errs_total", network)
        let send = rate("node_network_transmit_errs_total", network)
        return "\(receive) + \(send)"
    }

    private func volumes(filesystem: String, pool: String) -> String {
        let persistent = series("node_filesystem_\(filesystem)", #"mountpoint="/var""#)
        let zfs = series("zfs_zpool_\(pool)")
        let textfile = series("node_textfile_mtime_seconds", #"file=~".*/zfs_zpool[.]prom""#)
        // The pool textfile is regenerated every 10 minutes.
        let freshPool = "\(zfs) and on (\(target)) (\(textfile) >= time() - 1200)"
        return
            "\(resource(persistent, from: "mountpoint")) or \(resource(freshPool, from: "zpool_name"))"
    }

    private func sumByTarget(_ expression: String) -> String {
        "sum by (\(target)) (\(expression))"
    }

    private func series(_ name: String, _ filter: String? = nil) -> String {
        let matchers = filter.map { "\(selector),\($0)" } ?? selector
        return "\(name){\(matchers)}"
    }

    private func rate(_ name: String, _ filter: String? = nil) -> String {
        "rate(\(series(name, filter))[2m])"
    }

    private func percent(_ fraction: String) -> String {
        "clamp(100 * (\(fraction)), 0, 100)"
    }
}

private struct WorkloadQueries {
    private let node: String
    private let podIdentity = "node,namespace,pod,uid"
    private let stateJob = #"job="kube-state-metrics""#
    private let cadvisorJob = #"job="kubelet",metrics_path="/metrics/cadvisor""#

    init(_ host: Host) throws {
        guard host.usesPrometheus else { throw PrometheusError.unsupportedHost }
        node = #"node="\#(host.rawValue)""#
    }

    var current: String {
        let stateUp = successfulTimestamp("up{\(stateJob)}")
        let inventory = """
            max by (\(podIdentity)) (
              timestamp(kube_pod_info{\(stateJob),\(node)})
              and on (job,instance) ((\(stateUp)) >= time() - 90)
            )
            """
        let cadvisorUp = successfulTimestamp("up{\(cadvisorJob),\(node)}")
        let selectors = [
            cadvisorJob, node, #"pod!="""#, #"container!="""#, #"container!="POD""#, #"image!="""#,
        ].joined(separator: ",")
        let cpu = #"rate(container_cpu_usage_seconds_total{\#(selectors),cpu="total"}[2m])"#
        let memory = "container_memory_working_set_bytes{\(selectors)}"
        return batch([
            (.podExporter, "max(\(stateUp))"),
            (.pod, inventory),
            (.podCPU, podResource(cpu, cadvisorUp: cadvisorUp, inventory: inventory)),
            (.podMemory, podResource(memory, cadvisorUp: cadvisorUp, inventory: inventory)),
        ])
    }

    private func podResource(_ expression: String, cadvisorUp: String, inventory: String) -> String
    {
        // Talos uses cgroupfs names .../pod<UID>/<container ID>.
        let uid = #"label_replace((\#(expression)), "uid", "$1", "id", ".*/pod([^/]+)/.*")"#
        return """
            sum by (\(podIdentity)) (
              (\(uid)) and on (job,instance,node) ((\(cadvisorUp)) >= time() - 45)
            ) and on (\(podIdentity)) (\(inventory))
            """
    }
}

private func successfulTimestamp(_ up: String) -> String {
    "timestamp(\(up)) and (\(up) == 1)"
}

private func batch(_ expressions: [(Signal, String)]) -> String {
    expressions.map { signal, expression in
        #"label_replace((\#(expression)), "vital", "\#(signal.rawValue)", "__name__", ".*")"#
    }.joined(separator: " or ")
}

private func resource(_ expression: String, from label: String) -> String {
    #"label_replace((\#(expression)), "resource", "$1", "\#(label)", "(.+)")"#
}

private struct PodKey: Hashable {
    let namespace: String
    let name: String
    let uid: String

    init?(_ labels: [String: String]) {
        guard let namespace = labels["namespace"], let name = labels["pod"], let uid = labels["uid"]
        else { return nil }
        self.namespace = namespace
        self.name = name
        self.uid = uid
    }
}

private struct PrometheusResponse<Result: Decodable>: Decodable {
    struct ResponseData: Decodable {
        let resultType: String
        let result: Result
    }

    let status: String
    let data: ResponseData
}

private struct PrometheusPoint: Decodable {
    let time: Double
    let value: Double?

    init(from decoder: any Decoder) throws {
        var sample = try decoder.unkeyedContainer()
        time = try sample.decode(Double.self)
        let raw = try sample.decode(String.self)
        guard time.isFinite, let parsed = Double(raw), sample.isAtEnd else {
            throw PrometheusError.invalidResponse
        }
        value = parsed.isFinite ? parsed : nil
    }
}

private struct VectorSample: Decodable {
    let labels: [String: String]
    let point: PrometheusPoint
    var signal: Signal? { labels["vital"].flatMap(Signal.init(rawValue:)) }

    private enum CodingKeys: String, CodingKey {
        case labels = "metric"
        case point = "value"
    }
}

private struct MatrixSeries: Decodable {
    let labels: [String: String]
    let points: [PrometheusPoint]
    var signal: Signal? { labels["vital"].flatMap(Signal.init(rawValue:)) }

    private enum CodingKeys: String, CodingKey {
        case labels = "metric"
        case points = "values"
    }
}
