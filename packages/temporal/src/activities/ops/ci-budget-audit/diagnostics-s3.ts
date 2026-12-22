import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { z } from "zod";
import { isNonCodeDocOrTestFile } from "./hot-files.ts";
import type { VerifyRunDiagnostic, VerifyTaskDiagnostic } from "./types.ts";

const CI_HANDOFF_BUCKET = "ci-handoff";
const DIAGNOSTICS_KEY_RE = /^(\d+)\/diagnostics-verify\.json$/u;
const LIST_TIMEOUT_MS = 15_000;
const READ_TIMEOUT_MS = 20_000;
const MAX_S3_LIST_PAGES = 10;
const MAX_DIAGNOSTIC_RUNS = 35;
const MAX_DIAGNOSTIC_BYTES = 128 * 1024 * 1024;

const DiagnosticsTaskSchema = z
  .object({
    taskId: z.string().min(1),
    cache: z.object({ status: z.enum(["HIT", "MISS", "BYPASS"]) }).loose(),
    dependencies: z.array(z.string()).default([]),
    inputHashes: z.record(z.string(), z.string()).optional(),
    execution: z
      .object({
        startTime: z.number().nonnegative(),
        endTime: z.number().nonnegative().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

const DiagnosticsFileSchema = z
  .object({
    pipeline: z.coerce.number().int().positive(),
    commit: z.string().default(""),
    startedAt: z.number().nonnegative().default(0),
    turbo: z
      .array(
        z
          .object({
            globalInputHashes: z.record(z.string(), z.string()).optional(),
            tasks: z.array(DiagnosticsTaskSchema).default([]),
          })
          .loose(),
      )
      .default([]),
  })
  .loose();

export type CiBudgetS3ObjectSummary = {
  readonly key: string;
  readonly lastModifiedMs?: number;
};

export type CiBudgetDiagnosticsStore = {
  readonly listObjects: (options: {
    readonly bucket: string;
    readonly continuationToken?: string;
    readonly signal: AbortSignal;
  }) => Promise<{
    readonly items: readonly CiBudgetS3ObjectSummary[];
    readonly nextContinuationToken?: string;
  }>;
  readonly getObjectStream: (options: {
    readonly bucket: string;
    readonly key: string;
    readonly signal: AbortSignal;
  }) => Promise<ReadableStream<unknown> | undefined>;
};

function boundedSignal(parent: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
}

function filterTrackedHashes(
  hashes: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (hashes === undefined) return {};
  const retained: Record<string, string> = {};
  for (const [filePath, digest] of Object.entries(hashes)) {
    if (isNonCodeDocOrTestFile(filePath)) {
      retained[filePath] = digest;
    }
  }
  return retained;
}

/** Reads a stream up to `maxBytes` without allocating unbounded buffers. */
export async function readBoundedBytes(
  stream: ReadableStream<unknown>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly exceeded: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      const chunk = z.instanceof(Uint8Array).parse(next.value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {
          // Preserve bounded cap result even if stream cancellation fails.
        });
        return { bytes: Buffer.concat(chunks), exceeded: true };
      }
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks), exceeded: false };
  } catch (error) {
    await reader.cancel().catch(() => {
      // Preserve the original read failure.
    });
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** Compacts a raw `diagnostics-verify.json` payload while retaining tracked non-code input hashes. */
export function compactVerifyDiagnosticsForAudit(
  raw: unknown,
): VerifyRunDiagnostic | null {
  const parsed = DiagnosticsFileSchema.safeParse(raw);
  if (!parsed.success) return null;
  const globalTrackedInputHashes: Record<string, string> = {};
  const tasks: VerifyTaskDiagnostic[] = [];
  for (const run of parsed.data.turbo) {
    Object.assign(
      globalTrackedInputHashes,
      filterTrackedHashes(run.globalInputHashes),
    );
    for (const task of run.tasks) {
      const start = task.execution?.startTime;
      const end = task.execution?.endTime;
      const durationSeconds =
        start !== undefined && end !== undefined
          ? Math.max(0, end - start) / 1000
          : 0;
      tasks.push({
        taskId: task.taskId,
        status: task.cache.status,
        durationSeconds,
        dependencies: task.dependencies,
        trackedInputHashes: filterTrackedHashes(task.inputHashes),
      });
    }
  }
  return {
    pipeline: parsed.data.pipeline,
    commit: parsed.data.commit,
    startedAtMs: parsed.data.startedAt,
    globalTrackedInputHashes,
    tasks,
  };
}

export function createS3DiagnosticsStore(
  client: S3Client,
): CiBudgetDiagnosticsStore {
  return {
    async listObjects({ bucket, continuationToken, signal }) {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          MaxKeys: 1000,
          ...(continuationToken === undefined
            ? {}
            : { ContinuationToken: continuationToken }),
        }),
        { abortSignal: signal },
      );
      const items: CiBudgetS3ObjectSummary[] = [];
      for (const entry of response.Contents ?? []) {
        if (entry.Key === undefined) continue;
        const lastModifiedMs = entry.LastModified?.getTime();
        items.push(
          lastModifiedMs === undefined
            ? { key: entry.Key }
            : { key: entry.Key, lastModifiedMs },
        );
      }
      return {
        items,
        ...(response.IsTruncated === true &&
        response.NextContinuationToken !== undefined
          ? { nextContinuationToken: response.NextContinuationToken }
          : {}),
      };
    },
    async getObjectStream({ bucket, key, signal }) {
      const response = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { abortSignal: signal },
      );
      if (response.Body === undefined) return;
      const stream: ReadableStream<unknown> =
        response.Body.transformToWebStream();
      return stream;
    },
  };
}

