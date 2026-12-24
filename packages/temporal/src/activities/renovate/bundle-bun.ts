import { realpath } from "node:fs/promises";
import nodePath from "node:path";
import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod/v4";
import {
  bunLockOccurrence,
  bunWorkspaceDependencySpecs,
  parseBunLock,
  type BunLock,
} from "./ranking-versions.ts";

const { posix } = nodePath;

export function isBunManifestTarget(target: RenovateTarget): boolean {
  return (
    (target.manager === "bun" || target.manager === "npm") &&
    target.datasource === "npm" &&
    posix.basename(target.filePath) === "package.json"
  );
}

// npm SHA-512 SRI encodes exactly 64 bytes using canonical, padded Base64.
const NPM_SHA512 = /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/u;

export function rankedNpmIntegrity(target: RenovateTarget): string | undefined {
  return isBunManifestTarget(target) &&
    target.targetVersion !== null &&
    target.currentDigest === null &&
    target.digest !== null &&
    NPM_SHA512.test(target.digest)
    ? target.digest
    : undefined;
}

type LockOccurrence = BunLock["packages"][string] | undefined;

function catalogReferences(lock: BunLock, target: RenovateTarget): string[] {
  const name = target.packageName;
  const references = Object.entries(lock.catalogs ?? {})
    .filter(([, catalog]) => catalog[name] === target.targetValue)
    .map(([catalog]) => `catalog:${catalog}`);
  if (lock.catalog?.[name] === target.targetValue) references.push("catalog:");
  return references;
}

function verifiedCatalogOccurrences(
  lock: BunLock,
  target: RenovateTarget,
  references: readonly string[],
): LockOccurrence[] {
  return references.flatMap((reference) => {
    const consumers = Object.entries(lock.workspaces).filter(([, workspace]) =>
      bunWorkspaceDependencySpecs(workspace, target.packageName).includes(
        reference,
      ),
    );
    return consumers.length === 0
      ? [undefined]
      : consumers.map(([path]) =>
          bunLockOccurrence(lock, path, target.packageName),
        );
  });
}

function targetOccurrences(
  lock: BunLock,
  target: RenovateTarget,
): LockOccurrence[] {
  const { filePath, packageName, targetValue } = target;
  const project = posix.dirname(filePath);
  const path = project === "." ? "" : project;
  const workspace = lock.workspaces[path];
  const occurrences: LockOccurrence[] = [];
  if (
    workspace !== undefined &&
    bunWorkspaceDependencySpecs(workspace, packageName).includes(targetValue)
  ) {
    occurrences.push(bunLockOccurrence(lock, path, packageName));
  }
  if (path === "") {
    occurrences.push(
      ...verifiedCatalogOccurrences(
        lock,
        target,
        catalogReferences(lock, target),
      ),
    );
    // An unscoped root override covers every occurrence, including transitive
    // dependencies and optional packages for other platforms.
    if (lock.overrides?.[packageName] === targetValue) {
      const prefix = `${packageName}@`;
      const overrides = Object.values(lock.packages).filter(([resolution]) =>
        resolution.startsWith(prefix),
      );
      occurrences.push(...(overrides.length === 0 ? [undefined] : overrides));
    }
  }
  return occurrences;
}

export class RankedBunIntegrityError extends Error {
  override readonly name = "RankedBunIntegrityError";
}

function describeOccurrence(occurrence: LockOccurrence): string {
  return occurrence === undefined ? "no resolution" : occurrence[0];
}

export async function assertRankedBunIntegrity(
  input: {
    readonly repoDir: string;
    readonly trackedPaths: ReadonlySet<string>;
  },
  targets: readonly RenovateTarget[],
): Promise<void> {
  const evidence = targets.flatMap((target) => {
    const digest = rankedNpmIntegrity(target);
    return digest === undefined || target.targetVersion === null
      ? []
      : [{ target, digest, version: target.targetVersion }];
  });
  if (evidence.length === 0) return;
  if (!input.trackedPaths.has("bun.lock")) {
    throw new Error("Ranked npm integrity requires the tracked Bun lockfile.");
  }
  // The frozen install verifies the regenerated lock against the manifests and
  // checks the downloaded package. Bind that proof to the exact ranked pin and
  // integrity rather than accepting another version that satisfies the range.
  const lock = parseBunLock(await Bun.file(`${input.repoDir}/bun.lock`).text());
  for (const { target, digest, version } of evidence) {
    const occurrences = targetOccurrences(lock, target);
    const expected = `${target.lookupName ?? target.packageName}@${version}`;
    if (
      occurrences.length === 0 ||
      occurrences.some(
        (occurrence) =>
          occurrence?.[0] !== expected || occurrence[3] !== digest,
      )
    ) {
      const found = [
        ...new Set(occurrences.map((entry) => describeOccurrence(entry))),
      ].join(", ");
      throw new RankedBunIntegrityError(
        `Bun lockfile evidence for ${target.packageName} in ${target.filePath} did not match the exact ranked version and npm integrity. Expected ${expected}, found ${found === "" ? "no resolution" : found}.`,
      );
    }
  }
}

const InstalledManifestSchema = z.object({ version: z.string() });

export async function assertInstalledBunVersions(
  repoDir: string,
  targets: readonly RenovateTarget[],
): Promise<void> {
  for (const target of targets) {
    if (
      target.targetVersion === null ||
      (target.manager !== "npm" && !isBunManifestTarget(target))
    )
      continue;
    const project = posix.dirname(target.filePath);
    if (
      !/^(?:@[\w.-]+\/)?[\w.-]+$/u.test(target.packageName) ||
      target.packageName
        .split("/")
        .some((segment) => segment === "." || segment === "..")
    ) {
      throw new Error(
        "The installed npm package name could not be verified safely.",
      );
    }
    const installedFile = `${repoDir}/${project}/node_modules/${target.packageName}/package.json`;
    const resolved = Bun.file(installedFile);
    // Root overrides and peers may have no direct installation at the
    // declaring workspace. The frozen install still validates their lockfile.
    if (!(await resolved.exists())) continue;
    const resolvedPath = nodePath.relative(
      await realpath(repoDir),
      await realpath(installedFile),
    );
    if (nodePath.isAbsolute(resolvedPath) || resolvedPath.startsWith("..")) {
      throw new Error(
        `The installed npm package ${target.packageName} resolves outside the checkout.`,
      );
    }
    const manifest = InstalledManifestSchema.parse(await resolved.json());
    if (manifest.version !== target.targetVersion) {
      throw new Error(
        `The installed version of ${target.packageName} in ${project} is different from the exact ranked target ${target.targetVersion}.`,
      );
    }
  }
}
