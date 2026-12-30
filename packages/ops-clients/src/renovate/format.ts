import {
  RENOVATE_UPDATE_STATES,
  RenovateFacetSchema,
  type RenovateItem,
  type RenovateUpdateState,
} from "@shepherdjerred/ops-model/facets.ts";
import { z } from "zod";

const RenovateFacetEnvelopeSchema = z.object({
  key: z.literal("renovate"),
  generatedAt: z.string().nullable(),
  receivedAt: z.string().nullable(),
  stale: z.boolean(),
  data: RenovateFacetSchema.nullable(),
});
type RenovateFacetEnvelope = z.infer<typeof RenovateFacetEnvelopeSchema>;

const STATE_FILTER_ALIASES = [
  "all",
  "open",
  "pending",
  "rate-limited",
  "error",
] as const;

const VALID_STATE_FILTERS: ReadonlySet<string> = new Set([
  ...STATE_FILTER_ALIASES,
  ...RENOVATE_UPDATE_STATES,
]);

const PENDING_STATES: ReadonlySet<RenovateUpdateState> = new Set([
  "awaiting-approval",
  "pending-checks",
  "awaiting-schedule",
]);

const ERROR_STATES: ReadonlySet<RenovateUpdateState> = new Set([
  "errored",
  "edited-blocked",
]);

function formatVersionRange(item: RenovateItem): string {
  const from = item.pinnedVersion ?? item.runningVersion ?? null;
  const to = item.targetVersion ?? null;
  if (from !== null && to !== null) return `${from} -> ${to}`;
  if (to !== null) return `-> ${to}`;
  if (from !== null) return from;
  return "";
}

function formatStatus(envelope: RenovateFacetEnvelope): string[] {
  const freshness = [
    `generated=${envelope.generatedAt ?? "n/a"}`,
    `received=${envelope.receivedAt ?? "n/a"}`,
    `stale=${String(envelope.stale)}`,
  ].join("  ");

  if (envelope.data === null) {
    return ["Renovate Status: unavailable", `Freshness: ${freshness}`];
  }

  const facet = envelope.data;
  const { counts } = facet;
  const awaitingApproval = counts["awaiting-approval"];
  const pendingChecks = counts["pending-checks"];
  const rateLimited = counts["rate-limited"];
  const awaitingSchedule = counts["awaiting-schedule"];
  const errored = counts.errored;
  const editedBlocked = counts["edited-blocked"];
  const ignored = counts.ignored;

  const lines = [
    `Renovate Status (${String(facet.items.length)} tracked items)`,
    `Freshness: ${freshness}`,
    `Open PRs: ${String(facet.openPrCount)} / ${String(facet.prConcurrentLimit)} concurrent limit`,
    `Queue: awaiting-approval=${String(awaitingApproval)}  pending-checks=${String(pendingChecks)}  rate-limited=${String(rateLimited)}  awaiting-schedule=${String(awaitingSchedule)}`,
    `Errors/Blocked: errored=${String(errored)}  rebase-needed=${String(editedBlocked)}  ignored=${String(ignored)}`,
    `Throughput: merged7d=${String(facet.merged7dCount)}  merged30d=${String(facet.merged30dCount)}  medianMergeHours=${facet.medianMergeHours === null ? "n/a" : facet.medianMergeHours.toFixed(1)}`,
  ];

  if (facet.llmEnrichedCount > 0 || facet.llmBreakingCount > 0) {
    lines.push(
      `Enrichment: enriched=${String(facet.llmEnrichedCount)}  breaking=${String(facet.llmBreakingCount)}`,
    );
  }
  if (facet.issueNumber !== null) {
    const suffix = facet.issueUrl === undefined ? "" : ` (${facet.issueUrl})`;
    lines.push(`Dashboard Issue: #${String(facet.issueNumber)}${suffix}`);
  }
  const warnings: string[] = [];
  if (facet.deprecations.length > 0) {
    warnings.push(`deprecations=${String(facet.deprecations.length)}`);
  }
  if (facet.lookupWarnings.length > 0) {
    warnings.push(`lookupWarnings=${String(facet.lookupWarnings.length)}`);
  }
  if (facet.truncated) {
    warnings.push("truncated=true");
  }
  if (warnings.length > 0) {
    lines.push(`Warnings: ${warnings.join("  ")}`);
  }

  return lines;
}

function filterItems(
  items: readonly RenovateItem[],
  state: string,
): RenovateItem[] {
  switch (state) {
    case "all":
      return [...items];
    case "open":
      return items.filter((item) => item.prNumber !== undefined);
    case "pending":
      return items.filter((item) => PENDING_STATES.has(item.state));
    case "rate-limited":
      return items.filter((item) => item.state === "rate-limited");
    case "error":
      return items.filter((item) => ERROR_STATES.has(item.state));
    default:
      return items.filter((item) => item.state === state);
  }
}

function formatList(items: readonly RenovateItem[]): string[] {
  if (items.length === 0) return ["No Renovate items matched."];
  return items.map((item) => {
    const pr = item.prNumber === undefined ? "—" : `#${String(item.prNumber)}`;
    const version = formatVersionRange(item);
    const versionPart = version === "" ? "" : ` (${version})`;
    const checks =
      item.checks === undefined || item.checks === ""
        ? ""
        : ` checks=${item.checks}`;
    const impact =
      item.delta === undefined ? "" : ` impact=${item.delta.impactLevel}`;
    return `${pr} [${item.state}] ${item.ecosystem}/${item.updateType} ${item.packageName}${versionPart} branch=${item.branch}${checks}${impact}`;
  });
}

