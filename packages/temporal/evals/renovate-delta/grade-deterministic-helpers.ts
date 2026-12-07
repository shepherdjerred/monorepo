import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type {
  RenovateCandidateEnrichment,
  RenovateEnrichmentReason,
} from "@shepherdjerred/ops-model/facets.ts";
import { sanitizePublicHttpsUrl } from "#activities/ops/renovate-delta/http-safety.ts";

type HelperCheckResult = { readonly pass: boolean; readonly detail: string };

const KNOWN_OFFICIAL_DOMAIN_RULES: readonly {
  readonly matches: (pkg: string) => boolean;
  readonly domains: readonly string[];
}[] = [
  {
    matches: (p) => p === "bun" || p === "oven-sh/bun",
    domains: ["bun.com", "bun.sh"],
  },
  {
    matches: (p) => p === "node" || p === "nodejs/node" || p.endsWith("/node"),
    domains: ["nodejs.org"],
  },
  {
    matches: (p) => p === "typescript" || p === "microsoft/typescript",
    domains: ["typescriptlang.org", "devblogs.microsoft.com"],
  },
  {
    matches: (p) => p === "astro" || p === "withastro/astro",
    domains: ["astro.build"],
  },
  {
    matches: (p) => p === "tailscale" || p.endsWith("/tailscale"),
    domains: ["tailscale.com"],
  },
  {
    matches: (p) =>
      p.includes("home-assistant/home-assistant") ||
      p === "home-assistant/core",
    domains: ["home-assistant.io"],
  },
  {
    matches: (p) =>
      p === "postgresql" ||
      p === "postgres" ||
      p.endsWith("/postgresql") ||
      p.endsWith("/postgres"),
    domains: ["postgresql.org"],
  },
  {
    matches: (p) => p === "grafana" || p.endsWith("/grafana"),
    domains: ["grafana.com"],
  },
];

const GENERIC_FALLBACK_PATTERNS: readonly RegExp[] = [
  /Upstream release notes or a commit comparison are unavailable/iu,
  /Collected\s+github-releases\s+notes/iu,
  /Collected\s+[a-z0-9-]+\s+notes\s+across\s+the\s+version\s+jump/iu,
];

const RAW_PR_DUMP_PATTERNS: readonly RegExp[] = [
  /\bby\s+@[a-z0-9-]+\s+in\s+https:\/\/github\.com\/\S+\/pull\/\d+/iu,
  /^full changelog:/imu,
];

const GENERIC_LINK_LABEL_PATTERN = /^Release notes \d+$/iu;
const BARE_URL_LABEL_PATTERN = /^https?:\/\//iu;
const HTTP_CHECK_USER_AGENT = "shepherdjerred-renovate-eval/1.0";

export const HTTP_CHECK_TIMEOUT_MS = 10_000;

export function roundPct(passed: number, total: number): number {
  return total === 0 ? 100 : Math.round((passed / total) * 1000) / 10;
}

export function hostnameMatchesDomain(
  hostname: string,
  domain: string,
): boolean {
  const host = hostname.toLowerCase();
  const target = domain.toLowerCase();
  return host === target || host.endsWith(`.${target}`);
}

export function matchKnownOfficialDomains(
  packageName: string,
  lookupName?: string,
): readonly string[] | undefined {
  const normalizedPkg = packageName.trim().toLowerCase();
  const normalizedLookup = lookupName?.trim().toLowerCase();
  for (const rule of KNOWN_OFFICIAL_DOMAIN_RULES) {
    if (
      rule.matches(normalizedPkg) ||
      (normalizedLookup !== undefined && rule.matches(normalizedLookup))
    ) {
      return rule.domains;
    }
  }
  return undefined;
}

