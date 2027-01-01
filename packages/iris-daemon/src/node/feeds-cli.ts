import { parseArgs } from "node:util";
import type { BrokerResponse } from "@shepherdjerred/iris-protocol/approvals";
import type { z } from "zod";
import {
  EntriesDataSchema,
  EntryViewSchema,
  FeedsListDataSchema,
  formatFeedEntries,
  formatFeedList,
  formatFeedsSummary,
  PollSummarySchema,
  SummaryDataSchema,
  TrpcEnvelopeSchema,
  UpdatedDataSchema,
} from "#src/node/feeds/format.ts";

export const DEFAULT_FEEDS_URL = "https://feeds.tailnet-1a49.ts.net";

const FEEDS_TIMEOUT_MS = 10_000;

export type FeedsFetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type FeedsCliOptions = {
  readonly baseUrl?: string;
  /** Replaces the Tailscale login, which a tagged Mac does not have. */
  readonly token?: string | undefined;
  readonly fetchFn?: FeedsFetchFn;
};

const FEEDS_HELP = [
  "Usage: feeds <subcommand> [options] [--json]",
  "Subcommands:",
  "  summary                                    Counts, categories, and feed health",
  "  list [--failing]                           List feeds (or only failing feeds)",
  "  entries [--view unread|all|starred|auto-read] [--category NAME] [--feed-id N] [--query|-q Q] [--limit N] [--cursor N]",
  "  mark-read <id...> [--unread]               Mark entry IDs read (or unread)",
  "  star <id...> [--unstar]                    Star (or unstar) entry IDs",
  "  mark-all-read [--view ...] [--category NAME] [--feed-id N] [--query|-q Q] [--exclude-starred]",
  "  refresh                                    Trigger an immediate feed poll",
  "  help                                       Show this help text",
].join("\n");

type FeedsCtx = {
  readonly baseUrl: string;
  readonly origin: string;
  readonly token: string;
  readonly fetchFn: FeedsFetchFn;
  readonly jsonMode: boolean;
};

function parsePositiveInt(raw: string, label: string): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid ${label}: "${raw}" (expected a positive integer)`);
  }
  return num;
}

function parseJsonSafe(raw: string): unknown {
  if (raw.trim() === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function callFeedsTrpc<T>(
  ctx: FeedsCtx,
  req: {
    readonly procedure: string;
    readonly method: "GET" | "POST";
    readonly schema: z.ZodType<T>;
    readonly payload?: Record<string, unknown>;
  },
): Promise<T> {
  const query =
    req.method === "GET" && req.payload !== undefined
      ? `?input=${encodeURIComponent(JSON.stringify(req.payload))}`
      : "";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (ctx.token !== "") headers["Authorization"] = `Bearer ${ctx.token}`;
  let body: string | undefined;
  if (req.method === "POST") {
    headers["Origin"] = ctx.origin;
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(req.payload ?? {});
  }
  const res = await ctx.fetchFn(
    `${ctx.baseUrl}/trpc/${req.procedure}${query}`,
    {
      method: req.method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(FEEDS_TIMEOUT_MS),
    },
  );
  const text = await res.text();
  const envelope = TrpcEnvelopeSchema.safeParse(parseJsonSafe(text));
  if (!res.ok) {
    const trpcMsg = envelope.success ? envelope.data.error?.message : undefined;
    const detail = trpcMsg ?? (text.trim() || `HTTP ${String(res.status)}`);
    throw new Error(
      `Feeds ${req.procedure} failed (HTTP ${String(res.status)}): ${detail}`,
    );
  }
  if (!envelope.success || envelope.data.result === undefined) {
    throw new Error(`Feeds ${req.procedure} returned an unexpected response`);
  }
  return req.schema.parse(envelope.data.result.data);
}

function render(jsonMode: boolean, data: unknown, text: string): string {
  return jsonMode ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`;
}

