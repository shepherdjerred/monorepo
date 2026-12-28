import type { GitHubReleaseNote } from "@shepherdjerred/ops-clients/github.ts";
import type { SecurityAdvisorySeverity } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import {
  fetchVulnSeverity,
  higherAdvisorySeverity,
} from "./advisories/osv-severity.ts";
import type { LookupTarget } from "./ranking-report.ts";
import { z } from "zod";

const RELEASE_ADVISORY_PATTERN =
  /\b(?:CVE-\d{4}-\d{4,}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})\b/giu;

const RELEASE_SECURITY_SIGNAL_PATTERN =
  /\b(?:authentication\s+bypass|auth\s+bypass|remote\s+code\s+execution|arbitrary\s+code\s+execution|privilege\s+escalation|security\s+vulnerability|security\s+advisory|security\s+release|security\s+fix(?:es)?|sql\s+injection|command\s+injection|path\s+traversal|deserialization\s+vulnerability|arbitrary\s+file\s+(?:read|write)|server-side\s+request\s+forgery|rce|xxe|ssrf)\b/iu;

function normalizeAdvisoryId(raw: string): string {
  if (raw.toUpperCase().startsWith("CVE-")) return raw.toUpperCase();
  return `GHSA-${raw.slice(5).toLowerCase()}`;
}

export function extractReleaseAdvisories(
  releases: readonly GitHubReleaseNote[],
): string[] {
  const ids = new Set<string>();
  for (const release of releases) {
    for (const text of [release.name, release.body]) {
      for (const match of text.matchAll(RELEASE_ADVISORY_PATTERN)) {
        ids.add(normalizeAdvisoryId(match[0]));
      }
    }
  }
  return [...ids].sort((left, right) => left.localeCompare(right));
}

export function extractReleaseSecuritySignals(
  releases: readonly GitHubReleaseNote[],
): string[] {
  const signals = new Set<string>();
  for (const release of releases) {
    const combined = `${release.name}\n${release.body}`;
    if (RELEASE_ADVISORY_PATTERN.test(combined)) {
      RELEASE_ADVISORY_PATTERN.lastIndex = 0;
      continue;
    }
    RELEASE_ADVISORY_PATTERN.lastIndex = 0;
    if (RELEASE_SECURITY_SIGNAL_PATTERN.test(combined)) {
      const normalizedTag = release.tagName.trim();
      if (normalizedTag !== "") {
        signals.add(`RELEASE-SECURITY:${normalizedTag}`);
      }
    }
  }
  return [...signals].sort((left, right) => left.localeCompare(right));
}

const OSV_QUERY_BATCH = "https://api.osv.dev/v1/querybatch";
const QUERY_BATCH_SIZE = 100;
const VULN_CONCURRENCY = 8;

const OsvBatchSchema = z.object({
  results: z.array(
    z.object({
      vulns: z
        .array(z.object({ id: z.string().regex(/^[\w.:-]+$/u) }))
        .optional(),
      next_page_token: z.string().optional(),
    }),
  ),
});

type OsvQuery = {
  readonly package: { readonly ecosystem: string; readonly name: string };
  readonly version: string;
  readonly page_token?: string;
};

const OSV_ECOSYSTEM = new Map([
  ["crate", "crates.io"],
  ["go", "Go"],
  ["maven", "Maven"],
  ["npm", "npm"],
  ["nuget", "NuGet"],
  ["packagist", "Packagist"],
  ["pypi", "PyPI"],
  ["rubygems", "RubyGems"],
  ["swift", "SwiftURL"],
]);

function queryFor(
  target: LookupTarget,
  version: string | null,
): OsvQuery | undefined {
  const ecosystem = OSV_ECOSYSTEM.get(target.target.datasource ?? "");
  return ecosystem === undefined || version === null || version === ""
    ? undefined
    : { package: { ecosystem, name: target.lookupName }, version };
}

function queryKey(query: OsvQuery): string {
  return JSON.stringify([
    query.package.ecosystem,
    query.package.name,
    query.version,
  ]);
}

async function queryBatch(
  initialQueries: readonly OsvQuery[],
  found: Map<string, Set<string>>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  let queries = initialQueries;
  while (queries.length > 0) {
    const response = await fetchImpl(OSV_QUERY_BATCH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ queries }),
      signal:
        signal === undefined
          ? AbortSignal.timeout(20_000)
          : AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok)
      throw new Error(
        `OSV advisory lookup returned HTTP ${String(response.status)}`,
      );
    const { results } = OsvBatchSchema.parse(await response.json());
    if (results.length !== queries.length) {
      throw new Error(
        "OSV advisory batch response did not match its requests.",
      );
    }
    queries = results.flatMap((result, index) => {
      const query = queries[index];
      if (query === undefined)
        throw new Error("OSV advisory result has no query.");
      const key = queryKey(query);
      const ids = found.get(key) ?? new Set<string>();
      for (const advisory of result.vulns ?? []) ids.add(advisory.id);
      found.set(key, ids);
      const page = result.next_page_token;
      if (page === undefined || page === "") return [];
      if (page === query.page_token)
        throw new Error("OSV advisory pagination did not advance.");
      return [{ ...query, page_token: page }];
    });
  }
}

