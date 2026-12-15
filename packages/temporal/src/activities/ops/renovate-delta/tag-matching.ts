import { packSectionExcerpt } from "./changelog-window-helpers.ts";
import {
  compareSemver,
  normalizeVersionString,
  parseSemver,
} from "./semver-utils.ts";

export type TagMatchCandidate = {
  readonly packageName: string;
  readonly lookupName?: string | undefined;
};

const PLAIN_SEMVER_TAG_PATTERN =
  /^v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/iu;

const PREFIXED_SEMVER_TAG_PATTERN =
  /^(.+)[@/_-]v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/iu;

const MAX_TAG_VARIANTS = 12;

function addUniqueCaseInsensitive(
  list: string[],
  seen: Set<string>,
  value: string | undefined,
): void {
  if (value === undefined) {
    return;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return;
  }
  const lower = trimmed.toLowerCase();
  if (!seen.has(lower)) {
    seen.add(lower);
    list.push(trimmed);
  }
}

function extractShortName(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed.startsWith("@")) {
    const slash = trimmed.indexOf("/");
    return slash === -1 ? undefined : trimmed.slice(slash + 1);
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon !== -1 && colon < trimmed.length - 1) {
    return trimmed.slice(colon + 1);
  }
  const slash = trimmed.lastIndexOf("/");
  if (slash !== -1 && slash < trimmed.length - 1) {
    return trimmed.slice(slash + 1);
  }
  return undefined;
}

function isOpenTelemetryPackage(candidate: TagMatchCandidate): boolean {
  return [candidate.lookupName, candidate.packageName].some(
    (name) => name?.trim().toLowerCase().startsWith("@opentelemetry/") ?? false,
  );
}

/**
 * Derive ranked component tag prefixes for monorepo/multi-package tag matching.
 */
export function deriveTagPrefixes(candidate: TagMatchCandidate): string[] {
  const prefixes: string[] = [];
  const seen = new Set<string>();
  const rawNames = [candidate.lookupName, candidate.packageName];

  for (const raw of rawNames) {
    if (raw !== undefined && !raw.includes(":")) {
      addUniqueCaseInsensitive(prefixes, seen, raw);
    }
  }
  for (const raw of rawNames) {
    if (raw !== undefined) {
      addUniqueCaseInsensitive(prefixes, seen, extractShortName(raw));
    }
  }
  if (isOpenTelemetryPackage(candidate)) {
    addUniqueCaseInsensitive(prefixes, seen, "experimental");
  }

  const snapshot = [...prefixes];
  for (const prefix of snapshot) {
    if (prefix.includes("-")) {
      addUniqueCaseInsensitive(prefixes, seen, prefix.replaceAll("-", "_"));
    }
    if (prefix.includes("_")) {
      addUniqueCaseInsensitive(prefixes, seen, prefix.replaceAll("_", "-"));
    }
  }

  return prefixes;
}

/**
 * Extract the component prefix preceding a semver suffix (e.g. `oxlint_v1.97.0` -> `oxlint`,
 * `@tanstack/react-router@1.120.0` -> `@tanstack/react-router`, `v1.2.3` -> `undefined`).
 */
export function extractTagPrefix(tagName: string): string | undefined {
  const trimmed = tagName.trim();
  if (trimmed === "" || PLAIN_SEMVER_TAG_PATTERN.test(trimmed)) {
    return undefined;
  }
  const match = PREFIXED_SEMVER_TAG_PATTERN.exec(trimmed);
  const prefix = match?.[1]?.trim();
  return prefix !== undefined && prefix !== "" ? prefix : undefined;
}

function hasTargetVersionMatch(
  releases: readonly { readonly tagName: string }[],
  targetVersion: string,
): boolean {
  return releases.some((release) =>
    tagMatchesVersion(release.tagName, targetVersion),
  );
}

/**
 * Filter release/tag records for a single component to prevent monorepo cross-contamination.
 * When component-prefixed matches exist and cover `targetVersion` (or no targetVersion is given),
 * returns only those; otherwise falls back to plain semver tags or a single uniform tag prefix
 * matching `targetVersion` (e.g. `rust-v0.177.4`).
 */
export function filterReleasesForComponent<
  T extends { readonly tagName: string },
