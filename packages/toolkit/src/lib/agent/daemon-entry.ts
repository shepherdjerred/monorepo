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

export function matchSessionForTerminal(
  terminal: HerdrTerminal,
  sessions: readonly LocalSessionRecord[],
): LocalSessionRecord | undefined {
  const byAddress = sessions.find(
    (s) => s.hcAddress !== undefined && s.hcAddress === terminal.address,
  );
  if (byAddress !== undefined) return byAddress;
  const byBare = sessions.find(
    (s) =>
      s.hcAddress === undefined &&
      s.hcTerminal === terminal.bare &&
      (terminal.machine === null || s.herdrCoreId === terminal.machine),
  );
  if (byBare !== undefined) return byBare;
  if (terminal.cwd === null) return undefined;
  const byCwd = sessions.filter(
    (s) =>
      s.hcAddress === undefined &&
      s.hcTerminal === undefined &&
      (s.cwd === terminal.cwd || s.worktree === terminal.cwd),
  );
  return byCwd.length <= 1
    ? byCwd[0]
    : byCwd.toSorted((a, b) =>
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      )[0];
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
): Record<string, string> {
  if (session === undefined) return {};
  return compactStrings({
    harnessVersion: session.harnessVersion,
    model: session.model,
    effort: session.effort,
    sessionId: session.sessionId,
    sessionFile: session.sessionFile,
    launchId: session.launchId,
    plan: session.plan,
  });
}

function locationMetadataFields(
  location: HerdrLocation | undefined,
): Record<string, string> {
  if (location === undefined) return {};
  return compactStrings({
    herdrSpace: location.spaceId,
    herdrSpaceName: location.spaceName,
    herdrTab: location.tabId,
    herdrTabName: location.tabName,
    herdrPane: location.pane,
  });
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
    hcAddress: terminal.address,
    ...sessionMetadataFields(session),
    ...locationMetadataFields(location),
    ...gitFields,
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
}): HeartbeatEntry | null {
  const { terminal, session, worktree, observedAt } = input;
  const inferredHarness = session?.harness ?? harnessFromApp(terminal.app);
  if (inferredHarness === undefined && session === undefined) return null;

  const coreId = session?.herdrCoreId ?? terminal.machine ?? input.machineId;
  const harness = inferredHarness ?? "unknown";
  const key = session?.agentKey ?? `${harness}:${coreId}-${terminal.bare}`;
  const metadata = buildEntryMetadata({ ...input, harness, coreId });

  return {
    agent: { key, kind: "agent", name: harness, metadata },
    status: mapTerminalStatus(terminal.state),
    ...(terminal.state === null ? {} : { terminalState: terminal.state }),
    observedAt,
    ...(worktree === undefined ? {} : { worktree }),
  };
}
