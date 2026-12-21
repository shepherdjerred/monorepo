import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";
import { z } from "zod";
import {
  AgentKeySchema,
  MAX_PLAN_CONTENT_BYTES,
  type AgentTranscriptOutput,
  type DiscoverHit,
  type TranscriptMessage,
} from "#shared/contract.ts";
import { transcriptDiscoverHit } from "#domain/transcript-agent.ts";
import type { FetchLike } from "#infrastructure/llm-gateway-usage.ts";
import {
  validatePlanS3Key,
  type AgentsArchive,
  type TranscriptLookup,
} from "#infrastructure/plan-store.ts";
import {
  appendTurnMessages,
  extractArchiveEnvelopeTurn,
} from "#infrastructure/transcript-extract.ts";

const DEFAULT_ARCHIVE_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_TURNS = 50;
const DEFAULT_S3_REGION = "us-east-1";

const GatewayTraceRowSchema = z.object({
  trace_id: z.string().min(1),
  span_id: z.string().min(1),
  provider: z.string(),
  model: z.string(),
  caller: z.string(),
  host: z.string(),
  session_id: z.string().nullable().optional(),
  launch_id: z.string().nullable().optional(),
  agent_key: z.string().nullable().optional(),
  archive_bucket: z.string().min(1),
  archive_key: z.string().min(1),
  started_at: z.string().min(1),
});
type GatewayTraceRow = z.infer<typeof GatewayTraceRowSchema>;

export type S3GatewayArchiveConfig = {
  readonly s3: {
    readonly endpoint: string;
    readonly bucket: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly region?: string | undefined;
  };
  readonly gateway?:
    | {
        readonly adminUrl: string;
        readonly adminToken?: string | undefined;
      }
    | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxTurnsPerTranscript?: number | undefined;
};

function isSafeArchiveKey(key: string): boolean {
  return (
    key.length > 0 &&
    !key.startsWith("/") &&
    !key.includes("\u0000") &&
    !key.split("/").includes("..")
  );
}

function decodeArchiveBytes(rawBytes: Uint8Array<ArrayBuffer>): string {
  const isGzip =
    rawBytes.byteLength >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
  const plain = isGzip ? Bun.gunzipSync(rawBytes) : rawBytes;
  return new TextDecoder("utf-8").decode(plain);
}

function emptyTranscript(warnings: string[] = []): AgentTranscriptOutput {
  return {
    found: false,
    session: null,
    messages: [],
    totalMessages: 0,
    warnings,
  };
}

function traceMatchesQuery(row: GatewayTraceRow, needle: string): boolean {
  const fields = [
    row.session_id,
    row.agent_key,
    row.launch_id,
    row.caller,
    row.provider,
    row.model,
    row.host,
    row.trace_id,
    row.archive_key,
  ];
  return fields.some((field) => field?.toLowerCase().includes(needle) === true);
}

