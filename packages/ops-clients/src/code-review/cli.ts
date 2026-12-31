import { parseArgs } from "node:util";
import {
  MonorepoCodeReviewSchema,
  type MonorepoCodeReview,
  type MonorepoCodeReviewProvider,
} from "@shepherdjerred/ops-model/facets.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { fetchJson, serviceBaseUrl } from "@shepherdjerred/ops-clients/http.ts";
import { z } from "zod";

type CodeReviewOutcomes = MonorepoCodeReview["outcomes7d"];

const USAGE_TEXT = `toolkit code-review status [--url <url>] [--json]
toolkit code-review providers [--status <all|ready|cooldown|standby|disabled|unknown>] [--url <url>] [--json]
toolkit code-review outcomes [--range <24h|7d>] [--url <url>] [--json]

Environment: OPS_DASHBOARD_URL (defaults to ${APP_HOSTS.hub})`;

const COMMON_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const VALID_STATUSES = new Set([
  "all",
  "ready",
  "cooldown",
  "standby",
  "disabled",
  "unknown",
]);
const TIMEOUT_MS = 15_000;

const MonorepoFacetEnvelopeSchema = z.object({
  key: z.literal("monorepo"),
  generatedAt: z.string().nullable(),
  receivedAt: z.string().nullable(),
  stale: z.boolean(),
  data: z
    .looseObject({ codeReview: MonorepoCodeReviewSchema.optional() })
    .nullable(),
});

const OutcomesSeriesSchema = z.object({
  preset: z.string(),
  range: z.string(),
  series: z.array(
    z.object({
      name: z.string(),
      points: z.array(z.tuple([z.number(), z.number()])),
    }),
  ),
});

const OUTCOME_FIELDS = [
  ["clean", "clean"],
  ["priorRound", "prior-round"],
  ["threadsResolved", "threads-resolved"],
  ["quotaExempt", "quota-exempt"],
  ["providerTimeout", "provider-timeout"],
  ["allSkipped", "all-skipped"],
  ["blockingFindings", "blocking-findings"],
  ["p0Veto", "p0-veto"],
  ["reviewWithdrawn", "review-withdrawn"],
] as const;

const printLines = (lines: readonly string[]): void => {
  process.stdout.write(`${lines.join("\n")}\n`);
};
const printJson = (data: unknown): void => {
  printLines([JSON.stringify(data, null, 2)]);
};

function summarizeOutcomes(o: CodeReviewOutcomes) {
  const blocked = o.blockingFindings + o.p0Veto + o.reviewWithdrawn;
  const passed =
    o.clean +
    o.priorRound +
    o.threadsResolved +
    o.quotaExempt +
    o.providerTimeout +
    o.allSkipped;
  const total = passed + blocked;
  return {
    total,
    passed,
    blocked,
    priorRoundSavedPct:
      total > 0 ? Math.round((o.priorRound / total) * 100) : 0,
  };
}

function aggregateSeriesOutcomes(
  series: z.infer<typeof OutcomesSeriesSchema>,
): CodeReviewOutcomes {
  const byReason = new Map<string, number>();
  for (const item of series.series) {
    const sum = item.points.reduce(
      (acc, [, v]) => acc + (Number.isFinite(v) ? v : 0),
      0,
    );
    byReason.set(item.name, Math.max(0, Math.round(sum)));
  }
  const get = (key: string): number => byReason.get(key) ?? 0;
  return {
    clean: get("clean"),
    priorRound: get("prior-round"),
    threadsResolved: get("threads-resolved"),
    quotaExempt: get("quota-exempt"),
    providerTimeout: get("provider-timeout"),
    allSkipped: get("all-skipped"),
    blockingFindings: get("blocking-findings"),
    p0Veto: get("p0-veto"),
    reviewWithdrawn: get("review-withdrawn"),
  };
}