export type AdvisoryImpact = {
  readonly state: "assessed" | "missing-version" | "unavailable";
  readonly fixed: string[];
  readonly added: string[];
  readonly maxFixedSeverity?: SecurityAdvisorySeverity;
  readonly source?: "osv" | "trivy";
  readonly evidenceUrls?: readonly string[];
};

export function renovateAdvisoryWarnings(
  impacts: Iterable<AdvisoryImpact>,
): string[] {
  let missingVersion = 0;
  let unavailable = 0;
  for (const { state } of impacts) {
    if (state === "missing-version") missingVersion += 1;
    if (state === "unavailable") unavailable += 1;
  }
  return [
    ...(missingVersion === 0
      ? []
      : [
          `OSV advisory checks need exact installed and target versions for ${String(missingVersion)} targets.`,
        ]),
    ...(unavailable === 0
      ? []
      : [
          `OSV advisory lookups failed for ${String(unavailable)} ${unavailable === 1 ? "target" : "targets"}.`,
        ]),
  ];
}

export function renovateAdvisoryMissingVersions(
  impacts: ReadonlyMap<LookupTarget, AdvisoryImpact>,
): string[] {
  const missing = new Set<string>();
  for (const [entry, impact] of impacts) {
    if (impact.state !== "missing-version") continue;
    const { packageName, filePath, targetVersion } = entry.target;
    const versions = [
      ...(entry.installedVersion == null || entry.installedVersion === ""
        ? ["installed"]
        : []),
      ...(targetVersion == null || targetVersion === "" ? ["target"] : []),
    ];
    missing.add(
      `OSV needs the exact ${versions.join(" and ")} version for ${packageName} in ${filePath}.`,
    );
  }
  return [...missing].sort();
}

async function attachFixedSeverities(
  assessedFixed: ReadonlyMap<
    LookupTarget,
    { readonly fixed: string[]; readonly added: string[] }
  >,
  impacts: Map<LookupTarget, AdvisoryImpact>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  const uniqueFixedIds = [
    ...new Set([...assessedFixed.values()].flatMap(({ fixed }) => fixed)),
  ];
  const severityById = new Map<string, SecurityAdvisorySeverity | undefined>(
    await mapWithBoundedConcurrency(
      uniqueFixedIds,
      VULN_CONCURRENCY,
      async (id) =>
        [id, await fetchVulnSeverity(id, fetchImpl, signal)] as const,
    ),
  );
  for (const [target, { fixed, added }] of assessedFixed) {
    let maxFixedSeverity: SecurityAdvisorySeverity | undefined;
    for (const id of fixed) {
      maxFixedSeverity = higherAdvisorySeverity(
        maxFixedSeverity,
        severityById.get(id),
      );
    }
    impacts.set(target, {
      state: "assessed",
      fixed,
      added,
      ...(maxFixedSeverity === undefined ? {} : { maxFixedSeverity }),
    });
  }
}

export async function readRenovateAdvisories(
  targets: readonly LookupTarget[],
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ReadonlyMap<LookupTarget, AdvisoryImpact>> {
  const allQueries = new Map<string, OsvQuery>();
  const targetQueries = new Map<
    LookupTarget,
    { current: OsvQuery; next: OsvQuery }
  >();
  const impacts = new Map<LookupTarget, AdvisoryImpact>();
  for (const target of targets) {
    if (!OSV_ECOSYSTEM.has(target.target.datasource ?? "")) continue;
    const current = queryFor(target, target.installedVersion);
    const next = queryFor(target, target.target.targetVersion);
    if (current === undefined || next === undefined) {
      impacts.set(target, { state: "missing-version", fixed: [], added: [] });
      continue;
    }
    allQueries.set(queryKey(current), current);
    allQueries.set(queryKey(next), next);
    targetQueries.set(target, { current, next });
  }
  const queries = [...allQueries.values()];
  const found = new Map<string, Set<string>>();
  for (let start = 0; start < queries.length; start += QUERY_BATCH_SIZE) {
    const batchFound = new Map<string, Set<string>>();
    try {
      await queryBatch(
        queries.slice(start, start + QUERY_BATCH_SIZE),
        batchFound,
        fetchImpl,
        signal,
      );
      for (const [key, ids] of batchFound) found.set(key, ids);
    } catch {
      signal?.throwIfAborted();
      // Publishable results require both queries and all of their pages.
      // Successful earlier batches still supply evidence for other targets.
    }
  }
  const assessedFixed = new Map<
    LookupTarget,
    { readonly fixed: string[]; readonly added: string[] }
  >();
  for (const [target, { current, next }] of targetQueries) {
    const before = found.get(queryKey(current));
    const after = found.get(queryKey(next));
    if (before === undefined || after === undefined) {
      impacts.set(target, { state: "unavailable", fixed: [], added: [] });
      continue;
    }
    assessedFixed.set(target, {
      fixed: [...before].filter((id) => !after.has(id)),
      added: [...after].filter((id) => !before.has(id)),
    });
  }
  await attachFixedSeverities(assessedFixed, impacts, fetchImpl, signal);
  return impacts;
}
