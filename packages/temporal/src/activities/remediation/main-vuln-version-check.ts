import { z } from "zod/v4";
import type { GroupedVulnerability } from "#activities/maintenance/main-vuln-scan-report.ts";
import {
  compareSemver,
  parseSemver,
} from "#activities/ops/renovate-delta/semver-utils.ts";
import { NPM_SHA512 } from "#activities/renovate/bundle-bun.ts";
import {
  FullCatalogSchema,
  VERSION_CATALOG_PATH,
} from "./version-catalog-schema.ts";

const ConcreteRangeSpecifierPattern =
  /^(?:npm:[^@\s]+@)?(?:>=|==|~=|[~^=])?v?(\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?)$/iu;

const ManifestRecordSchema = z.record(z.string(), z.unknown());

const PACKAGE_JSON_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "overrides",
  "resolutions",
] as const;

function escapeRegExp(literal: string): string {
  return literal.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function isAtLeastHighestFix(
  candidateVersion: string,
  fixes: readonly { raw: string; major: number; minor: number }[],
): boolean {
  const highest = fixes.at(-1);
  return (
    highest !== undefined &&
    (compareSemver(candidateVersion, highest.raw) ?? -1) >= 0
  );
}

function isVersionFixedForAdvisory(
  candidateVersion: string,
  fixedVersionSpec: string,
): boolean {
  const rawFixes = fixedVersionSpec
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (rawFixes.length === 0) {
    return false;
  }

  const parsedCandidate = parseSemver(candidateVersion);
  if (parsedCandidate === undefined) {
    return rawFixes.length === 1 && candidateVersion.trim() === rawFixes[0];
  }

  const parsedFixes: { raw: string; major: number; minor: number }[] = [];
  for (const rawFix of rawFixes) {
    const parsed = parseSemver(rawFix);
    if (parsed === undefined) {
      return false;
    }
    parsedFixes.push({ raw: rawFix, major: parsed.major, minor: parsed.minor });
  }
  parsedFixes.sort((left, right) => compareSemver(left.raw, right.raw) ?? 0);

  const sameMajorMinor = parsedFixes.filter(
    (fix) =>
      fix.major === parsedCandidate.major &&
      fix.minor === parsedCandidate.minor,
  );
  if (sameMajorMinor.length > 0) {
    return isAtLeastHighestFix(candidateVersion, sameMajorMinor);
  }

  const sameMajor = parsedFixes.filter(
    (fix) => fix.major === parsedCandidate.major,
  );
  return sameMajor.length > 0
    ? isAtLeastHighestFix(candidateVersion, sameMajor)
    : isAtLeastHighestFix(candidateVersion, parsedFixes);
}

function extractSpecifierLowerBound(spec: string): string | null {
  const trimmed = spec.trim();
  if (trimmed.startsWith("workspace:")) {
    return "workspace:*";
  }
  const match = ConcreteRangeSpecifierPattern.exec(trimmed);
  return match?.[1] ?? null;
}

function collectSectionVersions(
  block: unknown,
  pkgName: string,
): { versions: string[]; unparseableMatch: boolean } {
  if (typeof block !== "object" || block === null || Array.isArray(block)) {
    return { versions: [], unparseableMatch: false };
  }
  const versions: string[] = [];
  let unparseableMatch = false;
  for (const [key, value] of Object.entries(block)) {
    if (key !== pkgName && !key.startsWith(`${pkgName}@`)) {
      continue;
    }
    const bound =
      typeof value === "string" ? extractSpecifierLowerBound(value) : null;
    if (bound === "workspace:*") {
      continue;
    }
    if (bound === null) {
      unparseableMatch = true;
    } else {
      versions.push(bound);
    }
  }
  return { versions, unparseableMatch };
}

function extractPackageJsonVersions(
  content: string,
  pkgName: string,
): { versions: string[]; unparseableMatch: boolean } {
  const parsed = ManifestRecordSchema.parse(JSON.parse(content));
  const versions: string[] = [];
  let unparseableMatch = false;
  for (const section of PACKAGE_JSON_SECTIONS) {
    const result = collectSectionVersions(parsed[section], pkgName);
    versions.push(...result.versions);
    unparseableMatch ||= result.unparseableMatch;
  }
  return { versions, unparseableMatch };
}

function extractRegexCaptures(content: string, pattern: RegExp): string[] {
  const results: string[] = [];
  for (const match of content.matchAll(pattern)) {
    if (match[1] !== undefined) {
      results.push(match[1]);
    }
  }
  return results;
}

function extractTargetVersions(
  target: string,
  content: string,
  pkgName: string,
): { versions: string[]; unparseableMatch: boolean } {
  if (target === VERSION_CATALOG_PATH) {
    const catalog = FullCatalogSchema.parse(JSON.parse(content));
    const versions = catalog.entries
      .filter(
        (entry) =>
          entry.name === pkgName ||
          (entry.management.managed &&
            entry.management.packageName === pkgName),
      )
      .map((entry) => entry.value);
    return { versions, unparseableMatch: false };
  }
  if (target.endsWith("package.json")) {
    return extractPackageJsonVersions(content, pkgName);
  }

  const escapedPkg = escapeRegExp(pkgName);
  if (target === "bun.lock") {
    const versions = extractRegexCaptures(
      content,
      new RegExp(String.raw`"${escapedPkg}@([^"\s]+)"`, "gu"),
    ).filter(
      (ver) => !ver.startsWith("workspace:") && !ver.startsWith("root:"),
    );
    return {
      versions,
      unparseableMatch: versions.length === 0 && content.includes(pkgName),
    };
  }
  return { versions: [], unparseableMatch: true };
}

export function isTargetAdvisoryResolved(
  target: string,
  content: string,
  group: GroupedVulnerability & { fixedVersion: string },
): boolean {
  let extracted: { versions: string[]; unparseableMatch: boolean };
  try {
    extracted = extractTargetVersions(target, content, group.pkgName);
  } catch {
    return false;
  }
  if (extracted.unparseableMatch) {
    return false;
  }
  return extracted.versions.length === 0
    ? !content.includes(group.pkgName)
    : extracted.versions.every(
        (version) =>
          version !== group.installedVersion &&
          isVersionFixedForAdvisory(version, group.fixedVersion),
      );
}

const JsonTokenPattern =
  /[ \t\r\n]+|(?<text>"(?:[^"\\]|\\.)*")|(?<mark>[{}[\],:])|[\w.+-]+/guy;