export async function probePublicHttpsUrl(
  rawUrl: string,
  fetchImpl: Fetch,
  timeoutMs: number,
): Promise<boolean> {
  const safeUrl = sanitizePublicHttpsUrl(rawUrl);
  if (safeUrl === undefined) return false;
  const attempt = async (method: "HEAD" | "GET"): Promise<number> => {
    const response = await fetchImpl(safeUrl, {
      method,
      redirect: "follow",
      headers: {
        Accept: "text/html, application/json;q=0.9, */*;q=0.8",
        "User-Agent": HTTP_CHECK_USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const finalUrl = response.url === "" ? safeUrl : response.url;
    await response.body?.cancel();
    return sanitizePublicHttpsUrl(finalUrl) === undefined ? 0 : response.status;
  };
  try {
    const headStatus = await attempt("HEAD");
    if (headStatus === 200) return true;
    return (await attempt("GET")) === 200;
  } catch {
    return false;
  }
}

export function checkAccounted(
  entry: RenovateCandidateEnrichment,
  reason: RenovateEnrichmentReason | undefined,
  expectDigestOnly?: boolean,
): HelperCheckResult {
  if (expectDigestOnly === true) {
    const pass = entry.state === "unavailable" && reason === "digest-only";
    return {
      pass,
      detail: pass
        ? "Accounted as digest-only rebuild"
        : `Expected digest-only unavailable, got state=${entry.state} reason=${reason ?? "none"}`,
    };
  }
  if (entry.state === "complete")
    return { pass: true, detail: "Accounted as complete" };
  if (
    entry.state === "unavailable" &&
    (reason === "digest-only" || reason === "verified-no-notes")
  ) {
    return { pass: true, detail: `Accounted as unavailable (${reason})` };
  }
  return {
    pass: false,
    detail: `Unaccounted state=${entry.state} reason=${reason ?? "none"}`,
  };
}

function findPatternMatch(
  texts: readonly string[],
  patterns: readonly RegExp[],
): string | undefined {
  for (const pattern of patterns) {
    if (texts.some((text) => pattern.test(text))) return pattern.source;
  }
  return undefined;
}

export function checkHasUsefulNotes(
  entry: RenovateCandidateEnrichment,
): HelperCheckResult {
  const { delta } = entry;
  if (delta === undefined)
    return { pass: false, detail: "Missing delta payload" };
  const headline = delta.headline?.trim() ?? "";
  if (headline.length === 0)
    return { pass: false, detail: "Missing delta.headline" };
  if (headline.length > 160) {
    return {
      pass: false,
      detail: `Headline exceeds 160 chars (${String(headline.length)})`,
    };
  }
  if (
    headline
      .toLowerCase()
      .startsWith(`updates ${entry.packageName.toLowerCase()} from `)
  ) {
    return {
      pass: false,
      detail:
        "Headline starts with generic 'Updates <pkg> from ...' boilerplate",
    };
  }
  const summary = delta.summary.trim();
  if (summary.length < 40) {
    return {
      pass: false,
      detail: `Summary too short (${String(summary.length)} < 40 chars)`,
    };
  }
  const allCopy = [
    headline,
    summary,
    ...delta.highlights,
    ...(delta.categorizedHighlights?.map((item) => item.text) ?? []),
  ];
  const fallbackHit = findPatternMatch(allCopy, GENERIC_FALLBACK_PATTERNS);
  if (fallbackHit !== undefined) {
    return {
      pass: false,
      detail: `Contains generic fallback text (${fallbackHit})`,
    };
  }
  const noiseHit = findPatternMatch(allCopy, RAW_PR_DUMP_PATTERNS);
  if (noiseHit !== undefined) {
    return { pass: false, detail: `Contains raw PR-dump noise (${noiseHit})` };
  }
  if (
    entry.state === "complete" &&
    (delta.categorizedHighlights?.length ?? 0) + delta.highlights.length === 0
  ) {
    return {
      pass: false,
      detail: "Complete entry has zero highlights or categorizedHighlights",
    };
  }
  return { pass: true, detail: "Headline, summary, and highlights meet bar" };
}

export async function checkLinksVerified(
  entry: RenovateCandidateEnrichment,
  checkUrl: ((url: string) => Promise<boolean>) | undefined,
  skipHttpCheck: boolean,
): Promise<HelperCheckResult> {
  const bestLinks = entry.delta?.bestLinks;
  if (bestLinks === undefined || bestLinks.length === 0) {
    return { pass: false, detail: "Missing delta.bestLinks" };
  }
  for (const link of bestLinks) {
    const label = link.label.trim();
    if (
      label.length === 0 ||
      GENERIC_LINK_LABEL_PATTERN.test(label) ||
      BARE_URL_LABEL_PATTERN.test(label)
    ) {
      return {
        pass: false,
        detail: `Non-descriptive link label: ${JSON.stringify(link.label)}`,
      };
    }
    if (!URL.canParse(link.url) || !link.url.startsWith("https://")) {
      return { pass: false, detail: `Invalid HTTPS URL: ${link.url}` };
    }
  }
  if (skipHttpCheck || checkUrl === undefined) {
    return {
      pass: true,
      detail: `${String(bestLinks.length)} descriptive link(s) (HTTP check skipped)`,
    };
  }
  const statuses = await Promise.all(
    bestLinks.map(async (link) => ({
      url: link.url,
      ok: await checkUrl(link.url),
    })),
  );
  const broken = statuses.filter((item) => !item.ok);
  return broken.length > 0
    ? {
        pass: false,
        detail: `Non-200 link(s): ${broken.map((item) => item.url).join(", ")}`,
      }
    : {
        pass: true,
        detail: `All ${String(bestLinks.length)} link(s) verified HTTP 200`,
      };
}

export function checkTargetVersionGrounded(
  entry: RenovateCandidateEnrichment,
  reason: RenovateEnrichmentReason | undefined,
): HelperCheckResult {
  const { delta } = entry;
  if (delta === undefined)
    return { pass: false, detail: "Missing delta for version grounding" };
  if (
    entry.targetVersion !== undefined &&
    entry.targetVersion !== null &&
    entry.targetVersion !== "" &&
    delta.targetVersion !== entry.targetVersion
  ) {
    return {
      pass: false,
      detail: `delta.targetVersion (${delta.targetVersion}) != entry.targetVersion (${entry.targetVersion})`,
    };
  }
  if (entry.state === "complete") {
    if (delta.evidenceComplete === false)
      return {
        pass: false,
        detail: "Complete entry has evidenceComplete=false",
      };
    if (delta.synthesisSucceeded === false)
      return {
        pass: false,
        detail: "Complete entry has synthesisSucceeded=false",
      };
    return { pass: true, detail: `Grounded on target ${delta.targetVersion}` };
  }
  if (
    entry.state === "unavailable" &&
    (reason === "digest-only" || reason === "verified-no-notes")
  ) {
    return {
      pass: true,
      detail: `Grounded unavailable (${reason}) on target ${delta.targetVersion}`,
    };
  }
  return {
    pass: false,
    detail: `Non-complete state=${entry.state} (reason=${reason ?? "none"}) is not grounded`,
  };
}

export function checkHonestProvenance(
  entry: RenovateCandidateEnrichment,
  reason: RenovateEnrichmentReason | undefined,
): HelperCheckResult {
  const { delta } = entry;
  const checkedAt = entry.checkedAt ?? delta?.generatedAt;
  const issues: string[] = [];
  if (checkedAt === undefined || checkedAt.trim() === "")
    issues.push("missing checkedAt");
  if (reason === undefined) issues.push("missing reason");
  if (delta === undefined) {
    issues.push("missing delta");
  } else {
    if (delta.attempts === undefined || delta.attempts.length === 0)
      issues.push("missing delta.attempts");
    if (typeof delta.evidenceComplete !== "boolean")
      issues.push("missing boolean delta.evidenceComplete");
    if (typeof delta.synthesisSucceeded !== "boolean")
      issues.push("missing boolean delta.synthesisSucceeded");
  }
  return issues.length === 0
    ? {
        pass: true,
        detail: `Provenance complete (${String(delta?.attempts?.length ?? 0)} attempt(s))`,
      }
    : { pass: false, detail: issues.join("; ") };
}
