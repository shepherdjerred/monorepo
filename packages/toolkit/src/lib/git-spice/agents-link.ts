import { isAgentEnvironment } from "@shepherdjerred/agent-identity/detect";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  recordPrOwnershipLinks,
  type PrOwnershipLinkTarget,
} from "#lib/agent/pr-link.ts";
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
  readonly stderr?: ((line: string) => void) | undefined;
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
    readonly stderr?: ((line: string) => void) | undefined;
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
    stderr: rt.options.stderr,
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

function pickBranchTitle(
  detailTitle: string | undefined,
  branch: string,
  input: RegisterSubmittedPrInput,
): string | undefined {
  const raw =
    detailTitle ?? (branch === input.anchorBranch ? input.title : undefined);
  return raw !== undefined && raw.trim().length > 0 ? raw : undefined;
}

async function buildBranchPrTarget(
  branch: string,
  repoSlug: string,
  shas: ReadonlyMap<string, string>,
  input: RegisterSubmittedPrInput,
): Promise<PrOwnershipLinkTarget | null> {
  const meta = input.postMap.get(branch);
  const prNumber = await resolveBranchPrNumber(branch, meta, input);
  if (prNumber === null) return null;

  const detail =
    input.api === null
      ? null
      : await getPullDetail(input.api, prNumber).catch(() => null);
  const headSha = shas.get(branch) ?? detail?.head?.sha;
  const title = pickBranchTitle(detail?.title, branch, input);

  return {
    ref: `${repoSlug}#${String(prNumber)}`,
    repo: repoSlug,
    role: "creator",
    status: "claimed",
    ...(title === undefined ? {} : { title }),
    url: `https://github.com/${repoSlug}/pull/${String(prNumber)}`,
    source: "git-spice",
    metadata: {
      ...(headSha === undefined ? {} : { headSha }),
      headBranch: branch,
      baseBranch: meta?.baseName ?? input.trunk,
      draft: detail?.draft ?? !input.wantsReady,
    },
  };
}

function targetBranches(input: RegisterSubmittedPrInput): readonly string[] {
  if (input.targets.length > 0) return input.targets;
  return input.anchorBranch === null ? [] : [input.anchorBranch];
}

async function collectSubmittedTargets(
  repoSlug: string,
  branches: readonly string[],
  input: RegisterSubmittedPrInput,
): Promise<PrOwnershipLinkTarget[]> {
  const shas = await resolveBranchShas(branches, input.runGit, input.cwd);
  const targets: PrOwnershipLinkTarget[] = [];
  for (const branch of branches) {
    const target = await buildBranchPrTarget(branch, repoSlug, shas, input);
    if (target !== null) targets.push(target);
  }
  return targets;
}

function shouldRegisterSubmitLinks(input: RegisterSubmittedPrInput): boolean {
  if (input.agentsClient === null) return false;
  if (input.agentsClient === undefined && input.isMockedSpawn) return false;
  return isAgentEnvironment(input.env);
}

export async function registerSubmittedPrLinks(
  input: RegisterSubmittedPrInput,
): Promise<void> {
  if (!shouldRegisterSubmitLinks(input)) return;
  try {
    const repoSlug = await resolveRepoSlug(
      input.api,
      input.runGit,
      input.cwd,
      input.remote,
    );
    const branches = targetBranches(input);
    if (repoSlug === null || branches.length === 0) return;
    const targets = await collectSubmittedTargets(repoSlug, branches, input);
    if (targets.length === 0) return;

    await recordPrOwnershipLinks({
      targets,
      source: "git-spice",
      role: "creator",
      status: "claimed",
      repo: repoSlug,
      env: input.env,
      cwd: input.cwd,
      branch: input.anchorBranch ?? undefined,
      worktree: input.cwd,
      repoHead: input.anchorSha,
      client: input.agentsClient,
      herdr: input.agentsClient === undefined ? undefined : null,
      bestEffort: true,
      stderr: input.stderr,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    (input.stderr ?? console.error)(
      `toolkit: warning: failed to record PR ownership link: ${message}`,
    );
  }
}
