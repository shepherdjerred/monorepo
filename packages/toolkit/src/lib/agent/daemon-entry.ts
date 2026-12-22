import path from "node:path";
import type { AgentStatus } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import type {
  HeartbeatEntry,
  HeartbeatWorktree,
} from "@shepherdjerred/agent-identity/registry-contract";
import type { HerdrLocation, HerdrTerminal } from "./herdr.ts";
import { herdrLabelMetadataFields } from "./herdr/labels.ts";
import { nonEmpty } from "./identity-subagent.ts";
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

const IDLE_STATES = new Set(["idle", "waiting", "done"]);

function mapTerminalStatus(state: string | null): AgentStatus {
  const normalized = state?.trim().toLowerCase() ?? "";
  if (normalized === "blocked") return "blocked";
  return IDLE_STATES.has(normalized) ? "idle" : "active";
}

function firstNonEmpty(
  ...values: readonly (string | null | undefined)[]
): string | undefined {
  return values.map((v) => nonEmpty(v)).find((v) => v !== undefined);
}

function fieldOf<T, K extends keyof T>(obj: T | null | undefined, key: K) {
  return obj === undefined || obj === null ? undefined : obj[key];
}

/** True when a Herdr terminal belongs to the local host (no `<machine>/` prefix). */
export function isLocalHerdrTerminal(
  terminal: Pick<HerdrTerminal, "address">,
): boolean {
  return !terminal.address.includes("/");
}

function compactDefined<T>(
  entries: Readonly<Record<string, T | null | undefined>>,
): Record<string, T> {
  const out: Record<string, T> = {};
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
      ...compactDefined({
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
  return (
    worktrees.find((w) => w.hcAddress === terminal.address) ??
    worktrees.find((w) => w.hcTerminal === terminal.bare) ??
    (terminal.cwd === null
      ? undefined
      : worktrees.find(
          (w) =>
            terminal.cwd === w.path ||
            terminal.cwd?.startsWith(`${w.path}${path.sep}`) === true,
        ))
  );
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
    ...compactDefined({
      repo: localRecord?.repo ?? probed?.repo,
      branch: localRecord?.branch ?? probed?.branch,
      headSha: localRecord?.headSha ?? probed?.headSha,
    }),
    ...compactDefined({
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
  return compactDefined({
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
  loc: HerdrLocation | undefined,
  labels: Readonly<Record<string, string>> | undefined,
  session: LocalSessionRecord | undefined,
): Record<string, string> {
  return compactDefined({
    herdrSpace: firstNonEmpty(
      fieldOf(loc, "spaceId"),
      fieldOf(labels, "herdr.space"),
      fieldOf(session, "herdrSpace"),
    ),
    herdrSpaceName: firstNonEmpty(
      fieldOf(loc, "spaceName"),
      fieldOf(session, "herdrSpaceName"),
    ),
    herdrTab: firstNonEmpty(
      fieldOf(loc, "tabId"),
      fieldOf(labels, "herdr.tab"),
      fieldOf(session, "herdrTab"),
    ),
    herdrTabName: firstNonEmpty(
      fieldOf(loc, "tabName"),
      fieldOf(session, "herdrTabName"),
    ),
    herdrPane: firstNonEmpty(
      fieldOf(loc, "pane"),
      fieldOf(session, "herdrPane"),
    ),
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

function gitMetadataFields(
  terminal: HerdrTerminal,
  session: LocalSessionRecord | undefined,
  worktree: HeartbeatWorktree | undefined,
): Record<string, string> {
  return compactDefined({
    branch: fieldOf(worktree, "branch") ?? fieldOf(session, "branch"),
    worktree: fieldOf(worktree, "path") ?? fieldOf(session, "worktree"),
    repoHead: fieldOf(worktree, "headSha"),
    cwd: terminal.cwd ?? fieldOf(session, "cwd"),
  });
}

type HeartbeatEntryInput = {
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
};

type HeartbeatIdentity = {
  readonly harness: string;
  readonly coreId: string;
  readonly key: string;
  readonly displayName: string;
};

function buildEntryMetadata(
  input: HeartbeatEntryInput,
  identity: HeartbeatIdentity,
  parentKey: string | undefined,
) {
  const { terminal, location, session, worktree } = input;
  return {
    harness: identity.harness,
    hostname: fieldOf(session, "hostname") ?? input.host,
    machineId: fieldOf(session, "machineId") ?? input.machineId,
    platform: input.platform,
    herdrCoreId: identity.coreId,
    hcTerminal: terminal.bare,
    hcAddress:
      firstNonEmpty(fieldOf(session, "hcAddress"), terminal.address) ??
      terminal.address,
    ...sessionMetadataFields(session, terminal.labels),
    ...locationMetadataFields(location, terminal.labels, session),
    ...herdrLabelMetadataFields(terminal.labels),
    ...gitMetadataFields(terminal, session, worktree),
    // Unknown parents stay absent. Null would overwrite a stored parentKey.
    ...compactDefined({ parentKey }),
  };
}

function resolveHeartbeatIdentity(
  terminal: HerdrTerminal,
  session: LocalSessionRecord | undefined,
  machineId: string,
): HeartbeatIdentity | null {
  const inferredHarness =
    fieldOf(session, "harness") ?? harnessFromApp(terminal.app);
  if (inferredHarness === undefined && session === undefined) return null;
  const coreId =
    fieldOf(session, "herdrCoreId") ?? terminal.machine ?? machineId;
  const harness = inferredHarness ?? "unknown";
  const key =
    fieldOf(session, "agentKey") ?? `${harness}:${coreId}-${terminal.bare}`;
  const labelName = nonEmpty(fieldOf(terminal.labels, "herdr.agent-name"));
  return {
    harness,
    coreId,
    key,
    displayName: labelName === undefined ? harness : labelName.slice(0, 200),
  };
}

export function buildHeartbeatEntry(
  input: HeartbeatEntryInput,
): HeartbeatEntry | null {
  const { terminal, session, worktree, observedAt } = input;
  // Each host's agent-reporter only heartbeats its own local terminals so
  // remote peers never get stamped with this host's hostname/machineId.
  if (!isLocalHerdrTerminal(terminal)) return null;
  const identity = resolveHeartbeatIdentity(terminal, session, input.machineId);
  if (identity === null) return null;
  const parentKey = resolveHeartbeatParentKey({
    session,
    terminal,
    terminals: input.terminals ?? [],
    sessions: input.sessions ?? [],
  });
  return {
    agent: {
      key: identity.key,
      kind: "agent",
      name: identity.displayName,
      metadata: buildEntryMetadata(input, identity, parentKey),
    },
    status: mapTerminalStatus(terminal.state),
    ...(terminal.state === null ? {} : { terminalState: terminal.state }),
    observedAt,
    ...(worktree === undefined ? {} : { worktree }),
  };
}
