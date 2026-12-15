import Foundation
import SQLite3

extension FacetSQLiteDatabase {
    @unsafe
    internal static func readBlobEntities<Entity: Decodable>(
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
            guard let blobPtr = unsafe sqlite3_column_blob(stmt, 0) else {
                throw FacetSQLiteError.corruptedPayload(table: table)
            }
            let byteCount = Int(unsafe sqlite3_column_bytes(stmt, 0))
            guard byteCount > 0 else {
                throw FacetSQLiteError.corruptedPayload(table: table)
            }
            let bytes = unsafe Data(bytes: blobPtr, count: byteCount)
            do {
                rows.append(try decoder.decode(Entity.self, from: bytes))
            } catch {
                throw FacetSQLiteError.corruptedPayload(table: table)
            }
        }
        return rows
    }

    @unsafe
    internal static func applyVoiceNotesDelta(
        on handle: OpaquePointer,
        delta: FacetEntityDelta<VoiceNote>,
        encoder: JSONEncoder
    ) throws {
        guard !delta.isEmpty else { return }
        var seenIDs: Set<String> = []
        for note in delta.upserts {
            guard seenIDs.insert(note.id).inserted else {
                throw FacetSQLiteError.sqliteFailure(
                    code: SQLITE_CONSTRAINT,
                    message: "UNIQUE constraint failed: voice_notes.id"
                )
            }
        }

        var idsToDelete = delta.deletedIDs
        if delta.replaceAll {
            let existing = try unsafe readIDSet(
                from: handle,
                sql: "SELECT id FROM voice_notes;"
            )
            idsToDelete.formUnion(existing.subtracting(seenIDs))
        }
        try unsafe deleteRows(on: handle, table: "voice_notes", column: "id", keys: idsToDelete)
        guard !delta.upserts.isEmpty else { return }

        let sql =
            "INSERT OR REPLACE INTO voice_notes (id, recorded_at, payload) VALUES (?1, ?2, ?3);"
        let stmt = try unsafe prepare(on: handle, sql: sql)
        defer { _ = unsafe sqlite3_finalize(stmt) }

        for note in delta.upserts {
            let payloadData = try encoder.encode(note)
            try unsafe stepVoiceNoteInsert(
                stmt: stmt,
                handle: handle,
                idValue: note.id,
                recordedAt: note.recorded_at,
                payload: payloadData
            )
        }
    }

    @unsafe
    internal static func replaceVoiceNotes(
        on handle: OpaquePointer,
        voiceNotes: [VoiceNote],
        encoder: JSONEncoder
    ) throws {
        try unsafe execute(on: handle, sql: "DELETE FROM voice_notes;")
        guard !voiceNotes.isEmpty else { return }
        let sql = "INSERT INTO voice_notes (id, recorded_at, payload) VALUES (?1, ?2, ?3);"
        let stmt = try unsafe prepare(on: handle, sql: sql)
        defer { _ = unsafe sqlite3_finalize(stmt) }

        for note in voiceNotes {
            let payloadData = try encoder.encode(note)
            try unsafe stepVoiceNoteInsert(
                stmt: stmt,
                handle: handle,
                idValue: note.id,
                recordedAt: note.recorded_at,
                payload: payloadData
            )
        }
    }

    @unsafe
    private static func stepVoiceNoteInsert(
        stmt: OpaquePointer,
        handle: OpaquePointer,
        idValue: String,
        recordedAt: String,
        payload: Data
    ) throws {
        try idValue.withCString { idPtr in
            try recordedAt.withCString { recordedPtr in
                try unsafe payload.withUnsafeBytes { rawBuffer in
                    _ = unsafe sqlite3_reset(stmt)
                    _ = unsafe sqlite3_clear_bindings(stmt)
                    guard unsafe sqlite3_bind_text(stmt, 1, idPtr, -1, nil) == SQLITE_OK,
                        unsafe sqlite3_bind_text(stmt, 2, recordedPtr, -1, nil) == SQLITE_OK,
                        unsafe sqlite3_bind_blob(
                            stmt, 3, rawBuffer.baseAddress, Int32(rawBuffer.count), nil
                        ) == SQLITE_OK,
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
    }
}
