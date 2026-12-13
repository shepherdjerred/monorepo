import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateAttempt,
  RenovateEnrichmentReason,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { graphemePrefix } from "@shepherdjerred/text";
import { z } from "zod";
import {
  fetchGithubCompareStep,
  fetchGithubReleasesStep,
  MAX_EVIDENCE_CHARS,
  type ChangelogClient,
  type ChangelogLookupCache,
  type GithubEvidenceSlice,
  type TagLookupCache,
} from "./github-release-evidence.ts";
import {
  extractReadableBody,
  fetchPublicHttpsText,
  sanitizePublicHttpsUrl,
} from "./http-safety.ts";
import { decodeXmlEntities } from "./registry-parsers.ts";
import type { ResolvedRegistryInfo } from "./registry-resolver.ts";
import { normalizeVersionString, sanitizeHttpsUrls } from "./semver-utils.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

const MODRINTH_CDN_PATTERN =
  /^https:\/\/cdn\.modrinth\.com\/data\/([a-z0-9]+)\/versions\/([a-z0-9]+)\//iu;
const XENFORO_RSS_URL =
  "https://xenforo.com/community/forums/announcements/index.rss";

const ModrinthVersionSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  version_number: z.string(),
  name: z.string().optional(),
  changelog: z.string().nullable().optional(),
  date_published: z.string().optional(),
});

const ModrinthVersionsArraySchema = z.array(ModrinthVersionSchema);

export type CustomSourceResult = {
  readonly evidence: GithubEvidenceSlice;
  readonly officialAnnouncementText?: string | undefined;
  readonly links: readonly RenovateLink[];
};

function parseModrinthRef(
  raw: string | null | undefined,
): { readonly projectId: string; readonly versionId: string } | undefined {
  if (raw === null || raw === undefined) return undefined;
  const match = MODRINTH_CDN_PATTERN.exec(raw.trim());
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { projectId: match[1], versionId: match[2] };
}

function formatModrinthSections(
  versions: readonly z.infer<typeof ModrinthVersionSchema>[],
): string {
  const sections = versions.map((item) => {
    const title =
      item.name !== undefined &&
      item.name !== "" &&
      item.name !== item.version_number
        ? `${item.version_number} — ${item.name}`
        : item.version_number;
    const body = (item.changelog ?? "").trim() || "(no changelog body)";
    return `### ${title}\n${body}`;
  });
  return graphemePrefix(sections.join("\n\n"), MAX_EVIDENCE_CHARS);
}

async function fetchModrinthEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly fetchImpl: Fetch | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<CustomSourceResult | undefined> {
  const target = parseModrinthRef(input.candidate.targetVersion);
  if (target === undefined) return undefined;
  const from = parseModrinthRef(input.candidate.effectiveFromVersion);
  const apiUrl = `https://api.modrinth.com/v2/project/${encodeURIComponent(target.projectId)}/version`;
  const res = await fetchPublicHttpsText({
    url: apiUrl,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
    accept: "application/json",
    maxBytes: 1024 * 1024,
  });
  if (!res.ok) {
    input.attempts.push({
      source: "modrinth",
      url: apiUrl,
      outcome: res.status === 404 ? "miss" : "error",
      detail: `Modrinth versions lookup failed: ${res.reason}`,
      checkedAt: input.checkedAt,
    });
    return undefined;
  }
  let versions: z.infer<typeof ModrinthVersionsArraySchema>;
  try {
    const parsed = ModrinthVersionsArraySchema.safeParse(JSON.parse(res.text));
    if (!parsed.success) return undefined;
    versions = parsed.data;
  } catch {
    return undefined;
  }
  const targetIdx = versions.findIndex((v) => v.id === target.versionId);
  if (targetIdx === -1) {
    input.attempts.push({
      source: "modrinth",
      url: apiUrl,
      outcome: "miss",
      detail: `Modrinth version ${target.versionId} not found`,
      checkedAt: input.checkedAt,
    });
    return undefined;
  }
  const fromIdx =
    from === undefined
      ? -1
      : versions.findIndex((v) => v.id === from.versionId);
  const inRange =
    fromIdx > targetIdx
      ? versions.slice(targetIdx, Math.min(fromIdx, targetIdx + 12))
      : versions.slice(targetIdx, targetIdx + 1);
  const withNotes = inRange.filter((v) => (v.changelog ?? "").trim() !== "");
  if (withNotes.length === 0) {
    input.attempts.push({
      source: "modrinth",
      url: apiUrl,
      outcome: "miss",
      detail: "Modrinth release versions have empty changelogs",
      checkedAt: input.checkedAt,
    });
    return undefined;
  }
  const targetVersion = versions[targetIdx];
  const pageUrl = `https://modrinth.com/project/${encodeURIComponent(target.projectId)}/version/${encodeURIComponent(target.versionId)}`;
  input.attempts.push({
    source: "modrinth",
    url: pageUrl,
    outcome: "hit",
    detail: `Matched ${String(withNotes.length)} Modrinth release(s) through ${targetVersion?.version_number ?? target.versionId}`,
    checkedAt: input.checkedAt,
  });
  const text = formatModrinthSections(withNotes);
  return {
    evidence: {
      evidenceSource: "registry-metadata",
      text,
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls([pageUrl]),
      intermediateReleaseCount: inRange.length,
      complete: true,
      reason: "notes-found",
    },
    links: [
      {
        kind: "release",
        label: `Modrinth ${targetVersion?.version_number ?? target.versionId} release`,
        url: pageUrl,
        primary: true,
      },
    ],
  };
}