function buildFilterPayload(values: {
  readonly view?: string | undefined;
  readonly category?: string | undefined;
  readonly "feed-id"?: string | undefined;
  readonly query?: string | undefined;
  readonly limit?: string | undefined;
  readonly cursor?: string | undefined;
  readonly "exclude-starred"?: boolean | undefined;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (values.view !== undefined) {
    payload["view"] = EntryViewSchema.parse(values.view);
  }
  if (values.category !== undefined) payload["category"] = values.category;
  if (values["feed-id"] !== undefined) {
    payload["feedId"] = parsePositiveInt(values["feed-id"], "--feed-id");
  }
  if (values.query !== undefined) payload["q"] = values.query;
  if (values.limit !== undefined) {
    payload["limit"] = parsePositiveInt(values.limit, "--limit");
  }
  if (values.cursor !== undefined) {
    payload["cursor"] = parsePositiveInt(values.cursor, "--cursor");
  }
  if (values["exclude-starred"] === true) payload["excludeStarred"] = true;
  return payload;
}

const BASE_FILTER_OPTIONS = {
  view: { type: "string" },
  category: { type: "string" },
  "feed-id": { type: "string" },
  query: { type: "string", short: "q" },
} as const;

async function handleEntriesOrMarkAll(
  mode: "entries" | "mark-all-read",
  args: readonly string[],
  ctx: FeedsCtx,
): Promise<string> {
  if (mode === "entries") {
    const { values } = parseArgs({
      args: [...args],
      options: {
        ...BASE_FILTER_OPTIONS,
        limit: { type: "string" },
        cursor: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    });
    const payload = buildFilterPayload({
      ...values,
      view: values.view ?? "unread",
    });
    const data = await callFeedsTrpc(ctx, {
      procedure: "entries.list",
      method: "GET",
      schema: EntriesDataSchema,
      payload,
    });
    return render(ctx.jsonMode, data, formatFeedEntries(data));
  }
  const { values } = parseArgs({
    args: [...args],
    options: {
      ...BASE_FILTER_OPTIONS,
      "exclude-starred": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const data = await callFeedsTrpc(ctx, {
    procedure: "entries.markAllRead",
    method: "POST",
    schema: UpdatedDataSchema,
    payload: buildFilterPayload(values),
  });
  return render(
    ctx.jsonMode,
    data,
    `Marked ${String(data.updated)} entries as read.`,
  );
}

async function handleEntryStateMutation(
  mode: "read" | "star",
  args: readonly string[],
  ctx: FeedsCtx,
): Promise<string> {
  const toggleFlag = mode === "read" ? "unread" : "unstar";
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { [toggleFlag]: { type: "boolean", default: false } },
    strict: true,
    allowPositionals: true,
  });
  if (positionals.length === 0) {
    throw new Error(
      `At least one entry ID is required (e.g. feeds ${mode === "read" ? "mark-read" : "star"} 42).`,
    );
  }
  const ids = positionals.map((tok) => parsePositiveInt(tok, "entry id"));
  const inverted = values[toggleFlag] === true;
  const payload =
    mode === "read"
      ? { ids, isRead: !inverted }
      : { ids, isStarred: !inverted };
  const data = await callFeedsTrpc(ctx, {
    procedure: "entries.updateState",
    method: "POST",
    schema: UpdatedDataSchema,
    payload,
  });
  const label =
    mode === "read"
      ? `Marked ${String(data.updated)} entries as ${inverted ? "unread" : "read"}.`
      : `${inverted ? "Unstarred" : "Starred"} ${String(data.updated)} entries.`;
  return render(ctx.jsonMode, data, label);
}

async function dispatchFeedsSubcommand(
  sub: string,
  subArgs: readonly string[],
  ctx: FeedsCtx,
): Promise<string> {
  if (sub === "summary") {
    const data = await callFeedsTrpc(ctx, {
      procedure: "summary.get",
      method: "GET",
      schema: SummaryDataSchema,
    });
    return render(ctx.jsonMode, data, formatFeedsSummary(data));
  }
  if (sub === "list") {
    const { values } = parseArgs({
      args: [...subArgs],
      options: { failing: { type: "boolean", default: false } },
      strict: true,
      allowPositionals: false,
    });
    const data = await callFeedsTrpc(ctx, {
      procedure: "feeds.list",
      method: "GET",
      schema: FeedsListDataSchema,
    });
    const filtered = values.failing
      ? data.feeds.filter((f) => f.consecutiveFailures > 0)
      : data.feeds;
    return render(
      ctx.jsonMode,
      values.failing ? { ...data, feeds: filtered } : data,
      formatFeedList(filtered, values.failing),
    );
  }
  if (sub === "entries" || sub === "mark-all-read") {
    return handleEntriesOrMarkAll(sub, subArgs, ctx);
  }
  if (sub === "mark-read")
    return handleEntryStateMutation("read", subArgs, ctx);
  if (sub === "star") return handleEntryStateMutation("star", subArgs, ctx);
  if (sub === "refresh") {
    const data = await callFeedsTrpc(ctx, {
      procedure: "refresh.run",
      method: "POST",
      schema: PollSummarySchema,
      payload: {},
    });
    const text = data.skippedByFlag
      ? "Refresh skipped by feature flag."
      : `Refreshed ${String(data.polled)} feeds (${String(data.updated)} updated, ${String(data.notModified)} unchanged, ${String(data.failed)} failed, ${String(data.backedOff)} backed off): +${String(data.newEntries)} new (${String(data.autoReadEntries)} auto-read) in ${String(data.durationMs)}ms.`;
    return render(ctx.jsonMode, data, text);
  }
  throw new Error(`Unknown feeds subcommand "${sub}". Run \`feeds help\`.`);
}

export async function runFeedsCli(
  args: readonly string[],
  options: FeedsCliOptions = {},
): Promise<BrokerResponse> {
  const jsonMode = args.includes("--json");
  const cleanArgs = args.filter((token) => token !== "--json");
  const subcommand = cleanArgs[0] ?? "help";
  if (subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    return { ok: true, exitCode: 0, stdout: `${FEEDS_HELP}\n`, stderr: "" };
  }
  const baseUrl = (options.baseUrl ?? DEFAULT_FEEDS_URL).replace(/\/+$/u, "");
  try {
    const stdout = await dispatchFeedsSubcommand(
      subcommand,
      cleanArgs.slice(1),
      {
        baseUrl,
        origin: new URL(baseUrl).origin,
        token: options.token ?? "",
        fetchFn: options.fetchFn ?? fetch,
        jsonMode,
      },
    );
    return { ok: true, exitCode: 0, stdout, stderr: "" };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: `${msg}\n`,
      error: msg,
    };
  }
}
