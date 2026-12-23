import {
  classifyPullRequestOwnership,
  toOwnershipAgentSummary,
  toPullRequestOwnershipLink,
} from "@shepherdjerred/agent-identity/pr-ownership";
import {
  DEFAULT_IDLE_STALE_HOURS,
  DEFAULT_MONOREPO_SLUG,
  type MergeQueueBatchInput,
  type OpenPullRequest,
  type PrOwnershipCounts,
  type PrOwnershipEntry,
  type PrOwnershipState,
  type WorktreeBranchInput,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import { renderTable } from "#commands/agent-format.ts";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  HerdrClient,
  type HerdrLocation,
  type HerdrTerminal,
} from "#lib/agent/herdr.ts";
import {
  listAllOwnerOpenPullRequests,
  listOpenMonorepoPullRequestsDetailed,
  type DetailedOpenPullRequestLookup,
} from "./github.ts";
import { MergeClient } from "#lib/merge/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import {
  overlayLiveHerdrTerminals,
  suggestCandidateAgents,
  type PrOwnershipCandidate,
} from "./candidates.ts";

export type PrOwnershipItemWithSuggestions = PrOwnershipEntry & {
  readonly suggestions: readonly PrOwnershipCandidate[];
};

export type PrOrphansSnapshot = {
  readonly items: readonly PrOwnershipItemWithSuggestions[];
  readonly counts: PrOwnershipCounts;
  readonly warnings: readonly string[];
  readonly hasUrgentOrphans: boolean;
};

export type PrOrphansOptions = {
  readonly allRepos: boolean;
  readonly includeExempt: boolean;
  readonly failOnOrphan: boolean;
  readonly staleHours?: number | undefined;
  readonly json: boolean;
  readonly agentsUrl?: string | undefined;
  readonly hubUrl?: string | undefined;
};

export type PrOrphansAgentsPort = Pick<
  AgentsClient,
  "list" | "listLinksByKind" | "listWorktrees"
>;

export type PrOrphansDeps = {
  readonly listMonorepoPrs?:
    | (() => Promise<DetailedOpenPullRequestLookup>)
    | undefined;
  readonly listAllOwnerPrs?:
    | (() => Promise<DetailedOpenPullRequestLookup>)
    | undefined;
  readonly openAgentsClient?:
    | ((baseUrl: string | undefined) => Promise<PrOrphansAgentsPort>)
    | undefined;
  readonly listMergeBatches?:
    | ((hubUrl: string | undefined) => Promise<readonly MergeQueueBatchInput[]>)
    | undefined;
  readonly herdr?: Pick<HerdrClient, "list" | "locations"> | null | undefined;
  readonly now?: (() => Date) | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly stderr?: ((line: string) => void) | undefined;
};

export async function fetchMergeQueueBatches(
  hubUrl?: string,
  timeoutMs = 10_000,
): Promise<MergeQueueBatchInput[]> {
  let base = hubUrl;
  if (base === undefined) {
    const config = await loadToolkitConfig();
    base = await config.value("opsDashboardUrl");
  }
  const client = new MergeClient(base);
  const listed = await client.list(false, AbortSignal.timeout(timeoutMs));
  return listed.items.map((batch) => ({
    id: batch.id,
    state: batch.state,
    trainId: batch.trainId ?? null,
    queuePosition: batch.queuePosition,
    needsAction: batch.needsAction,
    producer: null,
    reason: batch.reason,
    members: batch.members.map((member) => ({ pr: member.pr })),
  }));
}

export async function loadRegistryOwnershipInputs(
  agentsClient: PrOrphansAgentsPort,
) {
  const [agentsPage, linksPage, worktreesPage] = await Promise.all([
    agentsClient.list({ limit: 200 }),
    agentsClient.listLinksByKind({ kind: "pr", limit: 500 }),
    agentsClient.listWorktrees({ includeRemoved: false, limit: 200 }),
  ]);
  const agents = agentsPage.items.map((agent) =>
    toOwnershipAgentSummary(agent),
  );
  const links = linksPage.items.map((link) => toPullRequestOwnershipLink(link));
  const worktrees: WorktreeBranchInput[] = worktreesPage.items.flatMap((wt) =>
    wt.agentKey === undefined
      ? []
      : [{ agentKey: wt.agentKey, branch: wt.branch, status: wt.status }],
  );
  return { agents, links, worktrees, rawWorktrees: worktreesPage.items };
}

