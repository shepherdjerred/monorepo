import {
  AGENT_KEY_PATTERN,
  CoreId,
  TerminalId,
  type ParsedAgentTarget,
} from "#shared/contract.ts";

const FORUM_PATTERN = /^FM-(\d+)$/iu;
const INCIDENT_PATTERN = /^INC-(\d+)$/iu;
const TRACKER_ISSUE_PATTERN = /^([A-Z]{2,8})-(\d+)$/u;
const REPO_PR_PATTERN = /^([\w.-]+\/[\w.-]+)#(\d+)$/u;
const SHORT_PR_PATTERN = /^#(\d+)$/u;
const HC_URI_PATTERN = /^hc:\/\/([^/\s]+)(?:\/([^/\s]+))?(?:\/.*)?$/iu;
const CORE_TERMINAL_PATTERN = /^([\w-]{1,128})\/(t[a-z0-9]{1,20})$/u;
const WORKTREE_PATTERN = /^([\w.-]+):(\/.*)$/u;

function parseTrackerOrOpsRef(trimmed: string): ParsedAgentTarget | null {
  const forumMatch = FORUM_PATTERN.exec(trimmed);
  if (forumMatch?.[1] !== undefined) {
    return { kind: "forum_post", refId: `FM-${forumMatch[1]}` };
  }
  const incidentMatch = INCIDENT_PATTERN.exec(trimmed);
  if (incidentMatch?.[1] !== undefined) {
    return { kind: "incident", refId: `INC-${incidentMatch[1]}` };
  }
  const issueMatch = TRACKER_ISSUE_PATTERN.exec(trimmed.toUpperCase());
  if (issueMatch?.[1] !== undefined && issueMatch[2] !== undefined) {
    return {
      kind: "tracker_issue",
      refId: `${issueMatch[1]}-${issueMatch[2]}`,
    };
  }
  return null;
}

function parsePrTarget(trimmed: string): ParsedAgentTarget | null {
  const repoPrMatch = REPO_PR_PATTERN.exec(trimmed);
  if (repoPrMatch?.[1] !== undefined && repoPrMatch[2] !== undefined) {
    const prNumber = Number(repoPrMatch[2]);
    if (Number.isSafeInteger(prNumber) && prNumber > 0) {
      return {
        kind: "pr",
        refId: `${repoPrMatch[1]}#${String(prNumber)}`,
        repo: repoPrMatch[1],
        prNumber,
      };
    }
  }
  const shortPrMatch = SHORT_PR_PATTERN.exec(trimmed);
  if (shortPrMatch?.[1] !== undefined) {
    const prNumber = Number(shortPrMatch[1]);
    if (Number.isSafeInteger(prNumber) && prNumber > 0) {
      return {
        kind: "pr",
        refId: `#${String(prNumber)}`,
        repo: null,
        prNumber,
      };
    }
  }
  return null;
}

function parseLocationTarget(trimmed: string): ParsedAgentTarget | null {
  const hcUriMatch = HC_URI_PATTERN.exec(trimmed);
  if (hcUriMatch?.[1] !== undefined) {
    const core = CoreId.safeParse(hcUriMatch[1]);
    const terminal =
      hcUriMatch[2] === undefined ? null : TerminalId.safeParse(hcUriMatch[2]);
    return {
      kind: "hc_address",
      hcAddress: trimmed,
      coreId: core.success ? core.data : null,
      terminalId: terminal?.success === true ? terminal.data : null,
    };
  }
  const coreTerminalMatch = CORE_TERMINAL_PATTERN.exec(trimmed);
  if (
    coreTerminalMatch?.[1] !== undefined &&
    coreTerminalMatch[2] !== undefined
  ) {
    return {
      kind: "hc_address",
      hcAddress: trimmed,
      coreId: coreTerminalMatch[1],
      terminalId: coreTerminalMatch[2],
    };
  }
  const worktreeMatch = WORKTREE_PATTERN.exec(trimmed);
  if (worktreeMatch?.[1] !== undefined && worktreeMatch[2] !== undefined) {
    return {
      kind: "worktree",
      hostname: worktreeMatch[1],
      path: worktreeMatch[2],
    };
  }
  return null;
}

/**
 * Parses a human or CLI target string into a typed target descriptor.
 *
 * Precedence prevents ambiguous overlaps (for example, `macbook:/Users/x/repo`
 * is a worktree target rather than an `agent_key`, and `hc://core/t1` is a
 * Herdr address rather than an `agent_key`).
 */
export function parseAgentTarget(raw: string): ParsedAgentTarget {
  const trimmed = raw.trim();
  const matched =
    parseTrackerOrOpsRef(trimmed) ??
    parsePrTarget(trimmed) ??
    parseLocationTarget(trimmed);
  if (matched !== null) return matched;

  if (
    AGENT_KEY_PATTERN.test(trimmed) &&
    !trimmed.startsWith("http:") &&
    !trimmed.startsWith("https:")
  ) {
    return { kind: "agent_key", agentKey: trimmed };
  }
  return { kind: "query", query: trimmed };
}
