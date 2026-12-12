import type { Database } from "bun:sqlite";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS } from "@shepherdjerred/llm-models";
import { z } from "zod";
import {
  decodeFields,
  fieldBytesAll,
  fieldText,
} from "./antigravity-protobuf.ts";
import {
  trajectoryTimestampMs,
  usageEventsFromGenMetadata,
  usageEventsFromStep,
  type UsageEvent,
} from "./antigravity-usage.ts";
import type { HistoryPaths } from "@shepherdjerred/toolkit/lib/history/paths.ts";
import {
  createStagedScanner,
  failedScanResult,
  fullScanResult,
  incrementalResult,
  pathExists,
  planFileScan,
  readImmutableDatabase,
  rows,
  sourceReadResult,
  sourceResult,
  type StagedScan,
} from "@shepherdjerred/toolkit/lib/history/sources-shared.ts";
import {
  antigravityRootOfDatabase,
  antigravitySummariesPath,
  antigravityTranscriptPath,
  readAntigravitySummaries,
  readAntigravityTranscript,
  type AntigravitySummary,
} from "./antigravity-transcript.ts";
import { makeHistoryDocument } from "@shepherdjerred/toolkit/lib/history/query/messages.ts";
import {
  type HistoryDocument,
  type HistoryMessage,
  type HistoryRecord,
  type HistorySource,
} from "@shepherdjerred/toolkit/lib/history/types.ts";
import {
  catalogCost,
  usageEventEntry,
} from "@shepherdjerred/toolkit/lib/history/usage-cost.ts";

const BlobRowSchema = z.object({ data: z.instanceof(Uint8Array) });
const StepMetadataRowSchema = z.object({ metadata: z.instanceof(Uint8Array) });
const TableNameSchema = z.object({ name: z.string() });

function documentTitle(
  usageEvents: readonly { readonly model: string }[],
  runtimeId: string,
): string {
  if (usageEvents.length === 0) {
    return `Antigravity session ${runtimeId}`;
  }
  const models = [...new Set(usageEvents.map((event) => event.model))];
  const modelLabel =
    models.length === 1
      ? (models[0] ?? "unknown")
      : `${String(models.length)} models`;
  return `${String(usageEvents.length)} generations, ${modelLabel}`;
}

function tableNames(database: Database): ReadonlySet<string> {
  return new Set(
    rows(
      database,
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')",
      TableNameSchema,
    ).map((row) => row.name),
  );
}

/**
 * `readImmutableDatabase` already gives this an internally-consistent,
 * point-in-time snapshot of the whole file, so a decode failure here means
 * genuine corruption or a protobuf schema change — not a torn read. It
 * propagates (rather than skipping just this row) so a systematic schema
 * drift fails the scan loudly instead of silently indexing partial or empty
 * usage and overwriting whatever was previously indexed correctly.
 */
function scanTrajectoryFallbackMs(
  database: Database,
  tables: ReadonlySet<string>,
): number | null {
  if (!tables.has("trajectory_metadata_blob")) {
    return null;
  }
  let fallbackMs: number | null = null;
  for (const row of rows(
    database,
    "SELECT data FROM trajectory_metadata_blob",
    BlobRowSchema,
  )) {
    const ms = trajectoryTimestampMs(row.data);
    if (ms !== null) {
      fallbackMs = fallbackMs === null ? ms : Math.min(fallbackMs, ms);
    }
  }
  return fallbackMs;
}

type TimedUsageEvent = {
  readonly event: UsageEvent;
  readonly timestampMs: number | null;
  readonly hasExplicitTimestamp: boolean;
};

function scanGenMetadataEvents(
  database: Database,
  tables: ReadonlySet<string>,
  trajectoryFallbackMs: number | null,
): TimedUsageEvent[] {
  if (!tables.has("gen_metadata")) {
    return [];
  }
  const timedEvents: TimedUsageEvent[] = [];
  for (const row of rows(
    database,
    "SELECT data FROM gen_metadata",
    BlobRowSchema,
  )) {
    const result = usageEventsFromGenMetadata(row.data, trajectoryFallbackMs);
    for (const event of result.events) {
      timedEvents.push({
        event,
        timestampMs: result.timestampMs,
        hasExplicitTimestamp: result.hasExplicitTimestamp,
      });
    }
  }
  return timedEvents;
}

