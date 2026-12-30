import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { BrokerResponse } from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";
import {
  failBroker,
  fetchAuthedJson,
  formatMediaOut,
  handleMediaAuth,
  NOT_SIGNED_IN_MSG,
  readSecretJson,
  StoredSessionSchema,
  type MediaCtx,
  type MediaFetchFn,
  type StoredSession,
} from "#src/node/media/auth.ts";
import {
  ActivityListSchema,
  AdoptSchema,
  CalendarPageSchema,
  CatalogDetailSchema,
  CatalogPageSchema,
  CommandResultSchema,
  formatActivityOps,
  formatCalendarEvents,
  formatCatalogDetail,
  formatCatalogItems,
  formatLibraryItems,
  formatRequests,
  LibraryPageSchema,
  RequestListSchema,
} from "#src/node/media/format.ts";

export const DEFAULT_MEDIA_URL = "https://media.tailnet-1a49.ts.net";

export type MediaCliOptions = {
  readonly baseUrl?: string;
  readonly secretsDir?: string;
  readonly fetchFn?: MediaFetchFn;
};

const MEDIA_HELP = [
  "Usage: media <subcommand> [options] [--json]",
  "Subcommands:",
  "  auth status|start|poll [id]                Manage Plex/Media session",
  "  search <query> [--page N]                  Search TMDB catalog & library status",
  "  discover <feed> [--page N]                 Browse catalog feed",
  "  details <movie|series> <tmdbId>            Show catalog title details",
  "  library [--query|-q Q] [--kind all|movie|series] [--sort title|added] [--availability all|available|unavailable] [--limit N]",
  "  requests                                   List current household media requests",
  "  request <movie|series> <tmdbId> [--keep|--temporary] [--future-only] [--include-specials]",
  "  calendar [--view upcoming|month|tba] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--days N]",
  "  activity                                   Show recent Media pipeline operations",
  "  help                                       Show this help text",
].join("\n");

function parseKindAndTmdbId(positionals: readonly string[]): {
  readonly kind: "movie" | "series";
  readonly tmdbId: number;
} {
  const kind = z.enum(["movie", "series"]).parse(positionals[0]);
  const rawId = positionals[1] ?? "";
  const tmdbId = Number(rawId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    throw new Error(
      `Invalid TMDB ID: "${rawId}" (expected a positive integer)`,
    );
  }
  return { kind, tmdbId };
}

function buildCalendarPath(args: readonly string[]): string {
  const { values } = parseArgs({
    args: [...args],
    options: {
      view: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      days: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const view = z
    .enum(["upcoming", "month", "tba"])
    .parse(values.view ?? "upcoming");
  const params = new URLSearchParams({ view });
  if (view !== "tba") {
    const fromDate = values.from ?? new Date().toISOString().slice(0, 10);
    const days =
      values.days === undefined
        ? 30
        : Math.min(93, Math.max(1, Number(values.days)));
    const toDate =
      values.to ??
      new Date(Date.parse(`${fromDate}T00:00:00Z`) + days * 86_400_000)
        .toISOString()
        .slice(0, 10);
    params.set("from", fromDate);
    params.set("to", toDate);
  }
  return `/api/v1/calendar?${params.toString()}`;
}

async function handleRequestCreate(
  args: readonly string[],
  ctx: MediaCtx,
  session: StoredSession,
): Promise<string> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      keep: { type: "boolean", default: false },
      temporary: { type: "boolean", default: false },
      "future-only": { type: "boolean", default: false },
      "include-specials": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: true,
  });
  if (values.keep && values.temporary) {
    throw new Error("Choose either --keep or --temporary, not both.");
  }
  const { kind, tmdbId } = parseKindAndTmdbId(positionals);
  const adopted = await fetchAuthedJson({
    ctx,
    session,
    method: "POST",
    apiPath: "/api/v1/catalog/adopt",
    body: { kind, externalId: tmdbId },
    schema: AdoptSchema,
  });
  const mediaId = adopted.mediaId ?? adopted.id;
  if (mediaId === undefined) {
    throw new Error("Media adopt response did not include a mediaId.");
  }
  const keepingPolicy = values.keep
    ? "keep"
    : values.temporary
      ? "temporary"
      : undefined;
  const result = await fetchAuthedJson({
    ctx,
    session,
    method: "POST",
    apiPath: "/api/v1/requests",
    extraHeaders: { "Idempotency-Key": crypto.randomUUID() },
    body: {
      mediaId,
      ...(keepingPolicy === undefined ? {} : { keepingPolicy }),
      ...(values["future-only"]
        ? { includeFutureEpisodes: true, onlyNewEpisodes: true }
        : {}),
      includeSpecials: values["include-specials"],
    },
    schema: CommandResultSchema,
  });
  const reqPart =
    result.requestId === undefined ? "" : `, requestId: ${result.requestId}`;
  return formatMediaOut(
    ctx.jsonMode,
    { mediaId, ...result },
    `Requested ${kind} tmdb:${String(tmdbId)} (mediaId: ${mediaId}, status: ${result.status ?? "queued"}${reqPart}).`,
  );
}

async function handleCatalogDetails(
  args: readonly string[],
  ctx: MediaCtx,
  session: StoredSession,
): Promise<string> {
  const { kind, tmdbId } = parseKindAndTmdbId(args);
  const data = await fetchAuthedJson({
    ctx,
    session,
    method: "GET",
    apiPath: `/api/v1/catalog/${kind}/${String(tmdbId)}`,
    schema: CatalogDetailSchema,
  });
  return formatMediaOut(ctx.jsonMode, data, formatCatalogDetail(data));
}