>(
  releases: readonly T[],
  candidate: TagMatchCandidate,
  targetVersion?: string,
): T[] {
  const prefixes = new Set(
    deriveTagPrefixes(candidate).map((prefix) => prefix.toLowerCase()),
  );
  const componentMatches: T[] = [];
  const plainMatches: T[] = [];

  for (const release of releases) {
    const prefix = extractTagPrefix(release.tagName);
    if (prefix === undefined) {
      plainMatches.push(release);
    } else if (prefixes.has(prefix.toLowerCase())) {
      componentMatches.push(release);
    }
  }

  if (targetVersion !== undefined) {
    if (hasTargetVersionMatch(componentMatches, targetVersion)) {
      return componentMatches;
    }
    if (hasTargetVersionMatch(plainMatches, targetVersion)) {
      return plainMatches;
    }
    const matchingPrefixes = new Set(
      releases
        .filter((release) => tagMatchesVersion(release.tagName, targetVersion))
        .flatMap((release) => {
          const p = extractTagPrefix(release.tagName)?.toLowerCase();
          return p === undefined ? [] : [p];
        }),
    );
    if (matchingPrefixes.size === 1) {
      const [onlyPrefix] = matchingPrefixes;
      const uniformMatches = releases.filter(
        (release) =>
          extractTagPrefix(release.tagName)?.toLowerCase() === onlyPrefix,
      );
      if (uniformMatches.length >= 2) {
        return uniformMatches;
      }
    }
  }

  return componentMatches.length > 0 ? componentMatches : plainMatches;
}

function tagMatchesVersion(tag: string, version: string): boolean {
  if (tag === version) {
    return true;
  }
  const cmp = compareSemver(tag, version);
  if (cmp !== undefined) {
    return cmp === 0;
  }
  const normTag = normalizeVersionString(tag);
  const normVersion = normalizeVersionString(version);
  return normTag !== null && normVersion !== null && normTag === normVersion;
}

function prefixRankForTag(
  tagName: string,
  rankedPrefixes: readonly string[],
): number {
  const prefix = extractTagPrefix(tagName);
  if (prefix === undefined) {
    return rankedPrefixes.length;
  }
  const lower = prefix.toLowerCase();
  const index = rankedPrefixes.findIndex((p) => p.toLowerCase() === lower);
  return index === -1 ? rankedPrefixes.length + 1 : index;
}

function findMatchingDiscoveredTags(
  discoveredTags: readonly string[],
  version: string,
  candidate: TagMatchCandidate,
): string[] {
  const filtered = filterReleasesForComponent(
    discoveredTags.map((tagName) => ({ tagName })),
    candidate,
    version,
  );
  const rankedPrefixes = deriveTagPrefixes(candidate);
  return filtered
    .map((item) => item.tagName)
    .filter((tag) => tagMatchesVersion(tag, version))
    .toSorted(
      (left, right) =>
        prefixRankForTag(left, rankedPrefixes) -
        prefixRankForTag(right, rankedPrefixes),
    );
}

/**
 * Find the single best matching tag for `version` from a repository's discovered tags.
 */
export function matchDiscoveredTag(
  tags: readonly string[],
  version: string,
  candidate: TagMatchCandidate,
): string | undefined {
  return findMatchingDiscoveredTags(tags, version, candidate)[0];
}

function addVariant(out: string[], seen: Set<string>, tag: string): void {
  if (tag === "" || out.length >= MAX_TAG_VARIANTS || seen.has(tag)) {
    return;
  }
  seen.add(tag);
  out.push(tag);
}

/**
 * Generate prioritized candidate git tag names for a version, preferring exact
 * discovered tags first, then standard and component-prefixed forms (capped to 12).
 */
