import { z } from "zod";

const SHA256_DIGEST_RE = /@sha256:[a-f0-9]{64}$/u;

const VersionCatalogSchema = z.object({
  entries: z.array(
    z.object({
      name: z.string().min(1),
      artifactType: z.string(),
      management: z.looseObject({ managed: z.boolean() }),
      value: z.string().min(1),
    }),
  ),
});
const RenovateManagerSchema = z.looseObject({
  managerFilePatterns: z.array(z.string()).optional(),
  matchStrings: z.array(z.string()).optional(),
});
const RenovateRuleSchema = z.looseObject({
  description: z.string().optional(),
  minimumReleaseAge: z.unknown().optional(),
  minimumReleaseAgeBehaviour: z.unknown().optional(),
});
const RenovateConfigSchema = z.looseObject({
  minimumReleaseAge: z.string().optional(),
  minimumReleaseAgeBehaviour: z.string().optional(),
  customManagers: z.array(RenovateManagerSchema).default([]),
  packageRules: z.array(RenovateRuleSchema).default([]),
});

function addCatalogMatches(
  matched: Set<string>,
  catalogJson: string,
  pattern: string,
): void {
  for (const match of catalogJson.matchAll(new RegExp(pattern, "gu"))) {
    const depName = match.groups?.["depName"];
    if (depName !== undefined) matched.add(depName);
  }
}

function renovateCatalogMatchedNames(
  catalogJson: string,
  customManagers: z.infer<typeof RenovateConfigSchema>["customManagers"],
): Set<string> {
  const matched = new Set<string>();
  for (const manager of customManagers) {
    const targetsCatalog =
      manager.managerFilePatterns?.includes(
        "packages/version-catalog/src/catalog.json",
      ) ?? false;
    if (!targetsCatalog) continue;
    for (const pattern of manager.matchStrings ?? []) {
      addCatalogMatches(matched, catalogJson, pattern);
    }
  }
  return matched;
}

function renovateAgePolicyViolations(
  renovate: z.infer<typeof RenovateConfigSchema>,
): string[] {
  const violations: string[] = [];
  if (renovate.minimumReleaseAge !== "30 days") {
    violations.push(
      `renovate.json: minimumReleaseAge must be "30 days" (got ${JSON.stringify(renovate.minimumReleaseAge)})`,
    );
  }
  if (renovate.minimumReleaseAgeBehaviour !== "timestamp-required") {
    violations.push(
      `renovate.json: minimumReleaseAgeBehaviour must be "timestamp-required" (got ${JSON.stringify(renovate.minimumReleaseAgeBehaviour)})`,
    );
  }
  for (const rule of renovate.packageRules) {
    if (
      rule.minimumReleaseAge !== undefined ||
      rule.minimumReleaseAgeBehaviour !== undefined
    ) {
      const label = rule.description ?? "unnamed packageRule";
      violations.push(
        `renovate.json: packageRule (${label}) must not override minimumReleaseAge or minimumReleaseAgeBehaviour`,
      );
    }
  }
  return violations;
}

/**
 * Offline 30-day policy check for managed entries in
 * `packages/version-catalog/src/catalog.json`. Renovate PRs for managed catalog
 * entries need no manual step, so rather than requiring a hand-recorded date on
 * every Renovate PR, we enforce that Renovate's fail-closed 30-day rule covers
 * every managed catalog entry and every image entry is digest-pinned.
 */
export function catalogRenovateViolations(
  catalogJson: string,
  renovateJson: string,
): string[] {
  const catalog = VersionCatalogSchema.parse(JSON.parse(catalogJson));
  const renovate = RenovateConfigSchema.parse(JSON.parse(renovateJson));
  const violations = renovateAgePolicyViolations(renovate);
  const matchedNames = renovateCatalogMatchedNames(
    catalogJson,
    renovate.customManagers,
  );

  for (const entry of catalog.entries) {
    if (entry.artifactType === "image" && !SHA256_DIGEST_RE.test(entry.value)) {
      violations.push(
        `catalog:${entry.name}: image entry must be pinned with an @sha256 digest`,
      );
    }
    if (entry.management.managed && !matchedNames.has(entry.name)) {
      violations.push(
        `catalog:${entry.name}: managed catalog entry is not matched by renovate.json's catalog customManager, so Renovate's 30-day rule cannot gate it`,
      );
    }
  }

  return violations;
}
