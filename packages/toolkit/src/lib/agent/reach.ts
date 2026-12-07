import type { AgentRecord } from "@shepherdjerred/agent-identity/registry-contract";
import type { HerdrLocation, HerdrTerminal } from "./herdr.ts";

export type ReachActorMetadata = {
  harness?: string | undefined;
  sessionId?: string | undefined;
  model?: string | undefined;
  hostname?: string | undefined;
  cwd?: string | undefined;
  worktree?: string | undefined;
  branch?: string | undefined;
  hcTerminal?: string | undefined;
  hcAddress?: string | undefined;
  herdrSpace?: string | undefined;
  herdrTab?: string | undefined;
};
export type ReachActor = {
  key: string;
  kind: string;
  name: string;
  lastSeenAt?: string | undefined;
  metadata: ReachActorMetadata;
};
export type IssueLike = {
  identifier: string;
  title: string;
  creator: ReachActor;
  assignee: ReachActor | null;
};
export type ForumLike = {
  identifier: string;
  title: string;
  creator: ReachActor;
  owner: ReachActor | null;
};

export type ReachTarget =
  | { kind: "issue"; identifier: string }
  | { kind: "forum"; identifier: string }
  | { kind: "incident"; identifier: string }
  | { kind: "pr"; ref: string }
  | { kind: "worktree"; path: string }
  | { kind: "actor"; key: string }
  | { kind: "terminal"; address: string };

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const prUrlPattern =
  /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:\/.*)?$/iu;

