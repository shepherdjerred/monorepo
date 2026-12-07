import path from "node:path";
import type { UsageSnapshot } from "@shepherdjerred/toolkit/lib/brim/cache.ts";
import {
  createOpener,
  type Opener,
} from "@shepherdjerred/toolkit/lib/brim/sync/crypto.ts";
import { writePrivateFile } from "@shepherdjerred/toolkit/lib/brim/sync/manifest.ts";
import { readMirrorIndex } from "@shepherdjerred/toolkit/lib/brim/sync/mirror-index.ts";
import {
  createS3ObjectStore,
  type ObjectStore,
} from "@shepherdjerred/toolkit/lib/brim/sync/object-store.ts";
import { defaultBrimSyncPaths } from "@shepherdjerred/toolkit/lib/brim/sync/paths.ts";
import { pullArchive } from "@shepherdjerred/toolkit/lib/brim/sync/pull.ts";
import { handleHistoryApiRequest } from "@shepherdjerred/toolkit/lib/history/api/handler.ts";
import { CaptureArchiveReader } from "@shepherdjerred/toolkit/lib/history/captures/archive-reader.ts";
import { HistoryIndex } from "@shepherdjerred/toolkit/lib/history/index.ts";
import {
  defaultHistoryPaths,
  defaultHistoryRuntimePaths,
} from "@shepherdjerred/toolkit/lib/history/paths.ts";
import { scanHistorySources } from "@shepherdjerred/toolkit/lib/history/scan.ts";
import { createHistorySources } from "@shepherdjerred/toolkit/lib/history/sources.ts";
import { targetedMessages } from "@shepherdjerred/toolkit/lib/history/targeted.ts";
import type { IndexedHistoryRecord } from "@shepherdjerred/toolkit/lib/history/types.ts";
import { z } from "zod";
import {
  ArchiveStatusSchema,
  type AgentTranscriptOutput,
  type ArchiveStatus,
  type DiscoverHit,
  type TranscriptMessage,
} from "#shared/contract.ts";

export const PLAN_BLOB_PREFIX = "plans/v1/";
const AGE_HEADER_PREFIX = "age-encryption.org/v1\n";

export type TranscriptLookup = {
  readonly sessionId?: string | undefined;
  readonly brimSessionId?: string | undefined;
  readonly source?: string | undefined;
  readonly limit: number;
  readonly offset: number;
};

export type AgentsArchive = {
  readonly status: () => ArchiveStatus;
  readonly refresh: () => Promise<ArchiveStatus>;
  readonly readHistoryHttp: (request: Request) => Promise<Response | null>;
  readonly searchTranscripts: (
    query: string,
    limit: number,
  ) => Promise<DiscoverHit[]>;
  readonly getTranscript: (
    lookup: TranscriptLookup,
  ) => Promise<AgentTranscriptOutput>;
  readonly readPlanContent: (s3Key: string) => Promise<string | null>;
  readonly close: () => void;
};

export type PlanBlobReaderOptions = {
  readonly store: ObjectStore;
  readonly open: Opener;
};

function isAgeCiphertext(bytes: Uint8Array): boolean {
  if (bytes.length < AGE_HEADER_PREFIX.length) return false;
  const header = new TextDecoder("latin1").decode(
    bytes.subarray(0, AGE_HEADER_PREFIX.length),
  );
  return header === AGE_HEADER_PREFIX;
}

export function validatePlanS3Key(s3Key: string): void {
  if (
    !s3Key.startsWith(PLAN_BLOB_PREFIX) ||
    s3Key.includes("..") ||
    s3Key.includes("\u0000")
  ) {
    throw new Error(
      `Invalid plan S3 key: must start with ${PLAN_BLOB_PREFIX} without traversal`,
    );
  }
}

/**
 * Reads and decrypts a preserved plan markdown blob (`plans/v1/...`) from the
 * Brim SeaweedFS object store.
 */
