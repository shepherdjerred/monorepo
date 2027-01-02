import {
  botCloneCacheDir,
  rootInstallWithoutHooks,
} from "#activities/bot-clone.ts";
import { createPullRequestToken } from "#lib/github-app-token.ts";
import {
  fetchOpenMonorepoPrs,
  filterOutAlreadyOpenPrGroups,
  type OpenRemediationPr,
} from "./vuln/open-pr-dedupe.ts";
import {
  runCodexPrRemediation,
  type CodexPrRemediationDependencies,
  type CodexPrVerificationResult,
} from "#activities/remediation/codex-pr-remediation.ts";
import { RemediationRefusedError } from "#activities/remediation/checkout-changes.ts";
import { isolatedRemediationCommandEnv } from "#activities/remediation/codex-pr-remediation-git.ts";
import {
  FullCatalogSchema,
  VERSION_CATALOG_PATH,
} from "#activities/remediation/version-catalog-schema.ts";
import {
  runCommand as defaultRunCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import type { ReportRemediationV1 } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import {
  groupVulnerabilities,
  type GroupedVulnerability,
  type MainVulnScanResult,
} from "#shared/reports/main-vuln-scan-report.ts";
import {
  assertBunLockVersions,
  assertManifestVersions,
  assertUnambiguousJson,
  isNotLower,
  isTargetAdvisoryResolved,
} from "#activities/remediation/main-vuln-version-check.ts";

export function isAllowedMainVulnPath(path: string): boolean {
  const forbidden =
    path === ".trivyignore" ||
    path.includes("node_modules/") ||
    path.startsWith("sandbox/") ||
    path.endsWith("/.trivyignore");
  return (
    !forbidden &&
    (path === "package.json" ||
      path === "bun.lock" ||
      path === VERSION_CATALOG_PATH ||
      /^packages\/.+\/package\.json$/u.test(path))
  );
}

/** Advisories in Cargo, Go, Python, or container images are reported without a proposal. */
function isProposable(group: GroupedVulnerability): boolean {
  return (
    group.source !== "image" &&
    group.fixedVersion !== undefined &&
    group.targets.every((target) => isAllowedMainVulnPath(target))
  );
}

export type MainVulnRemediationDependencies = CodexPrRemediationDependencies & {
  listOpenPrs?: () => Promise<readonly OpenRemediationPr[]>;
};

export function buildMainVulnRemediationPrompt(
  fixableGroups: readonly GroupedVulnerability[],
  omittedCount: number,
): string {
  const advisoryLines = fixableGroups
    .map((group) => {
      const titleSuffix = group.title === undefined ? "" : ` — ${group.title}`;
      const urlSuffix =
        group.primaryUrl === undefined ? "" : ` (${group.primaryUrl})`;
      return `- [${group.severity}] ${group.vulnerabilityId}: ${group.pkgName}@${group.installedVersion} -> fixed in >= ${group.fixedVersion ?? "unknown"} | targets: ${group.targets.join(", ")}${titleSuffix}${urlSuffix}`;
    })
    .join("\n");

  return [
    "You are remediating fixable HIGH/CRITICAL Trivy dependency advisories detected on `main`.",
    "",
    `Fixable advisories (${String(fixableGroups.length)}; ${String(omittedCount)} other advisories omitted):`,
    advisoryLines,
    "",
    "Instructions:",
    "1. Upgrade affected dependencies and pins to `>= fixedVersion` across the reported target manifests/lockfiles.",
    "2. This is a single Bun workspace with one root `bun.lock`: edit `package.json`, then run `bun install --ignore-scripts --minimum-release-age=0` at the repository root. NEVER use npm, yarn, pnpm, or per-package lockfiles.",
    "3. One edit of any other kind refuses the whole proposal. The accepted edits are:",
    "   - a higher version of an existing dependency in a `package.json`, for the same package (keep an `npm:` alias);",
    "   - a new or higher plain version in `overrides` of the root `package.json`. Use this for transitive packages and for packages whose version is `catalog:`, and leave the root `catalog` as it is;",
    "   - the `bun.lock` that `bun install` writes, if no existing entry gets a lower version or another source;",
    "   - a higher `value` in `packages/version-catalog/src/catalog.json`.",
    "4. NEVER edit any other field or file, `.trivyignore` and source code included. Do not add, remove, replace or alias dependencies. Leave out an advisory that needs such a change.",
    "5. Verify `bun install --frozen-lockfile --ignore-scripts` before finishing. Type checks run in CI. Do NOT run `git commit` or `git push`.",
  ].join("\n");
}

export async function countAddressedVulnerabilities(
  repoDir: string,
  verifiedFiles: readonly string[],
  allGroups: readonly GroupedVulnerability[],
): Promise<{ resolvedCount: number; unresolvedCount: number }> {
  const verifiedSet = new Set(verifiedFiles);
  const contentCache = new Map<string, string>();

  const readTarget = async (target: string): Promise<string> => {
    const cached = contentCache.get(target);
    if (cached !== undefined) {
      return cached;
    }
    const file = Bun.file(`${repoDir}/${target}`);
    const text = (await file.exists()) ? await file.text() : "";
    contentCache.set(target, text);
    return text;
  };

  let resolvedCount = 0;
  let unresolvedCount = 0;
  for (const group of allGroups) {
    if (group.fixedVersion === undefined) {
      unresolvedCount += 1;
      continue;
    }
    const fixedGroup = { ...group, fixedVersion: group.fixedVersion };
    const targetsTouched = group.targets.every((target) =>
      verifiedSet.has(target),
    );
    if (!targetsTouched) {
      unresolvedCount += 1;
      continue;
    }
    let anyTargetStillVulnerable = false;
    for (const target of group.targets) {
      const content = await readTarget(target);
      if (!isTargetAdvisoryResolved(target, content, fixedGroup)) {
        anyTargetStillVulnerable = true;
        break;
      }
    }
    if (anyTargetStillVulnerable) {
      unresolvedCount += 1;
    } else {
      resolvedCount += 1;
    }
  }
  return { resolvedCount, unresolvedCount };
}

function assertCatalogVersions(beforeText: string, afterText: string): void {
  const before = FullCatalogSchema.parse(JSON.parse(beforeText));
  const after = FullCatalogSchema.parse(JSON.parse(afterText));
  const withoutValues = (catalog: typeof before): unknown => ({
    ...catalog,
    entries: catalog.entries.map((entry) => ({ ...entry, value: "" })),
  });
  const onlyVersions = after.entries.every(({ value, digest }, index) => {
    const old = before.entries[index]?.value;
    if (digest !== undefined && old !== value)
      throw new Error(
        "A chart version and its archive checksum must be reviewed together",
      );
    return (
      value === old ||
      (old !== undefined &&
        /^[\w.+-]+(?:@sha256:[0-9a-f]{64})?$/u.test(value) &&
        isNotLower(value.split("@")[0], old.split("@")[0]))
    );
  });
  if (
    !onlyVersions ||
    !Bun.deepEquals(withoutValues(before), withoutValues(after))
  ) {
    throw new Error("Fields other than versions modified in the catalog");
  }
}

function assertFileVersions(file: string, before: string, after: string): void {
  assertUnambiguousJson(file, after);
  if (file === VERSION_CATALOG_PATH) {
    assertCatalogVersions(before, after);
  } else if (file.endsWith("package.json")) {
    assertManifestVersions(file, before, after);
  } else if (file === "bun.lock") {
    assertBunLockVersions(before, after);
  } else {
    throw new Error(`${file} is not a file this job updates`);
  }
}

/** This job only raises versions, so any other change ends the proposal. */
async function assertOnlyVersionsChanged(
  repoDir: string,
  changedFiles: readonly string[],
): Promise<void> {
  for (const file of changedFiles) {
    const before = await defaultRunCommand(["git", "show", `HEAD:${file}`], {
      cwd: repoDir,
      trimStdout: false,
    });
    const after = await Bun.file(`${repoDir}/${file}`).text();
    assertFileVersions(file, before, after);
  }
}

/**
 * Checks that read the proposal and execute nothing from it. Builds and type
 * checks execute the proposed packages, so they are left to CI.
 */
async function checkProposedVersions(input: {
  repoDir: string;
  changedFiles: readonly string[];
  commandRunner: GitCommandRunner;
}): Promise<string[]> {
  await assertOnlyVersionsChanged(input.repoDir, input.changedFiles);
  const checks = ["same packages and sources, no existing entry lowered"];
  if (
    input.changedFiles.some(
      (file) => file === "bun.lock" || file.endsWith("package.json"),
    )
  ) {
    await input.commandRunner(
      ["bun", "install", "--frozen-lockfile", "--ignore-scripts"],
      {
        cwd: input.repoDir,
        env: isolatedRemediationCommandEnv({
          BUN_INSTALL_CACHE_DIR: botCloneCacheDir(input.repoDir),
        }),
      },
    );
    checks.push("bun install --frozen-lockfile");
  }
  return checks;
}

export async function verifyMainVulnRemediation(input: {
  repoDir: string;
  changedFiles: readonly string[];
  allGroups: readonly GroupedVulnerability[];
  commandRunner?: GitCommandRunner;
}): Promise<CodexPrVerificationResult> {
  const commandRunner = input.commandRunner ?? defaultRunCommand;
  const totalCount = input.allGroups.length;
  if (input.changedFiles.length === 0) {
    return {
      verifiedFiles: [],
      resolvedCount: 0,
      unresolvedCount: totalCount,
      verificationSummary:
        "No allowed manifest or lockfile changes were produced.",
    };
  }

  let executedChecks: string[];
  try {
    executedChecks = await checkProposedVersions({
      repoDir: input.repoDir,
      changedFiles: input.changedFiles,
      commandRunner,
    });
  } catch (error: unknown) {
    // Refused, so that the report shows it and the turn is not paid for again.
    const message = error instanceof Error ? error.message : String(error);
    throw new RemediationRefusedError(
      input.changedFiles.join(", ").slice(0, 100),
      message.slice(0, 300),
    );
  }

  const counts = await countAddressedVulnerabilities(
    input.repoDir,
    input.changedFiles,
    input.allGroups,
  );
  if (counts.resolvedCount === 0) {
    throw new RemediationRefusedError(
      input.changedFiles.join(", ").slice(0, 100),
      "no reported advisory moved to a patched version",
    );
  }

  return {
    verifiedFiles: [...input.changedFiles],
    resolvedCount: counts.resolvedCount,
    unresolvedCount: counts.unresolvedCount,
    autoMerge: false,
    verificationSummary: `Verified (${executedChecks.join(", ")}); builds and type checks run only in the merge CI; addressed ${String(counts.resolvedCount)}/${String(totalCount)} grouped HIGH/CRITICAL advisories (${String(counts.unresolvedCount)} remaining).`,
  };
}

export async function remediateMainVulnerabilities(
  scanResult: MainVulnScanResult,
  deps: MainVulnRemediationDependencies = {},
): Promise<ReportRemediationV1> {
  const allGroups = groupVulnerabilities(scanResult.vulnerabilities);
  const proposableGroups = allGroups.filter((group) => isProposable(group));
  if (proposableGroups.length === 0) {
    return {
      outcome: "no-changes",
      changedFiles: [],
      resolvedCount: 0,
      unresolvedCount: allGroups.length,
      summary:
        "No HIGH/CRITICAL advisory with a published fixed version is in a file this job updates.",
    };
  }

  let openPrs: readonly OpenRemediationPr[] = [];
  try {
    openPrs = await (deps.listOpenPrs?.() ??
      fetchOpenMonorepoPrs(deps.mintGitHubToken ?? createPullRequestToken));
  } catch (error: unknown) {
    console.warn(
      JSON.stringify({
        level: "warning",
        component: "main-vuln-remediation",
        msg: "Failed to list open PRs for deduplication; proceeding with remediation",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  const { remaining: fixableGroups, skippedPrUrls } =
    filterOutAlreadyOpenPrGroups(proposableGroups, openPrs);
  if (fixableGroups.length === 0) {
    return {
      outcome: "no-changes",
      changedFiles: [],
      resolvedCount: 0,
      unresolvedCount: allGroups.length,
      summary: `Skipped duplicate remediation PR; open PR(s) already cover active advisories: ${skippedPrUrls.join(", ")}`,
    };
  }

  const omittedCount = allGroups.length - fixableGroups.length;
  return runCodexPrRemediation(
    {
      slug: "vuln-remediation",
      callSite: "main-vuln-remediation",
      failureTypePrefix: "MainVulnRemediation",
      prTitle: "fix(deps): remediate Trivy HIGH/CRITICAL advisories",
      prWhy: `Daily \`main-vuln-scan-weekly\` reported ${String(fixableGroups.length)} fixable HIGH/CRITICAL advisory groups on \`main@${scanResult.repoSha.slice(0, 12)}\`.`,
      prWhat:
        "Upgraded affected dependency pins and lockfiles to patched versions (`autoMerge: false` for human review). Builds and type checks of this proposal run only in the merge CI. Advisories in Cargo, Go and Python files are reported without a proposal.",
      prompt: buildMainVulnRemediationPrompt(fixableGroups, omittedCount),
      autoMerge: false,
      isAllowedPath: isAllowedMainVulnPath,
      prepareRepo: async (repoDir, context) => {
        await rootInstallWithoutHooks(repoDir, (command, options) =>
          context.commandRunner(command, {
            cwd: options.cwd,
            env: isolatedRemediationCommandEnv(options.env, deps.env),
            ...(options.trimStdout === undefined
              ? {}
              : { trimStdout: options.trimStdout }),
          }),
        );
      },
      verifyAndFilter: (repoDir, changedFiles, context) =>
        verifyMainVulnRemediation({
          repoDir,
          changedFiles,
          allGroups,
          commandRunner: context.commandRunner,
        }),
    },
    deps,
  );
}

export const mainVulnRemediationActivities = {
  async remediateMainVulnerabilities(
    scanResult: MainVulnScanResult,
  ): Promise<ReportRemediationV1> {
    return remediateMainVulnerabilities(scanResult);
  },
};

export type MainVulnRemediationActivities =
  typeof mainVulnRemediationActivities;
