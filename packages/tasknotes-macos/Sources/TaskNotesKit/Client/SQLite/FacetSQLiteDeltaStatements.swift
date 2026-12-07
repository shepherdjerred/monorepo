import Foundation
import SQLite3

internal struct OrderedEntityWriteSpec<Entity: Encodable & Sendable & Equatable> {
    let table: String
    let orderColumn: String
    let delta: FacetEntityDelta<Entity>
    let idOf: (Entity) -> String
    let orderOf: (Entity) -> Double
}

extension FacetSQLiteDatabase {
    @unsafe
    internal static func writeDelta(
        on handle: OpaquePointer,
        delta: FacetPersistenceDelta,
        encoder: JSONEncoder
    ) throws {
        try unsafe applyOrderedEntityDeltas(on: handle, delta: delta, encoder: encoder)
        try unsafe applyVoiceNotesDelta(on: handle, delta: delta.voiceNotes, encoder: encoder)
        try unsafe applyOutboxDelta(on: handle, delta: delta.outbox, encoder: encoder)
        try unsafe applyParkedDelta(on: handle, delta: delta.parked, encoder: encoder)
        try unsafe applyTempIdMappingDelta(
            on: handle,
            upserts: delta.tempIdMappingUpserts,
            clearAll: delta.clearTempIdMapping
        )
        if delta.syncTokenChanged {
            try unsafe writeSyncToken(on: handle, syncToken: delta.syncToken)
        }
    }

    @unsafe
    private static func applyOrderedEntityDeltas(
        on handle: OpaquePointer,
        delta: FacetPersistenceDelta,
        encoder: JSONEncoder
    ) throws {
        try unsafe applyOrderedEntityDelta(
            on: handle,
            spec: OrderedEntityWriteSpec(
                table: "tasks", orderColumn: "child_order",
                delta: delta.tasks, idOf: \.id, orderOf: \.child_order
            ),
            encoder: encoder
        )
        try unsafe applyOrderedEntityDelta(
            on: handle,
            spec: OrderedEntityWriteSpec(
                table: "projects", orderColumn: "child_order",
                delta: delta.projects, idOf: \.id, orderOf: \.child_order
            ),
            encoder: encoder
        )
        try unsafe applyOrderedEntityDelta(
            on: handle,
            spec: OrderedEntityWriteSpec(
                table: "sections", orderColumn: "section_order",
                delta: delta.sections, idOf: \.id, orderOf: \.section_order
            ),
            encoder: encoder
        )
        try unsafe applyOrderedEntityDelta(
            on: handle,
            spec: OrderedEntityWriteSpec(
                table: "labels", orderColumn: "item_order",
                delta: delta.labels, idOf: \.id, orderOf: \.item_order
            ),
            encoder: encoder
        )
        try unsafe applyOrderedEntityDelta(
            on: handle,
            spec: OrderedEntityWriteSpec(
                table: "filters", orderColumn: "item_order",
                delta: delta.filters, idOf: \.id, orderOf: \.item_order
            ),
            encoder: encoder
        )
    }

    @unsafe
    internal static func writeAllTables(
        on handle: OpaquePointer,
        state: FacetPersistedState,
        encoder: JSONEncoder
    ) throws {
        var delta = FacetPersistenceDelta()
        delta.tasks = FacetEntityDelta(upserts: state.tasks, replaceAll: true)
        delta.projects = FacetEntityDelta(upserts: state.projects, replaceAll: true)
        delta.sections = FacetEntityDelta(upserts: state.sections, replaceAll: true)
        delta.labels = FacetEntityDelta(upserts: state.labels, replaceAll: true)
        delta.filters = FacetEntityDelta(upserts: state.filters, replaceAll: true)
        delta.voiceNotes = FacetEntityDelta(upserts: state.voiceNotes, replaceAll: true)
        delta.outbox = FacetOutboxDelta(replaceAll: true, fullOutbox: state.outbox)
        delta.parked = FacetParkedDelta(replaceAll: true, fullParked: state.parkedOutbox)
        delta.tempIdMappingUpserts = state.tempIdMapping
        delta.clearTempIdMapping = true
        delta.syncTokenChanged = true
        delta.syncToken = state.syncToken
        try unsafe writeDelta(on: handle, delta: delta, encoder: encoder)
    }

    @unsafe
    private static func applyOrderedEntityDelta<Entity: Encodable & Sendable & Equatable>(
        on handle: OpaquePointer,
        spec: OrderedEntityWriteSpec<Entity>,
        encoder: JSONEncoder
    ) throws {
        guard !spec.delta.isEmpty else { return }
        var seenIDs: Set<String> = []
        for item in spec.delta.upserts {
            let itemID = spec.idOf(item)
            guard seenIDs.insert(itemID).inserted else {
                throw FacetSQLiteError.sqliteFailure(
                    code: SQLITE_CONSTRAINT,
                    message: "UNIQUE constraint failed: \(spec.table).id"
                )
            }
        }

        var idsToDelete = spec.delta.deletedIDs
        if spec.delta.replaceAll {
            let existing = try unsafe readIDSet(
                from: handle,
                sql: "SELECT id FROM \(spec.table);"
            )
            idsToDelete.formUnion(existing.subtracting(seenIDs))
        }
        try unsafe deleteRows(on: handle, table: spec.table, column: "id", keys: idsToDelete)
        guard !spec.delta.upserts.isEmpty else { return }

        let sql =
            "INSERT OR REPLACE INTO \(spec.table) (id, \(spec.orderColumn), payload) VALUES (?1, ?2, ?3);"
        let stmt = try unsafe prepare(on: handle, sql: sql)
        defer { _ = unsafe sqlite3_finalize(stmt) }
        for item in spec.delta.upserts {
            guard let payload = String(data: try encoder.encode(item), encoding: .utf8) else {
                throw FacetSQLiteError.corruptedPayload(table: spec.table)
            }
            try unsafe stepOrderedUpsert(
                stmt: stmt,
                handle: handle,
                idValue: spec.idOf(item),
                orderValue: spec.orderOf(item),
                payload: payload
            )
        }
    }

