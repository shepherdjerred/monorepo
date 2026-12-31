import type {
  RenovateScanDeprecation,
  RenovateScanExclusion,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";

import { sanitizeHttpsUrl } from "#activities/ops/renovate-delta/semver-utils.ts";
import type { AgeConfig } from "./ranking-age.ts";
import type { Dependency } from "./ranking-lookup/ranking-report-schema.ts";

// The CLI can exit successfully after a host failure, without recording
// packageFiles. Problem records include request headers and private URLs.
const RateLimitProblem = z.object({
  err: z.object({ response: z.object({ statusCode: z.literal(429) }) }),
});

export class MissingInventoryError extends Error {
  override readonly name = "MissingInventoryError";
  readonly reason: string;

  constructor(problems: readonly unknown[]) {
    const missing =
      "Renovate did not return an inventory for the cloned repository.";
    const limited = problems.some(
      (problem) => RateLimitProblem.safeParse(problem).success,
    );
    const reason = limited
      ? `${missing} An upstream service rate-limited the lookup (HTTP 429).`
      : missing;
    super(reason);
    this.reason = reason;
  }
}

export function publicEvidenceUrl(raw: string | undefined): string | undefined {
  const safe = sanitizeHttpsUrl(raw);
  if (safe === undefined) return undefined;
  const url = new URL(safe);
  if (url.username !== "" || url.password !== "") return undefined;
  url.search = "";
  return url.href;
}

export function releaseEvidenceUrls(
  dependency: {
    readonly changelogUrl?: string | null | undefined;
    readonly sourceUrl?: string | null | undefined;
  },
  sourceOverride: string | undefined,
): string[] {
  if (sourceOverride !== undefined) return [sourceOverride];
  return [dependency.changelogUrl, dependency.sourceUrl].flatMap((url) => {
    const safe = publicEvidenceUrl(url ?? undefined);
    return safe === undefined ? [] : [safe];
  });
}

export function registryMetadata(dependency: Dependency) {
  return {
    registryUrl:
      dependency.registryUrls?.length === 1
        ? publicEvidenceUrl(dependency.registryUrls[0])
        : undefined,
    versioning: dependency.versioning,
  };
}

export function safeRenovateRepoPath(path: string): boolean {
  return (
    !path.includes("\\") &&
    !path.includes(":") &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" &&
          part !== "." &&
          part !== ".." &&
          part.toLowerCase() !== ".git",
      )
  );
}

const ReleaseSourceRuleSchema = z.object({
  matchPackageNames: z.array(z.string()).min(1),
  matchDatasources: z.array(z.string()).min(1),
  sourceUrl: z.string(),
});

export function githubReleaseSource(entry: {
  readonly evidenceUrls: readonly string[];
}): { owner: string; name: string } | null {
  for (const href of entry.evidenceUrls) {
    const url = new URL(href);
    const [, owner, name] = url.pathname.split("/");
    if (
      owner !== undefined &&
      name !== undefined &&
      url.hostname === "github.com" &&
      /^[\w.-]+$/u.test(owner) &&
      /^[\w.-]+$/u.test(name)
    ) {
      return { owner, name: name.replace(/\.git$/u, "") };
    }
  }
  return null;
}

function normalizeDockerPackageName(name: string): string {
  const lower = name.toLowerCase();
  const [host = "", ...rest] = lower.split("/");
  if (
    rest.length > 0 &&
    (host === "localhost" || host.includes(".") || host.includes(":"))
  ) {
    return rest.join("/");
  }
  return lower;
}

