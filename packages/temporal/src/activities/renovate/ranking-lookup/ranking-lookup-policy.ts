import { z } from "zod";
import type { AgeConfig } from "#activities/renovate/ranking-age.ts";

type PolicyDependency = {
  readonly depName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly datasource?: string | undefined;
  readonly currentValue?: string | null | undefined;
  readonly skipReason?: string | undefined;
  readonly lookupFailed?: boolean | undefined;
};

type PolicyDeclaration = {
  readonly manager: string;
  readonly filePath: string;
  readonly dependency: PolicyDependency;
};

type PolicyMember = {
  readonly manager: string;
  readonly name: string;
  readonly lookupName: string;
  readonly datasource: string | null;
};

export function lookupMember(
  manager: string,
  dependency: PolicyDependency,
): PolicyMember {
  const name = dependency.depName ?? dependency.packageName ?? "";
  return {
    manager,
    name,
    lookupName: dependency.packageName ?? name,
    datasource: dependency.datasource ?? null,
  };
}

const GroupRuleSchema = z.object({
  groupName: z.string().min(1),
  matchDepNames: z.array(z.string()).optional(),
  matchPackageNames: z.array(z.string()).optional(),
  matchDatasources: z.array(z.string()).optional(),
  matchManagers: z.array(z.string()).optional(),
});

function matchesGroupField(
  value: string | null,
  selectors: readonly string[] | undefined,
): boolean {
  if (selectors === undefined || value === null || value === "") return true;
  return selectors.some((selector) => {
    const regex = /^\/(.+)\/(i?)$/u.exec(selector);
    // Ignore negative selectors here to conservatively include groups that
    // could have a missing member. Renovate still chooses the exact branches.
    return regex?.[1] === undefined
      ? selector === "*" ||
          selector.startsWith("!") ||
          new Bun.Glob(selector.toLowerCase()).match(value.toLowerCase())
      : new RegExp(regex[1], regex[2]).test(value);
  });
}

export function matchingGroups(
  config: AgeConfig,
  member: PolicyMember,
): string[] {
  return (config.packageRules ?? []).flatMap((raw) => {
    const rule = GroupRuleSchema.safeParse(raw);
    if (!rule.success) return [];
    const group = rule.data;
    return matchesGroupField(member.name, group.matchDepNames) &&
      matchesGroupField(member.lookupName, group.matchPackageNames) &&
      matchesGroupField(member.manager, group.matchManagers) &&
      matchesGroupField(member.datasource, group.matchDatasources)
      ? [group.groupName]
      : [];
  });
}

export const ExactDisableRuleSchema = z.object({
  enabled: z.boolean(),
  matchManagers: z.array(z.string()).optional(),
  matchDepNames: z.array(z.string()).optional(),
  matchPackageNames: z.array(z.string()).optional(),
  matchDatasources: z.array(z.string()).optional(),
  matchFileNames: z.array(z.string()).optional(),
  matchUpdateTypes: z.array(z.string()).optional(),
  matchCurrentValue: z.string().optional(),
});

function exactRuleMatch(
  rule: z.infer<typeof ExactDisableRuleSchema>,
  { manager, filePath, dependency }: PolicyDeclaration,
  updateType: string | undefined,
): boolean {
  const { name, lookupName, datasource } = lookupMember(manager, dependency);
  const selectors = [
    [rule.matchManagers, manager],
    [rule.matchDepNames, name],
    [rule.matchPackageNames, lookupName],
    [rule.matchDatasources, datasource],
    [rule.matchFileNames, filePath],
    [rule.matchUpdateTypes, updateType],
  ] as const;
  return (
    selectors.every(
      ([values, value]) =>
        values === undefined || (value != null && values.includes(value)),
    ) &&
    (rule.matchCurrentValue === undefined ||
      rule.matchCurrentValue === dependency.currentValue)
  );
}

export function disabledByExactRule(
  config: AgeConfig,
  item: PolicyDeclaration,
  updateType?: string,
): boolean {
  for (const raw of (config.packageRules ?? []).toReversed()) {
    const parsed = ExactDisableRuleSchema.safeParse(raw);
    if (
      !parsed.success ||
      Object.keys(raw).some(
        (key) =>
          key.startsWith("match") &&
          !Object.hasOwn(ExactDisableRuleSchema.shape, key),
      )
    )
      continue;
    // Renovate handles glob and regex rules. Reconciliation here recognizes
    // only exact selectors from the repository policy.
    const rule = parsed.data;
    if (
      rule.matchDepNames === undefined &&
      rule.matchPackageNames === undefined
    )
      continue;
    if (exactRuleMatch(rule, item, updateType)) return !rule.enabled;
  }
  return false;
}

export function isNativeDotnet({
  manager,
  filePath,
  dependency,
}: PolicyDeclaration): boolean {
  return (
    manager === "mise" &&
    filePath === ".mise.toml" &&
    dependency.depName === "dotnet"
  );
}

function authoritativeDotnet(
  item: PolicyDeclaration,
  declarations: readonly PolicyDeclaration[],
) {
  return declarations.some(
    ({ manager, filePath, dependency }) =>
      manager === "custom.regex" &&
      filePath === item.filePath &&
      dependency.depName === "dotnet-sdk" &&
      dependency.datasource === "dotnet-version" &&
      dependency.currentValue === item.dependency.currentValue &&
      dependency.currentValue != null &&
      dependency.skipReason == null &&
      dependency.lookupFailed !== true,
  );
}

function mayReconcileSkip(
  item: PolicyDeclaration,
  declarations: readonly PolicyDeclaration[],
) {
  const { manager, dependency } = item;
  if (isNativeDotnet(item)) return authoritativeDotnet(item, declarations);
  if (manager === "mise")
    return dependency.depName === "java" && dependency.currentValue === "lts";
  return (
    manager === "custom.regex" &&
    dependency.datasource === "docker" &&
    (dependency.depName === "minio/mc" || dependency.depName === "minio/minio")
  );
}

export function skipLookupDeclaration(
  item: PolicyDeclaration,
  config: AgeConfig,
  declarations: readonly PolicyDeclaration[],
) {
  const { skipReason } = item.dependency;
  if (skipReason === "malicious-update-proposed") return false;
  return (
    skipReason === "ignored" ||
    (skipReason === "disabled" && !isNativeDotnet(item)) ||
    (mayReconcileSkip(item, declarations) && disabledByExactRule(config, item))
  );
}
