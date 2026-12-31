import {
  classifyPullRequestOwnership,
  toPullRequestOwnershipLink,
} from "@shepherdjerred/agent-identity/pr-ownership";
import type {
  OpenPullRequestInput,
  OwnershipAgentSummary,
  PrOwnershipEntry,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type {
  AgentRecord,
  LinkWithAgent,
} from "@shepherdjerred/agents/contract";
import type { AppRouter } from "@shepherdjerred/agents/router";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";

import {
  mergeOwnershipAgentSummaries,
  toMergeQueueBatchInput,
} from "#shared/pr-ownership";

type PullMeta = {
  readonly title: string;
  readonly branch?: string | undefined;
  readonly authorLogin: string;
};

export type MergeBatchOwnerInfo = {
  readonly byPr?: ReadonlyMap<number, MergeBatchOwnerInfo>;
  readonly confidence?: PrOwnershipEntry["confidence"];
  readonly kind: "active" | "blocked" | "unowned";
  readonly label: string;
  readonly agentKey?: string | undefined;
  readonly detail?: string | undefined;
};

const mergeAgentsTrpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [httpBatchLink({ url: "/api/agents/trpc" })],
});

function buildSyntheticOpenPrs(
  activeBatches: readonly MergeStatus[],
  pulls: ReadonlyMap<number, PullMeta>,
): OpenPullRequestInput[] {
  const seen = new Set<number>();
  const openPrs: OpenPullRequestInput[] = [];
  for (const batch of activeBatches) {
    for (const member of batch.members) {
      if (seen.has(member.pr)) continue;
      seen.add(member.pr);
      const pull = pulls.get(member.pr);
      openPrs.push({
        number: member.pr,
        title: pull?.title ?? `PR #${String(member.pr)}`,
        url: `https://github.com/shepherdjerred/monorepo/pull/${String(member.pr)}`,
        authorLogin: pull?.authorLogin ?? "unknown",
        draft: false,
        branch: pull?.branch ?? `pr-${String(member.pr)}`,
        baseRefName: "main",
        updatedAt: batch.updatedAt,
      });
    }
  }
  return openPrs;
}

function formatActiveLabel(owner: OwnershipAgentSummary): string {
  const machine = owner.herdrCoreId ?? owner.hostname ?? owner.machineId;
  const space = owner.herdrSpaceName;
  if (space !== null && space.length > 0) {
    return machine !== null && machine.length > 0
      ? `${machine} / ${space}`
      : space;
  }
  return owner.key;
}

function formatBlockedLabel(owner: OwnershipAgentSummary): string {
  const space =
    owner.herdrSpaceName ??
    owner.herdrCoreId ??
    owner.hostname ??
    owner.machineId ??
    owner.key;
  return `${space} (blocked)`;
}

function orderedBatchPrNumbers(batch: MergeStatus): number[] {
  const primary = batch.affectedPr ?? batch.members.at(-1)?.pr;
  const numbers = batch.members.map((member) => member.pr);
  if (primary === undefined) return numbers;
  return [primary, ...numbers.filter((num) => num !== primary)];
}

function summarizeBatchOwner(
  batch: MergeStatus,
  byPr: ReadonlyMap<number, PrOwnershipEntry>,
): MergeBatchOwnerInfo {
  const entries = orderedBatchPrNumbers(batch).flatMap((pr) => {
    const entry = byPr.get(pr);
    return entry === undefined ? [] : [entry];
  });
  const blocked = entries.find(
    (entry) => entry.state === "owner_blocked" && entry.owner !== null,
  );
  if (blocked?.owner !== undefined && blocked.owner !== null) {
    return {
      kind: "blocked",
      label: formatBlockedLabel(blocked.owner),
      agentKey: blocked.owner.key,
      detail: `${blocked.reason} (${blocked.owner.key})`,
    };
  }
  const active = entries.find(
    (entry) => entry.state === "active" && entry.owner !== null,
  );
  if (active?.owner !== undefined && active.owner !== null) {
    return {
      kind: "active",
      label: formatActiveLabel(active.owner),
      agentKey: active.owner.key,
      detail: `${active.reason} (${active.owner.key})`,
    };
  }
  return {
    kind: "unowned",
    label: "Unowned (autopilot)",
    detail: batch.needsAction
      ? `Queued in ${batch.id} (needs action) with no live Herdr owner`
      : `Queued in ${batch.id} with no live Herdr owner`,
  };
}

export function resolveMergeBatchOwners(input: {
  readonly batches: readonly MergeStatus[];
  readonly pulls: ReadonlyMap<number, PullMeta>;
  readonly agents: readonly AgentRecord[];
  readonly links: readonly LinkWithAgent[];
}): ReadonlyMap<string, MergeBatchOwnerInfo> {
  const activeBatches = input.batches.filter((batch) => !batch.terminal);
  if (activeBatches.length === 0) return new Map();

  const report = classifyPullRequestOwnership({
    openPrs: buildSyntheticOpenPrs(activeBatches, input.pulls),
    links: input.links.map((link) => toPullRequestOwnershipLink(link)),
    agents: mergeOwnershipAgentSummaries(input.agents, input.links),
    mergeBatches: activeBatches.map((batch) => toMergeQueueBatchInput(batch)),
  });
  const byPr = new Map<number, PrOwnershipEntry>(
    report.items.map((entry) => [entry.pr.number, entry]),
  );

  const owners = new Map<string, MergeBatchOwnerInfo>();
  for (const batch of activeBatches) {
    const individual = new Map<number, MergeBatchOwnerInfo>();
    for (const member of batch.members) {
      const entry = byPr.get(member.pr);
      if (entry)
        individual.set(member.pr, {
          ...summarizeBatchOwner(batch, new Map([[member.pr, entry]])),
          confidence: entry.confidence,
        });
    }
    owners.set(batch.id, {
      ...summarizeBatchOwner(batch, byPr),
      byPr: individual,
    });
  }
  return owners;
}

export async function readHubMergeBatchOwners(
  batches: readonly MergeStatus[],
  pulls: ReadonlyMap<number, PullMeta>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, MergeBatchOwnerInfo> | null> {
  if (!batches.some((batch) => !batch.terminal)) return new Map();
  try {
    const [agentsResult, linksResult] = await Promise.all([
      mergeAgentsTrpcClient.agents.list.query({ limit: 200 }, { signal }),
      mergeAgentsTrpcClient.links.byKind.query(
        { kind: "pr", limit: 500 },
        { signal },
      ),
    ]);
    return resolveMergeBatchOwners({
      batches,
      pulls,
      agents: agentsResult.items,
      links: linksResult.items,
    });
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    // Degrade silently when Agents is unavailable so /merge never breaks.
    return null;
  }
}
