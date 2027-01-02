import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod/v4";
import { ArchiveDigestSchema } from "#activities/remediation/version-catalog-schema.ts";

const CatalogEntrySchema = z.looseObject({
  name: z.string().min(1),
  value: z.string().min(1),
  digest: ArchiveDigestSchema.optional(),
  artifactType: z.enum(["image", "helm-chart", "package", "source"]),
  management: z.discriminatedUnion("managed", [
    z.looseObject({ managed: z.literal(false) }),
    z.looseObject({
      managed: z.literal(true),
      datasource: z.string().min(1),
      packageName: z.string().min(1).optional(),
    }),
  ]),
});

const CatalogSchema = z.looseObject({
  schemaVersion: z.literal(1),
  entries: z.array(CatalogEntrySchema).min(1),
});

type CatalogEntry = z.infer<typeof CatalogEntrySchema>;
const CATALOG_VERSION = /^[^@\s]+$/u;
const OCI_DIGEST = /^sha256:[a-f0-9]{64}$/u;

function catalogValue(
  version: string | null,
  digest: string | null,
): string | undefined {
  if (version === null || !CATALOG_VERSION.test(version)) return undefined;
  if (digest === null) return version;
  return OCI_DIGEST.test(digest) ? `${version}@${digest}` : undefined;
}

function replacementValue(
  entry: CatalogEntry,
  target: RenovateTarget,
): string | undefined {
  const { management, artifactType } = entry;
  const { datasource, currentDigest, digest } = target;
  if (
    !management.managed ||
    management.datasource !== datasource ||
    (management.packageName ?? entry.name) !==
      (target.lookupName ?? target.packageName)
  ) {
    return undefined;
  }
  if (datasource === "docker") {
    if (
      currentDigest === null ||
      digest === null ||
      (artifactType !== "image" && artifactType !== "helm-chart")
    ) {
      return undefined;
    }
  } else if (currentDigest !== null || digest !== null) {
    // A registry checksum without a stored digest needs independent proof.
    return undefined;
  }
  const current = catalogValue(target.currentValue, currentDigest);
  const next = catalogValue(target.targetValue, digest);
  return next !== current && current === entry.value ? next : undefined;
}

export function expectedVersionCatalog(
  before: string,
  targets: readonly RenovateTarget[],
): Record<string, unknown> | undefined {
  const catalog = CatalogSchema.parse(JSON.parse(before));
  const entries = new Map(catalog.entries.map((entry) => [entry.name, entry]));
  if (targets.length === 0 || entries.size !== catalog.entries.length)
    return undefined;
  for (const target of targets) {
    const entry = entries.get(target.packageName);
    // Version-only edits would keep the previous chart archive checksum.
    if (entry === undefined || entry.digest !== undefined) return undefined;
    const next = replacementValue(entry, target);
    if (next === undefined) return undefined;
    entry.value = next;
    entries.delete(target.packageName);
  }
  return catalog;
}
