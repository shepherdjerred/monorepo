import nodePath from "node:path";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import {
  applyRemediationChanges,
  collectRemediationChanges,
  RemediationRefusedError,
  type RemediationCheckout,
} from "#activities/remediation/checkout-changes.ts";
import {
  createRemediationCheckout,
  createRemediationGitRunner,
  runTurnInCheckout,
  type stopAgentProcesses,
} from "#activities/remediation/checkouts.ts";
import {
  createScratchWorkspace,
  formatRemediationFiles,
  isolatedRemediationCommandEnv,
  unifiedDiffForFiles,
} from "#activities/remediation/codex-pr-remediation-git.ts";
import { TOOLCHAIN_MOUNTS } from "#activities/renovate/bundle-sandbox.ts";
import type {
  assessSeasonEvidence,
  SeasonEvidenceAssessment,
} from "#activities/scout/scout-season-evidence.ts";
import type {
  runSeasonAgent,
  SeasonAgentRunResult,
} from "#activities/scout/scout-season-refresh-codex.ts";
import { runCommand as runGit } from "#activities/scout/scout-season-refresh-git.ts";
import type { findSeasonPullRequest, publishSeasonRefresh } from "./publish.ts";

export const SEASONS_FILE =
  "packages/scout-for-lol/packages/data/src/seasons.ts";
const SEASONS_TEST_FILE =
  "packages/scout-for-lol/packages/data/src/seasons.test.ts";
// Keep marketing changelog edits inside the same staged change set.
export const CHANGELOG_FILE =
  "packages/scout-for-lol/packages/frontend/src/data/changelog.tsx";
const SEASON_PATHS = new Set([SEASONS_FILE, SEASONS_TEST_FILE, CHANGELOG_FILE]);

export const NO_DRIFT_SENTINEL = "NO_DRIFT";
export const DRIFTED_SENTINEL = "DRIFTED";

type CommandRunner = typeof runCommand;

export type SeasonRefreshDependencies = {
  repoUrl: string;
  install: (repoDir: string, run: CommandRunner) => Promise<void>;
  runAgent: typeof runSeasonAgent;
  stopProcesses?: typeof stopAgentProcesses;
  /** Wraps the commands that run the agent's own test file. */
  sandbox: typeof seasonSandbox;
  assess: typeof assessSeasonEvidence;
  publish: (
    input: Omit<Parameters<typeof publishSeasonRefresh>[0], "ghToken">,
  ) => ReturnType<typeof publishSeasonRefresh>;
  findPullRequest: (
    input: Omit<Parameters<typeof findSeasonPullRequest>[0], "ghToken">,
  ) => ReturnType<typeof findSeasonPullRequest>;
};

/**
 * Run commands without network, with only the toolchain, one checkout and its
 * new home directory. The worker's seccomp profile allows exactly this set of
 * namespaces, so `--unshare-all` does not work here. Bun needs /proc, and a new
 * one cannot be mounted in a container that masks parts of its own, so this
 * binds the existing one. The user namespace keeps the environment, memory and
 * files of other processes closed.
 */
export function seasonSandbox({
  dir,
  repoDir,
  run,
}: {
  dir: string;
  repoDir: string;
  run: CommandRunner;
}): CommandRunner {
  return (command, options) =>
    run(
      [
        "bwrap",
        "--unshare-user",
        "--unshare-ipc",
        "--unshare-pid",
        "--unshare-net",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        ...TOOLCHAIN_MOUNTS.flatMap((path) => ["--ro-bind-try", path, path]),
        "--ro-bind",
        "/proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--bind",
        dir,
        dir,
        "--ro-bind",
        `${repoDir}/.git`,
        `${repoDir}/.git`,
        "--chdir",
        options.cwd,
        "--",
        ...command,
      ],
      options,
    );
}

type SeasonCheckout = {
  checkout: RemediationCheckout;
  sandboxed: CommandRunner;
};

/** An installed checkout, on a worker where the sandbox works. */
async function prepareCheckout(
  deps: SeasonRefreshDependencies,
  input: { tempDir: string; label: string; baseSha: string },
): Promise<SeasonCheckout> {
  const checkout = await createRemediationCheckout({
    ...input,
    repoUrl: deps.repoUrl,
    commandRunner: runGit,
    sourceEnv: Bun.env,
  });
  const { dir, repoDir } = checkout;
  const run: CommandRunner = (command, options) =>
    runCommand(command, {
      ...options,
      env: isolatedRemediationCommandEnv({
        ...options.env,
        HOME: nodePath.join(dir, "home"),
        XDG_CACHE_HOME: undefined,
      }),
    });
  const sandboxed = deps.sandbox({ dir, repoDir, run });
  try {
    await sandboxed(["bun", "-e", "process.exit(0)"], { cwd: repoDir });
  } catch (error: unknown) {
    throw new Error("The season refresh sandbox does not work on this worker", {
      cause: error,
    });
  }
  // The agent and the checks both run the season tests, which need an
  // installed workspace. This install leaves Git hooks off.
  await deps.install(repoDir, run);
  return { checkout, sandboxed };
}

