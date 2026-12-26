import { z } from "zod";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import {
  AgeConfigSchema,
  bakeForUpdate,
  type AgeConfig,
} from "#activities/renovate/ranking-age.ts";
import type { InstalledVersionResolver } from "#activities/renovate/ranking-evidence/ranking-lock-evidence.ts";
import { ExactDisableRuleSchema } from "./ranking-lookup-policy.ts";
import {
  ReportSchema,
  type Dependency,
  type LookupUpdate,
} from "./ranking-report-schema.ts";

const CONCURRENCY = 4;
const TIMEOUT_MS = 30_000;
const EXACT_VALUE = /^(?:npm:.+@)?=?v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u;

const PackumentSchema = z.object({
  "dist-tags": z.object({ latest: z.string() }),
  versions: z.record(
    z.string(),
    z.object({ deprecated: z.union([z.string(), z.boolean()]).optional() }),
  ),
  time: z.record(z.string(), z.unknown()),
});
type Release = { readonly version: string; readonly releasedAt: string };
type ReadUrl = (url: string, init?: RequestInit) => Promise<Response>;

const RuleSchema = ExactDisableRuleSchema.partial({ enabled: true }).extend({
  allowedVersions: z.string().optional(),
  matchCurrentVersion: z.string().optional(),
});
type Rule = z.infer<typeof RuleSchema>;

type Occurrence = {
  readonly manager: string;
  readonly filePath: string;
  readonly dependency: Dependency;
  readonly name: string;
  readonly lookupName: string;
  readonly installed: string;
};

/** A Renovate string pattern: `/regex/`, `!negation`, or a glob. */
function matchesPattern(value: string, pattern: string): boolean {
  const regex = /^\/(.*)\/(i?)$/u.exec(pattern);
  return regex?.[1] === undefined
    ? new Bun.Glob(pattern.toLowerCase()).match(value.toLowerCase())
    : new RegExp(regex[1], regex[2]).test(value);
}

function matchesList(
  value: string,
  patterns: readonly string[] | undefined,
): boolean {
  if (patterns === undefined) return true;
  const positive = patterns.filter((pattern) => !pattern.startsWith("!"));
  return (
    (positive.length === 0 ||
      positive.some((pattern) => matchesPattern(value, pattern))) &&
    patterns.every(
      (pattern) =>
        !pattern.startsWith("!") || !matchesPattern(value, pattern.slice(1)),
    )
  );
}

function matchesVersion(version: string, constraint: string): boolean {
  if (constraint.startsWith("!/"))
    return !matchesPattern(version, constraint.slice(1));
  return constraint.startsWith("/")
    ? matchesPattern(version, constraint)
    : Bun.semver.satisfies(version, constraint);
}

function ruleApplies(
  rule: Rule,
  item: Occurrence,
  updateType: string,
): boolean {
  return (
    matchesList(item.manager, rule.matchManagers) &&
    matchesList(item.name, rule.matchDepNames) &&
    matchesList(item.lookupName, rule.matchPackageNames) &&
    matchesList("npm", rule.matchDatasources) &&
    matchesList(item.filePath, rule.matchFileNames) &&
    matchesList(updateType, rule.matchUpdateTypes) &&
    (rule.matchCurrentValue === undefined ||
      matchesPattern(
        item.dependency.currentValue ?? "",
        rule.matchCurrentValue,
      )) &&
    (rule.matchCurrentVersion === undefined ||
      matchesVersion(item.installed, rule.matchCurrentVersion))
  );
}

/**
 * Renovate never sees these proposals, so apply the disabling package rules
 * here. As in Renovate, a later matching rule overrides an earlier one.
 */
function allowedByRules(
  config: AgeConfig,
  item: Occurrence,
  version: string,
  updateType: string,
): boolean {
  let enabled = true;
  let allowedVersions: string | undefined;
  for (const raw of config.packageRules ?? []) {
    if (!("enabled" in raw) && !("allowedVersions" in raw)) continue;
    const rule = RuleSchema.parse(raw);
    const unsupported = Object.keys(raw).find(
      (key) => key.startsWith("match") && !Object.hasOwn(RuleSchema.shape, key),
    );
    if (unsupported !== undefined)
      throw new Error(`Unsupported package rule selector ${unsupported}.`);
    if (!ruleApplies(rule, item, updateType)) continue;
    enabled = rule.enabled ?? enabled;
    allowedVersions = rule.allowedVersions ?? allowedVersions;
  }
  return (
    enabled &&
    (allowedVersions === undefined || matchesVersion(version, allowedVersions))
  );
}

function updateTypeFor(installed: string, version: string): string {
  const [major, minor] = installed.split(".");
  const [newMajor, newMinor] = version.split(".");
  if (major !== newMajor) return "major";
  return minor === newMinor ? "patch" : "minor";
}

/** Stable, supported releases above the installed version, newest first. */
function newerReleases(
  packument: z.infer<typeof PackumentSchema>,
  installed: string,
): Release[] {
  // Like Renovate's respectLatest, never pass the `latest` tag unless the
  // installed version already has.
  const latest = packument["dist-tags"].latest;
  const ceiling = Bun.semver.order(installed, latest) > 0 ? undefined : latest;
  return Object.entries(packument.versions)
    .flatMap(([version, { deprecated }]) => {
      const releasedAt = packument.time[version];
      return typeof releasedAt === "string" &&
        (deprecated === undefined || deprecated === false) &&
        !/^[^+]*-/u.test(version) &&
        Bun.semver.order(version, installed) > 0 &&
        (ceiling === undefined || Bun.semver.order(version, ceiling) <= 0)
        ? [{ version, releasedAt }]
        : [];
    })
    .sort((left, right) => Bun.semver.order(right.version, left.version));
}

