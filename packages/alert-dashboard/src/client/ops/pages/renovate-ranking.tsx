import {
  DataTable,
  type DataTableColumn,
  Section as SectionBlock,
  Chip,
} from "@shepherdjerred/console-ui";
import type {
  RenovateRankedQueue,
  RenovateScanAttempt,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { useState } from "react";

import { formatInstant } from "#client/time.ts";
import { toneProps } from "#client/visuals/pill.ts";
import { systemClock } from "#shared/time";

import {
  EVIDENCE_BUCKET_CHIP,
  EVIDENCE_FILTER_OPTIONS,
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
import {
  EFFORT,
  isScanStale,
  RankingFilter,
  ScanFailure,
  ScanSummary,
  URGENCY,
} from "./renovate-scan.tsx";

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
  const stale = isScanStale(snapshot, now.epochMilliseconds);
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
      <ScanSummary
        snapshot={snapshot}
        attempt={attempt}
        rows={allRows}
        hasEnrichment={enrichment !== undefined}
        stale={stale}
      />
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