function textOf(path: string, content: Uint8Array | undefined): string {
  if (content === undefined || content.length === 0) {
    throw new RemediationRefusedError(path, "it was emptied or removed");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      content,
    );
  } catch {
    throw new RemediationRefusedError(path, "it is not valid UTF-8");
  }
}

export type SeasonProposal = {
  agent: SeasonAgentRunResult;
  baseSha: string;
  /** The checked contents of each changed file. */
  contents: Map<string, string>;
  diff: string;
  assessment: SeasonEvidenceAssessment;
};

/** Format and check the season files in a checkout the agent never used. */
async function checkEdits(
  deps: SeasonRefreshDependencies,
  { checkout, sandboxed }: SeasonCheckout,
  agentRepoDir: string,
  resultText: string,
): Promise<Pick<SeasonProposal, "contents" | "diff" | "assessment">> {
  const { repoDir } = checkout;
  const collect = async (workTree: string) => {
    const { changes } = await collectRemediationChanges({
      trusted: checkout,
      workTree,
      isAllowedPath: (path) => SEASON_PATHS.has(path),
    });
    return changes;
  };
  const proposed = await collect(agentRepoDir);
  // Before the formatter, which would fail on the same file as a retryable error.
  for (const { path, content } of proposed) textOf(path, content);
  await applyRemediationChanges(repoDir, proposed);
  await formatRemediationFiles({
    repoDir,
    changedFiles: proposed.map((change) => change.path),
    commandRunner: checkout.run,
  });
  const formatted = await collect(repoDir);
  const contents = new Map(
    formatted.map(({ path, content }) => [path, textOf(path, content)]),
  );
  const files = [...contents.keys()];
  const diff =
    files.length > 0
      ? await unifiedDiffForFiles(repoDir, files, checkout.run)
      : "";
  const assessment = await deps.assess({
    resultText,
    filesChanged: files.length,
    repoDir,
    diff,
    seasonsFile: SEASONS_FILE,
    // The tests run without network, and see only this checkout and the
    // toolchain.
    runCommand: sandboxed,
  });
  return { contents, diff, assessment };
}

/**
 * Let the agent work in its own checkout, then take only the season files from
 * it and check them in a second checkout of the same commit.
 */
export async function proposeSeasonRefresh(
  input: {
    workdir?: string;
    model?: string;
    maxTurns?: number;
    activityStartedAtMs: number;
  },
  deps: SeasonRefreshDependencies,
): Promise<SeasonProposal> {
  const { tempDir, cleanup } = await createScratchWorkspace("season-refresh");
  try {
    const git = await createRemediationGitRunner(tempDir, {
      tempDir,
      commandRunner: runGit,
      sourceEnv: Bun.env,
    });
    const ref = await git(
      ["git", "ls-remote", "--exit-code", deps.repoUrl, "refs/heads/main"],
      { cwd: tempDir },
    );
    const baseSha = ref.split("\t", 1)[0] ?? "";

    let agentRepoDir = input.workdir;
    if (agentRepoDir === undefined) {
      const prepared = await prepareCheckout(deps, {
        tempDir,
        label: "agent",
        baseSha,
      });
      agentRepoDir = prepared.checkout.repoDir;
    }
    const turn = {
      activityStartedAtMs: input.activityStartedAtMs,
      workdir: agentRepoDir,
      model: input.model ?? "gpt-6-luna",
      maxTurns: input.maxTurns ?? 40,
      seasonsFile: SEASONS_FILE,
      seasonsTestFile: SEASONS_TEST_FILE,
      changelogFile: CHANGELOG_FILE,
      noDriftSentinel: NO_DRIFT_SENTINEL,
      driftedSentinel: DRIFTED_SENTINEL,
    };
    // A checkout that the caller gave is not this job's to clear.
    const agent = await (input.workdir === undefined
      ? runTurnInCheckout(
          agentRepoDir,
          () => deps.runAgent(turn),
          deps.stopProcesses,
        )
      : deps.runAgent(turn));

    // From here on nothing runs in the agent's checkout.
    const prepared = await prepareCheckout(deps, {
      tempDir,
      label: "check",
      baseSha,
    });
    const checked = await checkEdits(
      deps,
      prepared,
      agentRepoDir,
      agent.resultText.trim(),
    );
    return { agent, baseSha, ...checked };
  } finally {
    await cleanup().catch((error: unknown) => {
      console.warn(
        JSON.stringify({
          level: "warning",
          component: "scout-season-refresh",
          msg: "Failed to clean up workdir",
          tempDir,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    });
  }
}