type RssEntry = {
  readonly title: string;
  readonly link: string | undefined;
  readonly body: string;
};

function parseXenforoRssItems(xml: string): RssEntry[] {
  const entries: RssEntry[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/giu)) {
    const block = match[1] ?? "";
    const rawTitle = /<title>([\s\S]*?)<\/title>/iu.exec(block)?.[1] ?? "";
    const rawLink = /<link>([\s\S]*?)<\/link>/iu.exec(block)?.[1] ?? "";
    const rawContent =
      /<content:encoded>([\s\S]*?)<\/content:encoded>/iu.exec(block)?.[1] ??
      /<description>([\s\S]*?)<\/description>/iu.exec(block)?.[1] ??
      "";
    const title = decodeXmlEntities(rawTitle).replaceAll(/\s+/gu, " ").trim();
    const link = sanitizePublicHttpsUrl(decodeXmlEntities(rawLink).trim());
    const body = extractReadableBody(
      decodeXmlEntities(rawContent),
      "text/html",
    );
    if (title !== "" && body !== "") {
      entries.push({ title, link, body });
    }
  }
  return entries;
}

function normalizeMatchText(raw: string): string {
  return raw.toLowerCase().replaceAll(/\s+/gu, " ").trim();
}

function matchXenforoEntry(
  entries: readonly RssEntry[],
  candidate: ResolvedRenovateCandidate,
): RssEntry | undefined {
  const targetNorm = normalizeMatchText(candidate.targetVersion);
  const exact = entries.find(
    (entry) => normalizeMatchText(entry.title) === targetNorm,
  );
  if (exact !== undefined) return exact;
  const ver = normalizeVersionString(candidate.targetVersion);
  if (ver !== null && /^\d+\.\d+(?:\.\d+)?$/u.test(ver)) {
    const escaped = ver.replaceAll(".", String.raw`\.`);
    const re = new RegExp(`(?<!\\d)${escaped}(?!\\d)`, "u");
    return entries.find((entry) => re.test(entry.title));
  }
  return entries.find((entry) =>
    normalizeMatchText(entry.title).includes(targetNorm),
  );
}

