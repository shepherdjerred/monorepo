import { managedFlagInventory } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import {
  findEntityRefs,
  parseEntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { z } from "zod";

const DEFAULT_MENTIONS_TIMEOUT_MS = 2500;
const MAX_FLAG_ENTITY_REFS = 5;

const FlagBacklinkItemSchema = z.strictObject({
  identifier: z.string().min(1),
  kind: z.enum(["tracker-issue", "forum-thread", "incident"]),
  title: z.string(),
  status: z.string(),
  url: z.string().min(1),
  reasons: z.array(z.enum(["relation", "link", "mention"])).min(1),
  snippet: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});

const FlagMentionSourceSchema = z.strictObject({
  source: z.string().min(1),
  status: z.enum(["ok", "unavailable"]),
  error: z.string().optional(),
  items: z.array(FlagBacklinkItemSchema),
});

const UpstreamBacklinksSchema = z.object({
  items: z.array(FlagBacklinkItemSchema),
  sources: z.array(FlagMentionSourceSchema),
});

export const FlagsMentionsResponseSchema = z.strictObject({
  deployment: z.string().min(1),
  key: z.string().min(1),
  refs: z.array(z.string().min(1)),
  items: z.array(FlagBacklinkItemSchema),
  sources: z.array(FlagMentionSourceSchema),
});

type FlagBacklinkItem = z.infer<typeof FlagBacklinkItemSchema>;
type FlagMentionSource = z.infer<typeof FlagMentionSourceSchema>;
export type FlagsMentionsResponse = z.infer<typeof FlagsMentionsResponseSchema>;
type MentionsFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type FlagsMentionsOptions = {
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: MentionsFetch | undefined;
};

type UpstreamSpec = {
  readonly name: "tracker" | "incidents";
  readonly baseUrl: string | undefined;
  readonly path: string;
  readonly envName: string;
};

const inventoryByKey = new Map(
  managedFlagInventory.flags.map((flag) => [flag.key, flag]),
);

function envUrl(name: string): string | undefined {
  const raw = Bun.env[name]?.trim();
  return raw !== undefined && raw.length > 0 ? raw : undefined;
}

/** Reads optional Tracker and Incidents API base URLs from the environment. */
export function mentionsOptionsFromEnv(): FlagsMentionsOptions {
  return {
    trackerApiUrl: envUrl("TRACKER_API_URL"),
    incidentsApiUrl: envUrl("INCIDENTS_API_URL"),
  };
}

function addTextRefs(seen: Set<string>, text: string | undefined): void {
  if (text === undefined || text.length === 0) return;
  for (const match of findEntityRefs(text, { urls: true })) {
    seen.add(match.ref.id);
  }
}

function addScopedExceptionRefs(
  seen: Set<string>,
  flag: (typeof managedFlagInventory.flags)[number],
  stage: string | undefined,
): void {
  if (stage === undefined || flag.type !== "boolean") return;
  const exception = flag.defaultOffExceptions?.find(
    (entry) => entry.environment === stage,
  );
  if (exception === undefined) return;
  if (exception.issue !== undefined) {
    const parsed = parseEntityRef(exception.issue);
    if (parsed !== null) seen.add(parsed.id);
  }
  addTextRefs(seen, exception.reason);
  if ("enableWhen" in exception) addTextRefs(seen, exception.enableWhen);
}

/**
 * Extracts canonical `ops-model/entity-refs` identifiers linked to a flag in
 * `managed-flag-inventory.json` (scoped exception issue/prose + flag purpose).
 */
export function extractFlagEntityRefs(
  deploymentId: string,
  key: string,
): readonly string[] {
  const flag = inventoryByKey.get(key);
  if (flag === undefined) return [];
  const seen = new Set<string>();
  addScopedExceptionRefs(seen, flag, deploymentId.split("/")[1]);
  addTextRefs(seen, flag.purpose);
  return [...seen].slice(0, MAX_FLAG_ENTITY_REFS);
}

function errorMessage(error: unknown, controller: AbortController): string {
  if (controller.signal.aborted && controller.signal.reason instanceof Error) {
    return controller.signal.reason.message;
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "Source unavailable";
}

function unavailableResult(
  source: string,
  error: string,
): {
  readonly items: readonly FlagBacklinkItem[];
  readonly sources: readonly FlagMentionSource[];
} {
  return {
    items: [],
    sources: [{ source, status: "unavailable", error, items: [] }],
  };
}

async function fetchUpstreamBacklinks(request: {
  readonly spec: UpstreamSpec;
  readonly ref: string;
  readonly limit: number;
  readonly timeoutMs: number;
  readonly fetchFn: MentionsFetch;
}): Promise<{
  readonly items: readonly FlagBacklinkItem[];
  readonly sources: readonly FlagMentionSource[];
}> {
  const { spec, ref, limit, timeoutMs, fetchFn } = request;
  if (spec.baseUrl === undefined || spec.baseUrl.length === 0) {
    return unavailableResult(spec.name, `${spec.envName} is not configured`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${String(timeoutMs)}ms`));
  }, timeoutMs);
  try {
    const endpoint = new URL(
      `${spec.baseUrl.replace(/\/+$/u, "")}${spec.path}`,
    );
    endpoint.searchParams.set("ref", ref);
    endpoint.searchParams.set("limit", String(limit));
    endpoint.searchParams.set("localOnly", "1");
    const response = await fetchFn(endpoint.toString(), {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      return unavailableResult(
        spec.name,
        `HTTP ${String(response.status)} from ${spec.name}`,
      );
    }
    const parsed = UpstreamBacklinksSchema.parse(await response.json());
    const sources =
      parsed.sources.length === 0
        ? [{ source: spec.name, status: "ok" as const, items: parsed.items }]
        : parsed.sources;
    return { items: parsed.items, sources };
  } catch (error: unknown) {
    return unavailableResult(spec.name, errorMessage(error, controller));
  } finally {
    clearTimeout(timer);
  }
}

function combineBacklinkRecord(
  current: FlagBacklinkItem,
  incoming: FlagBacklinkItem,
): FlagBacklinkItem {
  const newestTimestamp =
    incoming.updatedAt > current.updatedAt
      ? incoming.updatedAt
      : current.updatedAt;
  return {
    ...current,
    updatedAt: newestTimestamp,
    snippet: current.snippet ?? incoming.snippet,
    reasons: [...new Set([...current.reasons, ...incoming.reasons])],
  };
}

function deduplicateBacklinks(
  records: readonly FlagBacklinkItem[],
  maxCount: number,
): FlagBacklinkItem[] {
  const indexed = new Map<string, FlagBacklinkItem>();
  for (const record of records) {
    const existing = indexed.get(record.identifier);
    indexed.set(
      record.identifier,
      existing === undefined ? record : combineBacklinkRecord(existing, record),
    );
  }
  return [...indexed.values()]
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, maxCount);
}

function mergeMentionSources(
  entries: readonly FlagMentionSource[],
): FlagMentionSource[] {
  const grouped = new Map<
    string,
    {
      unavailable: boolean;
      errors: Set<string>;
      items: FlagBacklinkItem[];
    }
  >();
  for (const entry of entries) {
    const bucket = grouped.get(entry.source) ?? {
      unavailable: false,
      errors: new Set<string>(),
      items: [],
    };
    grouped.set(entry.source, bucket);
    if (entry.status === "unavailable") {
      bucket.unavailable = true;
      if (entry.error !== undefined && entry.error.length > 0) {
        bucket.errors.add(entry.error);
      }
    }
    bucket.items.push(...entry.items);
  }
  return [...grouped.entries()].map(([source, bucket]) => {
    const mergedItems = deduplicateBacklinks(bucket.items, bucket.items.length);
    if (bucket.unavailable) {
      const error = [...bucket.errors].join("; ");
      return {
        source,
        status: "unavailable" as const,
        ...(error.length > 0 ? { error } : {}),
        items: mergedItems,
      };
    }
    return { source, status: "ok" as const, items: mergedItems };
  });
}

/**
 * Queries Tracker and Incidents read-time `localOnly=1` backlinks for every
 * canonical entity reference linked to a flag, preserving unavailable sources.
 */
export async function queryFlagMentions(
  deployment: string,
  key: string,
  limit: number,
  options: FlagsMentionsOptions = {},
): Promise<FlagsMentionsResponse> {
  const refs = extractFlagEntityRefs(deployment, key);
  if (refs.length === 0) {
    return { deployment, key, refs: [], items: [], sources: [] };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_MENTIONS_TIMEOUT_MS;
  const fetchFn: MentionsFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const upstreams: readonly UpstreamSpec[] = [
    {
      name: "tracker",
      baseUrl: options.trackerApiUrl,
      path: "/api/mentions",
      envName: "TRACKER_API_URL",
    },
    {
      name: "incidents",
      baseUrl: options.incidentsApiUrl,
      path: "/mentions",
      envName: "INCIDENTS_API_URL",
    },
  ];
  const settled = await Promise.all(
    refs.flatMap((ref) =>
      upstreams.map((spec) =>
        fetchUpstreamBacklinks({ spec, ref, limit, timeoutMs, fetchFn }),
      ),
    ),
  );
  return {
    deployment,
    key,
    refs: [...refs],
    items: deduplicateBacklinks(
      settled.flatMap((entry) => entry.items),
      limit,
    ),
    sources: mergeMentionSources(settled.flatMap((entry) => entry.sources)),
  };
}
