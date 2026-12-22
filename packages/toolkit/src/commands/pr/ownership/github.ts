import { z } from "zod";
import type { PrOrphan } from "@shepherdjerred/agent-identity/ownership-contract";
import { buildAgentClusterIndex } from "@shepherdjerred/agent-identity/pr-ownership-clusters";
import {
  DEFAULT_MONOREPO_SLUG,
  normalizePullRequestRef,
  type OpenPullRequest,
  type OwnershipAgentSummary,
  type PrOwnershipReport,
  type PullRequestOwnershipLink,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import {
  MONOREPO_REPOSITORY,
  orphanPullRequestWarning,
} from "#lib/agent/orphans.ts";
import { runGhCommand } from "#lib/github/client.ts";

export const DEFAULT_GITHUB_OWNER = "shepherdjerred";

export const OPEN_MONOREPO_PR_DETAIL_ARGS = [
  "pr",
  "list",
  "--state",
  "open",
  "--limit",
  "500",
  "--json",
  "number,title,url,author,isDraft,headRefName,baseRefName,mergeable,statusCheckRollup,labels,updatedAt",
] as const;

export const ALL_OWNER_OPEN_PR_SEARCH_ARGS = [
  "search",
  "prs",
  `--owner=${DEFAULT_GITHUB_OWNER}`,
  "--state=open",
  "--limit=200",
  "--json",
  "number,title,url,author,isDraft,labels,repository,updatedAt",
] as const;

const GhAuthorSchema = z
  .looseObject({
    login: z.string().optional(),
    is_bot: z.boolean().optional(),
  })
  .nullish();

const GhLabelSchema = z.looseObject({ name: z.string() });

const GhStatusCheckItemSchema = z.looseObject({
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  state: z.string().nullish(),
});

const GhDetailedPrSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  author: GhAuthorSchema,
  isDraft: z.boolean().default(false),
  headRefName: z.string().default(""),
  baseRefName: z.string().default("main"),
  mergeable: z.string().nullish(),
  statusCheckRollup: z.array(GhStatusCheckItemSchema).nullish(),
  labels: z.array(GhLabelSchema).default([]),
  updatedAt: z.string(),
});

const GhSearchPrSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  author: GhAuthorSchema,
  isDraft: z.boolean().default(false),
  labels: z.array(GhLabelSchema).default([]),
  repository: z.looseObject({ nameWithOwner: z.string().optional() }).nullish(),
  updatedAt: z.string(),
});

const FAILING_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

const PENDING_STATUSES = new Set([
  "QUEUED",
  "IN_PROGRESS",
  "PENDING",
  "WAITING",
  "REQUESTED",
]);

export type DetailedOpenPullRequestLookup =
  | { readonly ok: true; readonly prs: readonly OpenPullRequest[] }
  | { readonly ok: false; readonly warning: string };

export type DetailedPullRequestRunner = (
  args: readonly string[],
  repo?: string,
) => Promise<{
  readonly success: boolean;
  readonly data?: readonly unknown[] | undefined;
  readonly error?: string | undefined;
}>;

function isBotLogin(login: string, isBotFlag: boolean | undefined): boolean {
  if (isBotFlag === true) return true;
  const lower = login.toLowerCase();
  return lower.endsWith("[bot]") || lower.startsWith("app/");
}

function isFailingCheckItem(
  item: z.infer<typeof GhStatusCheckItemSchema>,
): boolean {
  const conclusion = item.conclusion?.toUpperCase() ?? "";
  const state = item.state?.toUpperCase() ?? "";
  return (
    FAILING_CONCLUSIONS.has(conclusion) ||
    state === "FAILURE" ||
    state === "ERROR"
  );
}

function isPendingCheckItem(
  item: z.infer<typeof GhStatusCheckItemSchema>,
): boolean {
  const status = item.status?.toUpperCase() ?? "";
  const state = item.state?.toUpperCase() ?? "";
  const hasConclusion =
    item.conclusion !== null &&
    item.conclusion !== undefined &&
    item.conclusion.length > 0;
  return (
    PENDING_STATUSES.has(status) ||
    state === "PENDING" ||
    (state.length === 0 && !hasConclusion)
  );
}

export function summarizeStatusCheckRollup(
  rollup: readonly z.infer<typeof GhStatusCheckItemSchema>[] | null | undefined,
): "FAILING" | "PENDING" | "PASSING" | null {
  if (rollup === null || rollup === undefined || rollup.length === 0) {
    return null;
  }
  if (rollup.some((item) => isFailingCheckItem(item))) return "FAILING";
  if (rollup.some((item) => isPendingCheckItem(item))) return "PENDING";
  return "PASSING";
}

function normalizeDetailedPr(
  raw: z.infer<typeof GhDetailedPrSchema>,
  repo: string,
): OpenPullRequest {
  const authorLogin = raw.author?.login ?? "unknown";
  const trimmedMergeable = raw.mergeable?.trim() ?? "";
  return {
    repo: repo.toLowerCase(),
    number: raw.number,
    title: raw.title,
    url: raw.url,
    authorLogin,
    isBot: isBotLogin(authorLogin, raw.author?.is_bot),
    draft: raw.isDraft,
    branch: raw.headRefName,
    baseRefName: raw.baseRefName,
    mergeable: trimmedMergeable.length > 0 ? trimmedMergeable : null,
    checks: summarizeStatusCheckRollup(raw.statusCheckRollup),
    labels: raw.labels.map((label) => label.name),
    updatedAt: raw.updatedAt,
  };
}

