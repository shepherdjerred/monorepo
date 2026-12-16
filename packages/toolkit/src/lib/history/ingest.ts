import type { Database } from "bun:sqlite";
import { z } from "zod";
import { prepareAll, prepareGet, withPreparedStatements } from "./sqlite.ts";
import type {
  HistoryDocument,
  HistorySourceName,
  HistorySourceResult,
} from "./types.ts";

const SourceStateRowSchema = z.object({
  fingerprint: z.string(),
  available: z.number(),
  error: z.string().nullable(),
});

function sourceNeedsIngest(
  force: boolean,
  fingerprint: string,
  previousState: z.infer<typeof SourceStateRowSchema> | null,
): boolean {
  return (
    force ||
    previousState?.available !== 1 ||
    previousState.error !== null ||
    previousState.fingerprint !== fingerprint
  );
}

function hashDocument(
  title: string,
  dialogue: string,
  toolOutput: string,
): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(JSON.stringify([title, dialogue, toolOutput]));
  return hasher.digest("hex");
}

function countDocuments(database: Database, source: HistorySourceName): number {
  return z
    .object({ count: z.number() })
    .parse(
      prepareGet(
        database,
        "SELECT count(*) AS count FROM documents WHERE source = ?",
        source,
      ),
    ).count;
}

/**
 * Upsert a source's scanned documents into the index, dropping any whose id
 * is no longer reported. `documents` may be the complete set or only the
 * entries changed since the previous scan; `sourceIds` is always complete
 * and drives deletion either way. A source whose fingerprint (file
 * mtime+size hash) hasn't changed since the last successful ingest is
 * skipped entirely — fingerprints are captured pre-parse, so a match also
 * proves the scan parsed nothing new.
 */
type IngestStatements = {
  readonly upsert: ReturnType<Database["prepare"]>;
  readonly findExisting: ReturnType<Database["prepare"]>;
  readonly insertFts: ReturnType<Database["prepare"]>;
  readonly deleteFts: ReturnType<Database["prepare"]>;
  readonly deleteDocument: ReturnType<Database["prepare"]>;
  readonly deleteUsageEvents: ReturnType<Database["prepare"]>;
  readonly insertUsageEvent: ReturnType<Database["prepare"]>;
  readonly deleteToolCalls: ReturnType<Database["prepare"]>;
  readonly insertToolCall: ReturnType<Database["prepare"]>;
  readonly updateState: ReturnType<Database["prepare"]>;
};