export function configuredReleaseSource(
  config: AgeConfig,
  lookupName: string,
  datasource: string | null,
): string | undefined {
  // CLI lookup reports can contain the registry's source URL before Renovate
  // applies the package rule used when fetching changelogs for a PR.
  const normalizedDocker =
    datasource === "docker"
      ? normalizeDockerPackageName(lookupName)
      : undefined;
  for (const raw of (config.packageRules ?? []).toReversed()) {
    const rule = ReleaseSourceRuleSchema.safeParse(raw);
    if (!rule.success) continue;
    if (
      Object.keys(raw).some(
        (key) =>
          key.startsWith("match") &&
          key !== "matchPackageNames" &&
          key !== "matchDatasources",
      )
    )
      continue;
    const { matchPackageNames, matchDatasources, sourceUrl } = rule.data;
    if (
      matchPackageNames.some(
        (name) =>
          name.toLowerCase() === lookupName.toLowerCase() ||
          (normalizedDocker !== undefined &&
            normalizeDockerPackageName(name) === normalizedDocker),
      ) &&
      matchDatasources.includes(datasource ?? "") &&
      !sourceUrl.includes("{{")
    ) {
      return publicEvidenceUrl(sourceUrl);
    }
  }
  return undefined;
}

type LookupDeclaration = {
  readonly manager: string;
  readonly filePath: string;
  readonly dependency: {
    readonly depName?: string | undefined;
    readonly packageName?: string | undefined;
    readonly datasource?: string | undefined;
    readonly deprecationMessage?: string | null | undefined;
    readonly replacementName?: string | null | undefined;
    readonly updates?:
      | readonly {
          readonly updateType?: string | undefined;
          readonly newName?: string | null | undefined;
        }[]
      | undefined;
  };
};

const ExclusionRuleSchema = z.object({
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  allowedVersions: z.string().optional(),
  matchDepNames: z.array(z.string()).optional(),
  matchPackageNames: z.array(z.string()).optional(),
  matchDatasources: z.array(z.string()).optional(),
  matchManagers: z.array(z.string()).optional(),
  matchFileNames: z.array(z.string()).optional(),
  matchUpdateTypes: z.array(z.string()).optional(),
});

function configuredExclusions(config: AgeConfig): RenovateScanExclusion[] {
  const rules: RenovateScanExclusion[] = [];
  for (const raw of config.packageRules ?? []) {
    const rule = ExclusionRuleSchema.parse(raw);
    if (rule.enabled !== false && rule.allowedVersions === undefined) continue;
    const restriction =
      rule.enabled === false
        ? "Updates disabled"
        : `Allowed versions: ${rule.allowedVersions ?? ""}`;
    const updates = rule.matchUpdateTypes?.join(", ");
    rules.push({
      manager: rule.matchManagers?.join(", ") ?? "All",
      datasource: rule.matchDatasources?.join(", ") ?? null,
      packageName:
        (rule.matchPackageNames ?? rule.matchDepNames)?.join(", ") ?? "All",
      filePath: rule.matchFileNames?.join(", ") ?? "renovate.json",
      reason: [restriction, updates, rule.description]
        .filter(Boolean)
        .join(" · "),
    });
  }
  const ignores = z.array(z.string()).optional().parse(config["ignoreDeps"]);
  for (const name of ignores ?? []) {
    rules.push({
      manager: "All",
      datasource: null,
      packageName: name,
      filePath: "renovate.json",
      reason: "Listed in renovate.json ignoreDeps",
    });
  }
  return rules;
}

export function rankingDiagnostics(
  declarations: readonly LookupDeclaration[],
  config: AgeConfig,
): {
  deprecations: RenovateScanDeprecation[];
  exclusions: RenovateScanExclusion[];
} {
  const deprecations = new Map<string, RenovateScanDeprecation>();
  for (const { dependency } of declarations) {
    const name = dependency.depName ?? dependency.packageName;
    if (name === undefined || name === "") continue;
    const replacement =
      dependency.updates?.find((update) => update.updateType === "replacement")
        ?.newName ??
      dependency.replacementName ??
      null;
    const key = JSON.stringify([name, replacement]);
    const notes = dependency.deprecationMessage?.trim().slice(0, 500);
    const description =
      notes === undefined || notes === ""
        ? deprecations.get(key)?.notes
        : notes;
    if (description === undefined && replacement === null) continue;
    deprecations.set(key, {
      current: name,
      replacement,
      ...(description === undefined ? {} : { notes: description }),
    });
  }
  return {
    deprecations: [...deprecations.values()].sort((a, b) =>
      a.current.localeCompare(b.current),
    ),
    exclusions: configuredExclusions(config),
  };
}
