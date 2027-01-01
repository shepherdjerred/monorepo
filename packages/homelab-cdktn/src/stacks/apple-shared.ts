import type { Construct } from "constructs";
import { TerraformVariable, type TerraformResource } from "cdktn";
import {
  APPLE_APPS,
  appleResourceId,
  type AppleAppsRegistry,
} from "homelab/src/apple-apps.ts";
import { canonicalJson as canonicalJsonFromOpsModel } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import { adopt, protect } from "#src/state-migrations.ts";

type AppEntry = AppleAppsRegistry["apps"][number];

/** Reuse a team identity while importing only the destination app's memberships. */
export function resolveTester(tester: AppEntry["betaTesters"][number]) {
  if ("email" in tester) return tester;
  const { key, groupKeys, reuseFromApp } = tester;
  const sourceKey = tester.sourceTesterKey ?? key;
  const source = APPLE_APPS.apps.find((app) => app.key === reuseFromApp);
  const original = source?.betaTesters.find((t) => t.key === sourceKey);
  const testerId =
    original !== undefined && "email" in original
      ? appleResourceId(source?.appId, original.importId)
      : undefined;
  if (testerId === undefined || testerId === "") {
    throw new Error(`Missing imported tester ${reuseFromApp}/${key}`);
  }
  return {
    key,
    groupKeys,
    email: `\${apple_beta_tester.${reuseFromApp}_tester_${sourceKey}.email}`,
    globalDelete: false,
    importId: tester.importId,
  };
}

/**
 * Deterministic compact JSON with recursively sorted object keys, matching
 * Go's `json.Marshal` output so adopted provider resources plan with zero diff.
 */
export function canonicalJson(value: unknown): string {
  return canonicalJsonFromOpsModel(value);
}

export function ensureSensitiveVariable(
  scope: Construct,
  cache: Map<string, TerraformVariable>,
  name: string,
  description: string,
): TerraformVariable {
  const existing = cache.get(name);
  if (existing !== undefined) return existing;
  const created = new TerraformVariable(scope, name, {
    description,
    type: "string",
    sensitive: true,
  });
  cache.set(name, created);
  return created;
}

export function importIfPresent<R extends TerraformResource>(
  resource: R,
  importId: string | undefined,
): R {
  if (importId !== undefined) {
    resource.importFrom(importId);
  }
  return resource;
}

export function adoptOrProtect<R extends TerraformResource>(
  resource: R,
  importId: string | undefined,
): R {
  if (importId === undefined) {
    return protect(resource);
  }
  return adopt(resource, importId);
}