    @unsafe
    private static func applyOutboxDelta(
        on handle: OpaquePointer,
        delta: FacetOutboxDelta,
        encoder: JSONEncoder
    ) throws {
        guard !delta.isEmpty else { return }
        if delta.replaceAll {
            try unsafe syncFullOutbox(on: handle, outbox: delta.fullOutbox, encoder: encoder)
            return
        }
        try unsafe deleteRows(
            on: handle, table: "outbox", column: "uuid", keys: delta.deletedUUIDs)
        if !delta.updated.isEmpty {
            let updateStmt = try unsafe prepare(
                on: handle,
                sql: "UPDATE outbox SET payload = ?2 WHERE uuid = ?1;"
            )
            defer { _ = unsafe sqlite3_finalize(updateStmt) }
            for command in delta.updated {
                guard let payload = String(data: try encoder.encode(command), encoding: .utf8)
                else {
                    throw FacetSQLiteError.corruptedPayload(table: "outbox")
                }
                try unsafe stepTwoTexts(
                    stmt: updateStmt, handle: handle, first: command.uuid, second: payload)
            }
        }
        if !delta.appended.isEmpty {
            let insertStmt = try unsafe prepare(
                on: handle,
                sql: "INSERT INTO outbox (uuid, payload) VALUES (?1, ?2);"
            )
            defer { _ = unsafe sqlite3_finalize(insertStmt) }
            for command in delta.appended {
                guard let payload = String(data: try encoder.encode(command), encoding: .utf8)
                else {
                    throw FacetSQLiteError.corruptedPayload(table: "outbox")
                }
                try unsafe stepTwoTexts(
                    stmt: insertStmt, handle: handle, first: command.uuid, second: payload)
            }
        }
    }

    @unsafe
    private static func syncFullOutbox(
        on handle: OpaquePointer,
        outbox: [QueuedCommand],
        encoder: JSONEncoder
    ) throws {
        if outbox.isEmpty {
            try unsafe execute(on: handle, sql: "DELETE FROM outbox;")
            return
        }
        let existing = try unsafe readIDSet(
            from: handle,
            sql: "SELECT uuid FROM outbox WHERE uuid IS NOT NULL;"
        )
        let incoming = Set(outbox.map(\.uuid))
        let removed = existing.subtracting(incoming)
        try unsafe deleteRows(on: handle, table: "outbox", column: "uuid", keys: removed)
        let updateStmt = try unsafe prepare(
            on: handle,
            sql: "UPDATE outbox SET payload = ?2 WHERE uuid = ?1;"
        )
        defer { _ = unsafe sqlite3_finalize(updateStmt) }
        let insertStmt = try unsafe prepare(
            on: handle,
            sql: "INSERT INTO outbox (uuid, payload) VALUES (?1, ?2);"
        )
        defer { _ = unsafe sqlite3_finalize(insertStmt) }
        for command in outbox {
            guard let payload = String(data: try encoder.encode(command), encoding: .utf8) else {
                throw FacetSQLiteError.corruptedPayload(table: "outbox")
            }
            let stmt = unsafe existing.contains(command.uuid) ? updateStmt : insertStmt
            try unsafe stepTwoTexts(
                stmt: stmt, handle: handle, first: command.uuid, second: payload)
        }
    }

    @unsafe
    private static func applyParkedDelta(
        on handle: OpaquePointer,
        delta: FacetParkedDelta,
        encoder: JSONEncoder
    ) throws {
        guard !delta.isEmpty else { return }
        var idsToDelete = delta.deletedIDs
        let items = delta.replaceAll ? delta.fullParked : delta.upserts
        if delta.replaceAll {
            let existing = try unsafe readIDSet(
                from: handle,
                sql: "SELECT id FROM parked_mutations;"
            )
            idsToDelete.formUnion(existing.subtracting(items.map(\.id)))
        }
        try unsafe deleteRows(
            on: handle, table: "parked_mutations", column: "id", keys: idsToDelete)
        guard !items.isEmpty else { return }
        let stmt = try unsafe prepare(
            on: handle,
            sql: "INSERT OR REPLACE INTO parked_mutations (id, payload) VALUES (?1, ?2);"
        )
        defer { _ = unsafe sqlite3_finalize(stmt) }
        for entry in items {
            guard let payload = String(data: try encoder.encode(entry), encoding: .utf8) else {
                throw FacetSQLiteError.corruptedPayload(table: "parked_mutations")
            }
            try unsafe stepTwoTexts(stmt: stmt, handle: handle, first: entry.id, second: payload)
        }
    }

    @unsafe
    private static func applyTempIdMappingDelta(
        on handle: OpaquePointer,
        upserts: [String: String],
        clearAll: Bool
    ) throws {
        if clearAll {
            try unsafe execute(on: handle, sql: "DELETE FROM temp_id_mapping;")
        }
        guard !upserts.isEmpty else { return }
        let stmt = try unsafe prepare(
            on: handle,
            sql: "INSERT OR REPLACE INTO temp_id_mapping (temp_id, server_id) VALUES (?1, ?2);"
        )
        defer { _ = unsafe sqlite3_finalize(stmt) }
        for tempID in upserts.keys.sorted() {
            guard let serverID = upserts[tempID] else { continue }
            try unsafe stepTwoTexts(stmt: stmt, handle: handle, first: tempID, second: serverID)
        }
    }
}