export function createS3GatewayArchive(
  config: S3GatewayArchiveConfig,
): AgentsArchive {
  const doFetch: FetchLike =
    config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = config.timeoutMs ?? DEFAULT_ARCHIVE_TIMEOUT_MS;
  const maxTurns = config.maxTurnsPerTranscript ?? DEFAULT_MAX_TURNS;
  const region = config.s3.region ?? DEFAULT_S3_REGION;
  const gatewayBase = config.gateway?.adminUrl.trim().replace(/\/+$/u, "");
  const gatewayToken = config.gateway?.adminToken?.trim();

  function s3Config(bucket: string) {
    return {
      accessKeyId: config.s3.accessKeyId,
      secretAccessKey: config.s3.secretAccessKey,
      endpoint: config.s3.endpoint,
      bucket,
      region,
      forcePathStyle: true,
    };
  }

  async function queryGatewayTraces(
    params: URLSearchParams,
  ): Promise<GatewayTraceRow[] | null> {
    if (gatewayBase === undefined || gatewayBase.length === 0) return null;
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (gatewayToken !== undefined && gatewayToken.length > 0) {
        headers["authorization"] = `Bearer ${gatewayToken}`;
      }
      const response = await doFetch(
        `${gatewayBase}/admin/v1/traces?${params.toString()}`,
        { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const parsed = z
        .array(GatewayTraceRowSchema)
        .safeParse(await response.json());
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async function findTranscriptTraces(
    lookup: TranscriptLookup,
  ): Promise<{ readonly rows: GatewayTraceRow[]; readonly warning?: string }> {
    const attempts: readonly {
      readonly param: string;
      readonly value: string;
      readonly verify: (row: GatewayTraceRow) => boolean;
    }[] = [
      ...(lookup.sessionId === undefined
        ? []
        : [
            {
              param: "session_id",
              value: lookup.sessionId,
              verify: (row: GatewayTraceRow) =>
                row.session_id === lookup.sessionId,
            },
          ]),
      ...(lookup.launchId === undefined
        ? []
        : [
            {
              param: "launch_id",
              value: lookup.launchId,
              verify: (row: GatewayTraceRow) =>
                row.launch_id === lookup.launchId,
            },
          ]),
      ...(lookup.agentKey === undefined
        ? []
        : [
            {
              param: "agent_key",
              value: lookup.agentKey,
              verify: (row: GatewayTraceRow) =>
                row.agent_key === lookup.agentKey,
            },
          ]),
      ...(lookup.brimSessionId === undefined ||
      lookup.brimSessionId === lookup.sessionId
        ? []
        : [
            {
              param: "session_id",
              value: lookup.brimSessionId,
              verify: (row: GatewayTraceRow) =>
                row.session_id === lookup.brimSessionId,
            },
          ]),
    ];

    let hadGatewayFailure = false;
    for (const attempt of attempts) {
      const params = new URLSearchParams({
        [attempt.param]: attempt.value,
        limit: "200",
      });
      const rows = await queryGatewayTraces(params);
      if (rows === null) {
        hadGatewayFailure = true;
        continue;
      }
      const matched = rows.filter((row) => attempt.verify(row));
      if (matched.length > 0) return { rows: matched };
    }
    return hadGatewayFailure
      ? { rows: [], warning: "LLM Gateway trace archive is unavailable" }
      : { rows: [] };
  }

  async function fetchS3ArchiveEnvelope(
    row: GatewayTraceRow,
  ): Promise<unknown> {
    if (!isSafeArchiveKey(row.archive_key)) return null;
    const request = createSignedS3Request(s3Config(row.archive_bucket), {
      method: "GET",
      key: row.archive_key,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const response = await doFetch(request);
    if (response.status === 404 || !response.ok) {
      await response.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = decodeArchiveBytes(bytes);
    return JSON.parse(text) as unknown;
  }

  return {
    async readPlanContent(s3Key: string): Promise<string | null> {
      validatePlanS3Key(s3Key);
      const request = createSignedS3Request(s3Config(config.s3.bucket), {
        method: "GET",
        key: s3Key,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const response = await doFetch(request);
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `S3 plan read failed (${String(response.status)}): ${body}`,
        );
      }
      return response.text();
    },

    async writePlanContent(s3Key: string, content: string): Promise<void> {
      validatePlanS3Key(s3Key);
      const byteLength = Buffer.byteLength(content, "utf8");
      if (byteLength > MAX_PLAN_CONTENT_BYTES) {
        throw new Error(
          `Plan content exceeds ${String(MAX_PLAN_CONTENT_BYTES)} bytes`,
        );
      }
      const request = createSignedS3Request(s3Config(config.s3.bucket), {
        method: "PUT",
        key: s3Key,
        body: content,
        contentType: "text/markdown; charset=utf-8",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const response = await doFetch(request);
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `S3 plan write failed (${String(response.status)}): ${body}`,
        );
      }
      await response.body?.cancel();
    },

    async getTranscript(
      lookup: TranscriptLookup,
    ): Promise<AgentTranscriptOutput> {
      if (gatewayBase === undefined || gatewayBase.length === 0) {
        return emptyTranscript();
      }
      const { rows, warning } = await findTranscriptTraces(lookup);
      const warnings: string[] = warning === undefined ? [] : [warning];
      if (rows.length === 0) return emptyTranscript(warnings);

      const ordered = [...rows].toSorted((a, b) => {
        const timeDiff = a.started_at.localeCompare(b.started_at);
        return timeDiff === 0 ? a.span_id.localeCompare(b.span_id) : timeDiff;
      });
      const slice =
        ordered.length > maxTurns ? ordered.slice(-maxTurns) : ordered;
      if (ordered.length > maxTurns) {
        warnings.push(
          `Showing messages from the most recent ${String(maxTurns)} of ${String(ordered.length)} archived turns`,
        );
      }

      const messages: TranscriptMessage[] = [];
      let readableObjects = 0;
      for (const row of slice) {
        try {
          const envelope = await fetchS3ArchiveEnvelope(row);
          if (envelope === null) continue;
          readableObjects += 1;
          appendTurnMessages(messages, extractArchiveEnvelopeTurn(envelope));
        } catch {
          warnings.push(`Failed to decode archived trace ${row.trace_id}`);
        }
      }

      if (readableObjects === 0 && messages.length === 0) {
        return emptyTranscript(warnings);
      }

      const first = slice[0];
      const last = slice.at(-1);
      if (first === undefined || last === undefined) {
        return emptyTranscript(warnings);
      }
      const page = messages.slice(lookup.offset, lookup.offset + lookup.limit);
      return {
        found: true,
        session: {
          id: null,
          source: first.caller || first.provider,
          sourceId:
            first.session_id ??
            lookup.sessionId ??
            lookup.launchId ??
            lookup.agentKey ??
            first.trace_id,
          title: `${first.caller} · ${first.model}`,
          workspace: null,
          createdAt: first.started_at,
          updatedAt: last.started_at,
        },
        messages: page,
        totalMessages: messages.length,
        warnings,
      };
    },

    async searchTranscripts(
      query: string,
      limit: number,
      agentKeys?: readonly string[],
    ): Promise<DiscoverHit[]> {
      if (gatewayBase === undefined || gatewayBase.length === 0) return [];
      const rows = await queryGatewayTraces(
        new URLSearchParams({ limit: "200" }),
      );
      if (rows === null || rows.length === 0) return [];
      const needle = query.toLowerCase();
      const grouped = new Map<string, GatewayTraceRow>();
      for (const row of rows) {
        if (!traceMatchesQuery(row, needle)) continue;
        const sessionKey =
          row.session_id ?? row.agent_key ?? row.launch_id ?? row.trace_id;
        const existing = grouped.get(sessionKey);
        if (
          existing === undefined ||
          row.started_at.localeCompare(existing.started_at) > 0
        ) {
          grouped.set(sessionKey, row);
        }
      }
      const hits: DiscoverHit[] = [];
      for (const [sessionKey, row] of grouped.entries()) {
        const hit = transcriptDiscoverHit({
          source: row.caller || row.provider,
          sourceId: sessionKey,
          title: `${row.caller} · ${row.model}`,
          workspace: row.host,
          excerpt: `${row.provider}/${row.model} on ${row.host}`,
          timestamp: row.started_at,
          agentKeys: agentKeys ?? [],
        });
        const explicitKey =
          row.agent_key !== null &&
          row.agent_key !== undefined &&
          AgentKeySchema.safeParse(row.agent_key).success
            ? AgentKeySchema.parse(row.agent_key)
            : null;
        hits.push({
          ...hit,
          agentKey: hit.agentKey ?? explicitKey,
        });
      }
      return hits
        .toSorted((a, b) =>
          (b.timestamp ?? "").localeCompare(a.timestamp ?? ""),
        )
        .slice(0, limit);
    },

    close() {
      // Stateless HTTP archive client.
    },
  };
}