async function handleCatalogBrowse(
  sub: "search" | "discover",
  args: readonly string[],
  ctx: MediaCtx,
  session: StoredSession,
): Promise<string> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { page: { type: "string" } },
    strict: true,
    allowPositionals: true,
  });
  const term = positionals.join(" ").trim();
  if (term === "") {
    throw new Error(
      sub === "search"
        ? "Search query is required."
        : "Discover feed name is required.",
    );
  }
  const params = new URLSearchParams(
    sub === "search" ? { q: term } : { feed: term },
  );
  params.set("page", values.page ?? "1");
  const data = await fetchAuthedJson({
    ctx,
    session,
    method: "GET",
    apiPath: `/api/v1/catalog/${sub}?${params.toString()}`,
    schema: CatalogPageSchema,
  });
  return formatMediaOut(ctx.jsonMode, data, formatCatalogItems(data.results));
}

async function handleLibrary(
  args: readonly string[],
  ctx: MediaCtx,
  session: StoredSession,
): Promise<string> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      query: { type: "string", short: "q" },
      kind: { type: "string" },
      sort: { type: "string" },
      availability: { type: "string" },
      limit: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const params = new URLSearchParams();
  if (values.query !== undefined) params.set("query", values.query);
  if (values.kind !== undefined) params.set("kind", values.kind);
  if (values.sort !== undefined) params.set("sort", values.sort);
  if (values.availability !== undefined) {
    params.set("availability", values.availability);
  }
  if (values.limit !== undefined) params.set("limit", values.limit);
  const qs = params.toString();
  const data = await fetchAuthedJson({
    ctx,
    session,
    method: "GET",
    apiPath: `/api/v1/library${qs === "" ? "" : `?${qs}`}`,
    schema: LibraryPageSchema,
  });
  return formatMediaOut(ctx.jsonMode, data, formatLibraryItems(data.items));
}

async function dispatchAuthed(
  sub: string,
  args: readonly string[],
  ctx: MediaCtx,
  session: StoredSession,
): Promise<string> {
  if (sub === "details") return handleCatalogDetails(args, ctx, session);
  if (sub === "search" || sub === "discover") {
    return handleCatalogBrowse(sub, args, ctx, session);
  }
  if (sub === "library") return handleLibrary(args, ctx, session);
  if (sub === "request") return handleRequestCreate(args, ctx, session);
  if (sub === "requests") {
    const data = await fetchAuthedJson({
      ctx,
      session,
      method: "GET",
      apiPath: "/api/v1/requests",
      schema: RequestListSchema,
    });
    return formatMediaOut(ctx.jsonMode, data, formatRequests(data));
  }
  if (sub === "calendar") {
    const data = await fetchAuthedJson({
      ctx,
      session,
      method: "GET",
      apiPath: buildCalendarPath(args),
      schema: CalendarPageSchema,
    });
    return formatMediaOut(
      ctx.jsonMode,
      data,
      formatCalendarEvents(data.events),
    );
  }
  if (sub === "activity") {
    const data = await fetchAuthedJson({
      ctx,
      session,
      method: "GET",
      apiPath: "/api/v1/activity",
      schema: ActivityListSchema,
    });
    return formatMediaOut(ctx.jsonMode, data, formatActivityOps(data));
  }
  throw new Error(`Unknown media subcommand "${sub}". Run \`media help\`.`);
}

function buildMediaContext(
  options: MediaCliOptions,
  jsonMode: boolean,
): MediaCtx {
  const baseUrl = (options.baseUrl ?? DEFAULT_MEDIA_URL).replace(/\/+$/u, "");
  const isSecure = baseUrl.startsWith("https:");
  return {
    baseUrl,
    origin: new URL(baseUrl).origin,
    secretsDir:
      options.secretsDir ?? path.join(os.homedir(), ".iris", "secrets"),
    sessionCookieName: isSecure ? "__Host-media-session" : "media-session",
    loginCookieName: isSecure ? "__Host-media-login" : "media-login",
    fetchFn: options.fetchFn ?? fetch,
    jsonMode,
  };
}

export async function runMediaCli(
  args: readonly string[],
  options: MediaCliOptions = {},
): Promise<BrokerResponse> {
  const jsonMode = args.includes("--json");
  const filtered = args.filter((token) => token !== "--json");
  const cmd = filtered[0];
  if (cmd === undefined || cmd === "help" || cmd === "--help" || cmd === "-h") {
    return { ok: true, exitCode: 0, stdout: `${MEDIA_HELP}\n`, stderr: "" };
  }
  try {
    const ctx = buildMediaContext(options, jsonMode);
    if (cmd === "auth") return await handleMediaAuth(filtered.slice(1), ctx);
    const session = await readSecretJson(
      path.join(ctx.secretsDir, "media-session.json"),
      StoredSessionSchema,
    );
    if (session === null) return failBroker(NOT_SIGNED_IN_MSG);
    const stdout = await dispatchAuthed(cmd, filtered.slice(1), ctx, session);
    return { ok: true, exitCode: 0, stdout, stderr: "" };
  } catch (error) {
    return failBroker(error instanceof Error ? error.message : String(error));
  }
}
