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
            try? execute("ROLLBACK")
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
        sqlite3_bind_text(
            stmt, index, value, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
    }

    private func bind(_ value: Data, to stmt: OpaquePointer, at index: Int32) throws {
        let status = value.withUnsafeBytes { bytes in
            sqlite3_bind_blob(
                stmt, index, bytes.baseAddress, Int32(bytes.count),
                unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            )
        }
        guard status == SQLITE_OK else { throw failure }
    }

    private func step(_ stmt: OpaquePointer) throws {
        guard sqlite3_step(stmt) == SQLITE_DONE else { throw failure }
    }
}
