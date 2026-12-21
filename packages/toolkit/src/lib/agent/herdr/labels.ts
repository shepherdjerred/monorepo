import { nonEmpty } from "#lib/agent/identity-subagent.ts";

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

export function herdrLabelMetadataFields(
  labels: Readonly<Record<string, string>> | undefined,
): {
  readonly herdrAgentName?: string;
  readonly herdrTask?: string;
  readonly herdrPinned?: boolean;
  readonly herdrStatusOverride?: string;
} {
  const herdrAgentName = nonEmpty(labels?.["herdr.agent-name"]);
  const herdrTask = nonEmpty(labels?.["agent.task"]);
  const herdrPinned = parsePinnedLabel(labels?.["herdr.pinned"]);
  const herdrStatusOverride = parseStatusOverrideLabel(
    labels?.["herdr.status-override"],
  );
  return {
    ...(herdrAgentName === undefined ? {} : { herdrAgentName }),
    ...(herdrTask === undefined ? {} : { herdrTask }),
    ...(herdrPinned === undefined ? {} : { herdrPinned }),
    ...(herdrStatusOverride === undefined ? {} : { herdrStatusOverride }),
  };
}