function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null) return "n/a";
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${String(Math.floor(seconds / 60))}m${String(Math.round(seconds % 60))}s`;
}

const formatPct = (n: number, d: number): string =>
  d <= 0 ? "n/a" : `${String(Math.round((n / d) * 100))}%`;

const providerRank = (r: MonorepoCodeReviewProvider): number =>
  r.configuredWeight > 0 ? 0 : r.assignments7d > 0 ? 1 : 2;

const sortProviders = (
  providers: readonly MonorepoCodeReviewProvider[],
): readonly MonorepoCodeReviewProvider[] =>
  [...providers].sort(
    (a, b) =>
      providerRank(a) - providerRank(b) ||
      b.configuredWeight - a.configuredWeight ||
      b.assignments7d - a.assignments7d,
  );

const totalAssignments = (cr: MonorepoCodeReview): number =>
  cr.providers.reduce((sum, r) => sum + r.assignments7d, 0);

function formatOutcomeSummaryLine(
  label: string,
  o: CodeReviewOutcomes | null,
): string {
  if (o === null) return `${label}: unavailable`;
  const s = summarizeOutcomes(o);
  return `${label}: total=${String(s.total)} pass=${String(s.passed)} (clean=${String(o.clean)} prior-round=${String(o.priorRound)} resolved=${String(o.threadsResolved)} quota-exempt=${String(o.quotaExempt)} timeout=${String(o.providerTimeout)} skipped=${String(o.allSkipped)}) blocked=${String(s.blocked)} (findings=${String(o.blockingFindings)} p0-veto=${String(o.p0Veto)} withdrawn=${String(o.reviewWithdrawn)}) saved=${String(s.priorRoundSavedPct)}%`;
}

function formatStatus(
  generatedAt: string | null,
  stale: boolean,
  cr: MonorepoCodeReview,
  outcomes24h: CodeReviewOutcomes | null,
): readonly string[] {
  const coord = cr.coordinatorObserved
    ? `${cr.coordinatorRunning ? "running" : "idle"} processed=${String(cr.coordinatorProcessedCount)}`
    : "unavailable";
  const ready = cr.coordinatorObserved ? String(cr.readyProvidersCount) : "n/a";
  const cooling = cr.coordinatorObserved
    ? String(cr.coolingDownProvidersCount)
    : "n/a";
  const freshness =
    generatedAt === null
      ? "unknown"
      : `${generatedAt}${stale ? " (stale)" : " (fresh)"}`;
  return [
    `Code Review Status  updated=${freshness}`,
    `Gate: ${cr.enabled ? "enabled" : "disabled"}  Coordinator: ${coord}`,
    `Pool: ready=${ready}/${String(cr.activeProvidersCount)}  coolingDown=${cooling}  configured=${String(cr.providers.length)}`,
    `Turnaround (7d): median=${formatDurationSeconds(cr.medianDurationSeconds7d)}  p95=${formatDurationSeconds(cr.p95DurationSeconds7d)}  assignments=${String(totalAssignments(cr))}`,
    formatOutcomeSummaryLine("Outcomes (24h)", outcomes24h),
    formatOutcomeSummaryLine("Outcomes (7d)", cr.outcomes7d),
  ];
}

function formatProviders(
  providers: readonly MonorepoCodeReviewProvider[],
  totalAssignments7d: number,
): readonly string[] {
  if (providers.length === 0) return ["No code review providers matched."];
  return providers.map((r) => {
    const target =
      r.targetShareRatio === null
        ? "standby"
        : `${String(Math.round(r.targetShareRatio * 100))}%`;
    const cooldown =
      r.status === "cooldown" && r.cooldownUntil !== null
        ? ` until=${r.cooldownUntil}`
        : "";
    const share =
      r.assignments7d > 0 && totalAssignments7d > 0
        ? ` (${formatPct(r.assignments7d, totalAssignments7d)})`
        : "";
    const rate = formatPct(
      r.completed7d,
      r.completed7d + r.timedOut7d + r.usageLimited7d + r.skipped7d,
    );
    return `${r.displayName} (${r.id}, ${r.tier}) [${r.status}${cooldown}] weight=${String(r.configuredWeight)} (${target}, smooth=${String(r.currentSmoothWeight)}) assignments7d=${String(r.assignments7d)}${share} attempts7d=${String(r.completed7d)}ok/${String(r.timedOut7d)}to/${String(r.usageLimited7d)}lim/${String(r.skipped7d)}skip (${rate}) cooldowns7d=${String(r.cooldowns7d)}`;
  });
}

function formatOutcomes(
  range: "24h" | "7d",
  generatedAt: string | null,
  stale: boolean | null,
  outcomes: CodeReviewOutcomes,
): readonly string[] {
  const s = summarizeOutcomes(outcomes);
  const freshness =
    generatedAt === null
      ? ""
      : `  updated=${generatedAt}${stale === true ? " (stale)" : ""}`;
  return [
    `Code Review Gate Outcomes (${range})${freshness}`,
    `Summary: total=${String(s.total)}  passed=${String(s.passed)}  blocked=${String(s.blocked)}  prior-round-saved=${String(s.priorRoundSavedPct)}%`,
    ...OUTCOME_FIELDS.map(
      ([key, label]) => `  ${`${label}:`.padEnd(19)}${String(outcomes[key])}`,
    ),
  ];
}

function fetchHub<T>(
  urlFlag: string | undefined,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const base = serviceBaseUrl(
    "code-review",
    urlFlag ?? Bun.env["OPS_DASHBOARD_URL"] ?? APP_HOSTS.hub,
  );
  return fetchJson(
    fetch,
    { upstream: "hub", url: `${base}${path}`, timeoutMs: TIMEOUT_MS },
    schema,
  );
}

async function loadMonorepoCodeReview(urlFlag?: string) {
  const envelope = await fetchHub(
    urlFlag,
    "/api/v1/ops/facets/monorepo",
    MonorepoFacetEnvelopeSchema,
  );
  if (envelope.data?.codeReview === undefined) {
    throw new Error(
      "No code-review telemetry in the latest Monorepo snapshot yet.",
    );
  }
  return { envelope, codeReview: envelope.data.codeReview };
}

async function loadOutcomes24h(urlFlag?: string): Promise<CodeReviewOutcomes> {
  const series = await fetchHub(
    urlFlag,
    "/api/v1/ops/series?preset=pr-code-review-outcomes&range=24h",
    OutcomesSeriesSchema,
  );
  return aggregateSeriesOutcomes(series);
}

async function handleStatus(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: COMMON_OPTIONS,
    allowPositionals: false,
  });
  if (values.help) {
    printLines([USAGE_TEXT]);
    return;
  }
  const [{ envelope, codeReview }, outcomes24h] = await Promise.all([
    loadMonorepoCodeReview(values.url),
    loadOutcomes24h(values.url).catch(() => null),
  ]);
  const { generatedAt, receivedAt, stale } = envelope;
  if (values.json) {
    printJson({
      generatedAt,
      receivedAt,
      stale,
      codeReview,
      outcomes24h,
    });
    return;
  }
  printLines(formatStatus(generatedAt, stale, codeReview, outcomes24h));
}

async function handleProviders(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { ...COMMON_OPTIONS, status: { type: "string", default: "all" } },
    allowPositionals: false,
  });
  if (values.help) {
    printLines([USAGE_TEXT]);
    return;
  }
  if (!VALID_STATUSES.has(values.status)) {
    throw new Error(
      `Invalid --status "${values.status}": expected one of ${[...VALID_STATUSES].join(", ")}.`,
    );
  }
  const { envelope, codeReview } = await loadMonorepoCodeReview(values.url);
  const sorted = sortProviders(codeReview.providers);
  const providers =
    values.status === "all"
      ? sorted
      : sorted.filter((row) => row.status === values.status);
  const totalAssignments7d = totalAssignments(codeReview);
  if (values.json) {
    printJson({
      generatedAt: envelope.generatedAt,
      stale: envelope.stale,
      totalAssignments7d,
      providers,
    });
    return;
  }
  printLines(formatProviders(providers, totalAssignments7d));
}

async function handleOutcomes(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { ...COMMON_OPTIONS, range: { type: "string", default: "7d" } },
    allowPositionals: false,
  });
  if (values.help) {
    printLines([USAGE_TEXT]);
    return;
  }
  if (values.range !== "24h" && values.range !== "7d") {
    throw new Error(
      `Invalid --range "${values.range}": expected "24h" or "7d".`,
    );
  }
  const range = values.range;
  const loaded =
    range === "7d" ? await loadMonorepoCodeReview(values.url) : null;
  const outcomes = loaded
    ? loaded.codeReview.outcomes7d
    : await loadOutcomes24h(values.url);
  const generatedAt = loaded?.envelope.generatedAt ?? null;
  const stale = loaded?.envelope.stale ?? null;
  if (values.json) {
    printJson({
      range,
      ...(generatedAt === null ? {} : { generatedAt }),
      ...(stale === null ? {} : { stale }),
      outcomes,
      summary: summarizeOutcomes(outcomes),
    });
    return;
  }
  printLines(formatOutcomes(range, generatedAt, stale, outcomes));
}

export async function cli(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  switch (subcommand) {
    case undefined:
    case "":
    case "--help":
    case "-h":
    case "help":
      printLines([USAGE_TEXT]);
      return;
    case "status":
      return handleStatus(args);
    case "providers":
      return handleProviders(args);
    case "outcomes":
      return handleOutcomes(args);
    default:
      throw new Error(`Unknown code-review subcommand: ${subcommand}`);
  }
}
