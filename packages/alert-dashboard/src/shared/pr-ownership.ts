import { toOwnershipAgentSummary } from "@shepherdjerred/agent-identity/pr-ownership";
import type {
  MergeQueueBatchInput,
  OwnershipAgentSummary,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type {
  AgentRecord,
  LinkWithAgent,
} from "@shepherdjerred/agents/contract";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";

export function toMergeQueueBatchInput(
  batch: MergeStatus,
): MergeQueueBatchInput {
  return {
    id: batch.id,
    state: batch.state,
    trainId: batch.trainId ?? null,
    queuePosition: batch.queuePosition,
    needsAction: batch.needsAction,
    producer: batch.producer ?? null,
    reason: batch.reason,
    members: batch.members.map((member) => ({ pr: member.pr })),
  };
}

export function mergeOwnershipAgentSummaries(
  listed: readonly AgentRecord[],
  links: readonly LinkWithAgent[],
): OwnershipAgentSummary[] {
  const byKey = new Map<string, AgentRecord>();
  for (const agent of listed) byKey.set(agent.key, agent);
  for (const link of links) {
    if (!byKey.has(link.agent.key)) byKey.set(link.agent.key, link.agent);
  }
  return [...byKey.values()].map((agent) => toOwnershipAgentSummary(agent));
}
