import { z } from "zod/v4";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { fetchOpenMonorepoPrs } from "./open-pr-dedupe.ts";
import type { ThreatData } from "./assessment-groups.ts";

const KEV_URL =
  "https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json";
const EPSS_URL = "https://api.first.org/data/v1/epss";
const KevSchema = z.object({
  vulnerabilities: z.array(z.object({ cveID: z.string() })).min(1),
});
const EpssSchema = z.object({
  data: z.array(
    z.object({ cve: z.string(), epss: z.coerce.number().min(0).max(1) }),
  ),
});

async function request<T>(
  url: URL,
  signal: AbortSignal,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error("Feed status " + String(response.status));
  return schema.parse(await response.json());
}

async function knownExploited(signal: AbortSignal) {
  const feed = await request(new URL(KEV_URL), signal, KevSchema);
  return new Set(feed.vulnerabilities.map((entry) => entry.cveID));
}

async function probability(
  ids: string[],
  signal: AbortSignal,
  heartbeat: () => void,
) {
  const scores = new Map<string, number>();
  const cves = [...new Set(ids.filter((id) => /^CVE-\d{4}-\d+$/u.test(id)))];
  for (let i = 0; i < cves.length; i += 50) {
    heartbeat();
    const url = new URL(EPSS_URL);
    url.searchParams.set("cve", cves.slice(i, i + 50).join(","));
    const response = await request(url, signal, EpssSchema);
    for (const row of response.data) scores.set(row.cve, row.epss);
  }
  return scores;
}

export async function loadThreatData(
  ids: string[],
  signal: AbortSignal,
  heartbeat: () => void,
): Promise<ThreatData> {
  const [kev, epss, proposals] = await Promise.allSettled([
    knownExploited(signal),
    probability(ids, signal, heartbeat),
    fetchOpenMonorepoPrs(async () => {
      const installation = await createGitHubAppInstallationToken({
        permissions: { pull_requests: "read" },
        repositories: ["monorepo"],
      });
      return installation.token;
    }),
  ]);
  signal.throwIfAborted();
  return {
    kev: kev.status === "fulfilled" ? kev.value : undefined,
    epss: epss.status === "fulfilled" ? epss.value : undefined,
    proposals: proposals.status === "fulfilled" ? proposals.value : undefined,
  };
}
