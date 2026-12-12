import Foundation
import SQLite3

extension FacetSQLiteDatabase {
    @unsafe
    internal static func execute(on handle: OpaquePointer, sql: String) throws {
        let code = sql.withCString { cSQL in
            unsafe sqlite3_exec(handle, cSQL, nil, nil, nil)
        }
        guard code == SQLITE_OK else {
            throw FacetSQLiteError.sqliteFailure(
                code: code,
                message: unsafe errorMessage(from: handle)
            )
        }
    }

    @unsafe
    internal static func prepare(on handle: OpaquePointer, sql: String) throws -> OpaquePointer {
        var rawStmt: OpaquePointer?
        let code = sql.withCString { cSQL in
            unsafe sqlite3_prepare_v2(handle, cSQL, -1, &rawStmt, nil)
        }
        guard code == SQLITE_OK, let stmt = unsafe rawStmt else {
            if let existing = unsafe rawStmt {
                _ = unsafe sqlite3_finalize(existing)
            }
            throw FacetSQLiteError.sqliteFailure(
                code: code,
                message: unsafe errorMessage(from: handle)
            )
        }
        return unsafe stmt
    }

    @unsafe
    internal static func readEntities<Entity: Decodable>(
        from handle: OpaquePointer,
        sql: String,
        table: String,
        decoder: JSONDecoder
    ) throws -> [Entity] {
        let stmt = try unsafe prepare(on: handle, sql: sql)
        defer { _ = unsafe sqlite3_finalize(stmt) }

        var rows: [Entity] = []
        while true {
            let stepCode = unsafe sqlite3_step(stmt)
            if stepCode == SQLITE_DONE { break }
            guard stepCode == SQLITE_ROW else {
                throw FacetSQLiteError.sqliteFailure(
                    code: stepCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
            guard let textPtr = unsafe sqlite3_column_text(stmt, 0) else {
                throw FacetSQLiteError.corruptedPayload(table: table)
            }
            let byteCount = Int(unsafe sqlite3_column_bytes(stmt, 0))
            let bytes = unsafe Data(bytes: textPtr, count: byteCount)
            do {
                rows.append(try decoder.decode(Entity.self, from: bytes))
            } catch {
                throw FacetSQLiteError.corruptedPayload(table: table)
            }
        }
        return rows
    }

    @unsafe
    internal static func readTempIdMapping(from handle: OpaquePointer) throws -> [String: String] {
        let stmt = try unsafe prepare(
            on: handle,
            sql: "SELECT temp_id, server_id FROM temp_id_mapping;"
        )
        defer { _ = unsafe sqlite3_finalize(stmt) }
        var result: [String: String] = [:]
        while true {
            let stepCode = unsafe sqlite3_step(stmt)
            if stepCode == SQLITE_DONE { break }
            guard stepCode == SQLITE_ROW else {
                throw FacetSQLiteError.sqliteFailure(
                    code: stepCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
            if let tempStr = unsafe columnString(stmt, index: 0),
                let serverStr = unsafe columnString(stmt, index: 1)
            {
                result[tempStr] = serverStr
            }
        }
        return result
    }

    @unsafe
    internal static func readMetaValue(
        from handle: OpaquePointer,
        key: String
    ) throws -> String? {
        let stmt = try unsafe prepare(
            on: handle,
            sql: "SELECT value FROM sync_meta WHERE key = ?1 LIMIT 1;"
        )
        defer { _ = unsafe sqlite3_finalize(stmt) }

        return try key.withCString { keyPtr in
            let bindCode = unsafe sqlite3_bind_text(stmt, 1, keyPtr, -1, nil)
            guard bindCode == SQLITE_OK else {
                throw FacetSQLiteError.sqliteFailure(
                    code: bindCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
            let stepCode = unsafe sqlite3_step(stmt)
            if stepCode == SQLITE_DONE { return nil }
            guard stepCode == SQLITE_ROW else {
                throw FacetSQLiteError.sqliteFailure(
                    code: stepCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
            return unsafe columnString(stmt, index: 0)
        }
    }

    @unsafe
    internal static func readIDSet(
        from handle: OpaquePointer,
        sql: String
    ) throws -> Set<String> {
        let stmt = try unsafe prepare(on: handle, sql: sql)
        defer { _ = unsafe sqlite3_finalize(stmt) }
        var ids: Set<String> = []
        while true {
            let stepCode = unsafe sqlite3_step(stmt)
            if stepCode == SQLITE_DONE { break }
            guard stepCode == SQLITE_ROW else {
                throw FacetSQLiteError.sqliteFailure(
                    code: stepCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
            if let value = unsafe columnString(stmt, index: 0) {
                ids.insert(value)
            }
        }
        return ids
    }

    @unsafe
    internal static func columnString(_ stmt: OpaquePointer, index: Int32) -> String? {
        guard let textPtr = unsafe sqlite3_column_text(stmt, index) else { return nil }
        let byteCount = Int(unsafe sqlite3_column_bytes(stmt, index))
        let bytes = unsafe Data(bytes: textPtr, count: byteCount)
        return String(data: bytes, encoding: .utf8)
    }

    @unsafe
    internal static func deleteRows(
        on handle: OpaquePointer,
        table: String,
        column: String,
        keys: Set<String>
    ) throws {
        guard !keys.isEmpty else { return }
        let stmt = try unsafe prepare(
            on: handle,
            sql: "DELETE FROM \(table) WHERE \(column) = ?1;"
        )
        defer { _ = unsafe sqlite3_finalize(stmt) }
        for key in keys.sorted() {
            try unsafe stepSingleText(stmt: stmt, handle: handle, value: key)
        }
    }

    @unsafe
    internal static func stepSingleText(
        stmt: OpaquePointer,
        handle: OpaquePointer,
        value: String
    ) throws {
        try value.withCString { valuePtr in
            _ = unsafe sqlite3_reset(stmt)
            _ = unsafe sqlite3_clear_bindings(stmt)
            guard unsafe sqlite3_bind_text(stmt, 1, valuePtr, -1, nil) == SQLITE_OK else {
                throw FacetSQLiteError.sqliteFailure(
                    code: SQLITE_ERROR,
                    message: unsafe errorMessage(from: handle)
                )
            }
            let stepCode = unsafe sqlite3_step(stmt)
            guard stepCode == SQLITE_DONE else {
                throw FacetSQLiteError.sqliteFailure(
                    code: stepCode,
                    message: unsafe errorMessage(from: handle)
                )
            }
        }
    }

    @unsafe
    internal static func stepTwoTexts(
        stmt: OpaquePointer,
        handle: OpaquePointer,
        first: String,
        second: String
    ) throws {
        try first.withCString { firstPtr in
            try second.withCString { secondPtr in
                _ = unsafe sqlite3_reset(stmt)
                _ = unsafe sqlite3_clear_bindings(stmt)
                guard unsafe sqlite3_bind_text(stmt, 1, firstPtr, -1, nil) == SQLITE_OK,
                    unsafe sqlite3_bind_text(stmt, 2, secondPtr, -1, nil) == SQLITE_OK
                else {
                    throw FacetSQLiteError.sqliteFailure(
                        code: SQLITE_ERROR,
                        message: unsafe errorMessage(from: handle)
                    )
                }
                let stepCode = unsafe sqlite3_step(stmt)
                guard stepCode == SQLITE_DONE else {
                    throw FacetSQLiteError.sqliteFailure(
                        code: stepCode,
                        message: unsafe errorMessage(from: handle)
                    )
                }
            }
        }
    }

    @unsafe
    internal static func stepOrderedUpsert(
        stmt: OpaquePointer,
        handle: OpaquePointer,
        idValue: String,
        orderValue: Double,
        payload: String
    ) throws {
        try idValue.withCString { idPtr in
            try payload.withCString { payloadPtr in
                _ = unsafe sqlite3_reset(stmt)
                _ = unsafe sqlite3_clear_bindings(stmt)
                guard unsafe sqlite3_bind_text(stmt, 1, idPtr, -1, nil) == SQLITE_OK,
                    unsafe sqlite3_bind_double(stmt, 2, orderValue) == SQLITE_OK,
                    unsafe sqlite3_bind_text(stmt, 3, payloadPtr, -1, nil) == SQLITE_OK,
                    unsafe sqlite3_step(stmt) == SQLITE_DONE
                else {
                    throw FacetSQLiteError.sqliteFailure(
                        code: SQLITE_ERROR,
                        message: unsafe errorMessage(from: handle)
                    )
                }
            }
        }
    }

    @unsafe
    internal static func writeSyncToken(
        on handle: OpaquePointer,
        syncToken: String?
    ) throws {
        guard let syncToken, !syncToken.isEmpty else {
            try unsafe execute(on: handle, sql: "DELETE FROM sync_meta WHERE key = 'sync_token';")
            return
        }
        let stmt = try unsafe prepare(
            on: handle,
            sql: "INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?1, ?2);"
        )
        defer { _ = unsafe sqlite3_finalize(stmt) }
        try unsafe stepTwoTexts(
            stmt: stmt, handle: handle, first: syncTokenMetaKey, second: syncToken)
    }

    @unsafe
    internal static func errorMessage(from handle: OpaquePointer) -> String {
        guard let cString = unsafe sqlite3_errmsg(handle) else {
            return "Unknown SQLite error"
        }
        return unsafe String(cString: cString)
    }
}
