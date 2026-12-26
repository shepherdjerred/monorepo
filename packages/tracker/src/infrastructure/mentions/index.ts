import type { EntityRef } from "@shepherdjerred/ops-model/entity-refs.ts";
import { TrackerError } from "#domain/error.ts";
import { identifier as issueIdentifier } from "#domain/issue.ts";
import type { Database } from "#infrastructure/database.ts";
import { forumIdentifier } from "#infrastructure/forum-repository.ts";
import {
  aggregateBacklinkSources,
  BacklinksResultSchema,
  DEFAULT_BACKLINK_TIMEOUT_MS,
  extractMentionSnippet,
  mentionSearchTokens,
  normalizeMentionRef,
  type BacklinkItem,
  type BacklinkMatchReason,
  type BacklinksResult,
  type BacklinkSourceRunner,
} from "#shared/mentions.ts";
import {
  createPrismaMentionsStore,
  type ForumStub,
  type IssueStub,
  type MentionsStore,
} from "./store.ts";

const DEFAULT_TRACKER_ORIGIN = "https://tracker.tailnet-1a49.ts.net";

export type MentionsOptions = {
  readonly publicOrigin?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly extraSources?: readonly BacklinkSourceRunner[] | undefined;
  readonly timeoutMs?: number | undefined;
};

function mergeItem(
  map: Map<string, BacklinkItem>,
  next: BacklinkItem,
  preferSnippet = false,
): void {
  const existing = map.get(next.identifier);
  if (existing === undefined) {
    map.set(next.identifier, next);
    return;
  }
  map.set(next.identifier, {
    ...existing,
    reasons: [...new Set([...existing.reasons, ...next.reasons])],
    snippet: preferSnippet
      ? (next.snippet ?? existing.snippet)
      : (existing.snippet ?? next.snippet),
    updatedAt:
      existing.updatedAt >= next.updatedAt
        ? existing.updatedAt
        : next.updatedAt,
  });
}

function parseIssueRef(target: EntityRef): {
  readonly teamKey: string;
  readonly number: number;
} | null {
  if (target.kind !== "tracker-issue") return null;
  const dash = target.id.indexOf("-");
  return dash <= 0
    ? null
    : { teamKey: target.id.slice(0, dash), number: target.number };
}