function findItem(
  items: readonly RenovateItem[],
  rawQuery: string,
): RenovateItem {
  const query = rawQuery.trim();
  const prText = query.startsWith("#") ? query.slice(1) : query;
  if (/^\d+$/u.test(prText)) {
    const prNum = Number.parseInt(prText, 10);
    const byPr = items.find((item) => item.prNumber === prNum);
    if (byPr !== undefined) return byPr;
  }

  const lower = query.toLowerCase();
  const withPrefix = lower.startsWith("renovate/")
    ? lower
    : `renovate/${lower}`;

  const exact = items.find(
    (item) =>
      item.branch.toLowerCase() === lower ||
      item.branch.toLowerCase() === withPrefix ||
      item.id.toLowerCase() === lower ||
      item.packageName.toLowerCase() === lower,
  );
  if (exact !== undefined) return exact;

  const partial = items.filter(
    (item) =>
      item.branch.toLowerCase().includes(lower) ||
      item.packageName.toLowerCase().includes(lower),
  );
  if (partial.length === 1 && partial[0] !== undefined) return partial[0];
  if (partial.length > 1) {
    const sample = partial
      .slice(0, 5)
      .map((item) => item.branch)
      .join(", ");
    throw new Error(
      `Ambiguous Renovate query "${query}" matched ${String(partial.length)} items: ${sample}`,
    );
  }
  throw new Error(`Renovate item not found: "${query}".`);
}

function pushBulletSection(
  lines: string[],
  heading: string,
  entries: readonly string[] | undefined,
  limit?: number,
): void {
  if (entries === undefined || entries.length === 0) return;
  lines.push(heading);
  const visible = limit === undefined ? entries : entries.slice(0, limit);
  for (const entry of visible) {
    lines.push(`  - ${entry}`);
  }
}

function formatDeltaLines(item: RenovateItem): string[] {
  const delta = item.delta;
  if (delta === undefined) return [];
  const behind =
    delta.versionsBehindCount === null
      ? ""
      : `  Behind: ${String(delta.versionsBehindCount)}`;
  const lines: string[] = [
    `Impact: ${delta.impactLevel}  Evidence: ${delta.evidenceSource}${behind}`,
  ];
  if (delta.headline !== undefined) lines.push(`Headline: ${delta.headline}`);
  if (delta.summary !== "") lines.push(`Summary: ${delta.summary}`);
  if (delta.repoRelevance !== "")
    lines.push(`Relevance: ${delta.repoRelevance}`);
  pushBulletSection(lines, "Breaking Changes:", delta.breakingChanges);
  pushBulletSection(lines, "Migration Notes:", delta.migrationNotes);
  pushBulletSection(lines, "Highlights:", delta.highlights, 6);
  if (delta.compareUrl !== undefined && delta.compareUrl !== "") {
    lines.push(`Compare: ${delta.compareUrl}`);
  }
  return lines;
}

function collectVersionParts(item: RenovateItem): string[] {
  const parts: string[] = [];
  if (item.runningVersion !== undefined && item.runningVersion !== null) {
    parts.push(`running=${item.runningVersion}`);
  }
  if (item.pinnedVersion !== undefined && item.pinnedVersion !== null) {
    parts.push(`pinned=${item.pinnedVersion}`);
  }
  if (item.targetVersion !== undefined && item.targetVersion !== null) {
    parts.push(`target=${item.targetVersion}`);
  }
  return parts;
}

function collectPrDetails(item: RenovateItem): string[] {
  const details: string[] = [];
  if (item.checks !== undefined) details.push(`checks=${item.checks}`);
  if (item.mergeable !== undefined) details.push(`mergeable=${item.mergeable}`);
  if (item.exactHeadApproved !== undefined) {
    details.push(`exactHeadApproved=${String(item.exactHeadApproved)}`);
  }
  if (item.halfUpgrade === true) details.push("halfUpgrade=true");
  return details;
}

function formatShow(item: RenovateItem): string[] {
  const prHeader =
    item.prNumber === undefined ? "" : ` (PR #${String(item.prNumber)})`;
  const lines = [
    `${item.title}${prHeader}`,
    `Branch: ${item.branch}`,
    `Package: ${item.packageName}  Ecosystem: ${item.ecosystem}  Type: ${item.updateType}`,
    `State: ${item.state}  Checked: ${String(item.checked)}`,
  ];

  const versionParts = collectVersionParts(item);
  if (versionParts.length > 0) {
    lines.push(`Versions: ${versionParts.join("  ")}`);
  }

  const prDetails = collectPrDetails(item);
  if (prDetails.length > 0) {
    lines.push(`PR Status: ${prDetails.join("  ")}`);
  }

  if (item.prUrl !== undefined && item.prUrl !== "") {
    lines.push(`PR URL: ${item.prUrl}`);
  }
  if (item.consumers.length > 0) {
    lines.push(`Consumers: ${item.consumers.join(", ")}`);
  }

  lines.push(...formatDeltaLines(item));
  return lines;
}

export const renovateViews = {
  envelopeSchema: RenovateFacetEnvelopeSchema,
  validStateFilters: VALID_STATE_FILTERS,
  filterItems,
  findItem,
  formatStatus,
  formatList,
  formatShow,
};