export async function readPlanBlob(
  options: PlanBlobReaderOptions,
  s3Key: string,
): Promise<string | null> {
  validatePlanS3Key(s3Key);
  const raw = await options.store.get(s3Key);
  if (raw === null) return null;
  const plaintext = isAgeCiphertext(raw) ? await options.open(raw) : raw;
  return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
}

const PersistedArchiveStatusSchema = z.object({
  lastSuccessfulSyncAt: z.iso.datetime().nullable(),
  devices: z.array(
    z.object({
      machineId: z.string(),
      displayName: z.string(),
      lastArchivedAt: z.iso.datetime().nullable(),
      lastIndexedAt: z.iso.datetime().nullable(),
    }),
  ),
});

function findMatchingHistoryRecord(
  index: HistoryIndex,
  lookup: TranscriptLookup,
): IndexedHistoryRecord | null {
  if (lookup.brimSessionId !== undefined) {
    if (/^\d+$/u.test(lookup.brimSessionId)) {
      const byNumericId = index.record(Number(lookup.brimSessionId));
      if (byNumericId !== null) return byNumericId;
    }
    const recent = index.recent({ since: null, source: null, limit: 500 });
    const exactBrim = recent.find(
      (record) =>
        record.sourceId === lookup.brimSessionId ||
        `${record.source}:${record.sourceId}` === lookup.brimSessionId,
    );
    if (exactBrim !== undefined) return exactBrim;
  }

  const sessionId = lookup.sessionId;
  if (sessionId !== undefined) {
    const recent = index.recent({ since: null, source: null, limit: 500 });
    const match = recent.find((record) => {
      return (
        (lookup.source === undefined || record.source === lookup.source) &&
        (record.sourceId === sessionId ||
          record.runtimeId === sessionId ||
          record.sourceId.endsWith(`/${sessionId}`) ||
          record.path.includes(sessionId))
      );
    });
    if (match !== undefined) return match;
  }

  return null;
}

