import { z } from "zod";

export const VersionCatalogManagementSchema = z.discriminatedUnion("managed", [
  z
    .object({
      managed: z.literal(true),
      datasource: z.string().min(1),
      versioning: z.string().min(1),
      registryUrl: z.url().optional(),
      packageName: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ managed: z.literal(false) }).strict(),
]);

export const VersionCatalogEntrySchema = z
  .object({
    name: z.string().min(1),
    value: z.string().min(1),
    category: z.enum(["upstream", "internal-image"]),
    artifactType: z.enum(["image", "helm-chart", "package", "source"]),
    management: VersionCatalogManagementSchema,
    imagePublisher: z.enum(["ci", "local"]).optional(),
    /**
     * The pinned version is an independently selectable Delivery component:
     * every main pipeline acquires it as an upstream artifact verified against
     * the upstream's published checksum (chart index digest or image manifest
     * digest), or, for a GitHub source pinned by tag, as the tarball of the
     * commit the tag names. Omitted means false; the version rides inside a
     * first-party chart instead.
     *
     * `"staged"` is the first half of adding a new component: Delivery's
     * server, which reviews acquisitions against the catalog bundled into its
     * own image, accepts the entry, while main pipelines do not acquire it
     * yet. Flip it to `true` once the Delivery API built from the staging
     * revision is live; acquiring before then is refused and fails
     * `delivery-publish`.
     */
    component: z.union([z.boolean(), z.literal("staged")]).optional(),
    notes: z.array(z.string().min(1)).optional(),
    releaseNotesOverride: z
      .object({
        url: z.url().optional(),
        summary: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((entry, context) => {
    if (
      entry.imagePublisher !== undefined &&
      (entry.category !== "internal-image" || entry.artifactType !== "image")
    ) {
      context.addIssue({
        code: "custom",
        path: ["imagePublisher"],
        message: "imagePublisher requires an internal image entry",
      });
    }
    if (
      (entry.component === true || entry.component === "staged") &&
      (entry.category !== "upstream" ||
        (entry.artifactType === "source"
          ? !githubSource(entry)
          : (entry.artifactType !== "image" &&
              entry.artifactType !== "helm-chart") ||
            !entry.management.managed ||
            entry.management.registryUrl === undefined ||
            ((entry.artifactType === "image" || ociChart(entry)) &&
              !/^[^@\s]+@sha256:[a-f0-9]{64}$/u.test(entry.value))))
    ) {
      context.addIssue({
        code: "custom",
        path: ["component"],
        message:
          "component entries are managed upstream charts or digest-pinned images and OCI charts with a registryUrl, or GitHub sources pinned by tag",
      });
    }
  });

/** Entries acquired as Delivery components, in catalog order. */
export function componentEntries(
  catalog: VersionCatalog,
): VersionCatalogEntry[] {
  return catalog.entries.filter((entry) => entry.component === true);
}

/**
 * Entries Delivery's server reviews an acquisition against: every component
 * plus every staged one, which main pipelines do not acquire yet.
 */
export function reviewedComponentEntries(
  catalog: VersionCatalog,
): VersionCatalogEntry[] {
  return catalog.entries.filter(
    (entry) => entry.component === true || entry.component === "staged",
  );
}

/**
 * The Delivery catalog document's name for a component entry: a chart by
 * its name, an image by its repository basename, and a GitHub source by its
 * repository name as an archive of the tagged commit. Producers and
 * Delivery's acquisition endpoint both derive the name here.
 */
export function catalogComponentName(entry: VersionCatalogEntry): string {
  const basename = entry.name.slice(entry.name.lastIndexOf("/") + 1);
  switch (entry.artifactType) {
    case "helm-chart":
      return `chart:${entry.name}`;
    case "image":
      return `image:${basename}`;
    case "source":
      if (githubSource(entry)) return `archive:${basename}`;
      throw new Error(
        `Component ${entry.name} is not a GitHub source Delivery can acquire`,
      );
    case "package":
      throw new Error(
        `Component ${entry.name} is a package, which Delivery cannot acquire`,
      );
  }
}

const GITHUB_REPOSITORY = /^[A-Za-z0-9-]+\/[\w.-]+$/u;

/**
 * A source tracked by Renovate's GitHub datasources under `owner/repo` and
 * pinned by tag. Delivery acquires it as the tarball of the commit the tag
 * names, so a Git-sourced Application syncs exactly that commit.
 */
export function githubSource(entry: VersionCatalogEntry): boolean {
  return (
    entry.artifactType === "source" &&
    entry.management.managed &&
    (entry.management.datasource === "github-releases" ||
      entry.management.datasource === "github-tags") &&
    GITHUB_REPOSITORY.test(entry.name)
  );
}

/**
 * A chart served from an OCI registry (Renovate's `docker` datasource)
 * rather than a Helm repository index; it is pinned and verified by its
 * manifest digest, like an image.
 */
export function ociChart(entry: VersionCatalogEntry): boolean {
  return (
    entry.artifactType === "helm-chart" &&
    entry.management.managed &&
    entry.management.datasource === "docker"
  );
}

/**
 * The repository an entry is pulled from and verified at. An alias entry
 * (`itzg/minecraft-server-java8`) names its real repository in
 * `management.packageName`; its component keeps the alias.
 */
export function upstreamName(entry: VersionCatalogEntry): string {
  return entry.management.managed && entry.management.packageName !== undefined
    ? entry.management.packageName
    : entry.name;
}

export const VersionCatalogSchema = z
  .object({
    $schema: z.string().min(1),
    schemaVersion: z.literal(1),
    entries: z.array(VersionCatalogEntrySchema).min(1),
  })
  .strict()
  .superRefine((catalog, context) => {
    const names = new Set(catalog.entries.map((entry) => entry.name));
    if (names.size !== catalog.entries.length) {
      context.addIssue({
        code: "custom",
        path: ["entries"],
        message: "version catalog names must be unique",
      });
    }
  });

export type VersionCatalog = z.infer<typeof VersionCatalogSchema>;
export type VersionCatalogEntry = z.infer<typeof VersionCatalogEntrySchema>;

export function parseVersionCatalog(raw: unknown): VersionCatalog {
  return VersionCatalogSchema.parse(raw);
}

export function parseVersionCatalogText(text: string): VersionCatalog {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error("version catalog is not valid JSON", { cause: error });
  }
  return parseVersionCatalog(raw);
}

function canonicalManagement(management: VersionCatalogEntry["management"]) {
  if (!management.managed) {
    return { managed: false };
  }
  return {
    managed: true,
    datasource: management.datasource,
    ...(management.registryUrl === undefined
      ? {}
      : { registryUrl: management.registryUrl }),
    versioning: management.versioning,
    ...(management.packageName === undefined
      ? {}
      : { packageName: management.packageName }),
  };
}

/** Serialize in the field order consumed by Renovate's regex manager. */
export function serializeVersionCatalog(catalog: VersionCatalog): string {
  const canonical = {
    $schema: catalog.$schema,
    schemaVersion: catalog.schemaVersion,
    entries: catalog.entries.map((entry) => ({
      name: entry.name,
      category: entry.category,
      artifactType: entry.artifactType,
      management: canonicalManagement(entry.management),
      value: entry.value,
      ...(entry.imagePublisher === undefined
        ? {}
        : { imagePublisher: entry.imagePublisher }),
      ...(entry.component === undefined ? {} : { component: entry.component }),
      ...(entry.notes === undefined ? {} : { notes: entry.notes }),
      ...(entry.releaseNotesOverride === undefined
        ? {}
        : { releaseNotesOverride: entry.releaseNotesOverride }),
    })),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function versionCatalogMap(
  catalog: VersionCatalog,
): Record<string, string> {
  return Object.fromEntries(
    catalog.entries.map((entry) => [entry.name, entry.value]),
  );
}

export type MutatedComponentTagDigest = {
  name: string;
  upstream: string;
  tag: string;
  baseDigest: string;
  headDigest: string;
};

function pinnedComponentTag(entry: VersionCatalogEntry) {
  if (!entry.management.managed || entry.management.registryUrl === undefined)
    return null;
  const separator = entry.value.indexOf("@");
  if (separator === -1) return null;
  const tag = entry.value.slice(0, separator);
  const digest = entry.value.slice(separator + 1);
  const upstream = upstreamName(entry);
  return {
    key: `${entry.artifactType}\0${entry.management.registryUrl}\0${upstream}\0${tag}`,
    name: entry.name,
    upstream,
    tag,
    digest,
  };
}

/**
 * Finds `component: true` digest-pinned entries whose upstream package and tag
 * match `base` while changing their `@sha256:...` digest, which Delivery's
 * immutable upstream origin check rejects with 409 CONFLICT on `main`.
 */
export function findMutatedComponentTagDigests(
  base: VersionCatalog,
  head: VersionCatalog,
): MutatedComponentTagDigest[] {
  const registered = new Map<
    string,
    { name: string; upstream: string; tag: string; digest: string }
  >();
  for (const entry of componentEntries(base)) {
    const pinned = pinnedComponentTag(entry);
    if (pinned !== null) registered.set(pinned.key, pinned);
  }
  const mutated: MutatedComponentTagDigest[] = [];
  for (const entry of componentEntries(head)) {
    const pinned = pinnedComponentTag(entry);
    if (pinned === null) continue;
    const prior = registered.get(pinned.key);
    if (prior !== undefined && prior.digest !== pinned.digest) {
      mutated.push({
        name: pinned.name,
        upstream: pinned.upstream,
        tag: pinned.tag,
        baseDigest: prior.digest,
        headDigest: pinned.digest,
      });
    }
  }
  return mutated;
}
