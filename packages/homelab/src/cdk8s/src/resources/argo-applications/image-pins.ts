import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

export type PinnedImage = {
  /** Full `tag@sha256:<hex>` value from the version catalog. */
  value: string;
  /** Tag portion before `@sha256:...`. */
  tag: string;
  /** Digest WITH `sha256:` prefix (for charts expecting `digest` or `sha` with prefix). */
  digest: string;
  /** Bare 64-char hex digest WITHOUT `sha256:` prefix (for charts prepending `@sha256:`). */
  sha: string;
};

/** Read a required entry from the version catalog, failing loudly if absent. */
export function catalogPin(name: string): string {
  const value = versions[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing version catalog entry: ${name}`);
  }
  return value;
}

/**
 * Split a digest-pinned image (`tag@sha256:<64-hex>`) into its tag, full
 * `sha256:<hex>` digest, and bare `<hex>` sha.
 */
export function splitImagePin(name: string): PinnedImage {
  const value = catalogPin(name);
  const match = /^([^@\s]+)@(sha256:([a-f0-9]{64}))$/u.exec(value);
  if (
    match?.[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    throw new Error(
      `Version catalog entry ${name} must be pinned as tag@sha256:<64-hex>, got ${value}`,
    );
  }
  return { value, tag: match[1], digest: match[2], sha: match[3] };
}

/** Return `{ tag: "<tag>@sha256:..." }` for charts that accept inline digests in `image.tag`. */
export function imageTag(name: string): { tag: string } {
  return { tag: catalogPin(name) };
}

/** Return `{ tag, sha }` (bare 64-hex sha) for charts that prepend `@sha256:`. */
export function imageSha(name: string): { tag: string; sha: string } {
  const { tag, sha } = splitImagePin(name);
  return { tag, sha };
}

/** Return `{ tag, digest }` (`sha256:<hex>`) for charts that take `image.digest`. */
export function imageDigest(name: string): { tag: string; digest: string } {
  const { tag, digest } = splitImagePin(name);
  return { tag, digest };
}

/**
 * Strip `@sha256:...` from an OCI Helm chart version for ArgoCD `targetRevision`
 * (ArgoCD rejects `@sha256:...` when `spec.source.chart` is set).
 */
export function chartRevision(name: string): string {
  const value = catalogPin(name);
  return value.split("@")[0] ?? value;
}

/** Extract the 40-char Git commit SHA from a `tag@<40-hex>` GitHub source pin. */
export function sourceCommitSha(name: string): string {
  const value = catalogPin(name);
  const match = /^[^@\s]+@([a-f0-9]{40})$/u.exec(value);
  if (match?.[1] === undefined) {
    throw new Error(
      `Version catalog source ${name} must pin tag@<40-char-sha>, got ${value}`,
    );
  }
  return match[1];
}
