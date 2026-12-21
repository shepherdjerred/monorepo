import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";
import { z } from "zod";
import {
  AgentKeySchema,
  type AgentTranscriptOutput,
  type DiscoverHit,
  type TranscriptMessage,
} from "#shared/contract.ts";
import { transcriptDiscoverHit } from "#domain/transcript-agent.ts";
import type { FetchLike } from "#infrastructure/llm-gateway-usage.ts";
import type { TranscriptLookup } from "#infrastructure/plan-store.ts";
import {
  appendTurnMessages,
  extractArchiveEnvelopeTurn,
} from "#infrastructure/transcript-extract.ts";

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
export type GatewayTraceRow = z.infer<typeof GatewayTraceRowSchema>;

export type ArchiveRuntime = {
  readonly doFetch: FetchLike;
  readonly timeoutMs: number;
  readonly maxTurns: number;
  readonly gatewayBase: string | undefined;
  readonly gatewayToken: string | undefined;
  readonly s3Config: (bucket: string) => {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly endpoint: string;
    readonly bucket: string;
    readonly region: string;
    readonly forcePathStyle: true;
  };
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

export function emptyTranscript(
  warnings: string[] = [],
): AgentTranscriptOutput {
  return {
    found: false,
    session: null,
    messages: [],
    totalMessages: 0,
    warnings,
  };
}

export async function queryGatewayTraces(
  runtime: ArchiveRuntime,
  params: URLSearchParams,
): Promise<GatewayTraceRow[] | null> {
  if (runtime.gatewayBase === undefined || runtime.gatewayBase.length === 0) {
    return null;
  }
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    if (runtime.gatewayToken !== undefined && runtime.gatewayToken.length > 0) {
      headers["authorization"] = `Bearer ${runtime.gatewayToken}`;
    }
    const response = await runtime.doFetch(
      `${runtime.gatewayBase}/admin/v1/traces?${params.toString()}`,
      {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(runtime.timeoutMs),
      },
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

type TraceLookupAttempt = {
  readonly param: string;
  readonly value: string;
  readonly verify: (row: GatewayTraceRow) => boolean;
};

function buildLookupAttempts(lookup: TranscriptLookup): TraceLookupAttempt[] {
  const attempts: TraceLookupAttempt[] = [];
  if (lookup.sessionId !== undefined) {
    attempts.push({
      param: "session_id",
      value: lookup.sessionId,
      verify: (row) => row.session_id === lookup.sessionId,
    });
  }
  if (lookup.launchId !== undefined) {
    attempts.push({
      param: "launch_id",
      value: lookup.launchId,
      verify: (row) => row.launch_id === lookup.launchId,
    });
  }
  if (lookup.agentKey !== undefined) {
    attempts.push({
      param: "agent_key",
      value: lookup.agentKey,
      verify: (row) => row.agent_key === lookup.agentKey,
    });
  }
  if (
    lookup.brimSessionId !== undefined &&
    lookup.brimSessionId !== lookup.sessionId
  ) {
    attempts.push({
      param: "session_id",
      value: lookup.brimSessionId,
      verify: (row) => row.session_id === lookup.brimSessionId,
    });
  }
  return attempts;
}

export async function findTranscriptTraces(
  runtime: ArchiveRuntime,
  lookup: TranscriptLookup,
): Promise<{ readonly rows: GatewayTraceRow[]; readonly warning?: string }> {
  let hadGatewayFailure = false;
  for (const attempt of buildLookupAttempts(lookup)) {
    const params = new URLSearchParams({
      [attempt.param]: attempt.value,
      limit: "200",
    });
    const rows = await queryGatewayTraces(runtime, params);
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
  runtime: ArchiveRuntime,
  row: GatewayTraceRow,
): Promise<unknown> {
  if (!isSafeArchiveKey(row.archive_key)) return null;
  const request = createSignedS3Request(runtime.s3Config(row.archive_bucket), {
    method: "GET",
    key: row.archive_key,
    signal: AbortSignal.timeout(runtime.timeoutMs),
  });
  const response = await runtime.doFetch(request);
  if (response.status === 404 || !response.ok) {
    await response.body?.cancel();
    return null;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return JSON.parse(decodeArchiveBytes(bytes)) as unknown;
}

function orderAndSliceTraces(
  rows: readonly GatewayTraceRow[],
  maxTurns: number,
  warnings: string[],
): GatewayTraceRow[] {
  const ordered = [...rows].toSorted((a, b) => {
    const timeDiff = a.started_at.localeCompare(b.started_at);
    return timeDiff === 0 ? a.span_id.localeCompare(b.span_id) : timeDiff;
  });
  if (ordered.length <= maxTurns) return ordered;
  warnings.push(
    `Showing messages from the most recent ${String(maxTurns)} of ${String(ordered.length)} archived turns`,
  );
  return ordered.slice(-maxTurns);
}

async function readMessagesFromTraces(
  runtime: ArchiveRuntime,
  slice: readonly GatewayTraceRow[],
  warnings: string[],
): Promise<{
  readonly messages: TranscriptMessage[];
  readonly readableObjects: number;
}> {
  const messages: TranscriptMessage[] = [];
  let readableObjects = 0;
  for (const row of slice) {
    try {
      const envelope = await fetchS3ArchiveEnvelope(runtime, row);
      if (envelope === null) continue;
      readableObjects += 1;
      appendTurnMessages(messages, extractArchiveEnvelopeTurn(envelope));
    } catch {
      warnings.push(`Failed to decode archived trace ${row.trace_id}`);
    }
  }
  return { messages, readableObjects };
}

export async function loadArchivedTranscript(
  runtime: ArchiveRuntime,
  lookup: TranscriptLookup,
): Promise<AgentTranscriptOutput> {
  const { rows, warning } = await findTranscriptTraces(runtime, lookup);
  const warnings: string[] = warning === undefined ? [] : [warning];
  if (rows.length === 0) return emptyTranscript(warnings);

  const slice = orderAndSliceTraces(rows, runtime.maxTurns, warnings);
  const { messages, readableObjects } = await readMessagesFromTraces(
    runtime,
    slice,
    warnings,
  );
  const first = slice[0];
  const last = slice.at(-1);
  if (
    first === undefined ||
    last === undefined ||
    (readableObjects === 0 && messages.length === 0)
  ) {
    return emptyTranscript(warnings);
  }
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
    messages: messages.slice(lookup.offset, lookup.offset + lookup.limit),
    totalMessages: messages.length,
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

function parseExplicitAgentKey(raw: string | null | undefined) {
  if (raw === null || raw === undefined) return null;
  const parsed = AgentKeySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function groupLatestMatchingTraces(
  rows: readonly GatewayTraceRow[],
  needle: string,
): Map<string, GatewayTraceRow> {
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
  return grouped;
}

export async function fetchSearchTraceCandidates(
  runtime: ArchiveRuntime,
  query: string,
  agentKeys: readonly string[],
): Promise<GatewayTraceRow[]> {
  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const requests: URLSearchParams[] = [new URLSearchParams({ limit: "500" })];
  if (trimmed.length > 0 && !/\s/u.test(trimmed)) {
    requests.push(
      new URLSearchParams({ session_id: trimmed, limit: "50" }),
      new URLSearchParams({ launch_id: trimmed, limit: "50" }),
      new URLSearchParams({ agent_key: trimmed, limit: "50" }),
    );
  }
  const matchingKeys = agentKeys
    .filter((key) => key.toLowerCase().includes(needle) && key !== trimmed)
    .slice(0, 5);
  for (const key of matchingKeys) {
    requests.push(new URLSearchParams({ agent_key: key, limit: "50" }));
  }
  const results = await Promise.all(
    requests.map((params) => queryGatewayTraces(runtime, params)),
  );
  const deduped = new Map<string, GatewayTraceRow>();
  for (const rows of results) {
    if (rows === null) continue;
    for (const row of rows) {
      deduped.set(`${row.trace_id}\u0000${row.span_id}`, row);
    }
  }
  return [...deduped.values()];
}

export function buildTranscriptSearchHits(
  rows: readonly GatewayTraceRow[],
  query: string,
  limit: number,
  agentKeys: readonly string[],
): DiscoverHit[] {
  const grouped = groupLatestMatchingTraces(rows, query.toLowerCase());
  const hits: DiscoverHit[] = [];
  for (const [sessionKey, row] of grouped.entries()) {
    const hit = transcriptDiscoverHit({
      source: row.caller || row.provider,
      sourceId: sessionKey,
      title: `${row.caller} · ${row.model}`,
      workspace: row.host,
      excerpt: `${row.provider}/${row.model} on ${row.host}`,
      timestamp: row.started_at,
      agentKeys,
    });
    hits.push({
      ...hit,
      agentKey: hit.agentKey ?? parseExplicitAgentKey(row.agent_key),
    });
  }
  return hits
    .toSorted((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""))
    .slice(0, limit);
}
