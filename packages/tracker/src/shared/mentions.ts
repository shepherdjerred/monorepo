import {
  entityRefPage,
  entityRefSpellings,
  findEntityRefs,
  parseEntityLink,
  parseEntityRef,
  type EntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { z } from "zod";

export const BacklinkMatchReasonSchema = z.enum([
  "relation",
  "link",
  "mention",
]);
export const BacklinkEntityKindSchema = z.enum([
  "tracker-issue",
  "forum-thread",
  "incident",
]);
export const MentionSourceStatusSchema = z.enum(["ok", "unavailable"]);

export const BacklinkItemSchema = z.strictObject({
  identifier: z.string().min(1),
  kind: BacklinkEntityKindSchema,
  title: z.string(),
  status: z.string(),
  url: z.string().min(1),
  reasons: z.array(BacklinkMatchReasonSchema).min(1),
  snippet: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});

export const MentionSourceResultSchema = z.strictObject({
  source: z.string().min(1),
  status: MentionSourceStatusSchema,
  error: z.string().optional(),
  items: z.array(BacklinkItemSchema),
});

export const BacklinksResultSchema = z.strictObject({
  ref: z.string().min(1),
  kind: z.string().min(1),
  items: z.array(BacklinkItemSchema),
  sources: z.array(MentionSourceResultSchema),
});

export const MentionsInputSchema = z.strictObject({
  ref: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(200).default(50),
  localOnly: z.boolean().optional(),
});

export type BacklinkMatchReason = z.infer<typeof BacklinkMatchReasonSchema>;
export type BacklinkEntityKind = z.infer<typeof BacklinkEntityKindSchema>;
export type MentionSourceStatus = z.infer<typeof MentionSourceStatusSchema>;
export type BacklinkItem = z.infer<typeof BacklinkItemSchema>;
export type MentionSourceResult = z.infer<typeof MentionSourceResultSchema>;
export type BacklinksResult = z.infer<typeof BacklinksResultSchema>;
export type MentionsInput = z.input<typeof MentionsInputSchema>;

const SHORT_PR_PATTERN = /^#[1-9]\d{0,14}$/u;

/** Normalize a ref with `ops-model/entity-refs` (plus `#N` PR shorthand). */
export function normalizeMentionRef(input: string): EntityRef | null {
  const clean = input.trim();
  return (
    parseEntityRef(clean) ??
    (SHORT_PR_PATTERN.test(clean) ? parseEntityLink("pr", clean) : null)
  );
}

/** Candidate tokens for case-insensitive SQL pre-filtering. */
export function mentionSearchTokens(target: EntityRef): readonly string[] {
  const page = entityRefPage(target);
  const all = [...entityRefSpellings(target).typed];
  if (page.showsItem && page.url !== "") all.push(page.url);
  return [...new Set(all)];
}

/** Match a text field against `target` using `ops-model/entity-refs` grammar. */
export function extractMentionSnippet(
  body: string,
  target: EntityRef,
): string | null {
  if (body.length === 0) return null;
  const hit = findEntityRefs(body, { urls: true }).find(
    (entry) => entry.ref.id === target.id,
  );
  if (hit === undefined) return null;
  const left = Math.max(0, hit.start - 64);
  const right = Math.min(body.length, hit.end + 64);
  const collapsed = body.slice(left, right).replaceAll(/\s+/gu, " ").trim();
  return `${left > 0 ? "…" : ""}${collapsed}${right < body.length ? "…" : ""}`;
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

export const DEFAULT_BACKLINK_TIMEOUT_MS = 2500;

async function settleSource(
  runner: BacklinkSourceRunner,
  target: EntityRef,
  limit: number,
  timeoutMs: number,
): Promise<{
  readonly items: readonly BacklinkItem[];
  readonly sources: readonly MentionSourceResult[];
}> {
  const signal = AbortSignal.timeout(timeoutMs);
  const onAbort = new Promise<never>((_resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        reject(new Error(`Timed out after ${String(timeoutMs)}ms`));
      },
      { once: true },
    );
  });
  try {
    const settled = await Promise.race([
      runner.fetch(target, limit, signal),
      onAbort,
    ]);
    if ("items" in settled) {
      const items = [...settled.items];
      const sources =
        settled.sources.length === 0
          ? [{ source: runner.source, status: "ok" as const, items }]
          : [...settled.sources];
      return { items, sources };
    }
    const items = [...settled];
    return {
      items,
      sources: [{ source: runner.source, status: "ok", items }],
    };
  } catch (error: unknown) {
    return {
      items: [],
      sources: [
        {
          source: runner.source,
          status: "unavailable",
          error:
            error instanceof Error && error.message !== ""
              ? error.message
              : "Source unavailable",
          items: [],
        },
      ],
    };
  }
}

/**
 * Fan out read-time backlink queries across sources. Any failing or timed-out
 * source is explicitly returned as `unavailable` (never dropped or treated as empty).
 */
export async function aggregateBacklinkSources(
  target: EntityRef,
  runners: readonly BacklinkSourceRunner[],
  limit: number,
  timeoutMs = DEFAULT_BACKLINK_TIMEOUT_MS,
): Promise<BacklinksResult> {
  const settled = await Promise.all(
    runners.map((runner) => settleSource(runner, target, limit, timeoutMs)),
  );
  const sources = settled.flatMap((entry) => entry.sources);
  const byId = new Map<string, BacklinkItem>();
  for (const entry of settled) {
    for (const item of entry.items) {
      const prior = byId.get(item.identifier);
      if (prior === undefined) {
        byId.set(item.identifier, item);
        continue;
      }
      byId.set(item.identifier, {
        ...prior,
        reasons: [...new Set([...prior.reasons, ...item.reasons])],
        snippet: prior.snippet ?? item.snippet,
        updatedAt:
          prior.updatedAt >= item.updatedAt ? prior.updatedAt : item.updatedAt,
      });
    }
  }
  return {
    ref: target.id,
    kind: target.kind,
    items: [...byId.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit),
    sources,
  };
}
