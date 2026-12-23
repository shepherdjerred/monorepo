import os from "node:os";
import {
  isAgentEnvironment,
  normalizeMachineId,
} from "@shepherdjerred/agent-identity/detect";
import {
  DEFAULT_MONOREPO_SLUG,
  normalizePullRequestRef,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type { ExtendedAgentLinkInput } from "@shepherdjerred/agent-identity/registry-contract";
import type { AgentEnvelope } from "@shepherdjerred/agent-identity/schema";
import type { AgentsClient } from "#lib/agent/client.ts";
import { HerdrClient, type HerdrLocation } from "#lib/agent/herdr.ts";
import { detectAgentEnvelope } from "#lib/tracker/actor.ts";

export const DEFAULT_PR_LINK_TIMEOUT_MS = 5000;

export type PrOwnershipRole = "owner" | "creator";
export type PrOwnershipLinkStatus = "claimed" | "released";

export type PrOwnershipLinkTarget = {
  readonly ref: string | number;
  readonly repo?: string | undefined;
  readonly role?: PrOwnershipRole | undefined;
  readonly status?: PrOwnershipLinkStatus | undefined;
  readonly title?: string | undefined;
  readonly url?: string | undefined;
  readonly source?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
};

export type PrOwnershipLinkClient = Pick<AgentsClient, "register">;
export type PrOwnershipHerdrPort = Pick<HerdrClient, "get" | "locations">;

export type RecordPrOwnershipLinksInput = {
  readonly targets: readonly PrOwnershipLinkTarget[];
  readonly source: string;
  readonly role?: PrOwnershipRole | undefined;
  readonly status?: PrOwnershipLinkStatus | undefined;
  readonly repo?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cwd?: string | undefined;
  readonly branch?: string | undefined;
  readonly worktree?: string | undefined;
  readonly repoHead?: string | undefined;
  readonly agentsUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly client?: PrOwnershipLinkClient | null | undefined;
  readonly herdr?: PrOwnershipHerdrPort | null | undefined;
  readonly bestEffort?: boolean | undefined;
  readonly quiet?: boolean | undefined;
  readonly stderr?: ((line: string) => void) | undefined;
};

export type RecordPrOwnershipLinksResult = {
  readonly recorded: boolean;
  readonly agentKey: string | null;
  readonly refs: readonly string[];
  readonly warning?: string | undefined;
};

function tryMachineId(host: string): string | undefined {
  try {
    return normalizeMachineId(host);
  } catch {
    return undefined;
  }
}

function readGitField(
  args: readonly string[],
  cwd: string,
): string | undefined {
  try {
    const res = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    return res.exitCode === 0
      ? res.stdout.toString().trim() || undefined
      : undefined;
  } catch {
    return undefined;
  }
}

function needsHerdrEnrichment(envelope: AgentEnvelope): boolean {
  const m = envelope.metadata;
  return (
    m.hcTerminal !== undefined &&
    m.hcTerminal.length > 0 &&
    (m.hcAddress === undefined ||
      m.herdrSpaceName === undefined ||
      m.herdrTabName === undefined ||
      m.herdrPane === undefined)
  );
}

function pickFirstNonEmpty(
  ...values: readonly (string | null | undefined)[]
): string | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null && value.length > 0) return value;
  }
  return undefined;
}

function mergeHerdrEnrichment(
  envelope: AgentEnvelope,
  detail: Awaited<ReturnType<HerdrClient["get"]>>,
  location: HerdrLocation | undefined,
): AgentEnvelope {
  const m = envelope.metadata;
  const pairs: readonly (readonly [string, string | undefined])[] = [
    ["hcAddress", pickFirstNonEmpty(m.hcAddress, detail?.address)],
    [
      "herdrSpace",
      pickFirstNonEmpty(m.herdrSpace, location?.spaceId, detail?.space),
    ],
    [
      "herdrSpaceName",
      pickFirstNonEmpty(m.herdrSpaceName, location?.spaceName),
    ],
    ["herdrTab", pickFirstNonEmpty(m.herdrTab, location?.tabId, detail?.tab)],
    ["herdrTabName", pickFirstNonEmpty(m.herdrTabName, location?.tabName)],
    ["herdrPane", pickFirstNonEmpty(m.herdrPane, location?.pane)],
  ];
  const extra: Record<string, string> = {};
  for (const [key, value] of pairs) {
    if (value !== undefined) extra[key] = value;
  }
  return { ...envelope, metadata: { ...m, ...extra } };
}

