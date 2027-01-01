import { z } from "zod";
import storage from "#delivery-storage-policy";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const siteKey = /^sites\/([a-z0-9.-]+)\/([a-f0-9]{64})\.tar(?:\.zst)?$/u;
const scout = new Set(["scout-frontend", "scout-frontend-beta"]);

export const InventorySchema = z
  .array(z.object({ key: z.string(), size: z.number().int().positive() }))
  .min(1);

export const RecordsSchema = z.object({
  artifacts: z.array(
    z.object({
      key: z.string(),
      component: z.string(),
      digest,
      siteArchive: z.literal(true),
      sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
      version: z.string().regex(/^build-\d+$/u),
      backendDigest: digest.nullable(),
      revisions: z.array(z.string()),
    }),
  ),
  selections: z.array(
    z.object({
      environment: z.string(),
      accepted: z.string(),
      required: z.array(z.string()),
    }),
  ),
});

type Artifact = z.infer<typeof RecordsSchema>["artifacts"][number];
type Inventory = z.infer<typeof InventorySchema>;

function siteOf(key: string, artifact?: Artifact): string {
  const match = siteKey.exec(key);
  const site = match?.[1];
  if (site === undefined || !storage.siteBuckets.includes(site)) {
    throw new Error("Unknown object or producer under sites/");
  }
  if (
    artifact !== undefined &&
    (artifact.digest !== `sha256:${String(match?.[2])}` ||
      ![`archive:${site}`, `site:${site}`].includes(artifact.component) ||
      (scout.has(site) && artifact.backendDigest === null))
  ) {
    throw new Error(`Inconsistent Delivery build inputs for ${site}`);
  }
  return site;
}

// Check tracked producer inputs at the artifact's original build commit.
// A set that reused an artifact can have a much newer source revision.
const project: Readonly<Record<string, string>> = {
  cook: "cooklang-rich-preview",
  "cross-compilers": "cross-compilers-site",
  "glitter-boys-ppl": "glitter",
  "scout-design-system": "scout-for-lol",
  "sjer-red": "sjer.red",
  "wiki-sjer-red": "docs/wiki",
};

export function recoveryInputs(site: string): string[] {
  const common = [
    "bun.lock",
    "package.json",
    "scripts/lib/static-site-archive.ts",
  ];
  if (scout.has(site)) {
    return [
      ...common,
      "config/analytics-sites.json",
      "scripts/release/scout-site-release.ts",
      "packages/scout-for-lol/scripts/build-bucket.ts",
      "packages/scout-for-lol/scripts/contract-hash.ts",
    ];
  }
  return [
    ...common,
    "scripts/lib/sites/build.ts",
    `packages/${project[site] ?? site}/package.json`,
  ];
}

function checkSelections(
  listed: ReadonlySet<string>,
  records: z.infer<typeof RecordsSchema>,
  owners: Readonly<Record<string, string>>,
  rollbacks: ReadonlyMap<string, readonly string[]>,
) {
  const byRevision = new Map<string, Artifact[]>();
  for (const artifact of records.artifacts) {
    for (const id of artifact.revisions) {
      byRevision.set(id, [...(byRevision.get(id) ?? []), artifact]);
    }
  }
  const requiredSets = new Set<string>();
  for (const { environment, accepted, required } of records.selections) {
    const candidates = rollbacks.get(environment);
    if (candidates === undefined || candidates.length === 0) {
      throw new Error(`Missing rollback evidence for ${environment}`);
    }
    const sites = Object.keys(owners).filter(
      (site) => owners[site] === environment,
    );
    for (const id of new Set([accepted, ...required, ...candidates])) {
      const entries = byRevision.get(id);
      if (
        entries === undefined ||
        entries.some(({ key }) => !listed.has(key))
      ) {
        throw new Error(
          `Missing local site archive for ${environment} set ${id}`,
        );
      }
      const present = new Set(entries.map(({ key }) => siteOf(key)));
      if (sites.some((site) => !present.has(site)))
        throw new Error(`Missing site in ${environment} set ${id}`);
      requiredSets.add(id);
    }
  }
  return requiredSets.size;
}

/** Check every required set and keep unregistered uploads out of the evidence. */
export function recoveryInventory(
  objects: Inventory,
  records: z.infer<typeof RecordsSchema>,
  owners: Readonly<Record<string, string>>,
  rollbacks: ReadonlyMap<string, readonly string[]>,
) {
  const byKey = Map.groupBy(records.artifacts, (row) => row.key);
  const listed = new Set(objects.map(({ key }) => key));
  if (listed.size !== objects.length) throw new Error("Duplicate archive key");
  for (const [site, owner] of Object.entries(owners)) {
    if (!records.selections.some(({ environment }) => environment === owner))
      throw new Error(`Missing selection for ${site}`);
  }
  const requiredSets = checkSelections(listed, records, owners, rollbacks);
  const unregistered: Inventory = [];
  const covered = objects.flatMap(({ key, size }) => {
    const site = siteOf(key);
    if (!Object.hasOwn(owners, site)) throw new Error(`Unowned site ${site}`);
    const builds = byKey.get(key);
    if (builds === undefined) {
      unregistered.push({ key, size });
      return [];
    }
    const sources = builds.map((build) => {
      siteOf(key, build);
      const { sourceRevision, version, backendDigest } = build;
      const acceptedBy = records.selections
        .filter(({ accepted }) => build.revisions.includes(accepted))
        .map(({ environment }) => environment);
      return { sourceRevision, version, backendDigest, acceptedBy };
    });
    return [{ key, size, site, sources }];
  });
  return { covered, unregistered, requiredSets };
}
