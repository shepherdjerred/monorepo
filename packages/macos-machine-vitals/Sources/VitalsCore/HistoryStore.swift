import CSQLite
import Foundation

final class HistoryStore {
    private let db: OpaquePointer
    private let encode = JSONEncoder()
    private let decode = JSONDecoder()

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { "History storage: \(message)" }
    }

    init(path: String) throws {
        var connection: OpaquePointer?
        guard
            sqlite3_open_v2(path, &connection, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil)
                == SQLITE_OK, let connection
        else {
            if let connection { sqlite3_close(connection) }
            throw Failure(message: "unable to open database")
        }
        db = connection
        try execute("PRAGMA journal_mode = WAL")
        try execute(
            """
            CREATE TABLE IF NOT EXISTS host_history (
              key TEXT NOT NULL, time REAL NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(key, time)
            );
            CREATE TABLE IF NOT EXISTS process_history (
              key TEXT NOT NULL, time REAL NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(key, time)
            );
            CREATE TABLE IF NOT EXISTS diagnostic_history (
              key TEXT NOT NULL, time REAL NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(key, time)
            );
            CREATE TABLE IF NOT EXISTS tracked (
              key TEXT PRIMARY KEY, payload BLOB NOT NULL
            );
            """)
    }

    deinit { sqlite3_close(db) }

    func record(_ point: HistoryPoint, for host: Host) throws {
        try insert(point, key: host.rawValue, date: point.sampledAt, table: .host)
    }

    func record(_ point: DiagnosticPoint, for host: Host) throws {
        try insert(point, key: host.rawValue, date: point.sampledAt, table: .diagnostic)
    }

    func record(_ summary: HistoryPoint, diagnostics: DiagnosticPoint, for host: Host) throws {
        try execute("BEGIN IMMEDIATE")
        do {
            try record(summary, for: host)
            try record(diagnostics, for: host)
            try execute("COMMIT")
        } catch {
            do {
                try execute("ROLLBACK")
            } catch let rollbackError as Failure {
                _ = rollbackError
            }
            throw error
        }
    }

    func record(_ point: ProcessPoint, for process: TrackedProcess) throws {
        try insert(point, key: process.id, date: point.sampledAt, table: .process)
    }

    func history(_ host: Host, now: Date, duration: TimeInterval = 86_400) throws -> [HistoryPoint]
    {
        try history(host.rawValue, since: now.addingTimeInterval(-duration), table: .host)
    }

    func diagnostics(_ host: Host, now: Date) throws -> [DiagnosticPoint] {
        try history(host.rawValue, since: now.addingTimeInterval(-86_400), table: .diagnostic)
    }

    func history(_ process: TrackedProcess, now: Date) throws -> [ProcessPoint] {
        try history(process.id, since: now.addingTimeInterval(-3600), table: .process)
    }

    func tracked() throws -> [TrackedProcess] {
        try read("SELECT payload FROM tracked ORDER BY key") { _ in }
    }

    func track(_ process: TrackedProcess) throws {
        try statement("INSERT OR REPLACE INTO tracked VALUES (?, ?)") { stmt in
            bind(process.id, to: stmt, at: 1)
            try bind(encode.encode(process), to: stmt, at: 2)
            try step(stmt)
        }
    }

    func stopTracking(_ process: TrackedProcess) throws {
        try statement("DELETE FROM tracked WHERE key = ?") { stmt in
            bind(process.id, to: stmt, at: 1)
            try step(stmt)
        }
    }

    func prune(now: Date) throws {
        for (table, retention): (Table, Double) in [
            (.host, 86_400), (.diagnostic, 86_400), (.process, 3600),
        ] {
            try statement("DELETE FROM \(table.rawValue) WHERE time < ?") { stmt in
                sqlite3_bind_double(stmt, 1, now.timeIntervalSince1970 - retention)
                try step(stmt)
            }
        }
    }

    private enum Table: String {
        case host = "host_history"
        case diagnostic = "diagnostic_history"
        case process = "process_history"
    }

    private func insert<Value: Encodable>(
        _ value: Value, key: String, date: Date, table: Table
    ) throws {
        try statement("INSERT OR REPLACE INTO \(table.rawValue) VALUES (?, ?, ?)") { stmt in
            bind(key, to: stmt, at: 1)
            sqlite3_bind_double(stmt, 2, date.timeIntervalSince1970)
            try bind(encode.encode(value), to: stmt, at: 3)
            try step(stmt)
        }
    }

    private func history<Value: Decodable>(
        _ key: String, since: Date, table: Table
    ) throws -> [Value] {
        try read("SELECT payload FROM \(table.rawValue) WHERE key = ? AND time >= ? ORDER BY time")
        {
            bind(key, to: $0, at: 1)
            sqlite3_bind_double($0, 2, since.timeIntervalSince1970)
        }
    }

    private func read<Value: Decodable>(
        _ sql: String, bind: (OpaquePointer) -> Void
    ) throws -> [Value] {
        try statement(sql) { stmt in
            bind(stmt)
            var values: [Value] = []
            var result = sqlite3_step(stmt)
            while result == SQLITE_ROW {
                guard let data = sqlite3_column_blob(stmt, 0) else { throw failure }
                values.append(
                    try decode.decode(
                        Value.self,
                        from: Data(bytes: data, count: Int(sqlite3_column_bytes(stmt, 0)))
                    )
                )
                result = sqlite3_step(stmt)
            }
            guard result == SQLITE_DONE else { throw failure }
            return values
        }
    }

    private var failure: Failure { Failure(message: String(cString: sqlite3_errmsg(db))) }

    private func execute(_ sql: String) throws {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw failure }
    }

    private func statement<Value>(
        _ sql: String, _ body: (OpaquePointer) throws -> Value
    ) throws -> Value {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else {
            throw failure
        }
        defer { sqlite3_finalize(stmt) }
        return try body(stmt)
    }

    private func bind(_ value: String, to stmt: OpaquePointer, at index: Int32) {
        sqlite3_bind_text(stmt, index, value, -1, vitals_sqlite_transient())
    }

    private func bind(_ value: Data, to stmt: OpaquePointer, at index: Int32) throws {
        let status = value.withUnsafeBytes { bytes in
            sqlite3_bind_blob(
                stmt, index, bytes.baseAddress, Int32(bytes.count), vitals_sqlite_transient())
        }
        guard status == SQLITE_OK else { throw failure }
    }

    private func step(_ stmt: OpaquePointer) throws {
        guard sqlite3_step(stmt) == SQLITE_DONE else { throw failure }
    }
}

