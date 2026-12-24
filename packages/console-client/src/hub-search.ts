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
  /** Console ids the switchers leave out; an older Hub does not send it. */
  hiddenConsoles: z.array(z.string()).optional(),
});

export type HubRailStatusEntry = z.infer<typeof HubRailStatusEntrySchema>;
export type HubRailStatusMap = Readonly<Record<string, HubRailStatusEntry>>;

export const RAIL_STATUS_CACHE_KEY = "ops-rail-status-v1";
export const RAIL_STATUS_CACHE_TTL_MS = 60_000;
/** The longest a console waits for Hub's rail status. */
export const RAIL_STATUS_TIMEOUT_MS = 5000;

const CachedRailStatusSchema = z.object({
  cachedAt: z.number(),
  consoles: z.record(z.string(), HubRailStatusEntrySchema),
  hiddenConsoles: z.array(z.string()).optional(),
});

type HubRailSnapshot = {
  readonly consoles: HubRailStatusMap;
  readonly hiddenConsoles?: readonly string[] | undefined;
};

type RailStatusStorage = Pick<Storage, "getItem" | "setItem">;

export type HubRailStatusOptions = {
  readonly hubOrigin?: string;
  readonly signal?: AbortSignal;
  readonly fetch?: HubFetch;
  readonly storage?: RailStatusStorage | null;
  readonly now?: () => number;
  readonly cacheTtlMs?: number;
  readonly timeoutMs?: number;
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
): HubRailSnapshot | null {
  if (storage === null) return null;
  try {
    const raw = storage.getItem(RAIL_STATUS_CACHE_KEY);
    if (raw === null) return null;
    const parsed = CachedRailStatusSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    // A negative age means the clock changed since; ask again.
    const age = now - parsed.data.cachedAt;
    if (age >= 0 && age < ttlMs) return parsed.data;
  } catch {
    // Corrupt or blocked sessionStorage falls through to network fetch.
  }
  return null;
}

function writeCachedRailStatus(
  storage: RailStatusStorage | null,
  cachedAt: number,
  { consoles, hiddenConsoles: hidden }: HubRailSnapshot,
): void {
  if (storage === null) return;
  try {
    storage.setItem(
      RAIL_STATUS_CACHE_KEY,
      JSON.stringify({ cachedAt, consoles, hiddenConsoles: hidden }),
    );
  } catch {
    // Ignore quota/private-mode storage errors.
  }
}

/**
 * Fetches the platform rail's live status dots and hidden consoles from Hub's
 * read-only CORS endpoint (`GET /api/v1/rail-status`), cached for 60s in
 * `sessionStorage`. Uses `credentials: "omit"`. `null` means Hub did not give
 * a usable answer in time, unlike an answer without `hiddenConsoles`.
 */
export async function fetchHubRailSnapshot(
  options: HubRailStatusOptions = {},
): Promise<HubRailSnapshot | null> {
  const now = options.now ?? Date.now;
  const ttlMs = options.cacheTtlMs ?? RAIL_STATUS_CACHE_TTL_MS;
  const storage =
    options.storage === undefined ? defaultSessionStorage() : options.storage;

  const cached = readCachedRailStatus(storage, now(), ttlMs);
  if (cached !== null) return cached;

  const hubOrigin = (options.hubOrigin ?? APP_HOSTS.hub).replace(/\/+$/u, "");
  const url = new URL("/api/v1/rail-status", `${hubOrigin}/`);
  const fetchImpl: HubFetch = options.fetch ?? globalThis.fetch;
  const timeout = AbortSignal.timeout(
    options.timeoutMs ?? RAIL_STATUS_TIMEOUT_MS,
  );

  try {
    const response = await fetchImpl(url.toString(), {
      method: "GET",
      credentials: "omit",
      headers: { accept: "application/json" },
      signal:
        options.signal === undefined
          ? timeout
          : AbortSignal.any([options.signal, timeout]),
    });
    if (!response.ok) return null;
    const parsed = HubRailStatusResponseSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    writeCachedRailStatus(storage, now(), parsed.data);
    return parsed.data;
  } catch {
    return null;
  }
}

/** The status dots of {@link fetchHubRailSnapshot}; none without an answer. */
export async function fetchHubRailStatus(
  options: HubRailStatusOptions = {},
): Promise<HubRailStatusMap> {
  const snapshot = await fetchHubRailSnapshot(options);
  return snapshot?.consoles ?? {};
}

export type NormalizedRailStatusEntry = {
  readonly tone: HubRailStatusEntry["tone"];
  readonly count?: number;
  readonly label?: string;
};

export type NormalizedRailStatusMap = Readonly<
  Record<string, NormalizedRailStatusEntry | undefined>
>;

/**
 * Strips `undefined` optional fields so Zod-parsed rail status entries satisfy
 * `exactOptionalPropertyTypes` on `ConsoleShell["railStatus"]`.
 */
export function toRailStatusMap(
  raw: HubRailStatusMap | undefined,
): NormalizedRailStatusMap | undefined {
  if (raw === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(raw).map(([key, entry]) => [
      key,
      {
        tone: entry.tone,
        ...(entry.count === undefined ? {} : { count: entry.count }),
        ...(entry.label === undefined ? {} : { label: entry.label }),
      },
    ]),
  );
}

/**
 * Adapter returning a `ConsoleCommandPalette["fetchSearch"]` loader backed by
 * Hub's read-only cross-origin `/api/v1/search` endpoint.
 */
export function createHubSearchFetcher(
  options: Omit<HubSearchOptions, "signal"> = {},
): (
  query: string,
  signal: AbortSignal,
) => Promise<
  readonly {
    readonly id: string;
    readonly category: string;
    readonly label: string;
    readonly detail?: string;
    readonly description?: string;
    readonly href: string;
    readonly icon?: PlatformIconKey;
  }[]
> {
  return async (query, signal) => {
    const response = await fetchHubFederatedSearch(query, {
      ...options,
      signal,
    });
    return response.results.map((item) => ({
      id: item.id,
      category: item.category,
      label: item.label,
      href: item.href,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      ...(item.description === undefined
        ? {}
        : { description: item.description }),
      ...(item.icon === undefined ? {} : { icon: item.icon }),
    }));
  };
}

/** Default cross-origin federated search loader targeting `APP_HOSTS.hub`. */
export const hubFederatedSearch = createHubSearchFetcher();
