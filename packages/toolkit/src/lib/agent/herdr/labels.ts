import type { AgentInitiator } from "@shepherdjerred/agent-identity/schema";
import { nonEmpty } from "#lib/agent/identity-subagent.ts";

const TRACKER_ISSUE_PATTERN = /^[A-Z][A-Z0-9]*-[1-9]\d*$/u;
const MAX_TRACKER_ISSUE_LENGTH = 64;

function parsePinnedLabel(raw: string | undefined): boolean | undefined {
  const trimmed = nonEmpty(raw)?.toLowerCase();
  if (trimmed === "true" || trimmed === "1") return true;
  if (trimmed === "false" || trimmed === "0") return false;
  return undefined;
}

function parseStatusOverrideLabel(raw: string | undefined): string | undefined {
  const trimmed = nonEmpty(raw);
  if (trimmed === undefined) return undefined;
  const pipe = trimmed.indexOf("|");
  return nonEmpty(pipe === -1 ? trimmed : trimmed.slice(0, pipe));
}

function parseInitiatorLabel(
  raw: string | undefined,
): AgentInitiator | undefined {
  const trimmed = nonEmpty(raw)?.toLowerCase();
  if (trimmed === "human" || trimmed === "machine") return trimmed;
  return undefined;
}

function parseIssueLabel(raw: string | undefined): string | undefined {
  const trimmed = nonEmpty(raw);
  if (
    trimmed === undefined ||
    trimmed.length > MAX_TRACKER_ISSUE_LENGTH ||
    !TRACKER_ISSUE_PATTERN.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

export type HerdrLabelMetadataFields = {
  readonly herdrAgentName?: string;
  readonly herdrTask?: string;
  readonly herdrPinned?: boolean;
  readonly herdrStatusOverride?: string;
  readonly herdrInitiator?: AgentInitiator;
  readonly herdrOriginInitiator?: AgentInitiator;
  readonly herdrIssue?: string;
};

export function herdrLabelMetadataFields(
  labels: Readonly<Record<string, string>> | undefined,
): HerdrLabelMetadataFields {
  const herdrAgentName = nonEmpty(labels?.["herdr.agent-name"]);
  const herdrTask = nonEmpty(labels?.["agent.task"]);
  const herdrPinned = parsePinnedLabel(labels?.["herdr.pinned"]);
  const herdrStatusOverride = parseStatusOverrideLabel(
    labels?.["herdr.status-override"],
  );
  const herdrInitiator = parseInitiatorLabel(labels?.["agent.initiator"]);
  const herdrOriginInitiator = parseInitiatorLabel(labels?.["agent.origin"]);
  const herdrIssue = parseIssueLabel(labels?.["agent.issue"]);
  return {
    ...(herdrAgentName === undefined ? {} : { herdrAgentName }),
    ...(herdrTask === undefined ? {} : { herdrTask }),
    ...(herdrPinned === undefined ? {} : { herdrPinned }),
    ...(herdrStatusOverride === undefined ? {} : { herdrStatusOverride }),
    ...(herdrInitiator === undefined ? {} : { herdrInitiator }),
    ...(herdrOriginInitiator === undefined ? {} : { herdrOriginInitiator }),
    ...(herdrIssue === undefined ? {} : { herdrIssue }),
  };
}