async function fetchLiveHerdrOverlay(
  herdr: Pick<HerdrClient, "list" | "locations"> | null | undefined,
): Promise<{
  readonly terminals: readonly HerdrTerminal[];
  readonly locations: ReadonlyMap<string, HerdrLocation>;
}> {
  if (herdr === null) return { terminals: [], locations: new Map() };
  const client = herdr ?? new HerdrClient();
  try {
    const [listed, locations] = await Promise.all([
      client.list(),
      client.locations().catch(() => new Map<string, HerdrLocation>()),
    ]);
    return { terminals: listed.terminals, locations };
  } catch {
    return { terminals: [], locations: new Map() };
  }
}

async function collectOpenPrs(
  allRepos: boolean,
  deps: PrOrphansDeps,
  warnings: string[],
): Promise<OpenPullRequest[]> {
  const monoLookup = await (
    deps.listMonorepoPrs ?? listOpenMonorepoPullRequestsDetailed
  )();
  if (!monoLookup.ok) {
    throw new Error(monoLookup.warning);
  }
  const byKey = new Map<string, OpenPullRequest>();
  for (const pr of monoLookup.prs) {
    byKey.set(`${pr.repo.toLowerCase()}#${String(pr.number)}`, pr);
  }
  if (!allRepos) return [...byKey.values()];

  const extraLookup = await (
    deps.listAllOwnerPrs ?? listAllOwnerOpenPullRequests
  )();
  if (!extraLookup.ok) {
    warnings.push(extraLookup.warning);
    return [...byKey.values()];
  }
  for (const pr of extraLookup.prs) {
    const key = `${pr.repo.toLowerCase()}#${String(pr.number)}`;
    if (!byKey.has(key)) byKey.set(key, pr);
  }
  return [...byKey.values()];
}

export async function fetchPrOwnershipSnapshot(
  options: Pick<
    PrOrphansOptions,
    "allRepos" | "includeExempt" | "staleHours" | "agentsUrl" | "hubUrl"
  >,
  deps: PrOrphansDeps = {},
): Promise<PrOrphansSnapshot> {
  const warnings: string[] = [];
  const now = (deps.now ?? (() => new Date()))();
  const openAgents =
    deps.openAgentsClient ??
    ((baseUrl) => createAgentsClient({ baseUrl, timeoutMs: 10_000 }));
  const readMerge = deps.listMergeBatches ?? fetchMergeQueueBatches;

  const readMergeSafe = async (): Promise<readonly MergeQueueBatchInput[]> => {
    try {
      return await readMerge(options.hubUrl);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      warnings.push(
        `Hub Merge unreachable (${detail}); continuing without merge queue status.`,
      );
      return [];
    }
  };

  const [openPrs, agentsClient, mergeBatches, liveHerdr] = await Promise.all([
    collectOpenPrs(options.allRepos, deps, warnings),
    openAgents(options.agentsUrl),
    readMergeSafe(),
    fetchLiveHerdrOverlay(deps.herdr),
  ]);

  const registry = await loadRegistryOwnershipInputs(agentsClient);
  const agents = overlayLiveHerdrTerminals({
    agents: registry.agents,
    terminals: liveHerdr.terminals,
    locations: liveHerdr.locations,
    now,
  });

  const report = classifyPullRequestOwnership({
    openPrs,
    links: registry.links,
    agents,
    mergeBatches,
    worktrees: registry.worktrees,
    now,
    idleStaleHours: options.staleHours ?? DEFAULT_IDLE_STALE_HOURS,
  });

  const enriched: PrOwnershipItemWithSuggestions[] = report.items.map(
    (entry) => ({
      ...entry,
      suggestions: suggestCandidateAgents(entry, agents, registry.rawWorktrees),
    }),
  );

  const visibleItems = options.includeExempt
    ? enriched
    : enriched.filter((item) => item.state !== "exempt");

  const hasUrgentOrphans =
    report.counts.orphan > 0 ||
    report.items.some(
      (item) => item.state === "queue_autopilot" && item.actionUrgent,
    );

  return {
    items: visibleItems,
    counts: report.counts,
    warnings,
    hasUrgentOrphans,
  };
}

