import path from "node:path";
import type { AgentStatus } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import type {
  HeartbeatEntry,
  HeartbeatWorktree,
} from "@shepherdjerred/agent-identity/registry-contract";
import type { HerdrLocation, HerdrTerminal } from "./herdr.ts";
import type { LocalSessionRecord, LocalWorktreeRecord } from "./state.ts";

export const CodexRestartIdentitySchema = z.looseObject({
  agentKey: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  threadId: z.string().min(1).optional(),
  thread_id: z.string().min(1).optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  sessionFile: z.string().optional(),
  rolloutPath: z.string().optional(),
  cwd: z.string().optional(),
  worktree: z.string().optional(),
  branch: z.string().optional(),
  hcTerminal: z.string().optional(),
  hcAddress: z.string().optional(),
  herdrCoreId: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type CodexRestartIdentity = z.infer<typeof CodexRestartIdentitySchema>;

export type ProbedWorktree = {
  readonly path: string;
  readonly repo?: string | undefined;
  readonly branch?: string | undefined;
  readonly headSha?: string | undefined;
  readonly dirty?: boolean | undefined;
};

const APP_HARNESS_MAP: Readonly<Record<string, string>> = {
  claude: "claude-code",
  "claude-code": "claude-code",
  codex: "codex",
  cursor: "cursor",
  "cursor-agent": "cursor",
  antigravity: "antigravity",
  agy: "antigravity",
  grok: "grok",
  kimi: "kimi",
  muse: "muse",
};

function harnessFromApp(app: string | null): string | undefined {
  return app === null ? undefined : APP_HARNESS_MAP[app.trim().toLowerCase()];
}

function mapTerminalStatus(state: string | null): AgentStatus {
  const normalized = state?.trim().toLowerCase();
  if (normalized === "blocked") return "blocked";
  if (
    normalized === "idle" ||
    normalized === "waiting" ||
    normalized === "done"
  ) {
    return "idle";
  }
  return "active";
}

function nonEmpty(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** True when a Herdr terminal belongs to the local host (no `<machine>/` prefix). */
export function isLocalHerdrTerminal(
  terminal: Pick<HerdrTerminal, "address">,
): boolean {
  return !terminal.address.includes("/");
}

function compactStrings(
  entries: Readonly<Record<string, string | null | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

export function normalizeCodexIdentities(
  rawList: readonly CodexRestartIdentity[],
): LocalSessionRecord[] {
  const results: LocalSessionRecord[] = [];
  for (const raw of rawList) {
    const sessionId = raw.sessionId ?? raw.threadId ?? raw.thread_id;
    const harness = raw.harness ?? "codex";
    const agentKey =
      raw.agentKey ??
      (sessionId === undefined ? undefined : `${harness}:${sessionId}`);
    if (agentKey === undefined || sessionId === undefined) continue;
    results.push({
      agentKey,
      harness,
      sessionId,
      ...compactStrings({
        model: raw.model,
        effort: raw.effort,
        sessionFile: raw.sessionFile ?? raw.rolloutPath,
        cwd: raw.cwd,
        worktree: raw.worktree,
        branch: raw.branch,
        hcTerminal: raw.hcTerminal,
        hcAddress: raw.hcAddress,
        herdrCoreId: raw.herdrCoreId,
        updatedAt: raw.updatedAt,
      }),
    });
  }
  return results;
}

function pickPreferredSession(
  candidates: readonly LocalSessionRecord[],
  launchId: string | undefined,
): LocalSessionRecord | undefined {
  if (candidates.length === 0) return undefined;
  const matchingLaunch =
    launchId === undefined
      ? []
      : candidates.filter((candidate) => candidate.launchId === launchId);
  const pool = matchingLaunch.length > 0 ? matchingLaunch : candidates;
  if (pool.length <= 1) return pool[0];
  return pool.toSorted((left, right) => {
    const byUpdated = (right.updatedAt ?? "").localeCompare(
      left.updatedAt ?? "",
    );
    return byUpdated === 0
      ? (right.startedAt ?? "").localeCompare(left.startedAt ?? "")
      : byUpdated;
  })[0];
}

export function matchSessionForTerminal(
  terminal: HerdrTerminal,
  sessions: readonly LocalSessionRecord[],
): LocalSessionRecord | undefined {
  const launchId = nonEmpty(terminal.labels?.["sj.usage.launch"]);
  const byAddress = sessions.filter(
    (s) => s.hcAddress !== undefined && s.hcAddress === terminal.address,
  );
  if (byAddress.length > 0) return pickPreferredSession(byAddress, launchId);
  const byBare = sessions.filter((s) =>
    terminal.machine === null
      ? s.hcTerminal === terminal.bare ||
        (s.hcAddress !== undefined &&
          bareTerminalId(s.hcAddress) === terminal.bare)
      : s.hcAddress === undefined &&
        s.hcTerminal === terminal.bare &&
        s.herdrCoreId === terminal.machine,
  );
  if (byBare.length > 0) return pickPreferredSession(byBare, launchId);
  if (terminal.cwd === null) return undefined;
  const byCwd = sessions.filter(
    (s) =>
      s.hcAddress === undefined &&
      s.hcTerminal === undefined &&
      (s.cwd === terminal.cwd || s.worktree === terminal.cwd),
  );
  return pickPreferredSession(byCwd, launchId);
}

export function matchWorktreeForTerminal(
  terminal: HerdrTerminal,
  worktrees: readonly LocalWorktreeRecord[],
): LocalWorktreeRecord | undefined {
  const byAddress = worktrees.find(
    (w) => w.hcAddress !== undefined && w.hcAddress === terminal.address,
  );
  if (byAddress !== undefined) return byAddress;
  const byBare = worktrees.find(
    (w) => w.hcTerminal !== undefined && w.hcTerminal === terminal.bare,
  );
  if (byBare !== undefined) return byBare;
  return terminal.cwd === null
    ? undefined
    : worktrees.find(
        (w) =>
          terminal.cwd === w.path ||
          terminal.cwd?.startsWith(`${w.path}${path.sep}`) === true,
      );
}

function compactBooleans(
  entries: Readonly<Record<string, boolean | undefined>>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function buildWorktreePayload(params: {
  readonly host: string;
  readonly machineId: string;
  readonly localRecord: LocalWorktreeRecord | undefined;
  readonly probed: ProbedWorktree | null;
}): HeartbeatWorktree | undefined {
  const { host, machineId, localRecord, probed } = params;
  const wtPath = localRecord?.path ?? probed?.path;
  if (wtPath === undefined) return undefined;
  return {
    hostname: host,
    machineId,
    path: wtPath,
    ...compactStrings({
      repo: localRecord?.repo ?? probed?.repo,
      branch: localRecord?.branch ?? probed?.branch,
      headSha: localRecord?.headSha ?? probed?.headSha,
    }),
    ...compactBooleans({
      dirty: localRecord?.dirty ?? probed?.dirty,
      createdByAgent: localRecord?.createdByAgent,
    }),
    isHerdrPool:
      localRecord?.isHerdrPool ?? wtPath.includes("/.herdr/worktrees/.pool/"),
  };
}

function sessionMetadataFields(
  session: LocalSessionRecord | undefined,
  labels: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  return compactStrings({
    harnessVersion: session?.harnessVersion,
    model: session?.model,
    effort: session?.effort,
    sessionId: session?.sessionId,
    sessionFile: session?.sessionFile,
    launchId:
      nonEmpty(session?.launchId) ?? nonEmpty(labels?.["sj.usage.launch"]),
    plan: session?.plan,
    parentKey: session?.parentKey,
  });
}

function locationMetadataFields(
  location: HerdrLocation | undefined,
  labels: Readonly<Record<string, string>> | undefined,
  session: LocalSessionRecord | undefined,
): Record<string, string> {
  return compactStrings({
    herdrSpace:
      nonEmpty(location?.spaceId) ??
      nonEmpty(labels?.["herdr.space"]) ??
      nonEmpty(session?.herdrSpace),
    herdrSpaceName:
      nonEmpty(location?.spaceName) ?? nonEmpty(session?.herdrSpaceName),
    herdrTab:
      nonEmpty(location?.tabId) ??
      nonEmpty(labels?.["herdr.tab"]) ??
      nonEmpty(session?.herdrTab),
    herdrTabName:
      nonEmpty(location?.tabName) ?? nonEmpty(session?.herdrTabName),
    herdrPane: nonEmpty(location?.pane) ?? nonEmpty(session?.herdrPane),
  });
}

function bareTerminalId(address: string): string {
  return address.slice(address.lastIndexOf("/") + 1);
}

/**
 * Parent agent key for one heartbeat. A recorded session parent wins. Otherwise
 * a Herdr child terminal takes the agent matched to `terminal.parent`. An
 * unknown parent is omitted so a later heartbeat cannot clear a stored key
 * with null.
 */
export function resolveHeartbeatParentKey(input: {
  readonly session: LocalSessionRecord | undefined;
  readonly terminal: HerdrTerminal;
  readonly terminals: readonly HerdrTerminal[];
  readonly sessions: readonly LocalSessionRecord[];
}): string | undefined {
  const recorded = input.session?.parentKey?.trim();
  if (recorded !== undefined && recorded.length > 0) return recorded;
  const parentId = input.terminal.parent?.trim();
  if (parentId === undefined || parentId.length === 0) return undefined;
  const parentTerminal = input.terminals.find((candidate) => {
    if (candidate.address === input.terminal.address) return false;
    if (candidate.address === parentId) return true;
    const bareMatch =
      candidate.bare === parentId ||
      bareTerminalId(candidate.address) === parentId;
    return bareMatch && candidate.machine === input.terminal.machine;
  });
  if (parentTerminal === undefined) return undefined;
  const parentSession = matchSessionForTerminal(parentTerminal, input.sessions);
  const key = parentSession?.agentKey;
  if (key === undefined || key === input.session?.agentKey) return undefined;
  return key;
}

function buildEntryMetadata(input: {
  readonly harness: string;
  readonly coreId: string;
  readonly terminal: HerdrTerminal;
  readonly location: HerdrLocation | undefined;
  readonly session: LocalSessionRecord | undefined;
  readonly worktree: HeartbeatWorktree | undefined;
  readonly host: string;
  readonly machineId: string;
  readonly platform: string;
  readonly parentKey: string | undefined;
}) {
  const { harness, coreId, terminal, location, session, worktree } = input;
  const gitFields = compactStrings({
    branch: worktree?.branch ?? session?.branch,
    worktree: worktree?.path ?? session?.worktree,
    repoHead: worktree?.headSha,
    cwd: terminal.cwd ?? session?.cwd,
  });
  return {
    harness,
    hostname: session?.hostname ?? input.host,
    machineId: session?.machineId ?? input.machineId,
    platform: input.platform,
    herdrCoreId: coreId,
    hcTerminal: terminal.bare,
    hcAddress: nonEmpty(session?.hcAddress) ?? terminal.address,
    ...sessionMetadataFields(session, terminal.labels),
    ...locationMetadataFields(location, terminal.labels, session),
    ...gitFields,
    // Unknown parents stay absent. Null would overwrite a stored parentKey.
    ...compactStrings({ parentKey: input.parentKey }),
  };
}

export function buildHeartbeatEntry(input: {
  readonly terminal: HerdrTerminal;
  readonly location: HerdrLocation | undefined;
  readonly session: LocalSessionRecord | undefined;
  readonly worktree: HeartbeatWorktree | undefined;
  readonly host: string;
  readonly machineId: string;
  readonly platform: string;
  readonly observedAt: string;
  readonly terminals?: readonly HerdrTerminal[] | undefined;
  readonly sessions?: readonly LocalSessionRecord[] | undefined;
}): HeartbeatEntry | null {
  const { terminal, session, worktree, observedAt } = input;
  // Each host's agent-reporter only heartbeats its own local terminals so
  // remote peers never get stamped with this host's hostname/machineId.
  if (!isLocalHerdrTerminal(terminal)) return null;
  const inferredHarness = session?.harness ?? harnessFromApp(terminal.app);
  if (inferredHarness === undefined && session === undefined) return null;

  const coreId = session?.herdrCoreId ?? terminal.machine ?? input.machineId;
  const harness = inferredHarness ?? "unknown";
  const key = session?.agentKey ?? `${harness}:${coreId}-${terminal.bare}`;
  const displayName =
    nonEmpty(terminal.labels?.["herdr.agent-name"])?.slice(0, 200) ?? harness;
  const parentKey = resolveHeartbeatParentKey({
    session,
    terminal,
    terminals: input.terminals ?? [],
    sessions: input.sessions ?? [],
  });
  const metadata = buildEntryMetadata({
    ...input,
    harness,
    coreId,
    parentKey,
  });

  return {
    agent: { key, kind: "agent", name: displayName, metadata },
    status: mapTerminalStatus(terminal.state),
    ...(terminal.state === null ? {} : { terminalState: terminal.state }),
    observedAt,
    ...(worktree === undefined ? {} : { worktree }),
  };
}
