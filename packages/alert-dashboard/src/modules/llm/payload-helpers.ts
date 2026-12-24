import { Temporal } from "@js-temporal/polyfill";
import type { TraceSpan } from "@shepherdjerred/console-ui";
import { TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { z } from "zod";

import type { TraceArchiveRow, TracePayloadHydration } from "./schema.ts";

const JsonRecordSchema = z.record(z.string(), z.unknown());

type WaterfallSpanView = {
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly serviceName: string;
  readonly startOffsetMs: number;
  readonly durationMs: number | null;
  readonly status: string;
  readonly attributes: Readonly<Record<string, unknown>>;
};

type ExtractedTraceSections = {
  readonly durationMs: number | null;
  readonly endpoint: string | null;
  readonly requestHeaders: unknown;
  readonly responseHeaders: unknown;
  readonly requestBody: unknown;
  readonly responseBody: unknown;
  readonly attributes: readonly (readonly [string, string])[];
};

function readString(
  record: Record<string, unknown> | null,
  key: string,
): string | null {
  if (record === null) return null;
  const val = record[key];
  return typeof val === "string" ? val : null;
}

function readNumber(
  record: Record<string, unknown> | null,
  key: string,
): number | null {
  if (record === null) return null;
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function parseNanoMs(raw: unknown): number | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  try {
    return Number(BigInt(raw) / 1_000_000n);
  } catch {
    return null;
  }
}

type RawTempoSpan = {
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly serviceName: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly status: string;
  readonly attributes: Record<string, unknown>;
};

function parseTempoSpanItem(
  item: unknown,
  fallbackSpanId: string,
): RawTempoSpan | null {
  const checked = JsonRecordSchema.safeParse(item);
  if (!checked.success) return null;
  const rec = checked.data;
  const startMs = parseNanoMs(rec["startTimeUnixNano"]);
  if (startMs === null) return null;
  const endMs = parseNanoMs(rec["endTimeUnixNano"]) ?? startMs;
  const attrsParsed = JsonRecordSchema.safeParse(rec["attributes"]);
  return {
    spanId: readString(rec, "spanId") ?? fallbackSpanId,
    parentSpanId: readString(rec, "parentSpanId"),
    name: readString(rec, "name") ?? "gen_ai.chat",
    serviceName: readString(rec, "serviceName") ?? "llm-gateway",
    startMs,
    endMs: Math.max(startMs, endMs),
    status: readString(rec, "status") ?? "ok",
    attributes: attrsParsed.success ? attrsParsed.data : {},
  };
}

function pickAttr(
  archive: Record<string, unknown> | null,
  key: string,
  fallback: string | undefined,
): string {
  return readString(archive, key) ?? fallback ?? "unknown";
}

function buildFallbackSpan(
  payload: TracePayloadHydration,
  summary: TraceArchiveRow | null,
): WaterfallSpanView {
  const archive = payload.archive_object;
  const rawDuration = readNumber(archive, "durationMs");
  const durationMs = rawDuration === null ? null : Math.max(1, rawDuration);
  const operation = readString(archive, "operation") ?? "chat";
  const statusCode =
    readNumber(archive, "statusCode") ?? summary?.status_code ?? 200;
  return {
    spanId:
      readString(archive, "spanId") ?? summary?.span_id ?? payload.trace_id,
    parentSpanId: null,
    name: `gen_ai.${operation}`,
    serviceName: "llm-gateway",
    startOffsetMs: 0,
    durationMs,
    status: statusCode >= 400 ? "error" : "ok",
    attributes: {
      "gen_ai.system": pickAttr(archive, "provider", summary?.provider),
      "gen_ai.request.model": pickAttr(archive, "model", summary?.model),
      "llm.billing_mode": pickAttr(
        archive,
        "billingMode",
        summary?.billing_mode,
      ),
      "llm.caller": pickAttr(archive, "caller", summary?.caller),
    },
  };
}

export function extractWaterfallSpans(
  payload: TracePayloadHydration,
  summary: TraceArchiveRow | null,
): readonly WaterfallSpanView[] {
  const rawSpans = payload.tempo_trace?.["spans"];
  if (Array.isArray(rawSpans)) {
    const parsed = rawSpans.flatMap((item) => {
      const span = parseTempoSpanItem(item, summary?.span_id ?? "span");
      return span === null ? [] : [span];
    });
    if (parsed.length > 0) {
      const traceStart = Math.min(...parsed.map((span) => span.startMs));
      return parsed
        .toSorted((left, right) => left.startMs - right.startMs)
        .map((span) => ({
          spanId: span.spanId,
          parentSpanId: span.parentSpanId,
          name: span.name,
          serviceName: span.serviceName,
          startOffsetMs: Math.max(0, span.startMs - traceStart),
          durationMs: Math.max(1, span.endMs - span.startMs),
          status: span.status,
          attributes: span.attributes,
        }));
    }
  }
  if (summary !== null || payload.archive_object !== null) {
    return [buildFallbackSpan(payload, summary)];
  }
  return [];
}

/** The spans in the shared waterfall's terms, indented under their parents. */
export function toTraceSpans(
  spans: readonly WaterfallSpanView[],
): readonly TraceSpan[] {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const depthOf = (span: WaterfallSpanView): number => {
    const seen = new Set([span.spanId]);
    let parent = byId.get(span.parentSpanId ?? "");
    while (parent !== undefined && !seen.has(parent.spanId)) {
      seen.add(parent.spanId);
      parent = byId.get(parent.parentSpanId ?? "");
    }
    return seen.size - 1;
  };
  return spans.map((span) => ({
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    service: span.serviceName,
    depth: depthOf(span),
    offsetMs: span.startOffsetMs,
    durationMs: span.durationMs ?? 0,
    status:
      span.status === "error" ? "error" : span.status === "ok" ? "ok" : "unset",
    attributes: span.attributes,
  }));
}

export function extractPayloadSections(
  payload: TracePayloadHydration,
): ExtractedTraceSections {
  const archive = payload.archive_object;
  const spans = extractWaterfallSpans(payload, payload.summary);
  const rootSpan = spans[0];
  const attrEntries = new Map<string, string>();

  if (rootSpan !== undefined) {
    for (const [key, value] of Object.entries(rootSpan.attributes)) {
      attrEntries.set(
        key,
        typeof value === "string" ? value : JSON.stringify(value),
      );
    }
  }

  for (const [archiveKey, attrKey] of [
    ["endpoint", "llm.endpoint"],
    ["operation", "gen_ai.operation.name"],
    ["workload", "llm.workload"],
    ["responseModel", "gen_ai.response.model"],
  ] as const) {
    const value = readString(archive, archiveKey);
    if (value !== null) attrEntries.set(attrKey, value);
  }

  return {
    durationMs:
      readNumber(archive, "durationMs") ?? rootSpan?.durationMs ?? null,
    endpoint: readString(archive, "endpoint"),
    requestHeaders: archive?.["requestHeaders"] ?? null,
    responseHeaders: archive?.["responseHeaders"] ?? null,
    requestBody: archive?.["requestBody"] ?? null,
    responseBody: archive?.["responseBody"] ?? null,
    attributes: [...attrEntries.entries()].toSorted(([a], [b]) =>
      a.localeCompare(b),
    ),
  };
}

export function formatJsonPretty(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return typeof value === "string" ? value : "Unable to serialize JSON";
  }
}

export function buildTempoExploreUrl(
  traceId: string,
  startedAtIso?: string,
): string {
  const datasource = { type: "tempo", uid: "tempo" };
  let range: { from: string; to: string } = { from: "now-24h", to: "now" };
  if (startedAtIso !== undefined) {
    try {
      const startMs = Temporal.Instant.from(startedAtIso).epochMilliseconds;
      range = {
        from: String(Math.max(0, startMs - 5 * 60_000)),
        to: String(startMs + 15 * 60_000),
      };
    } catch {
      range = { from: "now-24h", to: "now" };
    }
  }
  const explore = new URL("/explore", TOOL_HOSTS.grafana);
  explore.searchParams.set("schemaVersion", "1");
  explore.searchParams.set("orgId", "1");
  explore.searchParams.set(
    "panes",
    JSON.stringify({
      a: {
        datasource: datasource.uid,
        queries: [
          {
            refId: "A",
            datasource,
            queryType: "traceql",
            query: traceId,
          },
        ],
        range,
      },
    }),
  );
  return explore.toString();
}
