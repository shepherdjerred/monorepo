/**
 * Plugin manifest and versions.json handling for the publish CLI: reading and
 * comparing manifests, computing the next patch version, and recording an
 * Obsidian compatibility-boundary change.
 */

import { asRecord } from "@shepherdjerred/root-scripts/lib/json.ts";
import { run } from "@shepherdjerred/root-scripts/lib/run.ts";

import { log } from "./publish-log.ts";

export const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

export type ManifestMetadata = {
  data: Record<string, unknown>;
  minAppVersion: string;
  version: string;
};

export async function readManifestMetadata(
  path: string,
): Promise<ManifestMetadata> {
  const data = asRecord(await Bun.file(path).json());
  if (data === null) {
    throw new Error(`${path} is not a JSON object`);
  }
  const version = data["version"];
  const minAppVersion = data["minAppVersion"];
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    throw new Error(`${path} has an invalid "version"`);
  }
  if (
    typeof minAppVersion !== "string" ||
    !SEMVER_PATTERN.test(minAppVersion)
  ) {
    throw new Error(`${path} has an invalid "minAppVersion"`);
  }
  return { data, minAppVersion, version };
}

function structuralJson(value: unknown, omitVersion: boolean): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => structuralJson(entry, false));
  }
  const record = asRecord(value);
  if (record === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !(omitVersion && key === "version"))
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, structuralJson(entry, false)]),
  );
}

export function manifestsMatchIgnoringVersion(
  built: unknown,
  released: unknown,
): boolean {
  return (
    JSON.stringify(structuralJson(built, true)) ===
    JSON.stringify(structuralJson(released, true))
  );
}

/** The patch release after `base`, which must be a plain `x.y.z` version. */
export function nextPatchVersion(base: string): string {
  const [major, minor, patch] = base
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  if (
    major === undefined ||
    minor === undefined ||
    patch === undefined ||
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    throw new TypeError(`invalid release version ${base}`);
  }
  return `${major.toString()}.${minor.toString()}.${(patch + 1).toString()}`;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10));
  const pb = b.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

export type VersionsUpdate = {
  /** Git checkout that contains the versions file; the update is staged there. */
  gitDir: string;
  /** Path of the versions file relative to `gitDir`. */
  versionsRel: string;
  newVersion: string;
  minAppVersion: string;
  env: Record<string, string>;
};

/**
 * Update versions.json only when the release changes the Obsidian compatibility
 * boundary (minAppVersion). Mirrors the old jq logic: compare the latest
 * semver-keyed value; add `newVersion -> minAppVersion` only if it differs.
 */
export async function updateVersionsJson(
  update: VersionsUpdate,
): Promise<void> {
  const { gitDir, versionsRel, newVersion, minAppVersion, env } = update;
  const versionsPath = `${gitDir}/${versionsRel}`;
  const file = Bun.file(versionsPath);
  if (!(await file.exists())) {
    throw new Error(`${versionsPath} does not exist`);
  }
  const raw = asRecord(await file.json());
  if (raw === null) {
    throw new Error(`${versionsPath} is not a JSON object`);
  }
  const versions: Record<string, string> = {};
  for (const [version, minimumAppVersion] of Object.entries(raw)) {
    if (
      typeof minimumAppVersion !== "string" ||
      !SEMVER_PATTERN.test(version) ||
      !SEMVER_PATTERN.test(minimumAppVersion)
    ) {
      throw new Error(
        `${versionsPath} must map semantic versions to semantic versions`,
      );
    }
    versions[version] = minimumAppVersion;
  }
  const latestKey = Object.keys(versions).reduce<string | undefined>(
    (latest, key) =>
      latest === undefined || compareSemver(key, latest) > 0 ? key : latest,
    undefined,
  );
  const latestMin = latestKey === undefined ? "" : versions[latestKey];

  if (latestMin === "" || latestMin !== minAppVersion) {
    versions[newVersion] = minAppVersion;
    await Bun.write(versionsPath, JSON.stringify(versions, null, 2) + "\n");
    await run(["git", "-C", gitDir, "add", versionsRel], { env });
  } else {
    log(`versions.json compatibility boundary unchanged (${minAppVersion})`);
  }
}