export function defaultSeaweedDiagnosticsStore():
  | CiBudgetDiagnosticsStore
  | undefined {
  const endpoint = Bun.env["S3_ENDPOINT"]?.trim() ?? "";
  const accessKeyId = Bun.env["AWS_ACCESS_KEY_ID"]?.trim() ?? "";
  const secretAccessKey = Bun.env["AWS_SECRET_ACCESS_KEY"]?.trim() ?? "";
  if (endpoint === "" || accessKeyId === "" || secretAccessKey === "") {
    return undefined;
  }
  const sessionToken = Bun.env["AWS_SESSION_TOKEN"]?.trim() ?? "";
  const client = new S3Client({
    endpoint,
    region: Bun.env["S3_REGION"] ?? "us-east-1",
    forcePathStyle: (Bun.env["S3_FORCE_PATH_STYLE"] ?? "true") === "true",
    credentials:
      sessionToken === ""
        ? { accessKeyId, secretAccessKey }
        : { accessKeyId, secretAccessKey, sessionToken },
  });
  return createS3DiagnosticsStore(client);
}

function collectMatchingPageKeys(
  items: readonly CiBudgetS3ObjectSummary[],
  windowStartMs: number,
): { readonly key: string; readonly sortKey: number }[] {
  const matched: { readonly key: string; readonly sortKey: number }[] = [];
  for (const entry of items) {
    const match = DIAGNOSTICS_KEY_RE.exec(entry.key);
    if (match === null) continue;
    if (
      entry.lastModifiedMs !== undefined &&
      entry.lastModifiedMs < windowStartMs
    ) {
      continue;
    }
    matched.push({
      key: entry.key,
      sortKey: entry.lastModifiedMs ?? Number(match[1]),
    });
  }
  return matched;
}

async function listRecentDiagnosticKeys(
  store: CiBudgetDiagnosticsStore,
  windowStartMs: number,
  signal: AbortSignal,
): Promise<string[]> {
  const candidates: { readonly key: string; readonly sortKey: number }[] = [];
  let continuationToken: string | undefined;
  for (let page = 0; page < MAX_S3_LIST_PAGES; page += 1) {
    const listed = await store.listObjects({
      bucket: CI_HANDOFF_BUCKET,
      ...(continuationToken === undefined ? {} : { continuationToken }),
      signal: boundedSignal(signal, LIST_TIMEOUT_MS),
    });
    candidates.push(...collectMatchingPageKeys(listed.items, windowStartMs));
    if (listed.nextContinuationToken === undefined) break;
    continuationToken = listed.nextContinuationToken;
  }
  return candidates
    .toSorted((left, right) => right.sortKey - left.sortKey)
    .slice(0, MAX_DIAGNOSTIC_RUNS)
    .map((entry) => entry.key);
}

async function readSingleDiagnosticRun(options: {
  readonly store: CiBudgetDiagnosticsStore;
  readonly key: string;
  readonly signal: AbortSignal;
  readonly onFailure: (source: string, error: unknown) => void;
}): Promise<VerifyRunDiagnostic | null> {
  const reqSignal = boundedSignal(options.signal, READ_TIMEOUT_MS);
  const stream = await options.store.getObjectStream({
    bucket: CI_HANDOFF_BUCKET,
    key: options.key,
    signal: reqSignal,
  });
  if (stream === undefined) return null;
  const { bytes, exceeded } = await readBoundedBytes(
    stream,
    MAX_DIAGNOSTIC_BYTES,
    reqSignal,
  );
  if (exceeded) {
    options.onFailure(
      "seaweedfs_diagnostics",
      new Error(`Diagnostics object ${options.key} exceeded byte limit`),
    );
    return null;
  }
  return compactVerifyDiagnosticsForAudit(
    JSON.parse(new TextDecoder().decode(bytes)),
  );
}

export async function fetchDiagnosticsRuns(options: {
  readonly store: CiBudgetDiagnosticsStore;
  readonly windowStartMs: number;
  readonly signal: AbortSignal;
  readonly heartbeat: (detail: string) => void;
  readonly onFailure: (source: string, error: unknown) => void;
}): Promise<VerifyRunDiagnostic[]> {
  const keys = await listRecentDiagnosticKeys(
    options.store,
    options.windowStartMs,
    options.signal,
  );
  const runs: VerifyRunDiagnostic[] = [];
  for (const key of keys) {
    options.signal.throwIfAborted();
    options.heartbeat(`diagnostics:${key}`);
    try {
      const compact = await readSingleDiagnosticRun({
        store: options.store,
        key,
        signal: options.signal,
        onFailure: options.onFailure,
      });
      if (compact !== null) {
        runs.push(compact);
      }
    } catch (error) {
      options.onFailure("seaweedfs_diagnostics", error);
    }
  }
  return runs;
}
