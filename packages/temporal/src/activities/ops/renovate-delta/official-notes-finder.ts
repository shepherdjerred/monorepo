import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateAttemptOutcome,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { graphemePrefix } from "@shepherdjerred/text";
import {
  extractReadableBody,
  fetchPublicHttpsText,
  sanitizePublicHttpsUrl,
} from "./http-safety.ts";
import {
  candidateIdentifiers,
  collectRawLinks,
  CURATED_RULES,
  scoreCandidateLink,
} from "./official-notes-probes.ts";
import { normalizeVersionString, parseSemver } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const MAX_OFFICIAL_PROBES = 4;
const MAX_ARTICLE_EXCERPT_CHARS = 12_000;
const EXCERPT_LEAD_CHARS = 400;
const MIN_READABLE_CHARS = 40;

const PR_DUMP_SUFFIX_PATTERN =
  /\s+by\s+@[\w.-]+\s+in\s+https:\/\/github\.com\/\S+\/pull\/\d+/iu;
const FIRST_CONTRIB_PATTERN =
  /^[-*]\s+@[\w.-]+\s+made their first contribution\s+in\s+https:\/\/github\.com\/\S+\/pull\/\d+/iu;
const COMMIT_PREFIX_PATTERN =
  /^(?:[-*]\s+(?:\[?[0-9a-f]{7,40}\]?|(?:feat|fix|chore|ci|docs|refactor|perf|test|build|style|revert)(?:\([^)]+\))?!?:)|[0-9a-f]{7,40}\s+\S)/iu;
