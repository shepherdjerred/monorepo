import {
  APP_HOSTS,
  type PlatformIconKey,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { z } from "zod";

const PLATFORM_ICON_KEYS = [
  "activity",
  "alert-octagon",
  "bar-chart-3",
  "beaker",
  "bell-ring",
  "bot",
  "chart-line",
  "clapperboard",
  "cpu",
  "flag",
  "flask-conical",
  "git-branch",
  "hammer",
  "hard-drive",
  "house",
  "layout-grid",
  "link",
  "list-todo",
  "mail",
  "notebook-pen",
  "package",
  "presentation",
  "refresh-cw",
  "rocket",
  "rss",
  "shield",
  "workflow",
] as const satisfies readonly PlatformIconKey[];

export const HubFederatedSearchItemSchema = z.object({
  id: z.string(),
  category: z.string(),
  label: z.string(),
  detail: z.string().optional(),
  description: z.string().optional(),
  href: z.url(),
  icon: z.enum(PLATFORM_ICON_KEYS).optional(),
});

export type HubFederatedSearchItem = z.infer<
  typeof HubFederatedSearchItemSchema
>;

export const HubFederatedSearchResponseSchema = z.object({
  results: z.array(HubFederatedSearchItemSchema),
  degradedSources: z.array(z.string()).optional(),
});

export type HubFederatedSearchResponse = z.infer<
  typeof HubFederatedSearchResponseSchema
>;

export type HubFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type HubSearchOptions = {
  readonly hubOrigin?: string;
  readonly scope?: string;
  readonly signal?: AbortSignal;
  readonly fetch?: HubFetch;
};

/**
 * Queries Hub's read-only cross-origin federated search endpoint
 * (`GET /api/v1/search?q=...`) with `credentials: "omit"`, abort support, and
 * strict Zod validation.
 */
export async function fetchHubFederatedSearch(
  query: string,
  options: HubSearchOptions = {},
): Promise<HubFederatedSearchResponse> {
  const trimmed = query.trim();
  if (trimmed === "") {
    return { results: [], degradedSources: [] };
  }
  const hubOrigin = (options.hubOrigin ?? APP_HOSTS.hub).replace(/\/+$/u, "");
  const url = new URL("/api/v1/search", `${hubOrigin}/`);
  url.searchParams.set("q", trimmed);
  if (options.scope !== undefined && options.scope !== "") {
    url.searchParams.set("scope", options.scope);
  }
  const fetchImpl: HubFetch = options.fetch ?? globalThis.fetch;
  const response = await fetchImpl(url.toString(), {
    method: "GET",
    credentials: "omit",
    headers: { accept: "application/json" },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`Hub search returned HTTP ${String(response.status)}`);
  }
  const json: unknown = await response.json();
  return HubFederatedSearchResponseSchema.parse(json);
}

export const HubRailStatusEntrySchema = z.object({
  tone: z.enum(["ok", "info", "warning", "error"]),
  count: z.number().int().nonnegative().optional(),
  label: z.string().optional(),
});

export const HubRailStatusResponseSchema = z.object({
  generatedAt: z.string().optional(),
  consoles: z.record(z.string(), HubRailStatusEntrySchema),
});

export type HubRailStatusEntry = z.infer<typeof HubRailStatusEntrySchema>;
export type HubRailStatusMap = Readonly<Record<string, HubRailStatusEntry>>;

export const RAIL_STATUS_CACHE_KEY = "ops-rail-status-v1";
export const RAIL_STATUS_CACHE_TTL_MS = 60_000;

const CachedRailStatusSchema = z.object({
  cachedAt: z.number(),
  consoles: z.record(z.string(), HubRailStatusEntrySchema),
});

type RailStatusStorage = Pick<Storage, "getItem" | "setItem">;

export type HubRailStatusOptions = {
  readonly hubOrigin?: string;
  readonly signal?: AbortSignal;
  readonly fetch?: HubFetch;
  readonly storage?: RailStatusStorage | null;
  readonly now?: () => number;
  readonly cacheTtlMs?: number;
};

function defaultSessionStorage(): RailStatusStorage | null {
  try {
    return "sessionStorage" in globalThis ? globalThis.sessionStorage : null;
  } catch {
    return null;
  }
}

function readCachedRailStatus(
  storage: RailStatusStorage | null,
  now: number,
  ttlMs: number,
): HubRailStatusMap | null {
  if (storage === null) return null;
  try {
    const raw = storage.getItem(RAIL_STATUS_CACHE_KEY);
    if (raw === null) return null;
    const parsed = CachedRailStatusSchema.safeParse(JSON.parse(raw));
    if (parsed.success && now - parsed.data.cachedAt < ttlMs) {
      return parsed.data.consoles;
    }
  } catch {
    // Corrupt or blocked sessionStorage falls through to network fetch.
  }
  return null;
}

function writeCachedRailStatus(
  storage: RailStatusStorage | null,
  cachedAt: number,
  consoles: HubRailStatusMap,
): void {
  if (storage === null) return;
  try {
    storage.setItem(
      RAIL_STATUS_CACHE_KEY,
      JSON.stringify({ cachedAt, consoles }),
    );
  } catch {
    // Ignore quota/private-mode storage errors.
  }
}

/**
 * Fetches optional live status dots for the Option A platform rail from Hub's
 * read-only CORS endpoint (`GET /api/v1/rail-status`), cached for 60s in
 * `sessionStorage`. Uses `credentials: "omit"` and degrades silently to `{}`
 * when Hub is unreachable.
 */
export async function fetchHubRailStatus(
  options: HubRailStatusOptions = {},
): Promise<HubRailStatusMap> {
  const now = options.now ?? Date.now;
  const ttlMs = options.cacheTtlMs ?? RAIL_STATUS_CACHE_TTL_MS;
  const storage =
    options.storage === undefined ? defaultSessionStorage() : options.storage;

  const cached = readCachedRailStatus(storage, now(), ttlMs);
  if (cached !== null) return cached;

  const hubOrigin = (options.hubOrigin ?? APP_HOSTS.hub).replace(/\/+$/u, "");
  const url = new URL("/api/v1/rail-status", `${hubOrigin}/`);
  const fetchImpl: HubFetch = options.fetch ?? globalThis.fetch;

  try {
    const response = await fetchImpl(url.toString(), {
      method: "GET",
      credentials: "omit",
      headers: { accept: "application/json" },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) return {};
    const parsed = HubRailStatusResponseSchema.safeParse(await response.json());
    if (!parsed.success) return {};
    writeCachedRailStatus(storage, now(), parsed.data.consoles);
    return parsed.data.consoles;
  } catch {
    return {};
  }
}
