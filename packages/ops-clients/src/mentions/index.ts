import {
  findEntityRefs,
  parseEntityLink,
  type EntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { z } from "zod";

export const DEFAULT_MENTIONS_TIMEOUT_MS = 2500;
const DEFAULT_MAX_REFS = 8;
const SQUASH_PR_SUFFIX = /(?:\s|^)\(#([1-9]\d{0,14})\)\s*$/u;

export const MentionsLimitQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const MentionKindSchema = z.enum(["tracker-issue", "forum-thread", "incident"]);
const MentionReasonSchema = z.enum(["relation", "link", "mention"]);

export const MentionItemSchema = z.object({
  identifier: z.string().min(1),
  kind: MentionKindSchema,
  title: z.string(),
  status: z.string(),
  url: z.string().min(1),
  reasons: z.array(MentionReasonSchema).min(1),
  snippet: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type MentionItem = z.infer<typeof MentionItemSchema>;

export const MentionSourceSchema = z.object({
  source: z.string().min(1),
  status: z.enum(["ok", "unavailable"]),
  error: z.string().optional(),
});
export type MentionSource = z.infer<typeof MentionSourceSchema>;

export const EntityMentionsSchema = z.object({
  refs: z.array(z.string().min(1)),
  items: z.array(MentionItemSchema),
  sources: z.array(MentionSourceSchema),
});
export type EntityMentions = z.infer<typeof EntityMentionsSchema>;

const UpstreamMentionsPayloadSchema = z.object({
  items: z.array(MentionItemSchema),
  sources: z.array(MentionSourceSchema).default([]),
});

export type MentionsFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

type UpstreamEndpoint = {
  readonly name: string;
  readonly baseUrl: string;
  readonly path: string;
};

type RefAccumulator = {
  readonly refs: EntityRef[];
  readonly seen: Set<string>;
  readonly maxRefs: number;
};

function appendRef(state: RefAccumulator, ref: EntityRef | null): boolean {
  if (ref === null || state.seen.has(ref.id)) {
    return state.refs.length >= state.maxRefs;
  }
  state.seen.add(ref.id);
  state.refs.push(ref);
  return state.refs.length >= state.maxRefs;
}

function collectRefsFromText(
  text: string | null | undefined,
  state: RefAccumulator,
  includeSquashPr: boolean,
): boolean {
  if (text == null || text === "") return state.refs.length >= state.maxRefs;
  for (const hit of findEntityRefs(text, { urls: true })) {
    if (appendRef(state, hit.ref)) return true;
  }
  if (includeSquashPr) {
    const prDigits = SQUASH_PR_SUFFIX.exec(text)?.[1];
    if (
      prDigits !== undefined &&
      appendRef(state, parseEntityLink("pr", prDigits))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts unique canonical entity references from commit titles (including
 * GitHub squash-merge `(#N)` suffixes) and free-form notes using
 * `@shepherdjerred/ops-model/entity-refs.ts`.
 */
export function extractEntityRefsFromTexts(
  input: {
    readonly commitTitles?: readonly (string | null | undefined)[];
    readonly texts?: readonly (string | null | undefined)[];
  },
  maxRefs = DEFAULT_MAX_REFS,
): EntityRef[] {
  const state: RefAccumulator = {
    refs: [],
    seen: new Set<string>(),
    maxRefs,
  };

  for (const title of input.commitTitles ?? []) {
    if (collectRefsFromText(title, state, true)) return state.refs;
  }
  for (const text of input.texts ?? []) {
    if (collectRefsFromText(text, state, false)) return state.refs;
  }

  return state.refs;
}

function buildEndpoints(options: {
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
}): readonly UpstreamEndpoint[] {
  const endpoints: UpstreamEndpoint[] = [];
  const tracker = options.trackerApiUrl?.trim();
  if (tracker !== undefined && tracker !== "") {
    endpoints.push({
      name: "tracker",
      baseUrl: tracker.replace(/\/+$/u, ""),
      path: "/api/mentions",
    });
  }
  const incidents = options.incidentsApiUrl?.trim();
  if (incidents !== undefined && incidents !== "") {
    endpoints.push({
      name: "incidents",
      baseUrl: incidents.replace(/\/+$/u, ""),
      path: "/mentions",
    });
  }
  return endpoints;
}

async function fetchOneEndpointRef(
  endpoint: UpstreamEndpoint,
  ref: EntityRef,
  limit: number,
  runtime: { readonly timeoutMs: number; readonly fetchFn: MentionsFetch },
): Promise<{
  readonly items: readonly MentionItem[];
  readonly sources: readonly MentionSource[];
}> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${String(runtime.timeoutMs)}ms`));
      controller.abort();
    }, runtime.timeoutMs);
  });

  const query = new URLSearchParams({
    ref: ref.id,
    limit: String(limit),
    localOnly: "1",
  });
  const url = `${endpoint.baseUrl}${endpoint.path}?${query.toString()}`;

  try {
    const response = await Promise.race([
      runtime.fetchFn(url, {
        headers: { accept: "application/json" },
        signal: controller.signal,
      }),
      deadline,
    ]);
    if (!response.ok) {
      throw new Error(`HTTP ${String(response.status)} from ${endpoint.name}`);
    }
    const body: unknown = await Promise.race([response.json(), deadline]);
    const parsed = UpstreamMentionsPayloadSchema.parse(body);
    return {
      items: parsed.items,
      sources:
        parsed.sources.length > 0
          ? parsed.sources
          : [{ source: endpoint.name, status: "ok" }],
    };
  } catch (error: unknown) {
    const reason = controller.signal.aborted
      ? `Timed out after ${String(runtime.timeoutMs)}ms`
      : error instanceof Error && error.message !== ""
        ? error.message
        : "Backlink source unavailable";
    return {
      items: [],
      sources: [
        { source: endpoint.name, status: "unavailable", error: reason },
      ],
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function mergeMentionItem(
  itemsByKey: Map<string, MentionItem>,
  item: MentionItem,
): void {
  const key = `${item.kind}:${item.identifier}`;
  const existing = itemsByKey.get(key);
  if (existing === undefined) {
    itemsByKey.set(key, item);
    return;
  }
  itemsByKey.set(key, {
    ...existing,
    reasons: [...new Set([...existing.reasons, ...item.reasons])],
    snippet: existing.snippet ?? item.snippet,
    updatedAt:
      existing.updatedAt >= item.updatedAt
        ? existing.updatedAt
        : item.updatedAt,
  });
}

function mergeMentionSource(
  sourcesByName: Map<string, MentionSource>,
  source: MentionSource,
): void {
  const existing = sourcesByName.get(source.source);
  if (existing === undefined) {
    sourcesByName.set(source.source, source);
    return;
  }
  if (source.status !== "unavailable") return;
  const error = existing.error ?? source.error;
  sourcesByName.set(source.source, {
    source: source.source,
    status: "unavailable",
    ...(error === undefined ? {} : { error }),
  });
}

export type UpstreamBacklinksOptions = {
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly limit: number;
  readonly timeoutMs?: number | undefined;
  readonly fetchFn?: MentionsFetch | undefined;
};

/**
 * Fans out bounded read-time `localOnly=1` backlink queries to configured
 * Tracker and Incidents endpoints and preserves every `unavailable` status
 * (never letting a passing call overwrite a failed or timed-out call for the
 * same source).
 */
export async function queryUpstreamBacklinks(
  refs: readonly EntityRef[],
  options: UpstreamBacklinksOptions,
): Promise<EntityMentions> {
  const refIds = refs.map((ref) => ref.id);
  const endpoints = buildEndpoints(options);
  if (refs.length === 0 || endpoints.length === 0) {
    return { refs: refIds, items: [], sources: [] };
  }
  const runtime = {
    timeoutMs: options.timeoutMs ?? DEFAULT_MENTIONS_TIMEOUT_MS,
    fetchFn:
      options.fetchFn ?? ((input, init) => globalThis.fetch(input, init)),
  };

  const settled = await Promise.all(
    endpoints.flatMap((endpoint) =>
      refs.map((ref) =>
        fetchOneEndpointRef(endpoint, ref, options.limit, runtime),
      ),
    ),
  );

  const itemsByKey = new Map<string, MentionItem>();
  const sourcesByName = new Map<string, MentionSource>();

  for (const result of settled) {
    for (const item of result.items) mergeMentionItem(itemsByKey, item);
    for (const source of result.sources)
      mergeMentionSource(sourcesByName, source);
  }

  const items = [...itemsByKey.values()]
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, options.limit);

  return {
    refs: refIds,
    items,
    sources: [...sourcesByName.values()],
  };
}

/**
 * Convenience helper that extracts unique canonical entity refs from commit
 * titles and text notes, then fans out bounded `localOnly=1` backlink queries.
 */
export function queryMentionsFromTexts(
  options: UpstreamBacklinksOptions & {
    readonly commitTitles?: readonly (string | null | undefined)[];
    readonly texts?: readonly (string | null | undefined)[];
    readonly maxRefs?: number | undefined;
  },
): Promise<EntityMentions> {
  const refs = extractEntityRefsFromTexts(
    {
      ...(options.commitTitles === undefined
        ? {}
        : { commitTitles: options.commitTitles }),
      ...(options.texts === undefined ? {} : { texts: options.texts }),
    },
    options.maxRefs,
  );
  return queryUpstreamBacklinks(refs, options);
}
