import os from "node:os";
import {
  buildAgentEnvelope,
  isAgentEnvironment,
  normalizeMachineId,
} from "@shepherdjerred/agent-identity/detect";
import type { AgentsClient } from "#lib/agent/client.ts";
import type { ExtendedAgentLinkInput } from "@shepherdjerred/agent-identity/registry-contract";
import {
  getPullDetail,
  readBranchExtra,
  resolveBranchShas,
  resolveOpenPrNumber,
  type EnvMap,
  type GitHubApi,
  type GitRunner,
} from "./merge.ts";
import type { SpiceBranchMetadata } from "./spice-state.ts";

export type GitSpiceAgentsClient = Pick<AgentsClient, "register">;

export type RegisterSubmittedPrInput = {
  readonly env: EnvMap;
  readonly cwd: string;
  readonly remote: string;
  readonly trunk: string;
  readonly targets: readonly string[];
  readonly anchorBranch: string | null;
  readonly anchorSha: string;
  readonly title: string | undefined;
  readonly wantsReady: boolean;
  readonly postMap: ReadonlyMap<string, SpiceBranchMetadata>;
  readonly api: GitHubApi | null;
  readonly runGit: GitRunner;
  readonly agentsClient: GitSpiceAgentsClient | null | undefined;
  readonly isMockedSpawn: boolean;
};

export type RegisterSubmittedPrRuntime = {
  readonly io: { readonly env: EnvMap; readonly runGit: GitRunner };
  readonly parsed: {
    readonly repoCwd: string;
    readonly title: string | undefined;
    readonly wantsReady: boolean;
  };
  readonly cfg: { readonly remote: string; readonly trunk: string };
  readonly targets: readonly string[];
  readonly anchor: { readonly branch: string | null; readonly sha: string };
  readonly options: {
    readonly agentsClient?: GitSpiceAgentsClient | null | undefined;
    readonly spawnGitSpice?: unknown;
  };
};

export async function registerSubmittedPrLinksForSubmit(
  rt: RegisterSubmittedPrRuntime,
  postMap: ReadonlyMap<string, SpiceBranchMetadata>,
  api: GitHubApi | null,
): Promise<void> {
  await registerSubmittedPrLinks({
    env: rt.io.env,
    cwd: rt.parsed.repoCwd,
    remote: rt.cfg.remote,
    trunk: rt.cfg.trunk,
    targets: rt.targets,
    anchorBranch: rt.anchor.branch,
    anchorSha: rt.anchor.sha,
    title: rt.parsed.title,
    wantsReady: rt.parsed.wantsReady,
    postMap,
    api,
    runGit: rt.io.runGit,
    agentsClient: rt.options.agentsClient,
    isMockedSpawn: rt.options.spawnGitSpice !== undefined,
  });
}

const GH_REMOTE_RE =
  /^(?:(?:ssh:\/\/)?git@github\.com[:/]|https?:\/\/(?:[^@/\s]+@)?github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/.*)?$/u;

async function resolveRepoSlug(
  api: GitHubApi | null,
  runGit: GitRunner,
  cwd: string,
  remote: string,
): Promise<string | null> {
  if (api !== null) return api.repoSlug;
  const res = await runGit(["remote", "get-url", remote], cwd);
  if (res.exitCode !== 0) return null;
  const match = GH_REMOTE_RE.exec(res.stdout.trim());
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : `${match[1]}/${match[2]}`;
}

function tryMachineId(host: string): string | undefined {
  try {
    return normalizeMachineId(host);
  } catch {
    return undefined;
  }
}

async function resolveBranchPrNumber(
  branch: string,
  meta: SpiceBranchMetadata | undefined,
  input: RegisterSubmittedPrInput,
): Promise<number | null> {
  if (meta?.prNumber !== undefined) return meta.prNumber;
  if (input.api === null) return null;
  const extra = await readBranchExtra(input.runGit, input.cwd, branch);
  return resolveOpenPrNumber(undefined, extra.upstream ?? branch, input.api);
}

async function buildBranchPrLink(
  branch: string,
  repoSlug: string,
  shas: ReadonlyMap<string, string>,
  input: RegisterSubmittedPrInput,
): Promise<ExtendedAgentLinkInput | null> {
  const meta = input.postMap.get(branch);
  const prNumber = await resolveBranchPrNumber(branch, meta, input);
  if (prNumber === null) return null;

  const detail =
    input.api === null
      ? null
      : await getPullDetail(input.api, prNumber).catch(() => null);
  const headSha = shas.get(branch) ?? detail?.head?.sha;
  const baseBranch = meta?.baseName ?? input.trunk;
  const draft = detail?.draft ?? !input.wantsReady;
  const rawTitle =
    detail?.title ?? (branch === input.anchorBranch ? input.title : undefined);
  const title =
    rawTitle !== undefined && rawTitle.trim().length > 0 ? rawTitle : undefined;

  return {
    kind: "pr",
    ref: `${repoSlug}#${String(prNumber)}`,
    role: "creator",
    ...(title === undefined ? {} : { title }),
    url: `https://github.com/${repoSlug}/pull/${String(prNumber)}`,
    source: "git-spice",
    metadata: {
      ...(headSha === undefined ? {} : { headSha }),
      headBranch: branch,
      baseBranch,
      draft,
    },
  };
}

export async function registerSubmittedPrLinks(
  input: RegisterSubmittedPrInput,
): Promise<void> {
  try {
    if (input.agentsClient === null) return;
    if (input.agentsClient === undefined && input.isMockedSpawn) return;
    if (!isAgentEnvironment(input.env)) return;

    const repoSlug = await resolveRepoSlug(
      input.api,
      input.runGit,
      input.cwd,
      input.remote,
    );
    if (repoSlug === null) return;

    const branches =
      input.targets.length > 0
        ? input.targets
        : input.anchorBranch === null
          ? []
          : [input.anchorBranch];
    if (branches.length === 0) return;

    const shas = await resolveBranchShas(branches, input.runGit, input.cwd);
    const links: ExtendedAgentLinkInput[] = [];
    for (const branch of branches) {
      const link = await buildBranchPrLink(branch, repoSlug, shas, input);
      if (link !== null) links.push(link);
    }
    if (links.length === 0) return;

    const host = os.hostname();
    const agent = buildAgentEnvelope({
      env: input.env,
      context: {
        interactive: false,
        name: "agent",
        cwd: input.cwd,
        hostname: host,
        platform: process.platform,
        machineId: tryMachineId(host),
        branch: input.anchorBranch ?? undefined,
        worktree: input.cwd,
        repoHead: input.anchorSha,
      },
    });
    let client = input.agentsClient;
    if (client === undefined) {
      const { createAgentsClient } =
        await import("#lib/agent/client-config.ts");
      client = await createAgentsClient({
        timeoutMs: 2000,
        environment: input.env,
      });
    }
    await client.register(
      { agent, links, source: "git-spice" },
      { timeoutMs: 2000 },
    );
  } catch {
    // Best-effort: never fail git-spice submit when packages/agents is offline.
  }
}