function prepareIngestStatements(database: Database): IngestStatements {
  return {
    upsert: database.prepare(`
      INSERT INTO documents
        (source, source_id, title, path, workspace, agent, created_at, updated_at,
         runtime_id, opening_prompt_hash, content_hash, machine, git_branch,
         primary_model, message_count, tool_call_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, source_id) DO UPDATE SET
        title = excluded.title,
        path = excluded.path,
        workspace = excluded.workspace,
        agent = excluded.agent,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        runtime_id = excluded.runtime_id,
        opening_prompt_hash = excluded.opening_prompt_hash,
        content_hash = excluded.content_hash,
        machine = excluded.machine,
        git_branch = excluded.git_branch,
        primary_model = excluded.primary_model,
        message_count = excluded.message_count,
        tool_call_count = excluded.tool_call_count
    `),
    findExisting: database.prepare(
      "SELECT id, content_hash FROM documents WHERE source = ? AND source_id = ?",
    ),
    insertFts: database.prepare(
      "INSERT INTO history_fts(rowid, title, dialogue, tool_output) VALUES (?, ?, ?, ?)",
    ),
    deleteFts: database.prepare("DELETE FROM history_fts WHERE rowid = ?"),
    deleteDocument: database.prepare("DELETE FROM documents WHERE id = ?"),
    deleteUsageEvents: database.prepare(
      "DELETE FROM usage_events WHERE document_id = ?",
    ),
    insertUsageEvent: database.prepare(`
      INSERT INTO usage_events
        (document_id, source, occurred_at, model, input_tokens, output_tokens,
         cache_read_tokens, cache_creation_tokens, cached_input_tokens,
         reasoning_tokens, cost_usd, cost_complete, cost_reported)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    deleteToolCalls: database.prepare(
      "DELETE FROM tool_calls WHERE document_id = ?",
    ),
    insertToolCall: database.prepare(
      "INSERT INTO tool_calls (document_id, occurred_at, name) VALUES (?, ?, ?)",
    ),
    updateState: database.prepare(`
      INSERT INTO source_state
        (source, available, indexed_documents, fingerprint, last_scan_at, error)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET
        available = excluded.available,
        indexed_documents = excluded.indexed_documents,
        fingerprint = excluded.fingerprint,
        last_scan_at = excluded.last_scan_at,
        error = excluded.error
    `),
  };
}

/** The model with the most usage events; ties go to the first seen. */
export function primaryModel(document: HistoryDocument): string | null {
  const counts = new Map<string, number>();
  for (const event of document.usageEvents) {
    counts.set(event.model, (counts.get(event.model) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [model, count] of counts) {
    if (count > bestCount) {
      best = model;
      bestCount = count;
    }
  }
  return best;
}

function upsertDocument(
  statements: IngestStatements,
  document: HistoryDocument,
): void {
  const contentHash = hashDocument(
    document.title,
    document.dialogueText,
    document.toolOutputText,
  );
  const existing = statements.findExisting.get(
    document.source,
    document.sourceId,
  );
  const existingRow =
    existing == null
      ? null
      : z.object({ id: z.number(), content_hash: z.string() }).parse(existing);
  if (existingRow !== null && existingRow.content_hash !== contentHash) {
    statements.deleteFts.run(existingRow.id);
  }
  statements.upsert.run(
    document.source,
    document.sourceId,
    document.title,
    document.path,
    document.workspace,
    document.agent,
    document.createdAt,
    document.updatedAt,
    document.runtimeId,
    document.openingPromptHash,
    contentHash,
    document.machine,
    document.gitBranch,
    primaryModel(document),
    document.messageCount,
    document.toolCalls.length,
  );
  const documentId = z
    .object({ id: z.number() })
    .parse(statements.findExisting.get(document.source, document.sourceId)).id;
  if (existingRow?.content_hash !== contentHash) {
    statements.insertFts.run(
      documentId,
      document.title,
      document.dialogueText,
      document.toolOutputText,
    );
  }
  statements.deleteToolCalls.run(documentId);
  for (const call of document.toolCalls) {
    statements.insertToolCall.run(documentId, call.occurredAt, call.name);
  }
  statements.deleteUsageEvents.run(documentId);
  for (const event of document.usageEvents) {
    statements.insertUsageEvent.run(
      documentId,
      document.source,
      event.occurredAt,
      event.model,
      event.inputTokens,
      event.outputTokens,
      event.cacheReadTokens,
      event.cacheCreationTokens,
      event.cachedInputTokens,
      event.reasoningTokens,
      event.costUsd,
      event.costComplete ? 1 : 0,
      event.costReported === true ? 1 : 0,
    );
  }
}

function ingestSourceResult(
  database: Database,
  statements: IngestStatements,
  result: HistorySourceResult,
  force: boolean,
): void {
  const existingIds = prepareAll(
    database,
    "SELECT id, source_id FROM documents WHERE source = ?",
    result.source,
  ).map((row: unknown) =>
    z.object({ id: z.number(), source_id: z.string() }).parse(row),
  );
  const stateRow = prepareGet(
    database,
    "SELECT fingerprint, available, error FROM source_state WHERE source = ?",
    result.source,
  );
  const previousState =
    stateRow == null ? null : SourceStateRowSchema.parse(stateRow);
  const changed = sourceNeedsIngest(force, result.fingerprint, previousState);

  if (changed && result.available && result.error === null) {
    const seenIds = new Set(result.sourceIds);
    for (const document of result.documents) {
      upsertDocument(statements, document);
    }
    for (const existingId of existingIds) {
      if (!seenIds.has(existingId.source_id)) {
        statements.deleteFts.run(existingId.id);
        statements.deleteUsageEvents.run(existingId.id);
        statements.deleteToolCalls.run(existingId.id);
        statements.deleteDocument.run(existingId.id);
      }
    }
  }

  statements.updateState.run(
    result.source,
    result.available ? 1 : 0,
    changed && result.error === null
      ? result.sourceIds.length
      : countDocuments(database, result.source),
    result.fingerprint,
    result.error === null && result.available ? new Date().toISOString() : null,
    result.error,
  );
}

/**
 * Applies scanned results without opening a transaction: the caller owns
 * the boundary so a force rebuild and its ingest commit atomically.
 * `HistoryIndex.ingest` is the only caller.
 */
export function ingestResults(
  database: Database,
  results: readonly HistorySourceResult[],
  force: boolean,
): void {
  withPreparedStatements(
    () => prepareIngestStatements(database),
    (statements) => {
      for (const result of results) {
        ingestSourceResult(database, statements, result, force);
      }
    },
  );
}