export function candidateTagVariants(
  version: string,
  candidate: TagMatchCandidate,
  discoveredTags?: readonly string[],
): string[] {
  const raw = version.trim();
  if (raw === "") {
    return [];
  }
  const variants: string[] = [];
  const seen = new Set<string>();

  if (discoveredTags !== undefined && discoveredTags.length > 0) {
    for (const matched of findMatchingDiscoveredTags(
      discoveredTags,
      raw,
      candidate,
    )) {
      addVariant(variants, seen, matched);
    }
  }

  const normalized = normalizeVersionString(raw);
  if (normalized === null || parseSemver(raw) === undefined) {
    addVariant(variants, seen, raw);
    return variants;
  }

  addVariant(variants, seen, raw);
  addVariant(variants, seen, `v${normalized}`);
  addVariant(variants, seen, normalized);

  const prefixes = deriveTagPrefixes(candidate);
  const deferredScoped: string[] = [];
  for (const prefix of prefixes) {
    if (variants.length >= MAX_TAG_VARIANTS) {
      break;
    }
    if (prefix.startsWith("@")) {
      addVariant(variants, seen, `${prefix}@${normalized}`);
      deferredScoped.push(
        `${prefix}_v${normalized}`,
        `${prefix}-v${normalized}`,
        `${prefix}/v${normalized}`,
      );
      continue;
    }
    addVariant(variants, seen, `${prefix}@${normalized}`);
    addVariant(variants, seen, `${prefix}-${normalized}`);
    addVariant(variants, seen, `${prefix}-v${normalized}`);
    addVariant(variants, seen, `${prefix}/v${normalized}`);
    deferredScoped.push(`${prefix}_v${normalized}`);
  }

  for (const extra of deferredScoped) {
    addVariant(variants, seen, extra);
  }

  return variants;
}

export function buildNewestFirstNotes(
  withNotes: readonly {
    readonly tagName: string;
    readonly name: string;
    readonly body: string;
  }[],
  maxChars: number,
): {
  readonly text: string;
  readonly truncated: boolean;
  readonly includedReleaseCount: number;
} {
  const rawSections = [...withNotes].toReversed().map((r) => {
    const title =
      r.name !== "" && r.name !== r.tagName
        ? `${r.tagName} — ${r.name}`
        : r.tagName;
    const heading = `### ${title}\n`;
    return { block: `${heading}${r.body.trim()}`, bodyStart: heading.length };
  });
  const fullText = rawSections.map((section) => section.block).join("\n\n");
  if (fullText.length <= maxChars) {
    return {
      text: fullText,
      truncated: false,
      includedReleaseCount: rawSections.length,
    };
  }
  const perReleaseCap = Math.max(
    1200,
    Math.floor((maxChars - rawSections.length * 40) / rawSections.length),
  );
  const targetCap = Math.min(
    maxChars,
    Math.max(4000, Math.floor(perReleaseCap * 1.5)),
  );
  const parts: string[] = [];
  let used = 0;
  for (const [index, section] of rawSections.entries()) {
    const remaining = maxChars - used - (parts.length === 0 ? 0 : 2);
    if (remaining < 200) break;
    const limit = Math.min(index === 0 ? targetCap : perReleaseCap, remaining);
    const trimmed = packSectionExcerpt(section, limit);
    if (trimmed === undefined) continue;
    parts.push(trimmed);
    used += (parts.length === 1 ? 0 : 2) + trimmed.length;
  }
  return {
    text: parts.join("\n\n"),
    truncated: true,
    includedReleaseCount: parts.length,
  };
}

export function hasDisallowedBuildMetadata(
  tagName: string,
  targetVersion: string,
): boolean {
  const tagHasSecurity = /\+security/iu.test(tagName);
  const targetHasSecurity = /\+security/iu.test(targetVersion);
  return tagHasSecurity && !targetHasSecurity;
}

export function hasIncompatibleDatePatch(
  tagName: string,
  targetVersion: string,
): boolean {
  const tagSemver = parseSemver(tagName);
  const targetSemver = parseSemver(targetVersion);
  if (tagSemver === undefined || targetSemver === undefined) return false;
  // NuGet / Windows SDK date-encoded patches (e.g. 1.7.250401001) are not comparable
  // to standard small semver patch tags (e.g. v1.7.9).
  const targetIsDatePatch = targetSemver.patch >= 100_000;
  const tagIsDatePatch = tagSemver.patch >= 100_000;
  return targetIsDatePatch !== tagIsDatePatch;
}

export function effectiveReleaseVersion(
  release: { readonly tagName: string; readonly name: string },
  targetVersion: string,
): string {
  const targetSemver = parseSemver(targetVersion);
  if (targetSemver !== undefined && targetSemver.patch >= 100_000) {
    const embedded = /\((\d+\.\d+\.\d{6,}(?:-[0-9a-z.-]+)?)\s*\)/iu.exec(
      release.name,
    );
    if (embedded?.[1] !== undefined) return embedded[1];
  }
  return release.tagName;
}
