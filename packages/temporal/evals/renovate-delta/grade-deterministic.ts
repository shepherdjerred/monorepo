import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import {
  RenovateUpdateTypeSchema,
  type RenovateCandidateEnrichment,
  type RenovateEnrichmentReason,
} from "@shepherdjerred/ops-model/facets.ts";
import { z } from "zod";
import {
  checkAccounted,
  checkHasUsefulNotes,
  checkHonestProvenance,
  checkLinksVerified,
  checkTargetVersionGrounded,
  hostnameMatchesDomain,
  HTTP_CHECK_TIMEOUT_MS,
  matchKnownOfficialDomains,
  probePublicHttpsUrl,
  roundPct,
} from "./grade-deterministic-helpers.ts";

export const GoldenEvalCohortSchema = z.enum([
  "official-blog",
  "tag-prefix-monorepo",
  "non-github-moved-registry",
  "edge",
]);
export type GoldenEvalCohort = z.infer<typeof GoldenEvalCohortSchema>;

export const GoldenEvalCaseSchema = z.object({
  id: z.string().min(1),
  cohort: GoldenEvalCohortSchema,
  packageName: z.string().min(1),
  lookupName: z.string().min(1).optional(),
  datasource: z.string().min(1),
  currentVersion: z.string().min(1),
  targetVersion: z.string().min(1),
  currentDigest: z.string().min(1).optional(),
  targetDigest: z.string().min(1).optional(),
  sourceUrl: z.url({ protocol: /^https$/u }).optional(),
  changelogUrl: z.url({ protocol: /^https$/u }).optional(),
  updateType: RenovateUpdateTypeSchema,
  filePath: z.string().min(1),
  expectOfficialDomains: z.array(z.string().min(1)).optional(),
  expectDigestOnly: z.boolean().optional(),
});
export type GoldenEvalCase = z.infer<typeof GoldenEvalCaseSchema>;
export const GoldenCorpusSchema = z.array(GoldenEvalCaseSchema).min(1);

export type UrlStatusChecker = (url: string) => Promise<boolean>;
export type CheckResult = { readonly pass: boolean; readonly detail: string };
export type OptionalCheckResult = CheckResult & {
  readonly applicable: boolean;
};

export type DeterministicChecks = {
  readonly accounted: CheckResult;
  readonly hasUsefulNotes: CheckResult;
  readonly linksVerified: CheckResult;
  readonly officialNotesPreferred: OptionalCheckResult;
  readonly targetVersionGrounded: CheckResult;
  readonly honestProvenance: CheckResult;
};
export type DeterministicCheckName = keyof DeterministicChecks;

export type DeterministicGrade = {
  readonly id: string;
  readonly packageName: string;
  readonly state: RenovateCandidateEnrichment["state"];
  readonly reason: RenovateEnrichmentReason | undefined;
  readonly currentVersion: string | null | undefined;
  readonly targetVersion: string | null | undefined;
  readonly overallPass: boolean;
  readonly failedChecks: readonly DeterministicCheckName[];
  readonly checks: DeterministicChecks;
};

export type CheckAggregate = {
  readonly passed: number;
  readonly total: number;
  readonly passRatePct: number;
};

export type DeterministicSummary = {
  readonly total: number;
  readonly overallPassed: number;
  readonly overallPassRatePct: number;
  readonly checks: Readonly<Record<DeterministicCheckName, CheckAggregate>>;
  readonly byState: Readonly<Record<string, number>>;
  readonly byReason: Readonly<Record<string, number>>;
  readonly failingItems: readonly DeterministicGrade[];
};

export function resolveExpectedOfficialDomains(
  entry: RenovateCandidateEnrichment,
  goldenCase?: GoldenEvalCase,
): readonly string[] | undefined {
  if (
    goldenCase?.expectOfficialDomains !== undefined &&
    goldenCase.expectOfficialDomains.length > 0
  ) {
    return goldenCase.expectOfficialDomains;
  }
  return matchKnownOfficialDomains(entry.packageName, goldenCase?.lookupName);
}

/**
 * Create a cached, SSRF-safe HTTP 200 URL verifier.
 * Tries HEAD first and falls back to GET when servers reject HEAD (403/405/501).
 */
export function createCachedHttpUrlChecker(options?: {
  readonly fetchImpl?: Fetch;
  readonly timeoutMs?: number;
}): UrlStatusChecker {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? HTTP_CHECK_TIMEOUT_MS;
  const cache = new Map<string, Promise<boolean>>();

  return async (url: string): Promise<boolean> => {
    let pending = cache.get(url);
    if (pending === undefined) {
      pending = probePublicHttpsUrl(url, fetchImpl, timeoutMs);
      cache.set(url, pending);
    }
    return await pending;
  };
}