function normalizeSearchPr(
  raw: z.infer<typeof GhSearchPrSchema>,
): OpenPullRequest | null {
  const repoFromField = raw.repository?.nameWithOwner?.trim().toLowerCase();
  const repo =
    repoFromField !== undefined && repoFromField.length > 0
      ? repoFromField
      : normalizePullRequestRef(raw.url)?.repo;
  if (repo === undefined) return null;
  const authorLogin = raw.author?.login ?? "unknown";
  return {
    repo,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    authorLogin,
    isBot: isBotLogin(authorLogin, raw.author?.is_bot),
    draft: raw.isDraft,
    branch: "",
    baseRefName: "main",
    mergeable: null,
    checks: null,
    labels: raw.labels.map((label) => label.name),
    updatedAt: raw.updatedAt,
  };
}

async function runUnknownGhList(
  args: readonly string[],
  repo?: string,
): Promise<{
  readonly success: boolean;
  readonly data?: readonly unknown[] | undefined;
  readonly error?: string | undefined;
}> {
  const result = await runGhCommand([...args], z.array(z.unknown()), repo);
  return {
    success: result.success,
    ...(result.data === undefined ? {} : { data: result.data }),
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}

export async function listOpenMonorepoPullRequestsDetailed(
  run: DetailedPullRequestRunner = runUnknownGhList,
  repo: string = MONOREPO_REPOSITORY,
): Promise<DetailedOpenPullRequestLookup> {
  try {
    const result = await run(OPEN_MONOREPO_PR_DETAIL_ARGS, repo);
    if (!result.success || result.data === undefined) {
      return {
        ok: false,
        warning: orphanPullRequestWarning(
          result.error ?? "gh returned no pull request list",
        ),
      };
    }
    const parsed = z.array(GhDetailedPrSchema).safeParse(result.data);
    if (!parsed.success) {
      return {
        ok: false,
        warning: orphanPullRequestWarning(parsed.error.message),
      };
    }
    return {
      ok: true,
      prs: parsed.data.map((item) => normalizeDetailedPr(item, repo)),
    };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, warning: orphanPullRequestWarning(detail) };
  }
}

export async function listAllOwnerOpenPullRequests(
  run: DetailedPullRequestRunner = runUnknownGhList,
): Promise<DetailedOpenPullRequestLookup> {
  try {
    const result = await run(ALL_OWNER_OPEN_PR_SEARCH_ARGS);
    if (!result.success || result.data === undefined) {
      return {
        ok: false,
        warning: `gh search prs failed: ${result.error ?? "gh returned no results"}`,
      };
    }
    const parsed = z.array(GhSearchPrSchema).safeParse(result.data);
    if (!parsed.success) {
      return {
        ok: false,
        warning: `gh search prs schema error: ${parsed.error.message}`,
      };
    }
    const prs = parsed.data
      .map((item) => normalizeSearchPr(item))
      .filter((item) => item !== null);
    return { ok: true, prs };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, warning: `gh search prs failed: ${detail}` };
  }
}

function indexLinksByCanonicalRef(
  links: readonly PullRequestOwnershipLink[],
): Map<string, PullRequestOwnershipLink[]> {
  const byRef = new Map<string, PullRequestOwnershipLink[]>();
  for (const link of links) {
    const refId = normalizePullRequestRef(
      link.refId,
      DEFAULT_MONOREPO_SLUG,
    )?.refId;
    if (refId === undefined) continue;
    const bucket = byRef.get(refId);
    if (bucket === undefined) byRef.set(refId, [link]);
    else bucket.push(link);
  }
  return byRef;
}

function toPrOrphanEntry(
  entry: PrOwnershipReport["items"][number],
  matchingLinks: readonly PullRequestOwnershipLink[],
  clusters: ReturnType<typeof buildAgentClusterIndex<OwnershipAgentSummary>>,
): PrOrphan {
  const agentKeys = new Set<string>();
  const rootKeys = new Set<string>();
  if (entry.owner !== null) agentKeys.add(entry.owner.key);
  if (entry.root !== null) rootKeys.add(entry.root.key);
  for (const link of matchingLinks) {
    agentKeys.add(link.agentKey);
    rootKeys.add(clusters.rootPrimaryOf(link.agentKey)?.key ?? link.agentKey);
  }
  return {
    refId: entry.refId,
    title: entry.pr.title,
    url: entry.pr.url,
    status: entry.state,
    agentKeys: [...agentKeys],
    rootKeys: [...rootKeys],
  };
}

/**
 * Projects non-active, non-exempt entries from `classifyPullRequestOwnership`
 * into the `PrOrphan` schema used by `toolkit agent orphans --kind pr`.
 */
export function prOwnershipReportToOrphans(
  report: PrOwnershipReport,
  links: readonly PullRequestOwnershipLink[],
  agents: readonly OwnershipAgentSummary[],
  limit?: number,
): PrOrphan[] {
  const clusters = buildAgentClusterIndex(agents);
  const linksByRef = indexLinksByCanonicalRef(links);
  const items = report.items
    .filter((entry) => entry.state !== "active" && entry.state !== "exempt")
    .map((entry) =>
      toPrOrphanEntry(entry, linksByRef.get(entry.refId) ?? [], clusters),
    );
  return limit === undefined ? items : items.slice(0, limit);
}