export async function openBrimArchive(options: {
  readonly home: string;
  readonly store: ObjectStore;
  readonly open: Opener;
  readonly loadQuotaSnapshots: () => Promise<readonly UsageSnapshot[] | null>;
}): Promise<AgentsArchive> {
  const historyPaths = defaultHistoryPaths(options.home);
  const runtime = defaultHistoryRuntimePaths(options.home);
  const mirror = defaultBrimSyncPaths(options.home);
  const statusPath = path.join(runtime.historyDir, "archive-status.json");
  const statusFile = Bun.file(statusPath);
  const index = await HistoryIndex.open(runtime);
  const captureArchive = await CaptureArchiveReader.open({
    directory: path.join(runtime.historyDir, "archived-captures"),
    store: options.store,
    open: options.open,
  });
  const sources = createHistorySources().filter((source) =>
    source.name.endsWith("-mirror"),
  );
  let status: ArchiveStatus = (await statusFile.exists())
    ? PersistedArchiveStatusSchema.parse(await statusFile.json())
    : { lastSuccessfulSyncAt: null, devices: [] };

  async function refresh(): Promise<ArchiveStatus> {
    const report = await pullArchive({
      store: options.store,
      open: options.open,
      paths: mirror,
      // A cluster reader has no writer ID. A colon cannot occur in a writer ID.
      machineId: ":cluster-reader",
      sinceDays: null,
    });
    for (const source of sources) {
      const results = await scanHistorySources([source], historyPaths);
      const failedSources = results.filter((result) => result.error !== null);
      if (failedSources.length > 0) {
        throw new Error(
          `Archive indexing failed for ${failedSources.map((entry) => entry.source).join(", ")}`,
        );
      }
      await index.ingest(results);
      source.commitScan?.();
    }

    const mirrorIndex = await readMirrorIndex(mirror.mirrorIndex);
    if (mirrorIndex === null) {
      throw new Error("Archive pull did not publish its index");
    }
    const indexedAt = new Date().toISOString();
    const previousDevices = new Map(
      status.devices.map((device) => [device.machineId, device]),
    );
    const refreshed = new Set(
      report.machines.map((device) => device.machineId),
    );
    for (const machine of mirrorIndex.machines) {
      if (!refreshed.has(machine.machineId)) continue;
      previousDevices.set(machine.machineId, {
        machineId: machine.machineId,
        displayName: machine.displayName,
        lastArchivedAt: machine.manifestUpdatedAt,
        lastIndexedAt: indexedAt,
      });
    }
    await captureArchive.refresh();
    const next = ArchiveStatusSchema.parse({
      lastSuccessfulSyncAt:
        report.errors.length === 0 ? indexedAt : status.lastSuccessfulSyncAt,
      devices: [...previousDevices.values()],
    });
    await writePrivateFile(statusPath, JSON.stringify(next));
    status = next;
    if (report.errors.length > 0) {
      const detail = report.errors
        .map((entry) => `${entry.machineId}: ${entry.message}`)
        .join("; ")
        .slice(0, 500);
      throw new Error(
        `Archive pull failed for ${String(report.errors.length)} devices: ${detail}`,
      );
    }
    return status;
  }

  let running: Promise<ArchiveStatus> | undefined;
  async function refreshAndRelease(): Promise<ArchiveStatus> {
    try {
      return await refresh();
    } finally {
      running = undefined;
    }
  }

  return {
    status: () => status,
    refresh: () => (running ??= refreshAndRelease()),
    readHistoryHttp: (request) =>
      handleHistoryApiRequest(
        {
          index,
          captureArchive,
          now: () => new Date(),
          readMessages: (records) => targetedMessages(records, historyPaths),
          loadQuotaSnapshots: options.loadQuotaSnapshots,
        },
        request,
      ),
    searchTranscripts(query, limit): Promise<DiscoverHit[]> {
      try {
        const records = index.search(query, {
          since: null,
          source: null,
          limit,
        });
        return Promise.resolve(
          records.map((record) => ({
            kind: "transcript" as const,
            id: `${record.source}:${record.sourceId}`,
            title: record.title,
            subtitle: [record.source, record.workspace]
              .flatMap((part) => (part === null ? [] : [part]))
              .join(" · "),
            agentKey: null,
            ref: record.sourceId,
            url: null,
            excerpt: record.excerpt,
            timestamp: record.updatedAt,
            score: 65,
          })),
        );
      } catch {
        return Promise.resolve([]);
      }
    },
    async getTranscript(lookup): Promise<AgentTranscriptOutput> {
      const record = findMatchingHistoryRecord(index, lookup);
      if (record === null) {
        return {
          found: false,
          session: null,
          messages: [],
          totalMessages: 0,
          warnings: [],
        };
      }
      const targeted = await targetedMessages([record], historyPaths);
      const rawMessages =
        targeted.messages.get(`${record.source}:${record.sourceId}`) ?? [];
      const page = rawMessages
        .slice(lookup.offset, lookup.offset + lookup.limit)
        .map<TranscriptMessage>((message) => ({
          role: message.role,
          text: message.text,
          timestamp: message.createdAt,
          ...(message.toolName === undefined
            ? {}
            : { toolName: message.toolName }),
        }));
      return {
        found: true,
        session: {
          id: record.id,
          source: record.source,
          sourceId: record.sourceId,
          title: record.title,
          workspace: record.workspace,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        },
        messages: page,
        totalMessages: rawMessages.length,
        warnings: targeted.warnings.map((warning) => warning.message),
      };
    },
    readPlanContent: (s3Key) =>
      readPlanBlob({ store: options.store, open: options.open }, s3Key),
    close() {
      captureArchive.close();
      index.close();
    },
  };
}

export async function openConfiguredBrimArchive(options: {
  readonly home: string;
  readonly bucket: string;
  readonly ageIdentity: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly loadQuotaSnapshots: () => Promise<readonly UsageSnapshot[] | null>;
}): Promise<AgentsArchive> {
  return openBrimArchive({
    home: options.home,
    store: createS3ObjectStore({
      bucket: options.bucket,
      profile: "",
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    }),
    open: createOpener(options.ageIdentity),
    loadQuotaSnapshots: options.loadQuotaSnapshots,
  });
}