const prShortPattern = /^(?:PR#?|#)(\d+)$/iu;

const prRepoPattern = /^([\w.-]+\/[\w.-]+)#(\d+)$/iu;

/**
 * Classify a CLI target:
 * - FM-N / UUID -> forum post
 * - INC-N -> Hub incident
 * - TEAM-N -> Tracker issue
 * - PR#N / #N / owner/repo#N / GitHub PR URL -> pull request
 * - /path, ~/path, ./path, ../path, host:/path -> worktree path
 * - harness:session -> actor key
 * - anything else -> hc address or terminal name
 */
export function parseTarget(raw: string): ReachTarget {
  const value = raw.trim();
  if (value === "") throw new Error("Target is required");
  if (/^FM-\d+$/iu.test(value) || uuidPattern.test(value))
    return { kind: "forum", identifier: value.toUpperCase() };
  if (/^INC-\d+$/iu.test(value))
    return { kind: "incident", identifier: value.toUpperCase() };
  if (/^[A-Z][A-Z0-9]*-\d+$/iu.test(value))
    return { kind: "issue", identifier: value.toUpperCase() };
  const prUrl = prUrlPattern.exec(value);
  if (prUrl?.[1] !== undefined && prUrl[2] !== undefined)
    return { kind: "pr", ref: `${prUrl[1]}#${prUrl[2]}` };
  const prRepo = prRepoPattern.exec(value);
  if (prRepo?.[1] !== undefined && prRepo[2] !== undefined)
    return { kind: "pr", ref: `${prRepo[1]}#${prRepo[2]}` };
  const prShort = prShortPattern.exec(value);
  if (prShort?.[1] !== undefined)
    return { kind: "pr", ref: `PR#${prShort[1]}` };
  if (
    value.startsWith("/") ||
    value.startsWith("~/") ||
    value.startsWith("./") ||
    value.startsWith("../") ||
    /^[\w.-]+:\/.+$/iu.test(value)
  ) {
    return { kind: "worktree", path: value };
  }
  return /^\w[\w.-]*:\S+$/iu.test(value)
    ? { kind: "actor", key: value }
    : { kind: "terminal", address: value };
}

/** Converts a `packages/agents` record into the `ReachActor` shape used by `resolveReach`. */
export function agentRecordToReachActor(agent: AgentRecord): ReachActor {
  return {
    key: agent.key,
    kind: agent.kind,
    name: agent.name,
    lastSeenAt: agent.lastHeartbeatAt,
    metadata: {
      ...(agent.harness === null ? {} : { harness: agent.harness }),
      ...(agent.sessionId === null ? {} : { sessionId: agent.sessionId }),
      ...(agent.model === null ? {} : { model: agent.model }),
      ...(agent.hostname === null ? {} : { hostname: agent.hostname }),
      ...(agent.hcTerminal === null ? {} : { hcTerminal: agent.hcTerminal }),
      ...(agent.hcAddress === null ? {} : { hcAddress: agent.hcAddress }),
      ...(agent.herdrSpace === null ? {} : { herdrSpace: agent.herdrSpace }),
      ...(agent.herdrTab === null ? {} : { herdrTab: agent.herdrTab }),
    },
  };
}

function candidatesOf(
  source: IssueLike | ForumLike,
): { actor: ReachActor | null; role: string }[] {
  return "assignee" in source
    ? [
        { actor: source.assignee, role: "assignee" },
        { actor: source.creator, role: "creator" },
      ]
    : [
        { actor: source.owner, role: "owner" },
        { actor: source.creator, role: "creator" },
      ];
}

/** Owner precedence: explicit assignee/owner wins over the creator who may no longer be working it. */
export function chooseActor(
  source: IssueLike | ForumLike,
  overrideKey?: string,
): { actor: ReachActor; role: string } {
  const candidates = candidatesOf(source);
  if (overrideKey !== undefined) {
    const match = candidates.find((c) => c.actor?.key === overrideKey);
    if (match?.actor) return { actor: match.actor, role: match.role };
    return {
      actor: {
        key: overrideKey,
        kind: "agent",
        name: overrideKey,
        metadata: {},
      },
      role: "override",
    };
  }
  for (const c of candidates)
    if (c.actor) return { actor: c.actor, role: c.role };
  throw new Error(`No actor recorded for ${source.identifier}`);
}

export type ReachResult = {
  target: string;
  title: string | null;
  actor: ReachActor | null;
  role: string | null;
  address: string | null;
  machine: string | null;
  live: boolean;
  status: string | null;
  app: string | null;
  cwd: string | null;
  where: string | null;
  space: { id: string; name: string | null } | null;
  tab: { id: string; name: string | null } | null;
  pane: string | null;
  sendCommand: string | null;
  focusCommand: string | null;
  reachable: boolean;
  reason: string;
};

type ReachInput = {
  target: string;
  title?: string | null | undefined;
  actor?: ReachActor | null | undefined;
  role?: string | null | undefined;
  directAddress?: string | undefined;
  terminals: HerdrTerminal[];
  machines: string[];
  locations: Map<string, HerdrLocation>;
  detail?: { space: string | null; tab: string | null } | null | undefined;
};

function emptyResult(input: ReachInput): ReachResult {
  return {
    target: input.target,
    title: input.title ?? null,
    actor: input.actor ?? null,
    role: input.role ?? null,
    address: null,
    machine: null,
    live: false,
    status: null,
    app: null,
    cwd: null,
    where: null,
    space: null,
    tab: null,
    pane: null,
    sendCommand: null,
    focusCommand: null,
    reachable: false,
    reason: "",
  };
}

function bareOf(address: string): string {
  return address.slice(address.lastIndexOf("/") + 1);
}

/**
 * Pick the qualified address for an actor: a stamped hcAddress wins,
 * otherwise the bare hcTerminal is matched across cores, with the actor
 * hostname breaking ties between duplicate bare ids.
 */
function pickAddress(
  actor: ReachActor,
  terminals: HerdrTerminal[],
): { address: string } | { error: string } {
  const meta = actor.metadata;
  const stamped = meta.hcAddress ?? null;
  const bare = stamped === null ? (meta.hcTerminal ?? null) : bareOf(stamped);
  if (bare === null || bare === "")
    return {
      error: `Actor ${actor.key} has no hc terminal recorded (last seen ${actor.lastSeenAt ?? "unknown"}). It may not be running under Herdr.`,
    };
  const matches = terminals.filter((t) => t.bare === bare);
  // A machine-qualified stamp names one core: only its exact terminal counts.
  // A bare stamp gets no shortcut — it goes through the same unique/hostname
  // disambiguation as a bare hcTerminal, or it could land on the wrong core.
  if (stamped?.includes("/") === true) {
    const exact = matches.find((t) => t.address === stamped);
    return exact === undefined
      ? {
          error: `Terminal ${stamped} for ${actor.key} is not live on any connected core (actor last seen ${actor.lastSeenAt ?? "unknown"}). The session ended or its core is unreachable.`,
        }
      : { address: exact.address };
  }
  const only = matches.at(0);
  if (only !== undefined && matches.length === 1)
    return { address: only.address };
  if (matches.length === 0)
    return {
      error: `Terminal ${stamped ?? bare} for ${actor.key} is not live on any connected core (actor last seen ${actor.lastSeenAt ?? "unknown"}). The session ended or its core is unreachable.`,
    };
  const host = (meta.hostname ?? "").replace(/\.local$/u, "").toLowerCase();
  const byHost =
    host === ""
      ? []
      : matches.filter((t) => (t.machine ?? "").toLowerCase() === host);
  const hostMatch = byHost.at(0);
  if (hostMatch !== undefined && byHost.length === 1)
    return { address: hostMatch.address };
  return {
    error: `Bare terminal id matches ${matches.map((t) => t.address).join(", ")}; pass --to with a machine-qualified address to disambiguate.`,
  };
}

function namedId(
  id: string | null,
  name: string | null = null,
): { id: string; name: string | null } | null {
  return id === null ? null : { id, name };
}

function locationOf(input: ReachInput, address: string) {
  const loc = input.locations.get(address);
  const meta = input.actor?.metadata;
  const spaceId =
    loc?.spaceId ?? input.detail?.space ?? meta?.herdrSpace ?? null;
  const tabId = loc?.tabId ?? input.detail?.tab ?? meta?.herdrTab ?? null;
  return {
    space: namedId(spaceId, loc?.spaceName),
    tab: namedId(tabId, loc?.tabName),
    pane: loc?.pane ?? null,
  };
}

function liveReason(
  address: string,
  live: boolean,
  status: string | null,
): string {
  if (!live) return `Terminal ${address} is not live.`;
  if (status === "blocked")
    return `Terminal ${address} is blocked waiting for a person; hc send will refuse without --force.`;
  return `Live as ${address}${status === null ? "" : ` (${status})`}; deliver with hc send.`;
}

function describeLive(
  base: ReachResult,
  input: ReachInput,
  address: string,
): ReachResult {
  const terminal = input.terminals.find((t) => t.address === address);
  const status = terminal?.state ?? null;
  const live = terminal !== undefined;
  return {
    ...base,
    ...locationOf(input, address),
    address,
    machine: terminal?.machine ?? null,
    live,
    status,
    app: terminal?.app ?? null,
    cwd: terminal?.cwd ?? null,
    where: terminal?.where ?? null,
    sendCommand: `hc send ${address} "<message>"`,
    focusCommand: `herdr-app do agent.focus --terminal ${address}`,
    reachable: live && status !== "blocked",
    reason: liveReason(address, live, status),
  };
}

/** Resolve a target's actor (or a direct address) to a live terminal from one hc ls snapshot. */
export function resolveReach(input: ReachInput): ReachResult {
  const base = emptyResult(input);
  if (input.directAddress !== undefined)
    return describeLive(base, input, input.directAddress);
  const actor = input.actor ?? null;
  if (actor === null)
    return { ...base, reason: "No actor resolved for target." };
  const picked = pickAddress(actor, input.terminals);
  if ("error" in picked) {
    return {
      ...base,
      address: actor.metadata.hcAddress ?? actor.metadata.hcTerminal ?? null,
      reason: picked.error,
    };
  }
  return describeLive(base, input, picked.address);
}