const PR_REF_SUFFIX_PATTERN = /\(#\d+\)$/u;
const BOILERPLATE_LINE_PATTERN =
  /^(?:#{1,4}\s*(?:what'?s changed|new contributors|full changelog|commits|changes)\b|\*{0,2}full changelog\*{0,2}:?\s*https?:\/\/|<!--.*-->$|-{3,}$|https?:\/\/\S+$)/iu;

export type CandidateAnnouncementUrl = {
  readonly url: string;
  readonly kind: "announcement" | "migration";
  readonly label: string;
};
export type CuratedReleaseProbe = {
  readonly url: string;
  readonly kind: "announcement" | "changelog";
  readonly label: string;
};
export type OfficialNotesDiscoveryResult = {
  readonly primaryLink?: RenovateLink | undefined;
  readonly extraLinks: RenovateLink[];
  readonly articleText?: string | undefined;
  readonly attempts: RenovateAttempt[];
};

function isPrDumpLine(line: string): boolean {
  const isBullet = line.startsWith("- ") || line.startsWith("* ");
  return (
    isBullet &&
    (PR_DUMP_SUFFIX_PATTERN.test(line) || FIRST_CONTRIB_PATTERN.test(line))
  );
}

function isCommitListLine(line: string): boolean {
  if (COMMIT_PREFIX_PATTERN.test(line)) return true;
  return (
    (line.startsWith("- ") || line.startsWith("* ")) &&
    PR_REF_SUFFIX_PATTERN.test(line)
  );
}

/**
 * Detect auto-generated GitHub Release PR dumps or bare commit lists that carry
 * little or no human-authored prose overview.
 */
export function isNoisyReleaseBody(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return false;
  const hasWhatsChanged = /^#{1,4}\s*what'?s changed\b/imu.test(trimmed);
  let prDumpLines = 0;
  let commitListLines = 0;
  const proseLines: string[] = [];

  for (const rawLine of trimmed.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "" || BOILERPLATE_LINE_PATTERN.test(line)) continue;
    if (isPrDumpLine(line)) {
      prDumpLines += 1;
      continue;
    }
    if (isCommitListLine(line)) {
      commitListLines += 1;
      continue;
    }
    proseLines.push(line);
  }

  if (proseLines.join(" ").trim().length >= 200) return false;
  if (hasWhatsChanged && prDumpLines >= 1) return true;
  if (prDumpLines >= 2 && prDumpLines >= proseLines.length) return true;
  const totalLines = commitListLines + proseLines.length;
  return (
    commitListLines >= 3 &&
    totalLines > 0 &&
    commitListLines / totalLines >= 0.7
  );
}

/**
 * Extract candidate official announcement, release-notes, and migration URLs
 * from a GitHub Release body or changelog excerpt.
 */
export function extractCandidateAnnouncementUrls(
  text: string,
  homepageUrl?: string,
): CandidateAnnouncementUrl[] {
  const safeHomepage = sanitizePublicHttpsUrl(homepageUrl);
  const homepageHost =
    safeHomepage === undefined ? undefined : new URL(safeHomepage).hostname;
  const scored: {
    readonly item: CandidateAnnouncementUrl;
    readonly score: number;
  }[] = [];
  const seen = new Set<string>();

  for (const entry of collectRawLinks(text)) {
    const candidate = scoreCandidateLink(entry, text, homepageHost);
    if (candidate === undefined || seen.has(candidate.item.url)) continue;
    seen.add(candidate.item.url);
    scored.push(candidate);
  }
  return scored
    .toSorted((left, right) => right.score - left.score)
    .map((entry) => entry.item);
}

/**
 * Deterministic curated official release-notes probes for major toolchains and platforms.
 */
export function curatedOfficialReleaseProbes(
  candidate: ResolvedRenovateCandidate,
): CuratedReleaseProbe[] {
  const norm = normalizeVersionString(candidate.targetVersion);
  const parsed = parseSemver(candidate.targetVersion);
  if (norm === null || parsed === undefined) return [];
  const ids = candidateIdentifiers(candidate);
  const seen = new Set<string>();
  const probes: CuratedReleaseProbe[] = [];
  for (const rule of CURATED_RULES) {
    if (!rule.aliases.some((alias) => ids.has(alias))) continue;
    for (const probe of rule.build({
      norm,
      major: parsed.major,
      minor: parsed.minor,
      patch: parsed.patch,
    })) {
      if (seen.has(probe.url)) continue;
      seen.add(probe.url);
      probes.push(probe);
    }
  }
  return probes;
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function findVersionMentionIndex(
  text: string,
  targetVersion: string,
  probeUrl: string,
): number {
  const norm = normalizeVersionString(targetVersion);
  if (norm === null) return -1;
  const exactMatch = new RegExp(
    `(?<!\\d)${escapeRegExp(norm)}(?!\\d)`,
    "iu",
  ).exec(text);
  if (exactMatch !== null) return exactMatch.index;
  const parsed = parseSemver(targetVersion);
  if (parsed === undefined) return -1;
  const majorMinor = `${String(parsed.major)}.${String(parsed.minor)}`;
  const urlTargetsMajorMinor =
    !probeUrl.includes(norm) &&
    (probeUrl.includes(majorMinor) ||
      probeUrl.includes(`${String(parsed.major)}-${String(parsed.minor)}`));
  if (parsed.patch === 0 || urlTargetsMajorMinor) {
    const mmMatch = new RegExp(
      `(?<!\\d)${escapeRegExp(majorMinor)}(?!\\d)`,
      "iu",
    ).exec(text);
    if (mmMatch !== null) return mmMatch.index;
  }
  return -1;
}

function sliceExcerptAroundMention(text: string, mentionIndex: number): string {
  if (text.length <= MAX_ARTICLE_EXCERPT_CHARS) return text;
  let start = Math.max(0, mentionIndex - EXCERPT_LEAD_CHARS);
  if (start > 0) {
    const nextBreak = text.indexOf("\n", start);
    if (nextBreak !== -1 && nextBreak < mentionIndex) start = nextBreak + 1;
  }
  return graphemePrefix(
    text.slice(start).trimStart(),
    MAX_ARTICLE_EXCERPT_CHARS,
  );
}

function recordAttempt(
  attempts: RenovateAttempt[],
  checkedAt: string,
  entry: {
    readonly outcome: RenovateAttemptOutcome;
    readonly detail: string;
    readonly url?: string | undefined;
  },
): void {
  const safeUrl = sanitizePublicHttpsUrl(entry.url);
  attempts.push({
    source: "official-notes",
    ...(safeUrl === undefined ? {} : { url: safeUrl }),
    outcome: entry.outcome,
    detail: entry.detail.slice(0, 240),
    checkedAt,
  });
}

type ProbeCandidate = {
  readonly url: string;
  readonly kind: RenovateLink["kind"];
  readonly label: string;
};

async function verifyOfficialProbe(input: {
  readonly probe: ProbeCandidate;
  readonly targetVersion: string;
  readonly fetchImpl?: Fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<
  { readonly link: RenovateLink; readonly excerpt: string } | undefined
> {
  const res = await fetchPublicHttpsText({
    url: input.probe.url,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  if (!res.ok) {
    recordAttempt(input.attempts, input.checkedAt, {
      outcome: res.status === 404 ? "miss" : "error",
      detail: res.reason,
      url: input.probe.url,
    });
    return undefined;
  }
  const readable = extractReadableBody(res.text, res.contentType);
  const mentionIndex = findVersionMentionIndex(
    readable,
    input.targetVersion,
    res.finalUrl,
  );
  if (
    readable.length < MIN_READABLE_CHARS ||
    (input.probe.kind !== "migration" && mentionIndex === -1)
  ) {
    recordAttempt(input.attempts, input.checkedAt, {
      outcome: "miss",
      detail: "Fetched page did not contain target version notes",
      url: res.finalUrl,
    });
    return undefined;
  }
  recordAttempt(input.attempts, input.checkedAt, {
    outcome: "hit",
    detail:
      input.probe.kind === "migration"
        ? "Fetched linked migration guide"
        : `Verified official ${input.probe.kind} page`,
    url: res.finalUrl,
  });
  const isMultiVersionPage = /\/(?:changelog|release)\/?$/iu.test(
    new URL(res.finalUrl).pathname,
  );
  return {
    link: {
      kind: input.probe.kind,
      label: input.probe.label.slice(0, 80),
      url: res.finalUrl,
    },
    excerpt: sliceExcerptAroundMention(
      readable,
      (input.probe.kind === "announcement" && !isMultiVersionPage) ||
        mentionIndex === -1
        ? 0
        : mentionIndex,
    ),
  };
}

function collectUniqueProbes(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly releaseText: string;
  readonly homepageUrl?: string | undefined;
}): ProbeCandidate[] {
  const seen = new Set<string>();
  const probes: ProbeCandidate[] = [];
  for (const item of [
    ...curatedOfficialReleaseProbes(input.candidate),
    ...extractCandidateAnnouncementUrls(input.releaseText, input.homepageUrl),
  ]) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    probes.push(item);
    if (probes.length >= MAX_OFFICIAL_PROBES) break;
  }
  return probes;
}

/**
 * Discover and verify official release announcements / blog posts / migration guides
 * by probing deduplicated embedded + curated URLs (capped to 4 HTTP fetches).
 */
export async function discoverOfficialReleaseNotes(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly releaseText: string;
  readonly homepageUrl?: string | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly now?: Date | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<OfficialNotesDiscoveryResult> {
  const attempts: RenovateAttempt[] = [];
  const checkedAt = (input.now ?? new Date()).toISOString();
  const probes = collectUniqueProbes(input);

  let primaryLink: RenovateLink | undefined;
  let articleText: string | undefined;
  const extraLinks: RenovateLink[] = [];

  for (const probe of probes) {
    if (primaryLink !== undefined && probe.kind !== "migration") continue;
    const verified = await verifyOfficialProbe({
      probe,
      targetVersion: input.candidate.targetVersion,
      fetchImpl: input.fetchImpl,
      signal: input.signal,
      checkedAt,
      attempts,
    });
    if (verified === undefined) continue;
    if (probe.kind !== "migration") {
      primaryLink = { ...verified.link, primary: true };
      articleText = verified.excerpt;
    } else if (!extraLinks.some((link) => link.url === verified.link.url)) {
      extraLinks.push(verified.link);
    }
  }

  return {
    ...(primaryLink === undefined ? {} : { primaryLink }),
    extraLinks,
    ...(articleText === undefined ? {} : { articleText }),
    attempts,
  };
}
