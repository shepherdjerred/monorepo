import {
  DataTable,
  type DataTableColumn,
  Section as SectionBlock,
  StatusGlyph,
  Chip,
} from "@shepherdjerred/console-ui";
import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import {
  compareRankedRenovateUpdates,
  RENOVATE_MAX_SCAN_AGE_MS,
  type RankedRenovateUpdate,
  type RenovateDisposition,
  type RenovateRankedQueue,
  type RenovateScanAttempt,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { Field } from "@shepherdjerred/console-ui";
import { useState } from "react";

import { age, formatInstant } from "#client/time.ts";
import { toneProps } from "#client/visuals/pill.ts";
import {
  durationMilliseconds,
  instantTextToEpochNanoseconds,
  InstantTextSchema,
  systemClock,
} from "#shared/time";

import { CandidateReleaseNotes } from "./renovate-drawer.tsx";
import {
  candidateEvidenceBucket,
  EVIDENCE_BUCKET_CHIP,
  EVIDENCE_FILTER_OPTIONS,
  hasBreakingChanges,
  hasPrimaryAnnouncement,
  type EvidenceBucket,
} from "./renovate-evidence.ts";
import { ExtLink } from "./renovate-helpers.tsx";

const URGENCY = { high: "High", medium: "Medium", low: "Low" };
const EFFORT = {
  xs: "XS",
  s: "S",
  m: "M",
  l: "L",
  xl: "XL",
  unknown: "Unknown",
};
const BAKE = {
  ready: "Complete",
  waiting: "Baking",
  unknown: "Age unverified",
};
const STATUS = {
  ready: "Ready",
  stale: "Waiting for scan",
  baking: "Baking",
  unverified: "Age unverified",
  review: "Needs review",
  optional: "Optional",
  queued: "Queued",
  blocked: "Blocked",
  published: "PR open",
  merged: "Merged",
  closed: "PR closed",
  landed: "On main",
};

type RankedRow = {
  readonly candidate: RankedRenovateUpdate;
  readonly disposition: RenovateDisposition | undefined;
  readonly status: keyof typeof STATUS;
  readonly evidence: EvidenceBucket;
  readonly hasOfficialPost: boolean;
  readonly hasBreaking: boolean;
};

function executionStatus(
  candidate: RankedRenovateUpdate,
  disposition: RenovateDisposition | undefined,
  stale: boolean,
): RankedRow["status"] {
  if (disposition !== undefined) return disposition.status;
  if (candidate.blockers.length > 0) return "blocked";
  if (!candidate.needed) return "optional";
  if (candidate.bake.state === "waiting") return "baking";
  if (candidate.bake.state === "unknown") return "unverified";
  if (
    candidate.effort !== "xs" &&
    candidate.effort !== "s" &&
    candidate.effort !== "m"
  ) {
    return "review";
  }
  return stale ? "stale" : "ready";
}

const COLUMNS: readonly DataTableColumn<RankedRow>[] = [
  {
    key: "update",
    header: "Update",
    render: ({ candidate }) => (
      <div className="eng-pkg-cell">
        <strong className="eng-pkg-name">{candidate.name}</strong>
        <span className="eng-pkg-sub">{candidate.ecosystem}</span>
      </div>
    ),
  },
  {
    key: "urgency",
    header: "Urgency",
    render: ({ candidate }) => URGENCY[candidate.urgency],
  },
  {
    key: "effort",
    header: "Effort",
    render: ({ candidate }) => EFFORT[candidate.effort],
  },
  {
    key: "bake",
    header: "Bake period",
    render: ({ candidate }) => (
      <div className="eng-pkg-cell">
        <span>{BAKE[candidate.bake.state]}</span>
        {candidate.bake.eligibleAt === null ? null : (
          <time className="eng-pkg-sub" dateTime={candidate.bake.eligibleAt}>
            {formatInstant(candidate.bake.eligibleAt)}
          </time>
        )}
      </div>
    ),
  },
  {
    key: "notes",
    header: "Notes",
    render: ({ evidence, hasOfficialPost, hasBreaking }) => {
      const chip = EVIDENCE_BUCKET_CHIP[evidence];
      return (
        <div className="eng-pill-row">
          <Chip {...toneProps(chip.tone)}>{chip.label}</Chip>
          {hasOfficialPost ? (
            <Chip {...toneProps("info")}>Official post</Chip>
          ) : null}
          {hasBreaking ? <Chip {...toneProps("error")}>Breaking</Chip> : null}
        </div>
      );
    },
  },
  {
    key: "execution",
    header: "Execution",
    render: ({ status, disposition }) => (
      <div className="eng-pill-row">
        <Chip>{STATUS[status]}</Chip>
        {disposition?.prUrl === undefined ? null : (
          <ExtLink href={disposition.prUrl}>
            {`PR #${new URL(disposition.prUrl).pathname.split("/").at(-1) ?? ""}`}
          </ExtLink>
        )}
      </div>
    ),
  },
];

type Enrichment = RenovateFacet["enrichmentByCandidate"];

function RankingDetails({
  candidate,
  disposition,
  enrichment,
}: RankedRow & { readonly enrichment: Enrichment }): React.JSX.Element {
  return (
    <div className="eng-delta-drawer eng-renovate-assessment">
      <div className="eng-delta-box">
        <strong>Assessment</strong>
        <p>{candidate.rationale}</p>
        <p>{candidate.bake.reason}</p>
        {disposition === undefined ? null : (
          <p>
            {disposition.reason}
            {" · "}
            <time dateTime={disposition.updatedAt}>
              {formatInstant(disposition.updatedAt)}
            </time>
          </p>
        )}
        {candidate.blockers.length === 0 ? null : (
          <ul>
            {candidate.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        )}
        {candidate.evidenceUrls.length === 0 ? null : (
          <ul className="eng-renovate-evidence">
            {[...new Set(candidate.evidenceUrls)].map((href) => {
              const url = new URL(href);
              return (
                <li key={href}>
                  <ExtLink href={href}>
                    {url.hostname}
                    {url.pathname}
                  </ExtLink>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="eng-delta-box">
        <strong>Target changes</strong>
        <ul>
          {candidate.targets.map((target) => (
            <li
              key={`${target.filePath}:${target.packageName}:${target.targetValue}:${target.digest ?? ""}`}
            >
              <code className="eng-renovate-code">{target.filePath}</code>
              {" · "}
              {target.packageName}{" "}
              <code className="eng-renovate-code">
                {target.currentValue ?? "Unpinned"}
              </code>
              {" → "}
              <code className="eng-renovate-code">{target.targetValue}</code>
              {target.digest === null ? null : (
                <>
                  {" "}
                  <code className="eng-renovate-code">{target.digest}</code>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      <CandidateReleaseNotes entries={enrichment?.[candidate.id]} />
    </div>
  );
}

function ScanFailure({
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

function RankingFilter(props: {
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

function buildRankedRows(
  ranking: RenovateRankedQueue,
  enrichment: Enrichment,
  stale: boolean,
): readonly RankedRow[] {
  const { snapshot, dispositions } = ranking;
  return snapshot.candidates
    .map((candidate): RankedRow => {
      const disposition = dispositions[candidate.id];
      const entries = enrichment?.[candidate.id];
      return {
        candidate: {
          ...candidate,
          effort: disposition?.revisedEffort ?? candidate.effort,
        },
        disposition,
        status: executionStatus(candidate, disposition, stale),
        evidence: candidateEvidenceBucket(entries),
        hasOfficialPost: hasPrimaryAnnouncement(entries),
        hasBreaking: hasBreakingChanges(entries),
      };
    })
    .sort((left, right) =>
      compareRankedRenovateUpdates(left.candidate, right.candidate),
    );
}

export function RenovateRanking({
  ranking,
  latestAttempt,
  enrichment,
  expandedIds,
}: {
  readonly ranking: RenovateRankedQueue | undefined;
  readonly latestAttempt: RenovateScanAttempt | undefined;
  readonly enrichment: Enrichment;
  readonly expandedIds: readonly string[];
}): React.JSX.Element {
  const [urgency, setUrgency] = useState("all");
  const [effort, setEffort] = useState("all");
  const [status, setStatus] = useState("all");
  const [evidence, setEvidence] = useState("all");
  if (ranking === undefined) {
    return (
      <SectionBlock title="Ranked dependency queue">
        <ScanFailure attempt={latestAttempt} />
        <p className="visual-empty">
          No successful dependency scan has been recorded yet.
        </p>
      </SectionBlock>
    );
  }

  const { snapshot } = ranking;
  const attempt = ranking.latestAttempt ?? latestAttempt;
  const stale =
    durationMilliseconds(
      instantTextToEpochNanoseconds(
        InstantTextSchema.parse(snapshot.scannedAt),
      ),
      systemClock.now().epochNanoseconds,
    ) > RENOVATE_MAX_SCAN_AGE_MS;
  const warnings = new Set([
    ...snapshot.warnings,
    ...(snapshot.lookupWarnings ?? []),
  ]);
  const allRows = buildRankedRows(ranking, enrichment, stale);
  const rows = allRows.filter(
    (row) =>
      (urgency === "all" || row.candidate.urgency === urgency) &&
      (effort === "all" || row.candidate.effort === effort) &&
      (status === "all" || row.status === status) &&
      (evidence === "all" || row.evidence === evidence),
  );
  return (
    <SectionBlock title="Ranked dependency queue">
      <ScanFailure attempt={attempt} />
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
        <span>{snapshot.candidates.length} tracked updates</span>
        {enrichment === undefined ? null : <CoverageSummary rows={allRows} />}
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
      <div className="eng-renovate-filters">
        <RankingFilter
          label="Urgency"
          options={URGENCY}
          value={urgency}
          onChange={setUrgency}
        />
        <RankingFilter
          label="Effort"
          options={EFFORT}
          value={effort}
          onChange={setEffort}
        />
        <RankingFilter
          label="Status"
          options={STATUS}
          value={status}
          onChange={setStatus}
        />
        <RankingFilter
          label="Evidence"
          options={EVIDENCE_FILTER_OPTIONS}
          value={evidence}
          onChange={setEvidence}
        />
      </div>
      <DataTable
        caption="Ranked dependency updates"
        hideCaption
        rows={rows}
        rowKey={(row) => row.candidate.id}
        rowLabel={(row) => row.candidate.name}
        columns={COLUMNS}
        searchPlaceholder="Search package or file…"
        searchText={({ candidate }) =>
          `${candidate.name} ${candidate.ecosystem} ${candidate.targets.map((target) => `${target.packageName} ${target.filePath}`).join(" ")}`
        }
        initialCap={20}
        renderExpanded={(row) => (
          <RankingDetails {...row} enrichment={enrichment} />
        )}
        initialExpandedKeys={expandedIds}
        emptyMessage={
          snapshot.candidates.length === 0
            ? "No dependency updates in this assessment."
            : "No updates match these filters."
        }
      />
    </SectionBlock>
  );
}