/**
 * Parsers disagree on which value of a repeated key counts, so Bun could read
 * another file than the checks do. Comments are refused as well.
 */
export function assertUnambiguousJson(file: string, text: string): void {
  const open: Set<string>[] = [];
  let previous: string | undefined;
  let end = 0;
  for (const token of text.matchAll(JsonTokenPattern)) {
    end = token.index + token[0].length;
    const { text: string, mark } = token.groups ?? {};
    if (mark === ":") {
      const key = z.string().parse(JSON.parse(previous ?? "null"));
      const keys = open.at(-1);
      if (key === "__proto__" || keys === undefined || keys.has(key)) {
        throw new Error(`Repeated or reserved key ${key} in ${file}`);
      }
      keys.add(key);
    }
    if (mark === "{" || mark === "[") open.push(new Set());
    if (mark === "}" || mark === "]") open.pop();
    if (token[0].trim() !== "") previous = string;
  }
  if (end !== text.length) throw new Error(`${file} is not plain JSON`);
}

function withoutKeys(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !keys.includes(key)),
  );
}

/** A plain version or minimum version, with the package an alias points to. */
const VersionSpecPattern =
  /^(?:npm:(?<alias>(?:@[^/@\s]+\/)?[^/@\s]+)@)?(?:[~^]|>=)?(?<version>\d+(?:\.\d+){0,2}(?:[-+][\w.+-]+)?)$/u;
