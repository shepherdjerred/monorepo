import { Temporal } from "@js-temporal/polyfill";
import { Field, StatusGlyph } from "@shepherdjerred/console-ui";
import {
  RENOVATE_MAX_SCAN_AGE_MS,
  type RenovateRankingSnapshot,
  type RenovateScanAttempt,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

import { age, formatInstant } from "#client/time.ts";

import type { EvidenceBucket } from "./renovate-evidence.ts";
import type { RankedRow } from "./renovate-ranking-rows.ts";

export const URGENCY = { high: "High", medium: "Medium", low: "Low" };
export const EFFORT = {
  xs: "XS",
  s: "S",
  m: "M",
  l: "L",
  xl: "XL",
  unknown: "Unknown",
};
/** Past this age the dispatcher waits for a new scan before opening PRs. */
export function isScanStale(
  snapshot: RenovateRankingSnapshot,
  now: number,
): boolean {
  return (
    now - Temporal.Instant.from(snapshot.scannedAt).epochMilliseconds >
    RENOVATE_MAX_SCAN_AGE_MS
  );
}

export function ScanFailure({
  attempt,
}: {
  readonly attempt: RenovateScanAttempt | undefined;
}): React.JSX.Element | null {
  if (attempt?.status !== "failed") return null;
  return (
    <section
      className="eng-callout eng-callout-warning"
      aria-label="Scan failure"
    >
      <StatusGlyph severity="warning" />
      <div className="eng-callout-body">
        <p className="eng-callout-title">
          Latest scan failed{" "}
          <time dateTime={attempt.finishedAt}>{age(attempt.finishedAt)}</time>
        </p>
        {attempt.reason === undefined ? null : <p>{attempt.reason}</p>}
      </div>
    </section>
  );
}

export function RankingFilter(props: {
  readonly label: string;
  readonly options: Readonly<Record<string, string>>;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <Field label={props.label}>
      {(control) => (
        <select
          {...control}
          value={props.value}
          onChange={(event) => {
            props.onChange(event.currentTarget.value);
          }}
        >
          <option value="all">All</option>
          {Object.entries(props.options).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function CoverageSummary({
  rows,
}: {
  readonly rows: readonly RankedRow[];
}): React.JSX.Element {
  const counts: Record<EvidenceBucket, number> = {
    complete: 0,
    "verified-none": 0,
    "digest-only": 0,
    partial: 0,
    pending: 0,
  };
  for (const row of rows) {
    counts[row.evidence] += 1;
  }
  const parts = [`Notes found (${String(counts.complete)})`];
  if (counts["verified-none"] > 0) {
    parts.push(`Verified no notes (${String(counts["verified-none"])})`);
  }
  if (counts["digest-only"] > 0) {
    parts.push(`Digest-only (${String(counts["digest-only"])})`);
  }
  if (counts.partial > 0) {
    parts.push(`Partial (${String(counts.partial)})`);
  }
  if (counts.pending > 0) {
    parts.push(`Pending (${String(counts.pending)})`);
  }
  return <span className="eng-renovate-coverage">{parts.join(" · ")}</span>;
}

/** When and what the last usable scan read, and what it could not look up. */
export function ScanSummary({
  snapshot,
  attempt,
  rows,
  hasEnrichment,
  stale,
}: {
  readonly snapshot: RenovateRankingSnapshot;
  readonly attempt: RenovateScanAttempt | undefined;
  readonly rows: readonly RankedRow[];
  readonly hasEnrichment: boolean;
  readonly stale: boolean;
}): React.JSX.Element {
  const warnings = new Set([
    ...snapshot.warnings,
    ...(snapshot.lookupWarnings ?? []),
  ]);
  return (
    <>
      <p className="eng-renovate-meta">
        <span>
          Last usable scan{" "}
          <time
            dateTime={snapshot.scannedAt}
            title={formatInstant(snapshot.scannedAt)}
          >
            {age(snapshot.scannedAt)}
          </time>
        </span>
        <span>
          {snapshot.coverage === "complete"
            ? "Complete lookup"
            : "Partial lookup"}
        </span>
        <span>
          main <code>{snapshot.baseSha.slice(0, 12)}</code>
        </span>
        {attempt?.status === "succeeded" ? (
          <span>
            Finished{" "}
            <time dateTime={attempt.finishedAt}>{age(attempt.finishedAt)}</time>
          </span>
        ) : null}
        {snapshot.renovateVersion === undefined ? null : (
          <span>Renovate {snapshot.renovateVersion}</span>
        )}
        <span>{rows.length} tracked updates</span>
        {hasEnrichment ? <CoverageSummary rows={rows} /> : null}
        {stale ? (
          <strong>Stale scan · new PRs require a fresh scan</strong>
        ) : null}
      </p>
      {warnings.size === 0 ? null : (
        <details className="eng-renovate-disclosure">
          <summary className="eng-renovate-summary">
            Lookup warnings ({warnings.size})
          </summary>
          <ul className="eng-renovate-warnings">
            {[...warnings].map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
