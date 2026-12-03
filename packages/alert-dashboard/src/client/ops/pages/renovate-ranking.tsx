import { StatusGlyph } from "@shepherdjerred/console-ui";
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
import { DataTable, type DataTableColumn } from "#client/visuals/index.ts";
import {
  durationMilliseconds,
  instantTextToEpochNanoseconds,
  InstantTextSchema,
  systemClock,
} from "#shared/time";

import { CandidateReleaseNotes } from "./renovate-drawer.tsx";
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
    key: "execution",
    header: "Execution",
    render: ({ status, disposition }) => (
      <div className="eng-pill-row">
        <span className="visual-pill">{STATUS[status]}</span>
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
  const heading = <h2 className="block-heading">Ranked dependency queue</h2>;
  if (ranking === undefined) {
    return (
      <section className="eng-renovate-ranking">
        {heading}
        <ScanFailure attempt={latestAttempt} />
        <p className="visual-empty">
          No successful dependency scan has been recorded yet.
        </p>
      </section>
    );
  }

  const { snapshot, dispositions } = ranking;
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
  const rows = snapshot.candidates
    .map((candidate): RankedRow => {
      const disposition = dispositions[candidate.id];
      return {
        candidate: {
          ...candidate,
          effort: disposition?.revisedEffort ?? candidate.effort,
        },
        disposition,
        status: executionStatus(candidate, disposition, stale),
      };
    })
    .sort((left, right) =>
      compareRankedRenovateUpdates(left.candidate, right.candidate),
    )
    .filter(
      (row) =>
        (urgency === "all" || row.candidate.urgency === urgency) &&
        (effort === "all" || row.candidate.effort === effort) &&
        (status === "all" || row.status === status),
    );
  return (
    <section className="eng-renovate-ranking">
      {heading}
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
    </section>
  );
}
