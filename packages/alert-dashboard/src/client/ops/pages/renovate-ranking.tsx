import {
  DataTable,
  type DataTableColumn,
  Section as SectionBlock,
  StatusGlyph,
  Chip,
  Field,
} from "@shepherdjerred/console-ui";
import {
  RENOVATE_MAX_SCAN_AGE_MS,
  type RenovateRankedQueue,
  type RenovateScanAttempt,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { useState } from "react";

import { age, formatInstant } from "#client/time.ts";
import { toneProps } from "#client/visuals/pill.ts";
import {
  durationMilliseconds,
  instantTextToEpochNanoseconds,
  InstantTextSchema,
  systemClock,
} from "#shared/time";

import {
  EVIDENCE_BUCKET_CHIP,
  EVIDENCE_FILTER_OPTIONS,
  type EvidenceBucket,
} from "./renovate-evidence.ts";
import { ExtLink } from "./renovate-helpers.tsx";
import { RankingDetails } from "./renovate-ranking-details.tsx";
import {
  buildRankedRows,
  STATUS,
  versionRange,
  type Enrichment,
  type RankedRow,
} from "./renovate-ranking-rows.ts";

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
const COLUMNS: readonly DataTableColumn<RankedRow>[] = [
  {
    key: "update",
    header: "Update",
    render: ({ group }) => (
      <div className="eng-pkg-cell">
        <strong className="eng-pkg-name">{group.name}</strong>
        <span className="eng-pkg-sub">
          {group.selected === undefined
            ? "No verified upgrade"
            : versionRange(group.selected.target)}
        </span>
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
    render: ({ status, disposition, group }) => (
      <div className="eng-pill-row">
        <Chip>{STATUS[status]}</Chip>
        {status !== "manual" && group.selected?.manual === true ? (
          <Chip>Manual</Chip>
        ) : null}
        {disposition?.prUrl === undefined ? null : (
          <ExtLink href={disposition.prUrl}>
            {`PR #${new URL(disposition.prUrl).pathname.split("/").at(-1) ?? ""}`}
          </ExtLink>
        )}
      </div>
    ),
  },
];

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

export function RenovateRanking({
  ranking,
  latestAttempt,
  enrichment,
  expandedIds,
}: {
  readonly ranking: RenovateRankedQueue | undefined;
  readonly latestAttempt: RenovateScanAttempt | undefined;
  readonly enrichment: Enrichment | undefined;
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
  const now = systemClock.now();
  const stale =
    durationMilliseconds(
      instantTextToEpochNanoseconds(
        InstantTextSchema.parse(snapshot.scannedAt),
      ),
      now.epochNanoseconds,
    ) > RENOVATE_MAX_SCAN_AGE_MS;
  const warnings = new Set([
    ...snapshot.warnings,
    ...(snapshot.lookupWarnings ?? []),
  ]);
  const allRows = buildRankedRows(
    ranking,
    enrichment,
    stale,
    now.epochMilliseconds,
  );
  const expandedGroups = allRows
    .filter(({ group }) =>
      expandedIds.some(
        (id) =>
          id === group.id ||
          group.alternatives.some(({ candidate }) => candidate.id === id),
      ),
    )
    .map(({ group }) => group.id);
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
        <span>{allRows.length} tracked updates</span>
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
        rowKey={(row) => row.group.id}
        rowLabel={(row) => row.group.name}
        columns={COLUMNS}
        searchPlaceholder="Search package or file…"
        searchText={({ group }) =>
          `${group.name} ${group.ecosystem} ${group.alternatives.map(({ target }) => target.filePath).join(" ")}`
        }
        initialCap={20}
        renderExpanded={(row) => (
          <RankingDetails
            {...row}
            dispositions={ranking.dispositions}
            stale={stale}
          />
        )}
        initialExpandedKeys={expandedGroups}
        emptyMessage={
          snapshot.candidates.length === 0
            ? "No dependency updates in this assessment."
            : "No updates match these filters."
        }
      />
    </SectionBlock>
  );
}