function scanStepEvents(
  database: Database,
  tables: ReadonlySet<string>,
  trajectoryFallbackMs: number | null,
): TimedUsageEvent[] {
  if (!tables.has("steps")) {
    return [];
  }
  const timedEvents: TimedUsageEvent[] = [];
  for (const row of rows(
    database,
    "SELECT metadata FROM steps WHERE metadata IS NOT NULL",
    StepMetadataRowSchema,
  )) {
    const result = usageEventsFromStep(row.metadata, trajectoryFallbackMs);
    for (const event of result.events) {
      timedEvents.push({
        event,
        timestampMs: result.timestampMs,
        hasExplicitTimestamp: result.hasExplicitTimestamp,
      });
    }
  }
  return timedEvents;
}

function modelQualityRank(event: UsageEvent): number {
  if (event.hasExplicitModelName) return 2;
  const primary = event.modelCandidates[0];
  return primary !== undefined && primary !== "unknown" ? 1 : 0;
}

/**
 * Antigravity writes the same generation's `ModelUsage` (with the exact same
 * `response_id` in field 7/11/12) into both `gen_metadata` and `steps`:
 * `gen_metadata` carries the explicit text model name (field 19/21) without
 * per-turn timestamps, while `steps` carries the per-step timestamp without
 * the text model name. Merging by `response_id` keeps one event per API call
 * with the best model name and best timestamp from both tables, while leaving
 * events without a `response_id` untouched.
 */
function deduplicateTimedEvents(
  events: readonly TimedUsageEvent[],
): TimedUsageEvent[] {
  const result: TimedUsageEvent[] = [];
  const indexByResponseId = new Map<string, number>();
  for (const candidate of events) {
    const id = candidate.event.responseId;
    if (id === undefined) {
      result.push(candidate);
      continue;
    }
    const existingIndex = indexByResponseId.get(id);
    if (existingIndex === undefined) {
      indexByResponseId.set(id, result.length);
      result.push(candidate);
      continue;
    }
    const existing = result[existingIndex];
    if (existing === undefined) {
      continue;
    }
    const preferredEvent =
      modelQualityRank(candidate.event) > modelQualityRank(existing.event)
        ? candidate.event
        : existing.event;
    const useCandidateTs =
      candidate.hasExplicitTimestamp && !existing.hasExplicitTimestamp;
    result[existingIndex] = {
      event: preferredEvent,
      timestampMs: useCandidateTs
        ? candidate.timestampMs
        : (existing.timestampMs ?? candidate.timestampMs),
      hasExplicitTimestamp:
        existing.hasExplicitTimestamp || candidate.hasExplicitTimestamp,
    };
  }
  return result;
}

