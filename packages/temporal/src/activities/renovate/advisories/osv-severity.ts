import type { SecurityAdvisorySeverity } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";

const OSV_VULN_URL = "https://api.osv.dev/v1/vulns";

const OsvVulnSchema = z.object({
  database_specific: z
    .object({
      severity: z.string().optional(),
    })
    .optional(),
  severity: z
    .array(
      z.object({
        type: z.string(),
        score: z.string(),
      }),
    )
    .optional(),
});

const SEVERITY_RANK: Readonly<Record<SecurityAdvisorySeverity, number>> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

export function higherAdvisorySeverity(
  left: SecurityAdvisorySeverity | undefined,
  right: SecurityAdvisorySeverity | undefined,
): SecurityAdvisorySeverity | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return SEVERITY_RANK[left] >= SEVERITY_RANK[right] ? left : right;
}

function normalizeSeverityLabel(
  raw: string | undefined,
): SecurityAdvisorySeverity | undefined {
  if (raw === undefined) return undefined;
  switch (raw.trim().toUpperCase()) {
    case "CRITICAL":
      return "CRITICAL";
    case "HIGH":
      return "HIGH";
    case "MODERATE":
    case "MEDIUM":
      return "MEDIUM";
    case "LOW":
      return "LOW";
    default:
      return undefined;
  }
}

function severityFromCvssScore(
  score: number,
): SecurityAdvisorySeverity | undefined {
  if (!Number.isFinite(score) || score <= 0) return undefined;
  if (score >= 9) return "CRITICAL";
  if (score >= 7) return "HIGH";
  if (score >= 4) return "MEDIUM";
  return "LOW";
}

const CVSS3_AV: Readonly<Record<string, number>> = {
  N: 0.85,
  A: 0.62,
  L: 0.55,
  P: 0.2,
};
const CVSS3_AC: Readonly<Record<string, number>> = { L: 0.77, H: 0.44 };
const CVSS3_PR_U: Readonly<Record<string, number>> = {
  N: 0.85,
  L: 0.62,
  H: 0.27,
};
const CVSS3_PR_C: Readonly<Record<string, number>> = {
  N: 0.85,
  L: 0.68,
  H: 0.5,
};
const CVSS3_UI: Readonly<Record<string, number>> = { N: 0.85, R: 0.62 };
const CVSS3_CIA: Readonly<Record<string, number>> = { H: 0.56, L: 0.22, N: 0 };

const Cvss3MetricsSchema = z.object({
  scope: z.enum(["U", "C"]),
  av: z.number(),
  ac: z.number(),
  pr: z.number(),
  ui: z.number(),
  c: z.number(),
  i: z.number(),
  a: z.number(),
});

function parseCvss3Metrics(
  vector: string,
): z.infer<typeof Cvss3MetricsSchema> | undefined {
  if (!/^CVSS:3\.[01]\//u.test(vector)) return undefined;
  const metrics = new Map<string, string>();
  for (const part of vector.split("/").slice(1)) {
    const [key, value] = part.split(":");
    if (key !== undefined && value !== undefined) metrics.set(key, value);
  }
  const scope = metrics.get("S");
  const parsed = Cvss3MetricsSchema.safeParse({
    scope,
    av: CVSS3_AV[metrics.get("AV") ?? ""],
    ac: CVSS3_AC[metrics.get("AC") ?? ""],
    pr: (scope === "C" ? CVSS3_PR_C : CVSS3_PR_U)[metrics.get("PR") ?? ""],
    ui: CVSS3_UI[metrics.get("UI") ?? ""],
    c: CVSS3_CIA[metrics.get("C") ?? ""],
    i: CVSS3_CIA[metrics.get("I") ?? ""],
    a: CVSS3_CIA[metrics.get("A") ?? ""],
  });
  return parsed.success ? parsed.data : undefined;
}

function cvss3BaseScore(vector: string): number | undefined {
  const m = parseCvss3Metrics(vector);
  if (m === undefined) return undefined;
  const iss = 1 - (1 - m.c) * (1 - m.i) * (1 - m.a);
  if (iss <= 0) return 0;
  const impact =
    m.scope === "U"
      ? 6.42 * iss
      : 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * m.av * m.ac * m.pr * m.ui;
  const raw =
    m.scope === "U"
      ? Math.min(impact + exploitability, 10)
      : Math.min(1.08 * (impact + exploitability), 10);
  // FIRST.org CVSS v3.1 Roundup specification
  const intInput = Math.round(raw * 100_000);
  return intInput % 10_000 === 0
    ? intInput / 100_000
    : (Math.floor(intInput / 10_000) + 1) / 10;
}

export function parseOsvVulnSeverity(
  raw: unknown,
): SecurityAdvisorySeverity | undefined {
  const parsed = OsvVulnSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const direct = normalizeSeverityLabel(
    parsed.data.database_specific?.severity,
  );
  if (direct !== undefined) return direct;
  let best: SecurityAdvisorySeverity | undefined;
  for (const entry of parsed.data.severity ?? []) {
    const trimmed = entry.score.trim();
    const numeric = /^\d+(?:\.\d+)?$/u.test(trimmed)
      ? Number(trimmed)
      : cvss3BaseScore(trimmed);
    if (numeric !== undefined) {
      best = higherAdvisorySeverity(best, severityFromCvssScore(numeric));
    }
  }
  return best;
}

export async function fetchVulnSeverity(
  id: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<SecurityAdvisorySeverity | undefined> {
  try {
    const response = await fetchImpl(
      `${OSV_VULN_URL}/${encodeURIComponent(id)}`,
      {
        headers: { Accept: "application/json" },
        signal:
          signal === undefined
            ? AbortSignal.timeout(15_000)
            : AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      },
    );
    if (!response.ok) return undefined;
    return parseOsvVulnSeverity(await response.json());
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}
