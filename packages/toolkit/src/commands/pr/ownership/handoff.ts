import { isAgentEnvironment } from "@shepherdjerred/agent-identity/detect";
import {
  DEFAULT_MONOREPO_SLUG,
  type NormalizedPullRequestRef,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type { AgentRecord } from "@shepherdjerred/agent-identity/registry-contract";
import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import type { AgentsClient } from "#lib/agent/client.ts";
import { HerdrClient, type HerdrTerminal } from "#lib/agent/herdr.ts";
import {
  buildPrOwnershipAgentEnvelope,
  recordPrOwnershipLinks,
} from "#lib/agent/pr-link.ts";
import { localMachineId, normalizeMachineName } from "./candidates.ts";
import { parsePullRequestArgs } from "./claim.ts";

export type PrHandoffOptions = {
  readonly to: string;
  readonly message?: string | undefined;
  readonly repo?: string | undefined;
  readonly dryRun: boolean;
  readonly agentsUrl?: string | undefined;
  readonly json: boolean;
};

export type PrHandoffAgentsPort = Pick<
  AgentsClient,
  "resolveTarget" | "byKey" | "list" | "upsertLinks" | "register"
>;

export type PrHandoffHerdrPort = Pick<
  HerdrClient,
  "list" | "get" | "locations" | "send"
>;

export type PrHandoffDeps = {
  readonly openAgentsClient?:
    | ((baseUrl: string | undefined) => Promise<PrHandoffAgentsPort>)
    | undefined;
  readonly herdr?: PrHandoffHerdrPort | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cwd?: string | undefined;
  readonly hostMachineId?: string | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly stderr?: ((line: string) => void) | undefined;
};

export type PrHandoffResult = {
  readonly ok: true;
  readonly dryRun: boolean;
  readonly targetAgentKey: string;
  readonly targetAddress: string;
  readonly targetState: string | null;
  readonly refs: readonly string[];
  readonly callerReleased: string | null;
  readonly delivered: boolean;
  readonly handoffMessage: string;
};

type ResolvedTarget = {
  readonly agent: AgentRecord;
  readonly address: string;
  readonly liveState: string | null;
};

function parseQualifiedMachine(address: string): string | null {
  const clean = address.replace(/^hc:\/\//u, "");
  const slash = clean.lastIndexOf("/");
  return slash <= 0 ? null : normalizeMachineName(clean.slice(0, slash));
}

function findLiveTerminal(
  terminals: readonly HerdrTerminal[],
  addressOrBare: string,
  hostname: string | null,
  localHost: string,
): HerdrTerminal | undefined {
  const clean = addressOrBare.replace(/^hc:\/\//u, "");
  const required =
    parseQualifiedMachine(clean) ?? normalizeMachineName(hostname);
  const bare = clean.slice(clean.lastIndexOf("/") + 1);
  const machineMatches = (t: HerdrTerminal): boolean =>
    required === null ||
    normalizeMachineName(t.machine ?? localHost) === required;
  const exact = terminals.find(
    (t) =>
      (t.address === addressOrBare || t.address === clean) && machineMatches(t),
  );
  if (exact !== undefined) return exact;
  const byBare = terminals.filter((t) => t.bare === bare);
  if (required !== null) return byBare.find((t) => machineMatches(t));
  return byBare.length === 1 ? byBare[0] : undefined;
}

async function resolveAgentRecord(
  agents: PrHandoffAgentsPort,
  to: string,
  liveTerminal: HerdrTerminal | undefined,
): Promise<AgentRecord | null> {
  if (AgentKeySchema.safeParse(to).success) {
    const byKey = await agents.byKey({ key: to }).catch(() => null);
    if (byKey !== null) return byKey.agent;
  }
  const resolved = await agents.resolveTarget({ target: to }).catch(() => null);
  if (resolved?.primaryAgent != null) return resolved.primaryAgent;

  const addr = liveTerminal?.address ?? to;
  const required = parseQualifiedMachine(addr);
  const bare = liveTerminal?.bare ?? addr.slice(addr.lastIndexOf("/") + 1);
  const listed = await agents.list({ limit: 200 }).catch(() => null);
  if (listed === null) return null;
  return (
    listed.items.find((item) => {
      if (item.hcAddress === addr) return true;
      if (item.hcTerminal !== bare) return false;
      if (required === null) return true;
      return (
        normalizeMachineName(
          item.herdrCoreId ?? item.machineId ?? item.hostname,
        ) === required
      );
    }) ?? null
  );
}

type HerdrDetail = Awaited<ReturnType<PrHandoffHerdrPort["get"]>>;

function pickCandidateAddress(
  agent: AgentRecord,
  directDetail: HerdrDetail,
  initialTerminal: HerdrTerminal | undefined,
): string {
  const candidate =
    directDetail?.address ??
    initialTerminal?.address ??
    agent.hcAddress ??
    agent.hcTerminal;
  if (candidate === null || candidate.length === 0) {
    throw new Error(
      `Target agent ${agent.key} has no recorded Herdr terminal address`,
    );
  }
  return candidate;
}

function assertTargetLiveAndUnblocked(input: {
  readonly agent: AgentRecord;
  readonly address: string;
  readonly liveTerminal: HerdrTerminal | undefined;
  readonly detail: HerdrDetail;
}): string | null {
  const { agent, address, liveTerminal, detail } = input;
  if (liveTerminal === undefined && detail === null) {
    throw new Error(
      `Target terminal ${address} (${agent.key}) is not live; refusing handoff`,
    );
  }
  const liveState = detail?.state ?? liveTerminal?.state ?? agent.terminalState;
  const blocked =
    liveState?.trim().toLowerCase() === "blocked" ||
    agent.status === "blocked" ||
    agent.terminalState?.trim().toLowerCase() === "blocked";
  if (blocked) {
    throw new Error(
      `Refusing handoff: target terminal ${address} (${agent.key}) is blocked waiting for human input (toolkit pr handoff never uses hc send --force)`,
    );
  }
  return liveState;
}

async function resolveHandoffTarget(
  to: string,
  agents: PrHandoffAgentsPort,
  herdr: PrHandoffHerdrPort,
  localHost: string,
): Promise<ResolvedTarget> {
  const isKey = AgentKeySchema.safeParse(to).success;
  const [listed, directDetail] = await Promise.all([
    herdr.list(),
    isKey ? Promise.resolve(null) : herdr.get(to).catch(() => null),
  ]);
  const initialTerminal = isKey
    ? undefined
    : findLiveTerminal(
        listed.terminals,
        directDetail?.address ?? to,
        null,
        localHost,
      );
  const agent = await resolveAgentRecord(agents, to, initialTerminal);
  if (agent === null) {
    throw new Error(
      `Target "${to}" did not resolve to any registered agent in packages/agents`,
    );
  }
  const candidateAddr = pickCandidateAddress(
    agent,
    directDetail,
    initialTerminal,
  );
  const liveTerminal = findLiveTerminal(
    listed.terminals,
    candidateAddr,
    agent.herdrCoreId ?? agent.machineId ?? agent.hostname,
    localHost,
  );
  const finalAddress = liveTerminal?.address ?? candidateAddr;
  const detail =
    directDetail?.address === finalAddress
      ? directDetail
      : await herdr.get(finalAddress).catch(() => null);
  const liveState = assertTargetLiveAndUnblocked({
    agent,
    address: finalAddress,
    liveTerminal,
    detail,
  });
  return { agent, address: finalAddress, liveState };
}

function buildHandoffMessage(
  callerLabel: string,
  targetAgentKey: string,
  refs: readonly NormalizedPullRequestRef[],
  note: string | undefined,
): string {
  const lines = [
    "[PR OWNERSHIP HANDOFF]",
    `From: ${callerLabel}`,
    "PRs:",
    ...refs.map(
      (r) =>
        `  - ${r.refId} (https://github.com/${r.repo}/pull/${String(r.number)})`,
    ),
    ...(note !== undefined && note.length > 0 ? [`Message: ${note}`] : []),
    `Ownership recorded in packages/agents for ${targetAgentKey}.`,
  ];
  return lines.join("\n");
}

async function detectCallerKey(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<string | null> {
  if (!isAgentEnvironment(env)) return null;
  try {
    const envelope = await buildPrOwnershipAgentEnvelope({
      env,
      cwd,
      interactive: false,
      herdr: null,
    });
    return envelope.key;
  } catch {
    return null;
  }
}

async function executeHandoffDelivery(input: {
  readonly agents: PrHandoffAgentsPort;
  readonly herdr: PrHandoffHerdrPort;
  readonly target: ResolvedTarget;
  readonly refs: readonly NormalizedPullRequestRef[];
  readonly note: string | undefined;
  readonly handoffMessage: string;
  readonly willReleaseCaller: string | null;
  readonly defaultRepo: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly stderr: ((line: string) => void) | undefined;
}): Promise<void> {
  const linkMeta =
    input.note !== undefined && input.note.length > 0
      ? { metadata: { handoffMessage: input.note } }
      : {};
  await input.agents.upsertLinks({
    agentKey: input.target.agent.key,
    source: "toolkit:pr-handoff",
    links: input.refs.map((ref) => ({
      kind: "pr" as const,
      ref: ref.refId,
      role: "owner",
      status: "claimed",
      url: `https://github.com/${ref.repo}/pull/${String(ref.number)}`,
      source: "toolkit:pr-handoff",
      ...linkMeta,
    })),
  });
  if (input.willReleaseCaller !== null) {
    await recordPrOwnershipLinks({
      targets: input.refs.map((ref) => ({ ref: ref.refId, repo: ref.repo })),
      source: "toolkit:pr-handoff",
      role: "owner",
      status: "released",
      repo: input.defaultRepo,
      env: input.env,
      cwd: input.cwd,
      client: input.agents,
      herdr: null,
      bestEffort: true,
      stderr: input.stderr,
    });
  }
  const sent = await input.herdr.send(
    input.target.address,
    input.handoffMessage,
    false,
  );
  if (sent.exitCode !== 0) {
    const detail = sent.stderr.trim() || sent.stdout.trim() || "unknown error";
    throw new Error(
      `PR ownership updated for ${input.target.agent.key}, but hc send to ${input.target.address} failed (exit ${String(sent.exitCode)}): ${detail}`,
    );
  }
}

function renderHandoffResult(
  result: PrHandoffResult,
  json: boolean,
  stdout: ((line: string) => void) | undefined,
): void {
  const out = stdout ?? console.log;
  if (json) {
    out(JSON.stringify(result, null, 2));
    return;
  }
  const prefix = result.dryRun ? "[DRY RUN] Would hand off" : "Handed off";
  out(
    `${prefix} ${result.refs.join(", ")} -> ${result.targetAgentKey} (${result.targetAddress})`,
  );
}

export async function prHandoffCommand(
  rawPrArgs: readonly string[],
  options: PrHandoffOptions,
  deps: PrHandoffDeps = {},
): Promise<PrHandoffResult> {
  const to = options.to.trim();
  if (to.length === 0) {
    throw new Error("--to <hc-addr|agent-key> is required");
  }
  const defaultRepo = options.repo ?? DEFAULT_MONOREPO_SLUG;
  const refs = parsePullRequestArgs(rawPrArgs, defaultRepo);
  const env = deps.env ?? Bun.env;
  const cwd = deps.cwd ?? process.cwd();
  const herdr = deps.herdr ?? new HerdrClient();
  const openAgents =
    deps.openAgentsClient ??
    ((baseUrl) => createAgentsClient({ baseUrl, timeoutMs: 10_000 }));
  const agents = await openAgents(options.agentsUrl);

  const target = await resolveHandoffTarget(
    to,
    agents,
    herdr,
    deps.hostMachineId ?? localMachineId(),
  );
  const callerKey = await detectCallerKey(env, cwd);
  const note = options.message?.trim();
  const handoffMessage = buildHandoffMessage(
    callerKey ?? "operator",
    target.agent.key,
    refs,
    note,
  );
  const willReleaseCaller =
    callerKey !== null && callerKey !== target.agent.key ? callerKey : null;

  if (!options.dryRun) {
    await executeHandoffDelivery({
      agents,
      herdr,
      target,
      refs,
      note,
      handoffMessage,
      willReleaseCaller,
      defaultRepo,
      env,
      cwd,
      stderr: deps.stderr,
    });
  }

  const result: PrHandoffResult = {
    ok: true,
    dryRun: options.dryRun,
    targetAgentKey: target.agent.key,
    targetAddress: target.address,
    targetState: target.liveState,
    refs: refs.map((ref) => ref.refId),
    callerReleased: willReleaseCaller,
    delivered: !options.dryRun,
    handoffMessage,
  };
  renderHandoffResult(result, options.json, deps.stdout);
  return result;
}
