import {
  entityRefPage,
  entityRefSpellings,
  findEntityRefs,
  parseEntityLink,
  parseEntityRef,
  type EntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { incidentIdentifier } from "#shared/contract.ts";
import type { BacklinksResult } from "#shared/mentions-contract.ts";
import type { IncidentRecord, NewEvent } from "#domain/model.ts";

type BacklinkItem = BacklinksResult["items"][number];
type BacklinkMatchReason = BacklinkItem["reasons"][number];
type MentionSourceResult = BacklinksResult["sources"][number];

const BARE_PR_NUMBER = /^#[1-9]\d{0,14}$/u;
const SNIPPET_RADIUS = 64;

/**
 * Parse a canonical entity reference for backlink lookup. Accepts any typed
 * spelling from `ops-model/entity-refs` (`AI-2042`, `INC-42`, `FM-1125`,
 * `SEC-12`, `PR #6800`, `shepherdjerred/monorepo#6800`) plus `#6800` as a
 * shorthand for a monorepo pull request. Unknown prefixes such as `UTF-8` or
 * `HTTP-2` return `null`.
 */
export function normalizeMentionRef(raw: string): EntityRef | null {
  const trimmed = raw.trim();
  const parsed = parseEntityRef(trimmed);
  if (parsed !== null) return parsed;
  if (BARE_PR_NUMBER.test(trimmed)) return parseEntityLink("pr", trimmed);
  return null;
}

const LINK_KINDS_BY_ENTITY: Readonly<
  Record<EntityRef["kind"], readonly string[]>
> = {
  "tracker-issue": ["tracker-issue"],
  "forum-thread": ["forum-thread"],
  "pull-request": ["pr", "pull-request"],
  incident: ["incident"],
  "merge-batch": ["merge-batch"],
  "merge-train": ["merge-train"],
  "security-finding": ["security-finding"],
};

/** Build SQL candidate pre-filter tokens and `(kind, ref)` index lookup keys. */
export function mentionCandidateQuery(
  ref: EntityRef,
  limit: number,
): {
  readonly tokens: readonly string[];
  readonly linkKinds: readonly string[];
  readonly linkRefs: readonly string[];
  readonly limit: number;
} {
  const spellings = entityRefSpellings(ref);
  const tokens = new Set<string>(spellings.typed);
  const page = entityRefPage(ref);
  if (page.showsItem && page.url !== "") tokens.add(page.url);
  const refs = new Set<string>([...spellings.typed, ...spellings.linked]);
  return {
    tokens: [...tokens],
    linkKinds: LINK_KINDS_BY_ENTITY[ref.kind],
    linkRefs: [...refs],
    limit: Math.min(limit * 4, 200),
  };
}

function excerptAround(text: string, start: number, end: number): string {
  const from = Math.max(0, start - SNIPPET_RADIUS);
  const to = Math.min(text.length, end + SNIPPET_RADIUS);
  const raw = text.slice(from, to).replaceAll(/\s+/gu, " ").trim();
  const prefix = from > 0 ? "…" : "";
  const suffix = to < text.length ? "…" : "";
  return `${prefix}${raw}${suffix}`;
}

/**
 * Exact read-time match using `ops-model/entity-refs` canonical grammar so
 * `UTF-8`, `HTTP-2`, prefix collisions (`AI-20` vs `AI-2042`), and foreign
 * repositories never false-match.
 */
function extractMentionSnippet(text: string, target: EntityRef): string | null {
  if (text === "") return null;
  const match = findEntityRefs(text, { urls: true }).find(
    (candidate) => candidate.ref.id === target.id,
  );
  return match === undefined
    ? null
    : excerptAround(text, match.start, match.end);
}

/** True when an `IncidentLink` row points to `target` by kind/ref or URL. */
function linkMatchesRef(
  link: {
    readonly kind: string;
    readonly ref: string;
    readonly url: string | null;
  },
  target: EntityRef,
): boolean {
  const parsed = parseEntityLink(link.kind, link.ref);
  if (parsed?.id === target.id) return true;
  if (link.url !== null) {
    return findEntityRefs(link.url, { urls: true }).some(
      (match) => match.ref.id === target.id,
    );
  }
  return false;
}

/**
 * Verify a candidate incident + its events at read time and build a single
 * deduplicated `BacklinkItem`, or `null` if it does not actually reference
 * `target` (including self-references).
 */
export function evaluateIncidentCandidate(
  incident: IncidentRecord,
  events: readonly NewEvent[],
  target: EntityRef,
  publicOrigin: string,
): BacklinkItem | null {
  if (target.kind === "incident" && target.number === incident.number) {
    return null;
  }

  const reasons = new Set<BacklinkMatchReason>();
  let snippet: string | null = null;

  for (const link of incident.links) {
    if (linkMatchesRef(link, target)) {
      reasons.add("link");
      snippet ??= link.title ?? `${link.kind}: ${link.ref}`;
    }
  }

  const textFields = [
    incident.title,
    incident.summary,
    incident.impact ?? "",
    incident.exitCondition,
    incident.resolutionNote ?? "",
    ...events.map((event) => event.body ?? ""),
  ];
  for (const field of textFields) {
    const found = extractMentionSnippet(field, target);
    if (found !== null) {
      reasons.add("mention");
      // Prefer an actual prose snippet over a generic link label.
      snippet = found;
      break;
    }
  }

  if (reasons.size === 0) return null;
  const identifier = incidentIdentifier(incident.number);
  const origin = publicOrigin.replace(/\/$/u, "");
  return {
    identifier,
    kind: "incident",
    title: incident.title,
    status: incident.status,
    url: `${origin}/incidents/${identifier}`,
    reasons: [...reasons],
    snippet,
    updatedAt: incident.updatedAt.toISOString(),
  };
}

type BacklinkSourceFetchResult =
  | readonly BacklinkItem[]
  | {
      readonly items: readonly BacklinkItem[];
      readonly sources: readonly MentionSourceResult[];
    };

export type BacklinkSourceRunner = {
  readonly source: string;
  readonly fetch: (
    target: EntityRef,
    limit: number,
    signal: AbortSignal,
  ) => Promise<BacklinkSourceFetchResult>;
};

const DEFAULT_BACKLINK_TIMEOUT_MS = 2500;

async function runSource(
  runner: BacklinkSourceRunner,
  target: EntityRef,
  limit: number,
  timeoutMs: number,
): Promise<{
  readonly items: readonly BacklinkItem[];
  readonly sources: readonly MentionSourceResult[];
}> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out after ${String(timeoutMs)}ms`));
    }, timeoutMs);
  });
  try {
    const found = await Promise.race([
      runner.fetch(target, limit, controller.signal),
      timeoutPromise,
    ]);
    if (!("items" in found)) {
      const items = [...found];
      return {
        items,
        sources: [{ source: runner.source, status: "ok", items }],
      };
    }
    const items = [...found.items];
    const sources =
      found.sources.length > 0
        ? [...found.sources]
        : [{ source: runner.source, status: "ok" as const, items }];
    return { items, sources };
  } catch (error: unknown) {
    const message =
      error instanceof Error && error.message !== ""
        ? error.message
        : "Source query failed";
    return {
      items: [],
      sources: [
        {
          source: runner.source,
          status: "unavailable",
          error: message,
          items: [],
        },
      ],
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Aggregate read-time backlinks across sources with per-source timeouts.
 * Timed-out or failing sources are explicitly reported as `unavailable`
 * (never silently omitted or conflated with empty results).
 */
export async function aggregateBacklinkSources(
  target: EntityRef,
  runners: readonly BacklinkSourceRunner[],
  limit: number,
  timeoutMs = DEFAULT_BACKLINK_TIMEOUT_MS,
): Promise<BacklinksResult> {
  const settled = await Promise.all(
    runners.map((runner) => runSource(runner, target, limit, timeoutMs)),
  );
  const sources = settled.flatMap((entry) => entry.sources);
  const merged = new Map<string, BacklinkItem>();
  for (const entry of settled) {
    for (const item of entry.items) {
      const existing = merged.get(item.identifier);
      if (existing === undefined) {
        merged.set(item.identifier, item);
      } else {
        const reasons = [...new Set([...existing.reasons, ...item.reasons])];
        const newest =
          existing.updatedAt >= item.updatedAt
            ? existing.updatedAt
            : item.updatedAt;
        merged.set(item.identifier, {
          ...existing,
          reasons,
          snippet: existing.snippet ?? item.snippet,
          updatedAt: newest,
        });
      }
    }
  }
  const items = [...merged.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
  return {
    ref: target.id,
    kind: target.kind,
    items,
    sources,
  };
}
