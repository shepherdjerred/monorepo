import type { Construct } from "constructs";
import { TerraformVariable, type TerraformResource } from "cdktn";
import { adopt, protect } from "#src/state-migrations.ts";

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => [key, sortJsonValue(child)] as const);
    return Object.fromEntries(entries);
  }
  return value;
}

/**
 * Deterministic compact JSON with recursively sorted object keys, matching
 * Go's `json.Marshal` output so adopted provider resources plan with zero diff.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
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