function lockfileUpdates(
  config: AgeConfig,
  item: Occurrence,
  releases: readonly Release[],
  now: Date,
): LookupUpdate[] {
  const range = (item.dependency.currentValue ?? "").replace(/^npm:.+@/u, "");
  const slug = item.name.replace(/^@/u, "").replaceAll("/", "-");
  const updates: LookupUpdate[] = [];
  let waitingAdded = false;
  for (const { version, releasedAt } of releases) {
    const updateType = updateTypeFor(item.installed, version);
    if (
      !Bun.semver.satisfies(version, range) ||
      !allowedByRules(config, item, version, updateType)
    )
      continue;
    const bake = bakeForUpdate({
      config,
      lookupName: item.lookupName,
      datasource: "npm",
      update: { updateType, releaseTimestamp: releasedAt },
      now,
    });
    if (bake.state === "unknown") continue;
    const major = version.split(".", 1)[0] ?? "";
    if (bake.state === "waiting") {
      if (!waitingAdded) {
        waitingAdded = true;
        updates.push({
          branchName: `renovate/${slug}-${version}-lockfile-waiting`,
          updateType,
          isBreaking: updateType === "major",
          isLockfileUpdate: true,
          newVersion: version,
          newValue: item.dependency.currentValue,
          releaseTimestamp: releasedAt,
        });
      }
      continue;
    }
    updates.push({
      branchName: `renovate/${slug}-${major}.x-lockfile`,
      updateType,
      isBreaking: updateType === "major",
      isLockfileUpdate: true,
      newVersion: version,
      newValue: item.dependency.currentValue,
      releaseTimestamp: releasedAt,
    });
    break;
  }
  return updates;
}

/** The dependency's occurrence, if bun.lock holds it behind its range. */
function laggingOccurrence(
  manager: string,
  filePath: string,
  dependency: Dependency,
  resolve: InstalledVersionResolver,
): Occurrence | undefined {
  const { currentValue, datasource, skipReason } = dependency;
  const name = dependency.depName ?? dependency.packageName;
  const rootCatalog =
    manager === "custom.jsonata" && filePath === "package.json";
  if (
    currentValue == null ||
    name === undefined ||
    skipReason !== undefined ||
    datasource !== "npm" ||
    (manager !== "bun" && !rootCatalog) ||
    EXACT_VALUE.test(currentValue.trim())
  )
    return undefined;
  const lookupName = dependency.packageName ?? name;
  const installed = resolve({
    manager,
    filePath,
    datasource,
    packageName: name,
    lookupName,
    depType: dependency.depType,
    currentValue,
  });
  return installed == null || installed === dependency.currentVersion
    ? undefined
    : { manager, filePath, dependency, name, lookupName, installed };
}

async function readPackument(
  name: string,
  fetchImpl: ReadUrl,
  signal: AbortSignal | undefined,
) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `https://registry.npmjs.org/${name.replace("/", "%2f")}`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "renovate-release-age-check",
        },
        redirect: "error",
        signal:
          signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      },
    );
    return response.ok ? PackumentSchema.parse(await response.json()) : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

/**
 * Renovate's bun manager does not read bun.lock. It assumes the newest version
 * a range allows is installed and proposes nothing. Add the in-range updates it
 * misses, shaped like its Cargo lockfile updates.
 */
export async function addBunLockfileUpdates(
  raw: unknown,
  rawConfig: unknown,
  options: {
    resolveInstalledVersion: InstalledVersionResolver;
    now: Date;
    fetchImpl?: ReadUrl;
    signal?: AbortSignal | undefined;
  },
): Promise<{ report: unknown; warnings: string[] }> {
  const report = ReportSchema.parse(raw);
  const config = AgeConfigSchema.parse(rawConfig);
  const lagging = Object.values(report.repositories)
    .flatMap(({ packageFiles }) => Object.entries(packageFiles))
    .flatMap(([reportManager, files]) => {
      const manager =
        reportManager === "jsonata" ? "custom.jsonata" : reportManager;
      return files.flatMap(({ packageFile, deps }) =>
        deps.flatMap((dependency) => {
          const item = laggingOccurrence(
            manager,
            packageFile,
            dependency,
            options.resolveInstalledVersion,
          );
          return item === undefined ? [] : [item];
        }),
      );
    });
  const packuments = new Map(
    await mapWithBoundedConcurrency(
      [...new Set(lagging.map(({ lookupName }) => lookupName))],
      CONCURRENCY,
      async (name) =>
        [
          name,
          await readPackument(name, options.fetchImpl ?? fetch, options.signal),
        ] as const,
    ),
  );
  for (const item of lagging) {
    const packument = packuments.get(item.lookupName);
    if (packument == null) continue;
    const releases = newerReleases(packument, item.installed);
    const updates = lockfileUpdates(config, item, releases, options.now);
    if (updates.length === 0) continue;
    // Renovate reports the locked version as current when it reads a lockfile.
    item.dependency.lockedVersion = item.installed;
    item.dependency.currentVersion = item.installed;
    item.dependency.updates = [...(item.dependency.updates ?? []), ...updates];
  }
  const failed = [...packuments].flatMap(([name, packument]) =>
    packument === null ? [name] : [],
  );
  return {
    report,
    warnings:
      failed.length === 0
        ? []
        : [
            `npm release metadata could not be read for ${failed.sort().join(", ")}; in-range updates may be missing.`,
          ],
  };
}