function isVitestProcess(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return env["VITEST"] === "true" || env["NODE_ENV"] === "test";
}

async function safeHerdrGet(herdr: PrOwnershipHerdrPort, terminal: string) {
  try {
    return await herdr.get(terminal);
  } catch {
    return null;
  }
}

async function safeHerdrLocations(
  herdr: PrOwnershipHerdrPort,
): Promise<Map<string, HerdrLocation>> {
  try {
    return await herdr.locations();
  } catch {
    return new Map();
  }
}

async function enrichWithLiveHerdr(
  envelope: AgentEnvelope,
  terminal: string,
  herdr: PrOwnershipHerdrPort,
): Promise<AgentEnvelope> {
  const [detail, locations] = await Promise.all([
    safeHerdrGet(herdr, terminal),
    safeHerdrLocations(herdr),
  ]);
  const resolvedAddr = pickFirstNonEmpty(
    detail?.address,
    envelope.metadata.hcAddress,
    terminal,
  );
  const loc =
    resolvedAddr === undefined ? undefined : locations.get(resolvedAddr);
  return mergeHerdrEnrichment(envelope, detail, loc);
}

export async function buildPrOwnershipAgentEnvelope(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly branch?: string | undefined;
  readonly worktree?: string | undefined;
  readonly repoHead?: string | undefined;
  readonly interactive: boolean;
  readonly herdr?: PrOwnershipHerdrPort | null | undefined;
}): Promise<AgentEnvelope> {
  const host = os.hostname();
  const machineId = tryMachineId(host);
  const branch =
    input.branch ?? readGitField(["branch", "--show-current"], input.cwd);
  const worktree =
    input.worktree ?? readGitField(["rev-parse", "--show-toplevel"], input.cwd);
  const repoHead =
    input.repoHead ?? readGitField(["rev-parse", "HEAD"], input.cwd);
  const envelope = detectAgentEnvelope(input.env, {
    interactive: input.interactive,
    name: "agent",
    cwd: input.cwd,
    hostname: host,
    platform: process.platform,
    ...(machineId === undefined ? {} : { machineId }),
    ...(branch === undefined ? {} : { branch }),
    ...(worktree === undefined ? {} : { worktree }),
    ...(repoHead === undefined ? {} : { repoHead }),
  });

  if (input.herdr === null || !needsHerdrEnrichment(envelope)) {
    return envelope;
  }
  if (input.herdr === undefined && isVitestProcess(input.env)) {
    return envelope;
  }
  const terminal = envelope.metadata.hcTerminal;
  if (terminal === undefined) return envelope;
  return enrichWithLiveHerdr(
    envelope,
    terminal,
    input.herdr ?? new HerdrClient(),
  );
}

function buildSingleLinkEntry(
  target: PrOwnershipLinkTarget,
  defaults: {
    readonly repo: string;
    readonly role: PrOwnershipRole;
    readonly status: PrOwnershipLinkStatus;
    readonly source: string;
    readonly strict: boolean;
  },
): ExtendedAgentLinkInput | null {
  const normalized = normalizePullRequestRef(
    String(target.ref),
    target.repo ?? defaults.repo,
  );
  if (normalized === null) {
    if (defaults.strict) {
      throw new Error(`Invalid pull request reference: ${String(target.ref)}`);
    }
    return null;
  }
  const url =
    target.url ??
    `https://github.com/${normalized.repo}/pull/${String(normalized.number)}`;
  const title = target.title?.trim();
  return {
    kind: "pr",
    ref: normalized.refId,
    role: target.role ?? defaults.role,
    status: target.status ?? defaults.status,
    url,
    source: target.source ?? defaults.source,
    ...(title !== undefined && title.length > 0 ? { title } : {}),
    ...(target.metadata === undefined ? {} : { metadata: target.metadata }),
  };
}