struct PrometheusQueryRange {
    let start: Int
    let end: Int
    let step: Int
}

func successfulTimestamp(_ up: String) -> String {
    "timestamp(\(up)) and (\(up) == 1)"
}

func batch(_ expressions: [(Signal, String)]) -> String {
    expressions.map { signal, expression in
        #"label_replace((\#(expression)), "vital", "\#(signal.rawValue)", "__name__", ".*")"#
    }.joined(separator: " or ")
}

func resource(_ expression: String, from label: String) -> String {
    #"label_replace((\#(expression)), "resource", "$1", "\#(label)", "(.+)")"#
}

struct WorkloadQueries {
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
        let uid = #"label_replace((\#(expression)), "uid", "$1", "id", ".*/pod([^/]+)/.*")"#
        return """
            sum by (\(podIdentity)) (
              (\(uid)) and on (job,instance,node) ((\(cadvisorUp)) >= time() - 45)
            ) and on (\(podIdentity)) (\(inventory))
            """
    }
}

struct PodKey: Hashable {
    let namespace: String
    let name: String
    let uid: String

    init?(_ labels: [String: String]) {
        guard let parsedNamespace = labels["namespace"], let parsedName = labels["pod"],
            let parsedUID = labels["uid"]
        else { return nil }
        namespace = parsedNamespace
        name = parsedName
        uid = parsedUID
    }
}

struct PrometheusResponse<Result: Decodable>: Decodable {
    struct ResponseData: Decodable {
        let resultType: String
        let result: Result
    }

    let status: String
    let data: ResponseData
}

struct PrometheusPoint: Decodable {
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

struct VectorSample: Decodable {
    let labels: [String: String]
    let point: PrometheusPoint
    var signal: Signal? { labels["vital"].flatMap(Signal.init(rawValue:)) }

    private enum CodingKeys: String, CodingKey {
        case labels = "metric"
        case point = "value"
    }
}

struct MatrixSeries: Decodable {
    let labels: [String: String]
    let points: [PrometheusPoint]
    var signal: Signal? { labels["vital"].flatMap(Signal.init(rawValue:)) }

    private enum CodingKeys: String, CodingKey {
        case labels = "metric"
        case points = "values"
    }
}
