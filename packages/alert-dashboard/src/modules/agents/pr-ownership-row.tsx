import type {
  MergeQueueBatch,
  OwnershipAgentSummary,
  PrOwnershipEntry,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import {
  AGENT_STATUS_LABEL,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import { Chip, RelativeTime } from "@shepherdjerred/console-ui";
import { Link } from "@tanstack/react-router";

import { CopyCommandButton } from "./copy-command-button.tsx";

function isLiveCandidate(
  agent: OwnershipAgentSummary,
  excludeKey: string | null,
): boolean {
  if (agent.key === excludeKey) return false;
  return agent.status === "active" || agent.status === "idle";
}

function compareHandoffCandidates(
  left: OwnershipAgentSummary,
  right: OwnershipAgentSummary,
): number {
  const leftRoot = left.parentKey === null ? 0 : 1;
  const rightRoot = right.parentKey === null ? 0 : 1;
  if (leftRoot !== rightRoot) return leftRoot - rightRoot;
  const leftAddr = (left.hcAddress?.length ?? 0) > 0 ? 0 : 1;
  const rightAddr = (right.hcAddress?.length ?? 0) > 0 ? 0 : 1;
  if (leftAddr !== rightAddr) return leftAddr - rightAddr;
  const leftActive = left.status === "active" ? 0 : 1;
  const rightActive = right.status === "active" ? 0 : 1;
  if (leftActive !== rightActive) return leftActive - rightActive;
  return right.lastHeartbeatAt.localeCompare(left.lastHeartbeatAt);
}

function pickHandoffTarget(
  agents: readonly OwnershipAgentSummary[],
  excludeKey: string | null,
): string | null {
  const candidates = agents
    .filter((agent) => isLiveCandidate(agent, excludeKey))
    .toSorted(compareHandoffCandidates);
  const chosen = candidates[0];
  if (chosen === undefined) return null;
  const addr = chosen.hcAddress?.trim();
  return addr !== undefined && addr.length > 0 ? addr : chosen.key;
}

function buildPrCommand(
  entry: PrOwnershipEntry,
  agents: readonly OwnershipAgentSummary[],
): { readonly command: string; readonly ariaLabel: string } {
  const num = String(entry.pr.number);
  const target = pickHandoffTarget(agents, entry.owner?.key ?? null);
  if (target === null) {
    return {
      command: `toolkit pr claim ${num}`,
      ariaLabel: `Copy claim command for PR #${num}`,
    };
  }
  return {
    command: `toolkit pr handoff ${num} --to ${target}`,
    ariaLabel: `Copy handoff command for PR #${num}`,
  };
}

function formatOwnerLocation(owner: OwnershipAgentSummary): string | null {
  const machine = owner.herdrCoreId ?? owner.hostname ?? owner.machineId;
  const parts = [machine, owner.herdrSpaceName].flatMap((part) =>
    part !== null && part.length > 0 ? [part] : [],
  );
  return parts.length === 0 ? null : parts.join(" / ");
}

function PrBatchChip({
  batch,
}: {
  readonly batch: MergeQueueBatch;
}): React.JSX.Element {
  const label =
    batch.trainId === null ? batch.id : `${batch.id} · ${batch.trainId}`;
  const attention = batch.needsAction || batch.state === "needs-action";
  return (
    <Chip
      severity={attention ? "error" : "info"}
      label={label}
      value={attention ? "needs action" : batch.state}
    />
  );
}

function PrStatusChips({
  entry,
}: {
  readonly entry: PrOwnershipEntry;
}): React.JSX.Element {
  const mergeable = entry.pr.mergeable?.toUpperCase() ?? "";
  const checks = entry.pr.checks?.toUpperCase() ?? "";
  const isConflicting = mergeable === "CONFLICTING" || mergeable === "DIRTY";
  const isFailing =
    checks === "FAILING" || checks === "FAILURE" || checks === "ERROR";

  return (
    <div className="hub-agents-chips">
      {entry.pr.draft ? <Chip>Draft</Chip> : null}
      {isConflicting ? <Chip severity="error">Conflicting</Chip> : null}
      {isFailing ? <Chip severity="error">CI failing</Chip> : null}
      {entry.mergeBatch === null ? null : (
        <PrBatchChip batch={entry.mergeBatch} />
      )}
      {entry.exemptReason === null ? null : <Chip>{entry.exemptReason}</Chip>}
    </div>
  );
}

function PrOwnerChips({
  entry,
}: {
  readonly entry: PrOwnershipEntry;
}): React.JSX.Element | null {
  if (entry.owner === null) return null;
  const status = entry.root?.status ?? entry.owner.status;
  const location = formatOwnerLocation(entry.owner);

  return (
    <div className="hub-agents-chips">
      <Link
        to="/agents/$key"
        params={{ key: entry.owner.key }}
        search={{ tab: "overview" }}
        className="hub-agents-inline-link hub-agents-key"
      >
        {entry.owner.key}
      </Link>
      {location === null ? null : <Chip>{location}</Chip>}
      <Chip severity={statusSeverity(status)}>
        {AGENT_STATUS_LABEL[status]}
      </Chip>
    </div>
  );
}

export function PrOwnershipRow({
  entry,
  agents,
  showCommand,
}: {
  readonly entry: PrOwnershipEntry;
  readonly agents: readonly OwnershipAgentSummary[];
  readonly showCommand: boolean;
}): React.JSX.Element {
  const command = showCommand ? buildPrCommand(entry, agents) : null;

  return (
    <li className="hub-agents-row">
      <div className="hub-agents-row-head">
        <div className="hub-agents-identity">
          <a
            href={entry.pr.url}
            target="_blank"
            rel="noreferrer"
            className="hub-agents-link"
          >
            {`#${String(entry.pr.number)} ${entry.pr.title}`}
          </a>
        </div>
        <PrStatusChips entry={entry} />
      </div>
      <div className="hub-agents-row-head">
        <div className="hub-agents-chips">
          <span className="hub-agents-muted">{entry.reason}</span>
          <span className="hub-agents-muted">
            Updated <RelativeTime value={entry.pr.updatedAt} />
          </span>
          <code className="hub-agents-key">{entry.pr.branch}</code>
          <PrOwnerChips entry={entry} />
        </div>
        {command === null ? null : (
          <CopyCommandButton
            command={command.command}
            ariaLabel={command.ariaLabel}
          />
        )}
      </div>
    </li>
  );
}
