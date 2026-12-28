import {
  classifyPullRequestOwnership,
  toPullRequestOwnershipLink,
} from "@shepherdjerred/agent-identity/pr-ownership";
import {
  DEFAULT_MONOREPO_SLUG,
  normalizePullRequestRef,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type {
  AgentLinkSummary,
  AgentOwnership,
  AgentRecord,
  AgentUsageSummary,
  LinkWithAgent,
  ListAgentsOutput,
} from "@shepherdjerred/agents/contract";
import { machineGroupOf } from "@shepherdjerred/agents/format";
import type { GitHubOpenPr } from "@shepherdjerred/ops-model/facets.ts";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  mergeOwnershipAgentSummaries,
  toMergeQueueBatchInput,
} from "#shared/pr-ownership";
import type { AgentsGraphSearch } from "./api.ts";

export type GraphMode = NonNullable<AgentsGraphSearch["mode"]>;
export type GraphPull = {
  number: number;
  title: string;
  relationship: string;
  batch: MergeStatus | undefined;
  train: MergeTrainStatus | undefined;
};
export type GraphRow = {
  agent: AgentRecord;
  parent: AgentRecord | undefined;
  pulls: GraphPull[];
  pull: GraphPull | undefined;
};
export type CanvasProps = {
  readonly rows: readonly GraphRow[];
  readonly selected: GraphRow;
  readonly search: AgentsGraphSearch;
  readonly change: (next: AgentsGraphSearch) => void;
  readonly neighborhood: AgentOwnership | undefined;
  readonly usage: AgentUsageSummary | undefined;
  readonly waiting: boolean;
};
type GraphData = {
  fleet: ListAgentsOutput;
  neighborhood: AgentOwnership | undefined;
  links: readonly LinkWithAgent[];
  batches: readonly MergeStatus[];
  trains: readonly MergeTrainStatus[];
  open: readonly GitHubOpenPr[];
  search: AgentsGraphSearch;
};

function indexBatches(
  batches: readonly MergeStatus[],
  search: AgentsGraphSearch,
) {
  const byPr = new Map<number, MergeStatus>();
  for (const batch of batches) {
    for (const member of batch.members) {
      const previous = byPr.get(member.pr);
      if (
        !previous ||
        (previous.terminal && !batch.terminal) ||
        (previous.terminal === batch.terminal &&
          previous.updatedAt < batch.updatedAt)
      )
        byPr.set(member.pr, batch);
    }
  }
  const pinned = batches.find((batch) => batch.id === search.batch);
  if (
    pinned &&
    search.pr !== undefined &&
    pinned.members.some((m) => m.pr === search.pr)
  )
    byPr.set(search.pr, pinned);
  return byPr;
}

/** A registry link is evidence of involvement. Only the shared classifier can establish current ownership. */
function pullIndex(input: GraphData, agents: AgentRecord[]) {
  const batches = indexBatches(input.batches, input.search);
  const trains = new Map(input.trains.map((train) => [train.id, train]));
  const pulls = new Map<string, Map<number, GraphPull>>();
  function register(
    key: string,
    number: number,
    title: string,
    relationship: string,
  ) {
    const items = pulls.get(key) ?? new Map<number, GraphPull>();
    const batch = batches.get(number);
    items.set(number, {
      number,
      title,
      relationship,
      batch,
      train:
        batch?.trainId === undefined ? undefined : trains.get(batch.trainId),
    });
    pulls.set(key, items);
  }
  function linked(key: string, link: AgentLinkSummary) {
    if (
      link.kind !== "pr" ||
      link.status === "released" ||
      link.role === "unclaimed"
    )
      return;
    const ref = normalizePullRequestRef(link.refId);
    if (ref?.repo === DEFAULT_MONOREPO_SLUG)
      register(key, ref.number, link.title ?? ref.refId, "Registry link");
  }
  for (const agent of agents) {
    for (const link of input.fleet.topLinksByKey[agent.key] ?? [])
      linked(agent.key, link);
  }
  for (const link of input.links) linked(link.agent.key, link);
  for (const link of input.neighborhood?.links ?? [])
    linked(link.agentKey, link);
  const report = classifyPullRequestOwnership({
    openPrs: input.open,
    links: input.links.map((link) => toPullRequestOwnershipLink(link)),
    agents: mergeOwnershipAgentSummaries(agents, input.links),
    mergeBatches: input.batches.map((batch) => toMergeQueueBatchInput(batch)),
  });
  for (const entry of report.items) {
    if (entry.owner !== null)
      register(entry.owner.key, entry.pr.number, entry.pr.title, entry.reason);
  }
  return pulls;
}

function pullRank(pull: GraphPull) {
  if (!pull.batch) return 2;
  if (pull.batch.terminal) return 3;
  return pull.batch.needsAction ? 0 : 1;
}

export function buildGraphRows(input: GraphData): GraphRow[] {
  const { fleet, search, neighborhood } = input;
  const records = new Map(fleet.items.map((agent) => [agent.key, agent]));
  if (neighborhood) {
    for (const agent of [
      neighborhood.agent,
      ...neighborhood.children,
      neighborhood.root,
    ])
      records.set(agent.key, agent);
  }
  const agents = [...records.values()];
  const index = pullIndex(input, agents);
  return agents
    .map((agent) => {
      const pulls = [...(index.get(agent.key)?.values() ?? [])].toSorted(
        (a, b) => pullRank(a) - pullRank(b) || b.number - a.number,
      );
      const selectedPull =
        agent.key === search.agent || search.agent === undefined
          ? pulls.find((p) => p.number === search.pr)
          : undefined;
      return {
        agent,
        parent:
          agent.parentKey === null ? undefined : records.get(agent.parentKey),
        pulls,
        pull: selectedPull ?? pulls[0],
      };
    })
    .toSorted((a, b) => a.agent.key.localeCompare(b.agent.key));
}

export function groupRows(rows: readonly GraphRow[], mode: GraphMode) {
  const groups = new Map<string, GraphRow[]>();
  for (const row of rows) {
    const key =
      mode === "machines" || row.agent.parentKey === null
        ? "machine:" + machineGroupOf(row.agent)
        : "parent:" + row.agent.parentKey;
    const items = groups.get(key) ?? [];
    items.push(row);
    groups.set(key, items);
  }
  return [...groups.entries()].toSorted(([a], [b]) => a.localeCompare(b));
}

export function selectedRow(
  rows: readonly GraphRow[],
  search: AgentsGraphSearch,
) {
  return (
    rows.find((row) => row.agent.key === search.agent) ??
    rows.find(
      (row) => search.pr !== undefined && row.pull?.number === search.pr,
    ) ??
    rows.find((row) => row.pull?.batch !== undefined) ??
    rows.find((row) => row.pull !== undefined) ??
    rows[0]
  );
}
