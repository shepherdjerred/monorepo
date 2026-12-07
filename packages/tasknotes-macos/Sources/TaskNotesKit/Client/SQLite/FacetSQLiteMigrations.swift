import Foundation
import SQLite3

extension FacetSQLiteDatabase {
    internal static let currentSchemaVersion: Int32 = 2

    internal static let schemaV1DDL = """
        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY NOT NULL,
            child_order REAL NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY NOT NULL,
            child_order REAL NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sections (
            id TEXT PRIMARY KEY NOT NULL,
            section_order REAL NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS labels (
            id TEXT PRIMARY KEY NOT NULL,
            item_order REAL NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS filters (
            id TEXT PRIMARY KEY NOT NULL,
            item_order REAL NOT NULL DEFAULT 0,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS voice_notes (
            id TEXT PRIMARY KEY NOT NULL,
            recorded_at TEXT NOT NULL,
            payload BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS outbox (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            uuid TEXT,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_meta (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        );
        """

    internal static let schemaV2DDL = """
        CREATE TABLE IF NOT EXISTS parked_mutations (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS temp_id_mapping (
            temp_id TEXT PRIMARY KEY NOT NULL,
            server_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS voice_notes (
            id TEXT PRIMARY KEY NOT NULL,
            recorded_at TEXT NOT NULL,
            payload BLOB NOT NULL
        );
        """

    @unsafe
    internal static func openConnection(at path: String, inMemory: Bool) throws -> OpaquePointer {
        var rawHandle: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        let openCode = path.withCString { cPath in
            unsafe sqlite3_open_v2(cPath, &rawHandle, flags, nil)
        }
        guard openCode == SQLITE_OK, let handle = unsafe rawHandle else {
            let detail =
                unsafe rawHandle.map { unsafe errorMessage(from: $0) } ?? "Failed to open SQLite"
            if let existing = unsafe rawHandle {
                _ = unsafe sqlite3_close_v2(existing)
            }
            throw FacetSQLiteError.sqliteFailure(code: openCode, message: detail)
        }

        do {
            _ = unsafe sqlite3_busy_timeout(handle, 5_000)
            if !inMemory {
                try unsafe execute(on: handle, sql: "PRAGMA journal_mode = WAL;")
                try unsafe execute(on: handle, sql: "PRAGMA synchronous = NORMAL;")
            }
            try unsafe runMigrations(on: handle)
            return unsafe handle
        } catch {
            _ = unsafe sqlite3_close_v2(handle)
            throw error
        }
    }

    @unsafe
    internal static func readUserVersion(from handle: OpaquePointer) throws -> Int32 {
        let stmt = try unsafe prepare(on: handle, sql: "PRAGMA user_version;")
        defer { _ = unsafe sqlite3_finalize(stmt) }
        let stepCode = unsafe sqlite3_step(stmt)
        guard stepCode == SQLITE_ROW else {
            throw FacetSQLiteError.sqliteFailure(
                code: stepCode,
                message: unsafe errorMessage(from: handle)
            )
        }
        return unsafe sqlite3_column_int(stmt, 0)
    }

    @unsafe
    private static func runMigrations(on handle: OpaquePointer) throws {
        var version = try unsafe readUserVersion(from: handle)
        if version < 1 {
            try unsafe migrateToVersion1(on: handle)
            version = 1
        }
        if version < 2 {
            try unsafe migrateToVersion2(on: handle)
        }
    }

    @unsafe
    private static func migrateToVersion1(on handle: OpaquePointer) throws {
        try unsafe execute(on: handle, sql: schemaV1DDL)
        try unsafe execute(on: handle, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            if try unsafe readMetaValue(from: handle, key: "retired_reminders") == nil {
                try unsafe execute(
                    on: handle,
                    sql: """
                        DELETE FROM outbox WHERE CASE WHEN json_valid(payload)
                            THEN json_extract(payload, '$.command.type') END
                            IN ('ReminderAdd', 'ReminderUpdate', 'ReminderDelete');
                        DROP TABLE IF EXISTS reminders;
                        INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('retired_reminders', '1');
                        """)
            }
            try unsafe execute(on: handle, sql: "PRAGMA user_version = 1;")
            try unsafe execute(on: handle, sql: "COMMIT TRANSACTION;")
        } catch {
            _ = Result { try unsafe execute(on: handle, sql: "ROLLBACK TRANSACTION;") }
            throw error
        }
    }

    @unsafe
    private static func migrateToVersion2(on handle: OpaquePointer) throws {
        let hasUUIDColumn = try unsafe tableHasColumn(on: handle, table: "outbox", column: "uuid")
        try unsafe execute(on: handle, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            try unsafe execute(on: handle, sql: schemaV2DDL)
            if !hasUUIDColumn {
                try unsafe execute(on: handle, sql: "ALTER TABLE outbox ADD COLUMN uuid TEXT;")
            }
            try unsafe execute(
                on: handle,
                sql: """
                    UPDATE outbox
                    SET uuid = json_extract(payload, '$.uuid')
                    WHERE uuid IS NULL AND json_valid(payload);
                    CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_uuid
                        ON outbox(uuid) WHERE uuid IS NOT NULL;
                    PRAGMA user_version = 2;
                    """)
            try unsafe execute(on: handle, sql: "COMMIT TRANSACTION;")
        } catch {
            _ = Result { try unsafe execute(on: handle, sql: "ROLLBACK TRANSACTION;") }
            throw error
        }
    }

    @unsafe
    private static func tableHasColumn(
        on handle: OpaquePointer,
        table: String,
        column: String
    ) throws -> Bool {
        let stmt = try unsafe prepare(on: handle, sql: "PRAGMA table_info(\(table));")
        defer { _ = unsafe sqlite3_finalize(stmt) }
        while true {
            let stepCode = unsafe sqlite3_step(stmt)
            if stepCode == SQLITE_DONE { return false }
            guard stepCode == SQLITE_ROW else {
                throw FacetSQLiteError.sqliteFailure(
                    code: stepCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
            if let namePtr = unsafe sqlite3_column_text(stmt, 1) {
                let byteCount = Int(unsafe sqlite3_column_bytes(stmt, 1))
                let bytes = unsafe Data(bytes: namePtr, count: byteCount)
                if String(data: bytes, encoding: .utf8) == column {
                    return true
                }
            }
        }
    }
}