function workspaceUriFromExecutorBlob(blob: Uint8Array): string | null {
  try {
    const topFields = decodeFields(blob);
    for (const outerNumber of [10, 17]) {
      for (const outer of fieldBytesAll(topFields, outerNumber)) {
        const raw = fieldText(decodeFields(outer), 12);
        if (
          raw !== undefined &&
          (raw.startsWith("file://") || raw.startsWith("/"))
        ) {
          return raw.startsWith("file://") ? fileURLToPath(raw) : raw;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function scanExecutorWorkspace(
  database: Database,
  tables: ReadonlySet<string>,
): string | null {
  if (!tables.has("executor_metadata")) {
    return null;
  }
  for (const row of rows(
    database,
    "SELECT data FROM executor_metadata WHERE data IS NOT NULL ORDER BY idx DESC",
    BlobRowSchema,
  )) {
    const workspace = workspaceUriFromExecutorBlob(row.data);
    if (workspace !== null) {
      return workspace;
    }
  }
  return null;
}

async function buildAntigravityDocument(
  database: Database,
  filePath: string,
  summary: AntigravitySummary | undefined,
  transcript: readonly HistoryMessage[] | null,
): Promise<HistoryDocument> {
  const tables = tableNames(database);
  if (!tables.has("gen_metadata") && !tables.has("steps")) {
    throw new Error(
      `Antigravity database has neither a gen_metadata nor a steps table: ${filePath}`,
    );
  }
  const trajectoryFallbackMs = scanTrajectoryFallbackMs(database, tables);
  const timedEvents = deduplicateTimedEvents([
    ...scanGenMetadataEvents(database, tables, trajectoryFallbackMs),
    ...scanStepEvents(database, tables, trajectoryFallbackMs),
  ]);
  const timestampsMs = timedEvents.flatMap((timed) =>
    timed.timestampMs === null ? [] : [timed.timestampMs],
  );

  const info = await stat(filePath);
  const fallbackMs = info.mtimeMs;
  const earliestMs =
    timestampsMs.length > 0
      ? Math.min(...timestampsMs)
      : (trajectoryFallbackMs ?? fallbackMs);
  const latestMs =
    timestampsMs.length > 0
      ? Math.max(...timestampsMs)
      : (trajectoryFallbackMs ?? fallbackMs);

  const runtimeId = path.basename(filePath, ".db");
  // Falling back to the database file's mtime here (rather than failing)
  // would move that generation's usage into whatever `--since` window
  // happens to contain the last time the file was touched — e.g. every
  // historical event in a database opened once for an unrelated read.
  const usageEvents = timedEvents.map((timed) => {
    if (timed.timestampMs === null) {
      throw new Error(
        `Antigravity usage event missing a timestamp: ${filePath}`,
      );
    }
    const occurredAt = new Date(timed.timestampMs).toISOString();
    const model = timed.event.modelCandidates[0] ?? "unknown";
    return usageEventEntry(
      occurredAt,
      model,
      timed.event.usage,
      catalogCost(
        timed.event.modelCandidates,
        timed.event.usage,
        MODELS,
        occurredAt,
      ),
    );
  });

  const workspace =
    summary?.workspace ?? scanExecutorWorkspace(database, tables);

  return makeHistoryDocument(
    {
      source: "antigravity",
      sourceId: filePath,
      title: summary?.title ?? documentTitle(usageEvents, runtimeId),
      path: filePath,
      workspace,
      agent: "Antigravity",
      createdAt: new Date(earliestMs).toISOString(),
      updatedAt: new Date(latestMs).toISOString(),
      runtimeId,
      usageEvents,
    },
    transcript ?? [],
  );
}

/**
 * Every error here — including a transient `LiveWalError` for a file
 * Antigravity is actively writing — propagates out to fail the whole
 * source's `scan()` for this pass rather than being treated as "this file is
 * gone." A per-file skip would still report scan success; because the
 * fingerprint includes that file's now-changed `-wal`/`-shm` mtimes,
 * ingestion would see "changed" and delete the file's previously indexed
 * document and usage. Failing the whole pass instead leaves the last-known
 * good index untouched — the daemon's next periodic rescan picks the file up
 * once it's no longer being written.
 */
async function scanAntigravityDatabase(
  filePath: string,
  summaries: ReadonlyMap<string, AntigravitySummary>,
): Promise<HistoryDocument> {
  const database = await readImmutableDatabase(filePath, "Antigravity");
  try {
    const runtimeId = path.basename(filePath, ".db");
    const transcript = await readAntigravityTranscript(
      antigravityRootOfDatabase(filePath),
      runtimeId,
    );
    return await buildAntigravityDocument(
      database,
      filePath,
      summaries.get(runtimeId),
      transcript,
    );
  } finally {
    database.close();
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    const info = await stat(target);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function antigravityDatabaseFiles(root: string): Promise<string[]> {
  const conversationsDir = path.join(root, "conversations");
  const dir = (await isDirectory(conversationsDir)) ? conversationsDir : root;
  if (!(await isDirectory(dir))) {
    return [];
  }
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".db"))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

const ANTIGRAVITY_NO_TRANSCRIPT_TEXT =
  "Antigravity session — no transcript text available locally";

/**
 * Sidecar files whose change must re-parse a conversation: its brain
 * transcript, and the root's summaries database (title and workspace).
 * The sidecars are fingerprinted with the databases; only the databases are
 * indexed documents.
 */
async function antigravitySidecars(files: readonly string[]): Promise<{
  readonly sidecars: readonly string[];
  readonly owners: ReadonlyMap<string, readonly string[]>;
}> {
  const sidecars: string[] = [];
  const owners = new Map<string, string[]>();
  const claim = (sidecar: string, database: string): void => {
    owners.set(sidecar, [...(owners.get(sidecar) ?? []), database]);
  };
  for (const file of files) {
    const root = antigravityRootOfDatabase(file);
    const candidates = [
      antigravityTranscriptPath(root, path.basename(file, ".db")),
      antigravitySummariesPath(root),
    ];
    for (const candidate of candidates) {
      if (await pathExists(candidate)) {
        if (!owners.has(candidate)) {
          sidecars.push(candidate);
        }
        claim(candidate, file);
      }
    }
  }
  return { sidecars, owners };
}

async function scanAntigravity(
  paths: HistoryPaths,
  previous: ReadonlyMap<string, string> | null,
  force: boolean,
): Promise<StagedScan<ReadonlyMap<string, string>>> {
  const filesByRoot = await Promise.all(
    paths.antigravityRoots.map((root) => antigravityDatabaseFiles(root)),
  );
  const files = filesByRoot.flat();
  if (files.length === 0) {
    return {
      result: await sourceResult("antigravity", files, () => []),
      staged: new Map(),
    };
  }
  const { sidecars, owners } = await antigravitySidecars(files);
  const plan = await planFileScan([...files, ...sidecars], previous, force);
  const databases = new Set(files);
  const parseFiles = plan.full
    ? files
    : [
        ...new Set(
          plan.parseFiles.flatMap((file) =>
            databases.has(file) ? [file] : (owners.get(file) ?? []),
          ),
        ),
      ].sort();
  try {
    const summariesByRoot = new Map<
      string,
      ReadonlyMap<string, AntigravitySummary>
    >();
    for (const root of new Set(
      parseFiles.map((file) => antigravityRootOfDatabase(file)),
    )) {
      summariesByRoot.set(root, await readAntigravitySummaries(root));
    }
    const documents: HistoryDocument[] = [];
    for (const file of parseFiles) {
      const summaries = summariesByRoot.get(antigravityRootOfDatabase(file));
      documents.push(
        await scanAntigravityDatabase(file, summaries ?? new Map()),
      );
    }
    return {
      result: plan.full
        ? fullScanResult("antigravity", documents, files, plan.fingerprint)
        : incrementalResult("antigravity", documents, files, plan.fingerprint),
      staged: plan.signatures,
    };
  } catch (error: unknown) {
    return {
      result: failedScanResult("antigravity", plan.fingerprint, error),
      staged: null,
    };
  }
}

export function createAntigravitySource(): HistorySource {
  return {
    name: "antigravity",
    label: "Antigravity",
    ...createStagedScanner(scanAntigravity),
    async read(_paths: HistoryPaths, records: readonly HistoryRecord[]) {
      return sourceReadResult(
        "antigravity",
        records.map((record) => record.sourceId),
        async () => {
          const messages = new Map<string, readonly HistoryMessage[]>();
          for (const record of records) {
            if (await pathExists(record.sourceId)) {
              const transcript = await readAntigravityTranscript(
                antigravityRootOfDatabase(record.sourceId),
                path.basename(record.sourceId, ".db"),
              );
              messages.set(
                record.sourceId,
                transcript ?? [
                  {
                    role: "unknown",
                    text: ANTIGRAVITY_NO_TRANSCRIPT_TEXT,
                    createdAt: null,
                  },
                ],
              );
            }
          }
          return messages;
        },
      );
    },
  };
}