const SECTION_LABELS: readonly (readonly [PrOwnershipState, string])[] = [
  ["orphan", "Orphans"],
  ["queue_autopilot", "Queue autopilot"],
  ["owner_blocked", "Owner blocked"],
  ["active", "Active"],
  ["exempt", "Exempt"],
];

function truncate(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : `${text.slice(0, maxLen - 1)}…`;
}

function prLabel(entry: PrOwnershipEntry): string {
  return entry.pr.repo.toLowerCase() === DEFAULT_MONOREPO_SLUG
    ? `#${String(entry.pr.number)}`
    : entry.refId;
}

function prSignals(entry: PrOwnershipEntry): string {
  const parts: string[] = [];
  if (entry.pr.draft) parts.push("draft");
  if (entry.pr.checks !== null) parts.push(entry.pr.checks.toLowerCase());
  if (entry.pr.mergeable?.toUpperCase() === "CONFLICTING") {
    parts.push("conflict");
  }
  return parts.length === 0 ? "-" : parts.join(",");
}

function formatSuggestion(item: PrOwnershipItemWithSuggestions): string {
  const top = item.suggestions[0];
  if (top === undefined) return "-";
  const where = top.hcAddress ?? top.hcTerminal ?? top.key;
  const space = top.herdrSpaceName === null ? "" : ` (${top.herdrSpaceName})`;
  return `${where}${space} [${top.status}]`;
}

function formatOwnerOrBatch(item: PrOwnershipItemWithSuggestions): string {
  if (item.root !== null) {
    const addr = item.root.hcAddress ?? item.root.hcTerminal;
    return addr === null
      ? `${item.root.key} (${item.root.status})`
      : `${addr} · ${item.root.key} (${item.root.status})`;
  }
  if (item.mergeBatch !== null) {
    const pos =
      item.mergeBatch.queuePosition === null
        ? ""
        : ` #${String(item.mergeBatch.queuePosition)}`;
    return `${item.mergeBatch.id} (${item.mergeBatch.state}${pos})`;
  }
  return item.reason;
}

export function formatPrOwnershipSnapshot(
  snapshot: PrOrphansSnapshot,
  includeExempt: boolean,
): string {
  const { counts } = snapshot;
  const header = `PR Ownership: ${String(counts.total)} open (${String(counts.orphan)} orphan, ${String(counts.queue_autopilot)} queue autopilot, ${String(counts.owner_blocked)} owner blocked, ${String(counts.active)} active, ${String(counts.exempt)} exempt)`;
  if (snapshot.items.length === 0) {
    return `${header}\nNo matching open PRs.`;
  }
  const sections: string[] = [header];
  for (const [state, label] of SECTION_LABELS) {
    if (state === "exempt" && !includeExempt) continue;
    const rows = snapshot.items.filter((item) => item.state === state);
    if (rows.length === 0) continue;
    const needsSuggestion = state === "orphan" || state === "queue_autopilot";
    const headers = needsSuggestion
      ? ["PR", "TITLE", "BRANCH", "SIGNALS", "DETAIL", "SUGGESTED OWNER"]
      : ["PR", "TITLE", "BRANCH", "SIGNALS", "OWNER / DETAIL"];
    const table = renderTable([
      headers,
      ...rows.map((item) => {
        const base = [
          prLabel(item),
          truncate(item.pr.title, 48),
          truncate(item.pr.branch || "-", 28),
          prSignals(item),
          truncate(formatOwnerOrBatch(item), 48),
        ];
        return needsSuggestion ? [...base, formatSuggestion(item)] : base;
      }),
    ]);
    sections.push(`\n${label} (${String(rows.length)}):\n${table}`);
  }
  return sections.join("\n");
}

export async function prOrphansCommand(
  options: PrOrphansOptions,
  deps: PrOrphansDeps = {},
): Promise<PrOrphansSnapshot> {
  const snapshot = await fetchPrOwnershipSnapshot(options, deps);
  const out = deps.stdout ?? console.log;
  const err = deps.stderr ?? console.error;
  for (const warning of snapshot.warnings) {
    err(`toolkit: warning: ${warning}`);
  }
  if (options.json) {
    out(JSON.stringify(snapshot, null, 2));
  } else {
    out(formatPrOwnershipSnapshot(snapshot, options.includeExempt));
  }
  if (options.failOnOrphan && snapshot.hasUrgentOrphans) {
    process.exitCode = 1;
  }
  return snapshot;
}