export type FixtureTranscriptRecord = {
  readonly sessionId: string;
  readonly brimSessionId?: string | undefined;
  readonly source: string;
  readonly title: string;
  readonly workspace: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: readonly TranscriptMessage[];
};

export function createMemoryBrimArchive(options?: {
  readonly status?: ArchiveStatus;
  readonly planStore?: PlanBlobReaderOptions;
  readonly planContents?: ReadonlyMap<string, string>;
  readonly transcripts?: readonly FixtureTranscriptRecord[];
  readonly onRefresh?: () => Promise<ArchiveStatus>;
  readonly onHistoryHttp?: (
    request: Request,
  ) => Response | null | Promise<Response | null>;
}): AgentsArchive {
  let currentStatus: ArchiveStatus = options?.status ?? {
    lastSuccessfulSyncAt: null,
    devices: [],
  };
  const transcripts = options?.transcripts ?? [];
  const planContents = options?.planContents ?? new Map<string, string>();

  return {
    status: () => currentStatus,
    async refresh() {
      if (options?.onRefresh !== undefined) {
        currentStatus = await options.onRefresh();
      }
      return currentStatus;
    },
    readHistoryHttp(request) {
      return Promise.resolve(
        options?.onHistoryHttp === undefined
          ? null
          : options.onHistoryHttp(request),
      );
    },
    searchTranscripts(query, limit): Promise<DiscoverHit[]> {
      const needle = query.toLowerCase();
      const hits: DiscoverHit[] = [];
      for (const item of transcripts) {
        const matchedMessage = item.messages.find((msg) =>
          msg.text.toLowerCase().includes(needle),
        );
        if (
          matchedMessage !== undefined ||
          item.title.toLowerCase().includes(needle) ||
          item.sessionId.toLowerCase().includes(needle)
        ) {
          hits.push({
            kind: "transcript",
            id: `${item.source}:${item.sessionId}`,
            title: item.title,
            subtitle: [item.source, item.workspace]
              .flatMap((part) => (part === null ? [] : [part]))
              .join(" · "),
            agentKey: null,
            ref: item.sessionId,
            url: null,
            excerpt: matchedMessage?.text.slice(0, 200) ?? null,
            timestamp: item.updatedAt,
            score: 65,
          });
        }
      }
      return Promise.resolve(hits.slice(0, limit));
    },
    getTranscript(lookup): Promise<AgentTranscriptOutput> {
      const match = transcripts.find((item) => {
        if (
          lookup.brimSessionId !== undefined &&
          (item.brimSessionId === lookup.brimSessionId ||
            item.sessionId === lookup.brimSessionId)
        ) {
          return true;
        }
        if (
          lookup.sessionId !== undefined &&
          item.sessionId === lookup.sessionId &&
          (lookup.source === undefined || item.source === lookup.source)
        ) {
          return true;
        }
        return false;
      });
      if (match === undefined) {
        return Promise.resolve({
          found: false,
          session: null,
          messages: [],
          totalMessages: 0,
          warnings: [],
        });
      }
      const page = match.messages.slice(
        lookup.offset,
        lookup.offset + lookup.limit,
      );
      return Promise.resolve({
        found: true,
        session: {
          id: null,
          source: match.source,
          sourceId: match.sessionId,
          title: match.title,
          workspace: match.workspace,
          createdAt: match.createdAt,
          updatedAt: match.updatedAt,
        },
        messages: [...page],
        totalMessages: match.messages.length,
        warnings: [],
      });
    },
    async readPlanContent(s3Key): Promise<string | null> {
      validatePlanS3Key(s3Key);
      const inMap = planContents.get(s3Key);
      if (inMap !== undefined) return inMap;
      if (options?.planStore !== undefined) {
        return readPlanBlob(options.planStore, s3Key);
      }
      return null;
    },
    close() {
      // No external resources to close.
    },
  };
}