function buildIncidentsHttpSource(baseUrl: string): BacklinkSourceRunner {
  const base = baseUrl.replace(/\/$/u, "");
  return {
    source: "incidents",
    fetch: async (target, limit, signal) => {
      const params = new URLSearchParams({
        ref: target.id,
        limit: String(limit),
      });
      const res = await fetch(`${base}/mentions?${params.toString()}`, {
        headers: { accept: "application/json" },
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)} from incidents`);
      const data = BacklinksResultSchema.parse(await res.json());
      const down = data.sources.filter((s) => s.status === "unavailable");
      if (down.length > 0 && data.items.length === 0) {
        throw new Error(down.map((s) => s.error ?? s.source).join("; "));
      }
      return data.items;
    },
  };
}

async function queryIssueBacklinks(
  store: MentionsStore,
  target: EntityRef,
  limit: number,
  origin: string,
): Promise<BacklinkItem[]> {
  const tokens = mentionSearchTokens(target);
  const cap = Math.min(limit * 4, 200);
  const issueRef = parseIssueRef(target);

  const [explicitTarget, textIssues, matchingComments] = await Promise.all([
    issueRef === null
      ? Promise.resolve(null)
      : store.findIssueRelations(issueRef.teamKey, issueRef.number),
    store.findIssueCandidates(tokens, cap),
    store.findCommentCandidates(tokens, cap),
  ]);

  const results = new Map<string, BacklinkItem>();
  const record = (
    stub: IssueStub,
    reason: BacklinkMatchReason,
    snippet: string | null,
    preferSnippet = false,
  ) => {
    const ident = issueIdentifier(stub.team.key, stub.number);
    if (target.kind === "tracker-issue" && ident === target.id) return;
    mergeItem(
      results,
      {
        identifier: ident,
        kind: "tracker-issue",
        title: stub.title,
        status: stub.state.name,
        url: `${origin}/issues/${ident}`,
        reasons: [reason],
        snippet,
        updatedAt: stub.updatedAt.toISOString(),
      },
      preferSnippet,
    );
  };

  if (explicitTarget !== null) {
    for (const rel of explicitTarget.relationsFrom) {
      const label = rel.type === "blocks" ? "blocked by" : rel.type;
      record(rel.to, "relation", `${label} ${target.id}`);
    }
    for (const rel of explicitTarget.relationsTo) {
      record(rel.from, "relation", `${rel.type} ${target.id}`);
    }
  }
  for (const issue of textIssues) {
    const snippet =
      extractMentionSnippet(issue.title, target) ??
      extractMentionSnippet(issue.description, target);
    if (snippet !== null) record(issue, "mention", snippet, true);
  }
  for (const comment of matchingComments) {
    const snippet = extractMentionSnippet(comment.body, target);
    if (snippet !== null) record(comment.issue, "mention", snippet, true);
  }

  return [...results.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

async function queryForumBacklinks(
  store: MentionsStore,
  target: EntityRef,
  limit: number,
  origin: string,
): Promise<BacklinkItem[]> {
  const tokens = mentionSearchTokens(target);
  const cap = Math.min(limit * 4, 200);
  const issueRef = parseIssueRef(target);

  const [explicitLinks, textPosts, matchingReplies] = await Promise.all([
    issueRef === null
      ? Promise.resolve([])
      : store.findForumIssueLinks(issueRef.teamKey, issueRef.number, cap),
    store.findForumPostCandidates(tokens, cap),
    store.findForumReplyCandidates(tokens, cap),
  ]);

  const results = new Map<string, BacklinkItem>();
  const record = (
    stub: ForumStub,
    reason: BacklinkMatchReason,
    snippet: string | null,
    preferSnippet = false,
  ) => {
    const ident = forumIdentifier(stub.number);
    if (target.kind === "forum-thread" && ident === target.id) return;
    mergeItem(
      results,
      {
        identifier: ident,
        kind: "forum-thread",
        title: stub.title,
        status: stub.state,
        url: `${origin}/forum/${ident}`,
        reasons: [reason],
        snippet,
        updatedAt: stub.lastActivityAt.toISOString(),
      },
      preferSnippet,
    );
  };

  for (const post of explicitLinks) {
    record(post, "relation", `linked to ${target.id}`);
  }
  for (const post of textPosts) {
    const snippet =
      extractMentionSnippet(post.title, target) ??
      extractMentionSnippet(post.body, target) ??
      (post.resolutionNote === null
        ? null
        : extractMentionSnippet(post.resolutionNote, target));
    if (snippet !== null) record(post, "mention", snippet, true);
  }
  for (const reply of matchingReplies) {
    const snippet = extractMentionSnippet(reply.body, target);
    if (snippet !== null) record(reply.post, "mention", snippet, true);
  }

  return [...results.values()]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export class Mentions {
  private readonly store: MentionsStore;
  private readonly origin: string;
  private readonly extraSources: readonly BacklinkSourceRunner[];
  private readonly timeoutMs: number;

  constructor(source: Database | MentionsStore, options: MentionsOptions = {}) {
    this.store =
      "findIssueRelations" in source
        ? source
        : createPrismaMentionsStore(source);
    this.origin = (options.publicOrigin ?? DEFAULT_TRACKER_ORIGIN).replace(
      /\/$/u,
      "",
    );
    const external: BacklinkSourceRunner[] = [];
    if (
      options.incidentsApiUrl !== undefined &&
      options.incidentsApiUrl !== ""
    ) {
      external.push(buildIncidentsHttpSource(options.incidentsApiUrl));
    }
    this.extraSources = [...external, ...(options.extraSources ?? [])];
    this.timeoutMs = options.timeoutMs ?? DEFAULT_BACKLINK_TIMEOUT_MS;
  }

  async byRef(input: {
    readonly ref: string;
    readonly limit: number;
  }): Promise<BacklinksResult> {
    const target = normalizeMentionRef(input.ref);
    if (target === null) {
      throw new TrackerError(
        "BAD_REQUEST",
        `"${input.ref}" is not a recognized entity reference`,
      );
    }
    const runners: BacklinkSourceRunner[] = [
      {
        source: "tracker-issues",
        fetch: (ref, limit) =>
          queryIssueBacklinks(this.store, ref, limit, this.origin),
      },
      {
        source: "tracker-forum",
        fetch: (ref, limit) =>
          queryForumBacklinks(this.store, ref, limit, this.origin),
      },
      ...this.extraSources,
    ];
    return aggregateBacklinkSources(
      target,
      runners,
      input.limit,
      this.timeoutMs,
    );
  }
}