/** Only these sections name packages that no manifest depends on directly. */
const PIN_SECTIONS: ReadonlySet<string> = new Set(["overrides", "resolutions"]);

function parseVersionSpec(value: unknown): Record<string, string> | undefined {
  return typeof value === "string"
    ? VersionSpecPattern.exec(value)?.groups
    : undefined;
}

/** Versions that cannot be compared count as lower. */
export function isNotLower(
  after: string | undefined,
  before: string | undefined,
): boolean {
  return (compareSemver(after ?? "", before ?? "") ?? -1) >= 0;
}

function isRaisedVersion(
  section: string,
  before: unknown,
  after: unknown,
): boolean {
  const next = parseVersionSpec(after);
  if (next === undefined) return false;
  if (before === undefined) {
    return PIN_SECTIONS.has(section) && next["alias"] === undefined;
  }
  const old = parseVersionSpec(before);
  return (
    old !== undefined &&
    old["alias"] === next["alias"] &&
    isNotLower(next["version"], old["version"])
  );
}

export function assertManifestVersions(
  file: string,
  beforeText: string,
  afterText: string,
): void {
  const before = ManifestRecordSchema.parse(JSON.parse(beforeText));
  const after = ManifestRecordSchema.parse(JSON.parse(afterText));
  if (
    !Bun.deepEquals(
      withoutKeys(before, PACKAGE_JSON_SECTIONS),
      withoutKeys(after, PACKAGE_JSON_SECTIONS),
    )
  ) {
    throw new Error(
      `Non-dependency field (such as scripts) modified in ${file}`,
    );
  }
  for (const section of PACKAGE_JSON_SECTIONS) {
    const old = ManifestRecordSchema.parse(before[section] ?? {});
    const current = ManifestRecordSchema.parse(after[section] ?? {});
    for (const name of new Set([
      ...Object.keys(old),
      ...Object.keys(current),
    ])) {
      if (
        !Bun.deepEquals(old[name], current[name]) &&
        !isRaisedVersion(section, old[name], current[name])
      ) {
        throw new Error(
          `${section} entry ${name} in ${file} is not a version update`,
        );
      }
    }
  }
}

const BunLockSchema = z.looseObject({
  packages: z.record(z.string(), z.array(z.unknown())),
});
const LockedPackageSchema = z.tuple([
  z
    .string()
    .regex(/^(?:@[^/@\s]+\/)?[^/@\s]+@\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u),
  // Empty means the default registry.
  z.literal(""),
  z.unknown(),
  z.string().regex(NPM_SHA512),
]);

function splitLocked(entry: readonly unknown[]): [string, string] {
  const spec = String(entry[0]);
  const at = spec.lastIndexOf("@");
  return [spec.slice(0, at), spec.slice(at + 1)];
}

export function assertBunLockVersions(
  beforeText: string,
  afterText: string,
): void {
  const before = BunLockSchema.parse(Bun.JSONC.parse(beforeText));
  const after = BunLockSchema.parse(Bun.JSONC.parse(afterText));
  // The frozen install compares workspaces and overrides with the manifests.
  const versioned = ["workspaces", "overrides", "packages"];
  if (
    !Bun.deepEquals(
      withoutKeys(before, versioned),
      withoutKeys(after, versioned),
    )
  ) {
    throw new Error("Settings other than versions modified in bun.lock");
  }
  for (const [key, entry] of Object.entries(after.packages)) {
    const old = before.packages[key];
    if (Bun.deepEquals(old, entry)) continue;
    const [name, version] = splitLocked(entry);
    const [oldName, oldVersion] = old === undefined ? [] : splitLocked(old);
    const samePackage =
      old === undefined
        ? key === name || key.endsWith(`/${name}`)
        : oldName === name && isNotLower(version, oldVersion);
    if (!samePackage || !LockedPackageSchema.safeParse(entry).success) {
      throw new Error(
        `Entry ${key} in bun.lock is not a version update from the registry`,
      );
    }
  }
}
