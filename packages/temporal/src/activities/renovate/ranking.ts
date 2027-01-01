import { tmpdir } from "node:os";
import path from "node:path";
import {
  GitHubClient,
  type GitHubReleaseHistory,
} from "@shepherdjerred/ops-clients/github.ts";
import {
  compareRankedRenovateUpdates,
  RenovateRankingSnapshotSchema,
  type RenovateRankingSnapshot,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { envForEvidenceCollector } from "#activities/agent/agent-task-env.ts";
import { safeHeartbeat } from "#activities/agent/agent-task-runtime.ts";
import { activityCancellationSignalOrUndefined } from "#activities/temporal-context.ts";
import {
  rootInstallWithoutHooks,
  withTemporaryMonorepoClone,
  type BotCloneCommandRunner,
} from "#activities/bot-clone.ts";
import {
  ClassifiedCommandError,
  classifyCommandFailure,
} from "#activities/command-failure.ts";
import { captureCommand } from "#activities/command-runner.ts";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import { compareSemver } from "#activities/ops/renovate-delta/semver-utils.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { collectRenovateAdvisories } from "./advisories/collect-advisories.ts";
import {
  extractReleaseEvidence,
  rankLookupTargets,
  type ReleaseEvidence,
} from "./ranking-assess.ts";
import { githubReleaseSource } from "./ranking-diagnostics.ts";
import {
  parseRenovateLookupInventory,
  type LookupTarget,
} from "./ranking-report.ts";
import { readInstalledVersionEvidence } from "./ranking-evidence/ranking-lock-evidence.ts";
import { addBunLockfileUpdates } from "./ranking-lookup/ranking-bun-lockfile.ts";
import { dateDockerUpdates } from "./ranking-lookup/ranking-docker-dates.ts";
import { readRenovateSourceLookups } from "./ranking-lookup/ranking-source-lookups.ts";
import {
  readXenforoSecurity,
  retainXenforoSecurityNotices,
  XENFORO_SECURITY_UNAVAILABLE,
} from "./xenforo-security.ts";
import {
  checkPlutoniumArtifact,
  mergeArtifactCheck,
  type ArtifactCheck,
} from "./plutonium-artifact.ts";

const OWNER = "shepherdjerred";
const REPOSITORY = "monorepo";
const REPO_URL = `https://github.com/${OWNER}/${REPOSITORY}.git`;
const RENOVATE_SCRIPT = "scripts/tools/renovate-dry-run.ts";

async function optionalEvidence<T>(
  read: () => Promise<T>,
  failed: () => void,
): Promise<T | null> {
  try {
    return await read();
  } catch {
    failed();
    return null;
  }
}

function isDigestOnlyTarget(entry: LookupTarget): boolean {
  const { currentDigest, digest, currentVersion, targetVersion } = entry.target;
  if (
    currentDigest === digest ||
    currentVersion === null ||
    targetVersion === null
  ) {
    return false;
  }
  return (
    currentVersion === targetVersion ||
    compareSemver(currentVersion, targetVersion) === 0
  );
}

async function readReleaseEvidence(
  targets: readonly LookupTarget[],
  github: Pick<GitHubClient, "releasesBetweenWithCoverage">,
  signal?: AbortSignal,
): Promise<{
  evidence: ReadonlyMap<LookupTarget, ReleaseEvidence>;
  failed: string[];
}> {
  const lookups = new Map<string, Promise<GitHubReleaseHistory | null>>();
  const evidence = new Map<LookupTarget, ReleaseEvidence>();
  const failed: string[] = [];
  await mapWithBoundedConcurrency(targets, 4, async (entry) => {
    signal?.throwIfAborted();
    if (
      entry.target.datasource === "git-refs" &&
      entry.target.currentValue === "HEAD" &&
      entry.target.currentDigest !== null &&
      entry.target.digest !== null &&
      entry.target.targetVersion === entry.target.digest &&
      entry.target.sourceUrl !== undefined
    ) {
      evidence.set(entry, {
        breaking: false,
        urls: [
          `${entry.target.sourceUrl}/compare/${entry.target.currentDigest}...${entry.target.digest}`,
        ],
        complete: true,
        sourceStatus: "digest-only",
      });
      return;
    }
    if (isDigestOnlyTarget(entry)) {
      evidence.set(entry, {
        breaking: false,
        urls: [],
        complete: true,
        sourceStatus: "digest-only",
      });
      return;
    }
    const source = githubReleaseSource(entry);
    if (source === null || entry.target.targetVersion === null) {
      evidence.set(entry, {
        breaking: false,
        urls: [],
        complete: false,
        sourceStatus: "no-github-source",
      });
      return;
    }
    const key = `${source.owner}/${source.name}`;
    const request =
      lookups.get(key) ??
      optionalEvidence(
        () =>
          github.releasesBetweenWithCoverage({
            ...source,
            // Repositories with large release notes can time out at 100 per page.
            maxPages: 15,
            pageSize: 20,
          }),
        () => {
          failed.push(key);
        },
      );
    lookups.set(key, request);
    const history = await request;
    evidence.set(
      entry,
      history === null
        ? {
            breaking: false,
            urls: [],
            complete: false,
            sourceStatus: "fetch-failed",
          }
        : extractReleaseEvidence(entry, history.releases, history.complete),
    );
  });
  return { evidence, failed: failed.sort() };
}

export function createLookupCommandRunner(
  dir: string,
  signal: AbortSignal | undefined,
) {
  const stripped = Object.fromEntries(
    Object.keys(Bun.env).map((name) => [name, undefined]),
  );
  const safeEnv = envForEvidenceCollector(dir);
  return async (
    command: string[],
    options: {
      cwd: string;
      env?: Record<string, string | undefined>;
    },
  ): Promise<string> => {
    const result = await captureCommand(command, {
      cwd: options.cwd,
      env: {
        ...stripped,
        ...safeEnv,
        GIT_TERMINAL_PROMPT: "0",
        ...options.env,
      },
      ...(signal === undefined ? {} : { signal }),
    });
    if (result.exitCode !== 0) {
      // Even subprocesses limited to read credentials may include them or a
      // private registry URL in diagnostics. Report a fixed reason instead of
      // forwarding raw stdout/stderr.
      throw new ClassifiedCommandError(
        `Renovate inventory command (${command.slice(0, 2).join(" ")})`,
        result.exitCode,
        classifyCommandFailure(result),
      );
    }
    return result.stdout.trim();
  };
}

async function collectRenovateRanking(input: {
  readonly temp: string;
  readonly repoDir: string;
  readonly run: BotCloneCommandRunner;
  readonly signal: AbortSignal | undefined;
  readonly scannedAt: Date;
  readonly previous: RenovateRankingSnapshot | undefined;
}): Promise<{ snapshot: RenovateRankingSnapshot; artifact: ArtifactCheck }> {
  const { temp, repoDir, run, signal, scannedAt, previous } = input;
  const baseSha = await run(["git", "rev-parse", "HEAD"], { cwd: repoDir });
  const { token } = await createGitHubAppInstallationToken({
    permissions: { contents: "read" },
  });
  const github = new GitHubClient({
    owner: OWNER,
    name: REPOSITORY,
    token: () => Promise.resolve(token),
  });

  safeHeartbeat({ phase: "install" });
  await rootInstallWithoutHooks(repoDir, run);
  safeHeartbeat({ phase: "renovate-lookup" });
  const renovateVersion = await run(["bun", RENOVATE_SCRIPT, "--version"], {
    cwd: repoDir,
  });
  const reportPath = path.join(temp, "renovate.json");
  const config: unknown = await Bun.file(
    path.join(repoDir, "renovate.json"),
  ).json();
  await run(
    [
      "bun",
      RENOVATE_SCRIPT,
      "lookup",
      "--report-path",
      reportPath,
      "--isolated-checkout",
    ],
    {
      cwd: repoDir,
      env: {
        BUN_INSTALL_CACHE_DIR: path.join(temp, "bun-install-cache"),
        RENOVATE_GITHUB_COM_TOKEN: token,
        DOCKERHUB_RENOVATE_TOKEN: Bun.env["DOCKERHUB_RENOVATE_TOKEN"],
        LOG_LEVEL: "warn",
      },
    },
  );
  const [reportText, resolveInstalledVersion, sourceLookups] =
    await Promise.all([
      Bun.file(reportPath).text(),
      readInstalledVersionEvidence(repoDir, run),
      readRenovateSourceLookups({ repoDir, githubToken: token, signal }),
    ]);
  safeHeartbeat({ phase: "docker-release-dates" });
  const dated = await dateDockerUpdates(JSON.parse(reportText), config, {
    signal,
  });
  safeHeartbeat({ phase: "bun-lockfile-updates" });
  const locked = await addBunLockfileUpdates(dated.report, config, {
    resolveInstalledVersion,
    now: scannedAt,
    signal,
  });
  const inventory = parseRenovateLookupInventory(
    locked.report,
    config,
    scannedAt,
    { baseSha, resolveInstalledVersion, sourceLookups },
  );
  const warnings = [
    ...inventory.warnings,
    ...dated.warnings,
    ...locked.warnings,
  ];
  safeHeartbeat({
    phase: "collect-evidence",
    targets: inventory.targets.length,
  });
  const [advisoryResult, releases, xenforoSecurity, artifact] =
    await Promise.all([
      collectRenovateAdvisories({
        targets: inventory.targets,
        // Leave five minutes of the 55-minute Activity for ranking and storage.
        imageScanDeadlineMs: scannedAt.getTime() + 50 * 60_000,
        githubToken: token,
        tempDir: temp,
        ...(signal === undefined ? {} : { signal }),
      }),
      readReleaseEvidence(inventory.targets, github, signal),
      readXenforoSecurity(repoDir, signal === undefined ? {} : { signal }),
      checkPlutoniumArtifact(repoDir, { signal }),
    ]);
  signal?.throwIfAborted();
  const advisories = advisoryResult.impacts;
  if (releases.failed.length > 0) {
    warnings.push(
      `Release notes could not be read for ${releases.failed.join(", ")}.`,
    );
  }
  const advisoryWarnings = advisoryResult.warnings;
  warnings.push(...advisoryWarnings);
  if (xenforoSecurity.candidates === null)
    warnings.push(XENFORO_SECURITY_UNAVAILABLE);
  const partialReleaseNotes = [...releases.evidence.values()].some(
    (item) => !item.complete,
  );
  const ranking = RenovateRankingSnapshotSchema.parse({
    scannedAt: scannedAt.toISOString(),
    baseSha,
    renovateVersion,
    lookupWarnings: inventory.lookupWarnings,
    exclusions: inventory.exclusions,
    deprecations: inventory.deprecations,
    coverage:
      partialReleaseNotes ||
      inventory.incompleteLookups > 0 ||
      advisoryWarnings.length > 0 ||
      xenforoSecurity.candidates === null
        ? "partial"
        : "complete",
    warnings: warnings.sort(),
    candidates: [
      ...rankLookupTargets(inventory.targets, {
        advisories,
        releases: releases.evidence,
        now: scannedAt,
      }),
      ...(xenforoSecurity.candidates ?? []),
    ].sort(compareRankedRenovateUpdates),
  });
  return {
    snapshot: RenovateRankingSnapshotSchema.parse(
      mergeArtifactCheck(
        retainXenforoSecurityNotices(
          ranking,
          previous,
          xenforoSecurity.reviewedThrough,
        ),
        artifact,
      ),
    ),
    artifact,
  };
}

export async function rankRenovateUpdates(
  scannedAt: Date,
  previous?: RenovateRankingSnapshot,
): Promise<{ snapshot: RenovateRankingSnapshot; artifact: ArtifactCheck }> {
  const signal = activityCancellationSignalOrUndefined();
  return await withActivityHeartbeat(
    {
      intervalMs: 15_000,
      heartbeat: () => {
        safeHeartbeat({ phase: "ranking" });
      },
    },
    () =>
      withTemporaryMonorepoClone(
        {
          prefix: "renovate-ranking-",
          rootDir: tmpdir(),
          repoDirName: "repo",
          repoUrl: REPO_URL,
          branch: "main",
          createCommandRunner: (temp) =>
            createLookupCommandRunner(temp, signal),
          onBeforeClone: () => {
            safeHeartbeat({ phase: "clone-main" });
          },
        },
        async ({ tempDir, repoDir, commandRunner }) =>
          await collectRenovateRanking({
            temp: tempDir,
            repoDir,
            run: commandRunner,
            signal,
            scannedAt,
            previous,
          }),
      ),
  );
}
