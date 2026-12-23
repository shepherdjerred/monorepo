import {
  DEFAULT_MONOREPO_SLUG,
  normalizePullRequestRef,
  type NormalizedPullRequestRef,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import {
  recordPrOwnershipLinks,
  type PrOwnershipHerdrPort,
  type PrOwnershipLinkClient,
} from "#lib/agent/pr-link.ts";

export type PrClaimOptions = {
  readonly note?: string | undefined;
  readonly repo?: string | undefined;
  readonly agentsUrl?: string | undefined;
  readonly json: boolean;
};

export type PrUnclaimOptions = {
  readonly repo?: string | undefined;
  readonly agentsUrl?: string | undefined;
  readonly json: boolean;
};

export type PrClaimDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cwd?: string | undefined;
  readonly client?: PrOwnershipLinkClient | undefined;
  readonly herdr?: PrOwnershipHerdrPort | null | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
};

export type PrClaimResult = {
  readonly ok: true;
  readonly action: "claim" | "unclaim";
  readonly agentKey: string;
  readonly refs: readonly string[];
  readonly note?: string | undefined;
};

export function parsePullRequestArgs(
  rawArgs: readonly string[],
  defaultRepo: string = DEFAULT_MONOREPO_SLUG,
): NormalizedPullRequestRef[] {
  if (rawArgs.length === 0) {
    throw new Error("Provide at least one pull request number or reference");
  }
  const seen = new Set<string>();
  const refs: NormalizedPullRequestRef[] = [];
  for (const raw of rawArgs) {
    const parsed = normalizePullRequestRef(raw, defaultRepo);
    if (parsed === null) {
      throw new Error(`Invalid pull request reference: ${raw}`);
    }
    if (!seen.has(parsed.refId)) {
      seen.add(parsed.refId);
      refs.push(parsed);
    }
  }
  return refs;
}

async function mutatePrOwnership(
  action: "claim" | "unclaim",
  rawArgs: readonly string[],
  options: PrClaimOptions,
  deps: PrClaimDeps,
): Promise<PrClaimResult> {
  const defaultRepo = options.repo ?? DEFAULT_MONOREPO_SLUG;
  const parsedRefs = parsePullRequestArgs(rawArgs, defaultRepo);
  const note = options.note?.trim();
  const metadata = note !== undefined && note.length > 0 ? { note } : undefined;
  const recorded = await recordPrOwnershipLinks({
    targets: parsedRefs.map((ref) => ({
      ref: ref.refId,
      repo: ref.repo,
      url: `https://github.com/${ref.repo}/pull/${String(ref.number)}`,
      ...(metadata === undefined ? {} : { metadata }),
    })),
    source: action === "claim" ? "toolkit:pr-claim" : "toolkit:pr-unclaim",
    role: "owner",
    status: action === "claim" ? "claimed" : "released",
    repo: defaultRepo,
    agentsUrl: options.agentsUrl,
    env: deps.env,
    cwd: deps.cwd,
    client: deps.client,
    herdr: deps.herdr,
    bestEffort: false,
  });

  if (!recorded.recorded || recorded.agentKey === null) {
    throw new Error(`Failed to ${action} PR ownership in packages/agents`);
  }
  const result: PrClaimResult = {
    ok: true,
    action,
    agentKey: recorded.agentKey,
    refs: recorded.refs,
    ...(note !== undefined && note.length > 0 ? { note } : {}),
  };
  const out = deps.stdout ?? console.log;
  if (options.json) {
    out(JSON.stringify(result, null, 2));
  } else {
    const verb = action === "claim" ? "Claimed" : "Released";
    out(
      `${verb} ${String(result.refs.length)} PR(s) for ${result.agentKey}: ${result.refs.join(", ")}`,
    );
  }
  return result;
}

export function prClaimCommand(
  rawArgs: readonly string[],
  options: PrClaimOptions,
  deps: PrClaimDeps = {},
): Promise<PrClaimResult> {
  return mutatePrOwnership("claim", rawArgs, options, deps);
}

export function prUnclaimCommand(
  rawArgs: readonly string[],
  options: PrUnclaimOptions,
  deps: PrClaimDeps = {},
): Promise<PrClaimResult> {
  return mutatePrOwnership("unclaim", rawArgs, options, deps);
}
