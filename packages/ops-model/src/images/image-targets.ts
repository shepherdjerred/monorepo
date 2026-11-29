import raw from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };

type ImageTargetsPolicy = {
  schemaVersion: 1;
  applications: Record<string, string>;
  infrastructure: string[];
};

/** Used by CI selectors before workspace dependencies are installed. */
export function parseImageTargetsPolicy(value: unknown): ImageTargetsPolicy {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid image target policy");
  const entries = Object.entries(value);
  const fields: Record<string, unknown> = Object.fromEntries(entries);
  if (
    entries.length !== 3 ||
    fields["schemaVersion"] !== 1 ||
    fields["applications"] === null ||
    typeof fields["applications"] !== "object" ||
    Array.isArray(fields["applications"]) ||
    !Array.isArray(fields["infrastructure"])
  )
    throw new Error("Invalid image target policy");
  const name = /^[a-z0-9][a-z0-9-]*$/u;
  const applications: Record<string, string> = {};
  for (const [key, owner] of Object.entries(fields["applications"])) {
    if (typeof owner !== "string" || owner.length === 0 || !name.test(key))
      throw new Error("Invalid image target application");
    applications[key] = owner;
  }
  const infrastructure: string[] = [];
  for (const item of fields["infrastructure"]) {
    if (
      typeof item !== "string" ||
      !name.test(item) ||
      Object.hasOwn(applications, item) ||
      infrastructure.includes(item)
    )
      throw new Error("Invalid or duplicate infrastructure image target");
    infrastructure.push(item);
  }
  return { schemaVersion: 1, applications, infrastructure };
}
export const IMAGE_TARGET_POLICY = parseImageTargetsPolicy(raw);
export const IMAGE_TARGET_OWNERS: Readonly<Record<string, string>> =
  IMAGE_TARGET_POLICY.applications;
export const IMAGE_TARGET_REGISTRY: Readonly<
  Record<string, { readonly owner: string }>
> = Object.fromEntries(
  Object.entries(IMAGE_TARGET_OWNERS).map(([name, owner]) => [name, { owner }]),
);
export const APPLICATION_IMAGE_TARGETS =
  Object.keys(IMAGE_TARGET_OWNERS).sort();
export const INFRASTRUCTURE_IMAGE_TARGETS: readonly string[] =
  IMAGE_TARGET_POLICY.infrastructure;
export const ALL_IMAGE_TARGETS = [...APPLICATION_IMAGE_TARGETS, "infra"].sort();
