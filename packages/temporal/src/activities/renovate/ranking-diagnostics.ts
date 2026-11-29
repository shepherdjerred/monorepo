import type {
  RenovateScanDeprecation,
  RenovateScanExclusion,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";

import { sanitizeHttpsUrl } from "#activities/ops/renovate-delta/semver-utils.ts";
import type { AgeConfig } from "./ranking-age.ts";

export function publicEvidenceUrl(raw: string | undefined): string | undefined {
  const safe = sanitizeHttpsUrl(raw);
  if (safe === undefined) return undefined;
  const url = new URL(safe);
  if (url.username !== "" || url.password !== "") return undefined;
  url.search = "";
  return url.href;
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