async function fetchXenforoRssEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly fetchImpl: Fetch | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<CustomSourceResult | undefined> {
  const eco = input.candidate.ecosystem.toLowerCase();
  const pkg = input.candidate.packageName.toLowerCase();
  if (
    eco !== "custom.xenforo" &&
    pkg !== "xenforo" &&
    pkg !== "xenforo-security"
  ) {
    return undefined;
  }
  const res = await fetchPublicHttpsText({
    url: XENFORO_RSS_URL,
    ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
    accept: "application/rss+xml, application/xml, text/xml",
  });
  if (!res.ok) {
    input.attempts.push({
      source: "official-notes",
      url: XENFORO_RSS_URL,
      outcome: res.status === 404 ? "miss" : "error",
      detail: `XenForo announcements RSS failed: ${res.reason}`,
      checkedAt: input.checkedAt,
    });
    return undefined;
  }
  const entries = parseXenforoRssItems(res.text);
  const matched = matchXenforoEntry(entries, input.candidate);
  if (matched === undefined) {
    input.attempts.push({
      source: "official-notes",
      url: XENFORO_RSS_URL,
      outcome: "miss",
      detail: `No XenForo RSS announcement matched ${input.candidate.targetVersion}`,
      checkedAt: input.checkedAt,
    });
    return undefined;
  }
  const text = graphemePrefix(
    `### ${matched.title}\n${matched.body}`,
    MAX_EVIDENCE_CHARS,
  );
  input.attempts.push({
    source: "official-notes",
    url: XENFORO_RSS_URL,
    outcome: "hit",
    detail: `Matched official XenForo announcement: ${matched.title}`,
    checkedAt: input.checkedAt,
  });
  return {
    evidence: {
      evidenceSource: "official-announcement",
      text,
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls([XENFORO_RSS_URL]),
      intermediateReleaseCount: 1,
      complete: true,
      reason: "notes-found",
    },
    officialAnnouncementText: text,
    links: [
      {
        kind: "announcement",
        label: "XenForo Official Announcements Feed",
        url: XENFORO_RSS_URL,
        primary: true,
      },
    ],
  };
}

export async function collectGithubRepoStep(input: {
  readonly github: ChangelogClient;
  readonly repo: NonNullable<ResolvedRegistryInfo["githubRepo"]>;
  readonly candidate: ResolvedRenovateCandidate;
  readonly releaseCache: ChangelogLookupCache | undefined;
  readonly tagCache: TagLookupCache | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
  readonly links: RenovateLink[];
  readonly preverifiedUrls: Set<string>;
}): Promise<{
  readonly evidence: GithubEvidenceSlice | undefined;
  readonly unresolvedReferences: readonly string[];
  readonly failureReason?: RenovateEnrichmentReason;
}> {
  const releaseStep = await fetchGithubReleasesStep({
    github: input.github,
    repo: input.repo,
    candidate: input.candidate,
    releaseCache: input.releaseCache,
    checkedAt: input.checkedAt,
    attempts: input.attempts,
  });
  for (const link of releaseStep.links) {
    input.links.push(link);
    input.preverifiedUrls.add(link.url);
  }
  let evidence = releaseStep.evidence;
  if (evidence?.complete !== true) {
    const beforeCount = input.links.length;
    evidence = await fetchGithubCompareStep({
      github: input.github,
      repo: input.repo,
      candidate: input.candidate,
      tagCache: input.tagCache,
      releases: evidence,
      checkedAt: input.checkedAt,
      attempts: input.attempts,
      links: input.links,
    });
    for (const link of input.links.slice(beforeCount)) {
      input.preverifiedUrls.add(link.url);
    }
  }
  return {
    evidence,
    unresolvedReferences: releaseStep.unresolvedReferences ?? [],
    ...(releaseStep.failureReason === undefined
      ? {}
      : { failureReason: releaseStep.failureReason }),
  };
}

export async function fetchCustomSourceEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly fetchImpl: Fetch | undefined;
  readonly checkedAt: string;
  readonly attempts: RenovateAttempt[];
}): Promise<CustomSourceResult | undefined> {
  const modrinth = await fetchModrinthEvidence(input);
  if (modrinth !== undefined) return modrinth;
  return await fetchXenforoRssEvidence(input);
}

export function tryRegistryEmbeddedNotes(
  registry: ResolvedRegistryInfo,
  current: GithubEvidenceSlice | undefined,
  checkedAt: string,
  attempts: RenovateAttempt[],
): GithubEvidenceSlice | undefined {
  if (
    current !== undefined ||
    registry.embeddedNotes === undefined ||
    registry.embeddedNotes.trim() === ""
  ) {
    return current;
  }
  attempts.push({
    source: "registry-metadata",
    ...(registry.registryUrl === undefined
      ? {}
      : { url: registry.registryUrl }),
    outcome: "hit",
    detail: "Extracted release notes from registry package metadata",
    checkedAt,
  });
  return {
    evidenceSource: "registry-metadata",
    text: graphemePrefix(registry.embeddedNotes.trim(), MAX_EVIDENCE_CHARS),
    compareUrl: undefined,
    releaseUrls: sanitizeHttpsUrls(
      registry.registryUrl === undefined ? [] : [registry.registryUrl],
    ),
    intermediateReleaseCount: 1,
    complete: true,
    reason: "notes-found",
  };
}
