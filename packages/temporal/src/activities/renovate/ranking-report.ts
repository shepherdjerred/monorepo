import { createHash } from "node:crypto";
import type {
  RankedRenovateUpdate,
  RenovateScanDeprecation,
  RenovateScanExclusion,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type { z } from "zod";

import {
  AgeConfigSchema,
  bakeForUpdate,
  type AgeConfig,
} from "./ranking-age.ts";
import {
  configuredReleaseSource,
  MissingInventoryError,
  publicEvidenceUrl,
  rankingDiagnostics,
  registryMetadata,
  releaseEvidenceUrls,
  safeRenovateRepoPath,
} from "./ranking-diagnostics.ts";
import type { InstalledVersionResolver } from "./ranking-evidence/ranking-lock-evidence.ts";
import {
  disabledByExactRule,
  requiredMiseSource,
  lookupMember,
  matchingGroups,
  skipLookupDeclaration,
} from "./ranking-lookup/ranking-lookup-policy.ts";
import { installedVersionFor } from "./ranking-versions.ts";

import {
  ReportSchema,
  type Dependency,
  type LookupUpdate,
  type RenovateSourceLookup,
  type RepositoryReportSchema,
} from "./ranking-lookup/ranking-report-schema.ts";

const INCOMPLETE_LOOKUP_REASONS = new Set([
  "github-token-required",
  "internal-error",
  "invalid-config",
  "malicious-update-proposed",
  "unknown-registry",
  "unsupported-datasource",
]);

type Bake = RankedRenovateUpdate["bake"];
export type LookupTarget = {
  readonly target: RenovateTarget;
  readonly branch: string;
  readonly lookupName: string;
  readonly installedVersion: string | null;
  readonly devOnly: boolean;
  readonly breaking: boolean;
  readonly updateType: string | undefined;
  readonly evidenceUrls: string[];
  readonly bake: Bake;
  readonly blocker: string | null;
  /** A groupName rule in renovate.json deliberately groups this package. */
  readonly configuredGroup: boolean;
};

export type LookupInventory = {
  readonly targets: LookupTarget[];
  readonly incompleteLookups: number;
  readonly warnings: string[];
  readonly lookupWarnings: string[];
  readonly deprecations: RenovateScanDeprecation[];
  readonly exclusions: RenovateScanExclusion[];
};

type LookupDeclaration = {
  readonly manager: string;
  readonly filePath: string;
  readonly dependency: Dependency;
  readonly resolveInstalledVersion: InstalledVersionResolver | undefined;
};

function earlyBlocker(
  dependency: Dependency,
  update: LookupUpdate,
  lookupName: string,
): string | null {
  if (dependency.skipReason === "malicious-update-proposed") {
    return "Renovate flagged the target as malicious.";
  }
  if (update.sourceLookupFailed === true) {
    return "The upstream release timestamp or installer manifest could not be verified.";
  }
  if (update.branchName === undefined) {
    return "Renovate did not assign a branch to this proposal.";
  }
  if (
    update.newName != null &&
    update.newName !== "" &&
    update.newName !== lookupName
  ) {
    return "Package replacement needs review of the new dependency and its consumers.";
  }
  if (update.isLockfileUpdate === true) {
    return "This lockfile-only target needs exact resolution verification.";
  }
  return dependency.currentDigest != null &&
    dependency.currentDigest !== "" &&
    (update.newDigest == null || update.newDigest === "")
    ? "The new digest could not be verified by Renovate."
    : null;
}

function installedVersionForLookup(
  source: LookupDeclaration,
  name: string,
  lookupName: string,
  currentVersion: string | null,
): string | null {
  const { dependency, filePath } = source;
  return installedVersionFor({
    ...dependency,
    currentVersion,
    lockVersion: source.resolveInstalledVersion?.({
      ...dependency,
      filePath,
      manager: source.manager,
      packageName: name,
      lookupName,
    }),
  });
}

function targetForLookup(
  source: LookupDeclaration,
  update: LookupUpdate,
  config: AgeConfig,
  now: Date,
): LookupTarget | null {
  const { manager, filePath, dependency } = source;
  const { name, lookupName } = lookupMember(manager, dependency);
  const targetValue = update.newValue ?? update.newVersion;
  if (
    name === "" ||
    targetValue == null ||
    targetValue === "" ||
    !safeRenovateRepoPath(filePath)
  )
    return null;
  const currentVersion =
    dependency.currentVersion ?? update.currentVersion ?? null;
  const installedVersion = installedVersionForLookup(
    source,
    name,
    lookupName,
    currentVersion,
  );
  const sourceOverride = configuredReleaseSource(
    config,
    lookupName,
    dependency.datasource ?? null,
  );
  const target: RenovateTarget = {
    manager,
    datasource: dependency.datasource ?? null,
    packageName: name,
    filePath,
    currentValue: dependency.currentValue ?? null,
    currentVersion,
    currentDigest: dependency.currentDigest ?? null,
    targetValue,
    targetVersion: update.newVersion ?? null,
    digest: update.newDigest ?? null,
    lookupName,
    installedVersion,
    updateType: update.updateType,
    sourceUrl:
      sourceOverride ?? publicEvidenceUrl(dependency.sourceUrl ?? undefined),
    changelogUrl: publicEvidenceUrl(dependency.changelogUrl ?? undefined),
    ...registryMetadata(dependency),
  };
  return {
    target,
    lookupName,
    branch:
      update.branchName ??
      `unassigned:${manager}:${filePath}:${name}:${targetValue}`,
    installedVersion,
    devOnly:
      dependency.depType === "devDependencies" ||
      dependency.depType === "dev-dependencies",
    updateType: update.updateType,
    breaking: update.isBreaking === true,
    evidenceUrls: releaseEvidenceUrls(dependency, sourceOverride),
    bake: bakeForUpdate({
      config,
      lookupName,
      datasource: target.datasource,
      update,
      now,
    }),
    blocker: earlyBlocker(dependency, update, lookupName),
    configuredGroup:
      matchingGroups(config, lookupMember(manager, dependency)).length > 0,
  };
}

function pendingAlternative(
  entry: LookupTarget,
  version: string,
): LookupTarget {
  return {
    ...entry,
    branch: `${entry.branch}#pending:${version}`,
    target: {
      ...entry.target,
      targetValue: version,
      targetVersion: version,
      digest: null,
    },
    bake: {
      state: "unknown",
      eligibleAt: null,
      reason:
        "Renovate reports this newer version is pending and has not emitted its exact update.",
    },
    blocker: "The exact update is still pending upstream checks.",
  };
}

export function parseRenovateLookupInventory(
  raw: unknown,
  rawConfig: unknown,
  now: Date,
  evidence: {
    baseSha?: string;
    resolveInstalledVersion?: InstalledVersionResolver;
    sourceLookups?: readonly RenovateSourceLookup[];
  } = {},
): LookupInventory {
  const report = ReportSchema.parse(raw);
  const repositories = Object.values(report.repositories);
  const problems = [report, ...repositories].flatMap(
    (item) => item.problems ?? [],
  );
  const lookup = repositories[0];
  const { baseSha } = evidence;
  const missingInventory = () =>
    new MissingInventoryError({ baseSha, repositories, problems });
  if (lookup === undefined || repositories.length !== 1)
    throw missingInventory();
  const config = AgeConfigSchema.parse(rawConfig);
  const reported = lookupDeclarations(
    lookup.packageFiles,
    evidence.resolveInstalledVersion,
  );
  if (reported.length === 0) throw missingInventory();
  const declarations = applySourceLookups(
    reported,
    evidence.sourceLookups ?? [],
  );
  const results = declarations.map((item) =>
    collectDeclarationTargets(item, config, now, declarations),
  );
  const incomplete = results.filter((result) => result.incomplete);
  const targets = results.flatMap((result) => result.targets);
  const incompleteLookups = incomplete.length;
  const warnings = [
    ...(incompleteLookups === 0
      ? []
      : [
          `Renovate reported incomplete lookup data for ${String(incompleteLookups)} declarations or proposals.`,
        ]),
    ...(problems.length === 0
      ? []
      : [
          `Renovate reported ${String(problems.length)} lookup or configuration problems.`,
        ]),
  ];
  const lookupWarnings = [
    ...new Set(
      incomplete.map(({ member, filePath, skipReason }) => {
        const location = safeRenovateRepoPath(filePath)
          ? ` in ${filePath}`
          : "";
        const reason =
          skipReason === undefined || !INCOMPLETE_LOOKUP_REASONS.has(skipReason)
            ? ""
            : ` (${skipReason})`;
        return `Incomplete lookup for ${member.name || member.manager}${location}${reason}.`;
      }),
    ),
  ].sort();
  return {
    targets: applyRelatedLookupBlockers(targets, incomplete, config),
    incompleteLookups: incompleteLookups + problems.length,
    warnings,
    lookupWarnings,
    ...rankingDiagnostics(declarations, config),
  };
}

function applyRelatedLookupBlockers(
  targets: readonly LookupTarget[],
  incomplete: readonly ReturnType<typeof collectDeclarationTargets>[],
  config: AgeConfig,
): LookupTarget[] {
  const incompleteIdentities = new Set<string>();
  const incompleteGroups = new Set<string>();
  for (const { blocksRelatedLookups, member } of incomplete) {
    if (!blocksRelatedLookups) continue;
    if (member.lookupName !== "") {
      incompleteIdentities.add(
        JSON.stringify([member.datasource, member.lookupName]),
      );
    }
    for (const group of matchingGroups(config, member))
      incompleteGroups.add(group);
  }
  return targets.map((entry) => {
    if (entry.blocker !== null) return entry;
    const affected =
      incompleteIdentities.has(
        JSON.stringify([entry.target.datasource, entry.lookupName]),
      ) ||
      matchingGroups(config, {
        manager: entry.target.manager,
        name: entry.target.packageName,
        lookupName: entry.lookupName,
        datasource: entry.target.datasource,
      }).some((group) => incompleteGroups.has(group));
    return affected
      ? {
          ...entry,
          blocker:
            "A related declaration has incomplete Renovate lookup evidence.",
        }
      : entry;
  });
}

function applySourceLookups(
  reported: readonly LookupDeclaration[],
  sources: readonly RenovateSourceLookup[],
): LookupDeclaration[] {
  const declarations = [...reported];
  for (const source of sources) {
    const index = declarations.findIndex(
      ({ manager, filePath, dependency }) =>
        source.manager === manager &&
        source.filePath === filePath &&
        (source.replaces ?? source.dependency.depName) === dependency.depName,
    );
    const current = declarations[index];
    const skipReason = current?.dependency.skipReason;
    if (
      skipReason === "malicious-update-proposed" ||
      skipReason === "ignored" ||
      (skipReason === "disabled" && source.manager !== "mise")
    )
      continue;
    const replacement = { ...source, resolveInstalledVersion: undefined };
    if (index === -1) declarations.push(replacement);
    else declarations[index] = replacement;
  }
  return declarations;
}

function lookupDeclarations(
  packageFiles: z.infer<typeof RepositoryReportSchema>["packageFiles"],
  resolveInstalledVersion: InstalledVersionResolver | undefined,
): LookupDeclaration[] {
  return Object.entries(packageFiles).flatMap(([reportManager, files]) => {
    const manager =
      reportManager === "regex" || reportManager === "jsonata"
        ? `custom.${reportManager}`
        : reportManager;
    return files.flatMap((file) =>
      file.deps.map((dependency) => ({
        filePath: file.packageFile,
        manager,
        dependency,
        resolveInstalledVersion,
      })),
    );
  });
}

function hasIncompleteLookupEvidence(item: LookupDeclaration): boolean {
  const { lookupFailed, skipReason, warnings } = item.dependency;
  return (
    requiredMiseSource(item) !== null ||
    lookupFailed === true ||
    (skipReason !== undefined && INCOMPLETE_LOOKUP_REASONS.has(skipReason)) ||
    (warnings?.length ?? 0) > 0
  );
}

function collectDeclarationTargets(
  item: LookupDeclaration,
  config: AgeConfig,
  now: Date,
  declarations: readonly LookupDeclaration[],
) {
  const { dependency, manager } = item;
  const member = lookupMember(manager, dependency);
  const { skipReason } = dependency;
  const targets: LookupTarget[] = [];
  if (skipLookupDeclaration(item, config, declarations))
    return {
      incomplete: false,
      blocksRelatedLookups: false,
      member,
      targets,
      filePath: item.filePath,
      skipReason,
    };
  let blocksRelatedLookups = hasIncompleteLookupEvidence(item);
  for (const update of dependency.updates ?? []) {
    if (
      update.updateType === "replacement" &&
      disabledByExactRule(config, item, "replacement")
    )
      continue;
    const entry = targetForLookup(item, update, config, now);
    if (entry === null) {
      blocksRelatedLookups = true;
      continue;
    }
    targets.push(entry);
    for (const version of update.pendingVersions ?? []) {
      if (version !== entry.target.targetVersion)
        targets.push(pendingAlternative(entry, version));
    }
  }
  return {
    incomplete:
      blocksRelatedLookups ||
      dependency.updates?.some((update) => update.sourceLookupFailed) === true,
    blocksRelatedLookups,
    member,
    targets,
    filePath: item.filePath,
    skipReason,
  };
}

export function targetKey(target: RenovateTarget): string {
  return JSON.stringify([
    target.manager,
    target.filePath,
    target.packageName,
    target.currentValue,
    target.currentDigest,
    target.targetValue,
    target.targetVersion,
    target.digest,
  ]);
}

export function candidateId(
  branch: string,
  targets: readonly RenovateTarget[],
): string {
  const keys = targets.map((target) => targetKey(target)).sort();
  return createHash("sha256")
    .update(JSON.stringify([branch, keys]))
    .digest("hex");
}