function checkOfficialNotesPreferred(
  entry: RenovateCandidateEnrichment,
  goldenCase?: GoldenEvalCase,
): OptionalCheckResult {
  const expectedDomains = resolveExpectedOfficialDomains(entry, goldenCase);
  if (expectedDomains === undefined || expectedDomains.length === 0) {
    return {
      applicable: false,
      pass: true,
      detail: "Not in official-announcement cohort",
    };
  }
  const first = entry.delta?.bestLinks?.[0];
  if (first === undefined) {
    return {
      applicable: true,
      pass: false,
      detail: `Expected primary announcement on [${expectedDomains.join(", ")}], but bestLinks is empty`,
    };
  }
  if (first.kind !== "announcement" || first.primary !== true) {
    return {
      applicable: true,
      pass: false,
      detail: `bestLinks[0] must be kind=announcement primary=true (got kind=${first.kind} primary=${String(first.primary === true)})`,
    };
  }
  if (!URL.canParse(first.url)) {
    return {
      applicable: true,
      pass: false,
      detail: `bestLinks[0].url is unparseable: ${first.url}`,
    };
  }
  const hostname = new URL(first.url).hostname;
  const matched = expectedDomains.some((domain) =>
    hostnameMatchesDomain(hostname, domain),
  );
  return {
    applicable: true,
    pass: matched,
    detail: matched
      ? `Primary official announcement on ${hostname}`
      : `bestLinks[0] host ${hostname} does not match [${expectedDomains.join(", ")}]`,
  };
}

function collectFailedChecks(
  checks: DeterministicChecks,
): DeterministicCheckName[] {
  const failed: DeterministicCheckName[] = [];
  if (!checks.accounted.pass) failed.push("accounted");
  if (!checks.hasUsefulNotes.pass) failed.push("hasUsefulNotes");
  if (!checks.linksVerified.pass) failed.push("linksVerified");
  if (
    checks.officialNotesPreferred.applicable &&
    !checks.officialNotesPreferred.pass
  ) {
    failed.push("officialNotesPreferred");
  }
  if (!checks.targetVersionGrounded.pass) failed.push("targetVersionGrounded");
  if (!checks.honestProvenance.pass) failed.push("honestProvenance");
  return failed;
}

export async function gradeEntryDeterministic(
  entry: RenovateCandidateEnrichment,
  options?: {
    readonly id?: string;
    readonly goldenCase?: GoldenEvalCase;
    readonly checkUrl?: UrlStatusChecker;
    readonly skipHttpCheck?: boolean;
  },
): Promise<DeterministicGrade> {
  const reason = entry.reason ?? entry.delta?.reason;
  const checks: DeterministicChecks = {
    accounted: checkAccounted(
      entry,
      reason,
      options?.goldenCase?.expectDigestOnly,
    ),
    hasUsefulNotes: checkHasUsefulNotes(entry),
    linksVerified: await checkLinksVerified(
      entry,
      options?.checkUrl,
      options?.skipHttpCheck ?? false,
    ),
    officialNotesPreferred: checkOfficialNotesPreferred(
      entry,
      options?.goldenCase,
    ),
    targetVersionGrounded: checkTargetVersionGrounded(entry, reason),
    honestProvenance: checkHonestProvenance(entry, reason),
  };
  const failedChecks = collectFailedChecks(checks);
  const targetVersion = entry.targetVersion ?? entry.delta?.targetVersion;
  return {
    id:
      options?.id ??
      options?.goldenCase?.id ??
      `${entry.packageName}@${targetVersion ?? "unknown"}`,
    packageName: entry.packageName,
    state: entry.state,
    reason,
    currentVersion: entry.currentVersion ?? entry.delta?.pinnedVersion,
    targetVersion,
    overallPass: failedChecks.length === 0,
    failedChecks,
    checks,
  };
}

export function summarizeDeterministicGrades(
  grades: readonly DeterministicGrade[],
): DeterministicSummary {
  const total = grades.length;
  const overallPassed = grades.filter((grade) => grade.overallPass).length;
  const countCheck = (
    name: Exclude<DeterministicCheckName, "officialNotesPreferred">,
  ): CheckAggregate => {
    const passed = grades.filter((grade) => grade.checks[name].pass).length;
    return { passed, total, passRatePct: roundPct(passed, total) };
  };
  const officialApplicable = grades.filter(
    (grade) => grade.checks.officialNotesPreferred.applicable,
  );
  const officialPassed = officialApplicable.filter(
    (grade) => grade.checks.officialNotesPreferred.pass,
  ).length;
  const byState: Record<string, number> = {};
  const byReason: Record<string, number> = {};
  for (const grade of grades) {
    byState[grade.state] = (byState[grade.state] ?? 0) + 1;
    const reasonKey = grade.reason ?? "none";
    byReason[reasonKey] = (byReason[reasonKey] ?? 0) + 1;
  }
  const failingItems = grades
    .filter((grade) => !grade.overallPass)
    .toSorted(
      (left, right) =>
        right.failedChecks.length - left.failedChecks.length ||
        left.packageName.localeCompare(right.packageName),
    );
  return {
    total,
    overallPassed,
    overallPassRatePct: roundPct(overallPassed, total),
    checks: {
      accounted: countCheck("accounted"),
      hasUsefulNotes: countCheck("hasUsefulNotes"),
      linksVerified: countCheck("linksVerified"),
      officialNotesPreferred: {
        passed: officialPassed,
        total: officialApplicable.length,
        passRatePct: roundPct(officialPassed, officialApplicable.length),
      },
      targetVersionGrounded: countCheck("targetVersionGrounded"),
      honestProvenance: countCheck("honestProvenance"),
    },
    byState,
    byReason,
    failingItems,
  };
}
