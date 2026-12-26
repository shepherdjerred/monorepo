import { z } from "zod/v4";
import type { GroupedVulnerability } from "#shared/reports/main-vuln-scan-report.ts";

export type OpenRemediationPr = {
  readonly number: number;
  readonly title: string;
  readonly headRef: string;
  readonly htmlUrl: string;
  readonly body?: string | undefined;
};

const GitHubOpenPrSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  body: z.string().nullable().optional(),
  head: z.object({
    ref: z.string(),
  }),
});

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function prCoversVulnerabilityGroup(
  pr: OpenRemediationPr,
  group: GroupedVulnerability,
): boolean {
  const titleLower = pr.title.toLowerCase();
  const headLower = pr.headRef.toLowerCase();
  const bodyLower = (pr.body ?? "").toLowerCase();
  const pkgLower = group.pkgName.toLowerCase();
  const pkgSlug = pkgLower.replaceAll("/", "-").replace(/^@/u, "");
  const vulnLower = group.vulnerabilityId.toLowerCase();

  const isTrivyRemediationPr =
    titleLower.includes("remediate trivy") ||
    headLower.includes("vuln-remediation");
  if (isTrivyRemediationPr) {
    if (bodyLower.trim() === "") {
      return true;
    }
    return (
      bodyLower.includes(pkgLower) ||
      bodyLower.includes(vulnLower) ||
      group.targets.some((target) => bodyLower.includes(target.toLowerCase()))
    );
  }

  const isRenovatePr =
    headLower.startsWith("renovate/") ||
    titleLower.includes("renovate") ||
    titleLower.startsWith("chore(deps):") ||
    titleLower.startsWith("fix(deps):");
  if (isRenovatePr) {
    const pkgWordPattern = new RegExp(
      `(?:^|[^a-z0-9@/_-])${escapeRegExp(pkgLower)}(?:$|[^a-z0-9/_-])`,
      "iu",
    );
    return (
      pkgWordPattern.test(titleLower) ||
      headLower.includes(pkgSlug) ||
      bodyLower.includes(pkgLower)
    );
  }

  return false;
}

/**
 * Filters out advisory groups that already have an open Trivy remediation or
 * Renovate PR covering the same package/advisory, preventing duplicate PRs.
 */
export function filterOutAlreadyOpenPrGroups(
  fixableGroups: readonly GroupedVulnerability[],
  openPrs: readonly OpenRemediationPr[],
): {
  remaining: GroupedVulnerability[];
  skippedPrUrls: string[];
} {
  if (openPrs.length === 0) {
    return { remaining: [...fixableGroups], skippedPrUrls: [] };
  }
  const remaining: GroupedVulnerability[] = [];
  const skippedPrUrls = new Set<string>();
  for (const group of fixableGroups) {
    const matchingPr = openPrs.find((pr) =>
      prCoversVulnerabilityGroup(pr, group),
    );
    if (matchingPr === undefined) {
      remaining.push(group);
    } else {
      skippedPrUrls.add(matchingPr.htmlUrl);
    }
  }
  return { remaining, skippedPrUrls: [...skippedPrUrls] };
}

export async function fetchOpenMonorepoPrs(
  mintToken: () => Promise<string>,
): Promise<OpenRemediationPr[]> {
  const token = await mintToken();
  const response = await fetch(
    "https://api.github.com/repos/shepherdjerred/monorepo/pulls?state=open&per_page=100",
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "temporal-main-vuln-remediation",
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `GitHub open PR list failed with HTTP ${String(response.status)}`,
    );
  }
  const parsed = GitHubOpenPrSchema.array().parse(await response.json());
  return parsed.map((pr) => ({
    number: pr.number,
    title: pr.title,
    headRef: pr.head.ref,
    htmlUrl: pr.html_url,
    ...(pr.body === null || pr.body === undefined ? {} : { body: pr.body }),
  }));
}