function buildLinkEntries(
  input: RecordPrOwnershipLinksInput,
): ExtendedAgentLinkInput[] {
  const defaults = {
    repo: input.repo ?? DEFAULT_MONOREPO_SLUG,
    role: input.role ?? "owner",
    status: input.status ?? "claimed",
    source: input.source,
    strict: input.bestEffort === false,
  };
  return input.targets.flatMap((target) => {
    const entry = buildSingleLinkEntry(target, defaults);
    return entry === null ? [] : [entry];
  });
}

function emitWarning(
  message: string,
  quiet: boolean,
  stderr: ((line: string) => void) | undefined,
): string {
  const warning = `toolkit: warning: failed to record PR ownership link: ${message}`;
  if (!quiet) (stderr ?? console.error)(warning);
  return warning;
}

function shouldSkipBestEffort(
  input: RecordPrOwnershipLinksInput,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (input.bestEffort === false) return false;
  if (input.client === null) return true;
  if (
    input.client === undefined &&
    input.env === undefined &&
    isVitestProcess(Bun.env)
  ) {
    return true;
  }
  return !isAgentEnvironment(env);
}

export async function recordPrOwnershipLinks(
  input: RecordPrOwnershipLinksInput,
): Promise<RecordPrOwnershipLinksResult> {
  const bestEffort = input.bestEffort !== false;
  const env = input.env ?? Bun.env;
  if (shouldSkipBestEffort(input, env)) {
    return { recorded: false, agentKey: null, refs: [] };
  }
  const links = buildLinkEntries(input);
  if (links.length === 0) {
    return { recorded: false, agentKey: null, refs: [] };
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_PR_LINK_TIMEOUT_MS;
  try {
    const agent = await buildPrOwnershipAgentEnvelope({
      env,
      cwd: input.cwd ?? process.cwd(),
      branch: input.branch,
      worktree: input.worktree,
      repoHead: input.repoHead,
      interactive: !bestEffort && process.stdin.isTTY,
      herdr: input.herdr,
    });
    let client = input.client;
    if (client === undefined) {
      const { createAgentsClient } =
        await import("#lib/agent/client-config.ts");
      client = await createAgentsClient({
        baseUrl: input.agentsUrl,
        timeoutMs,
        environment: env,
      });
    }
    if (client === null) {
      return { recorded: false, agentKey: null, refs: [] };
    }
    await client.register(
      { agent, links, source: input.source },
      { timeoutMs },
    );
    return {
      recorded: true,
      agentKey: agent.key,
      refs: links.map((link) => link.ref),
    };
  } catch (error: unknown) {
    if (!bestEffort) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const warning = emitWarning(message, input.quiet === true, input.stderr);
    return { recorded: false, agentKey: null, refs: [], warning };
  }
}

export function recordPrOwnershipForTarget(
  target: string | number,
  options: Omit<RecordPrOwnershipLinksInput, "targets"> & {
    readonly title?: string | undefined;
    readonly url?: string | undefined;
    readonly metadata?: Record<string, unknown> | undefined;
  },
): Promise<RecordPrOwnershipLinksResult> {
  const { title, url, metadata, ...rest } = options;
  return recordPrOwnershipLinks({
    ...rest,
    targets: [
      {
        ref: target,
        ...(title === undefined ? {} : { title }),
        ...(url === undefined ? {} : { url }),
        ...(metadata === undefined ? {} : { metadata }),
      },
    ],
  });
}
