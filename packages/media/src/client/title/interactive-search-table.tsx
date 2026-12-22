import { useId } from "react";
import type { InteractiveReleaseCandidate } from "#shared/interactive-search/contract.ts";
import { humanize } from "#client/components.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Badge } from "#client/ui/feedback.tsx";
import {
  formatBytes,
  formatScore,
  tierLabel,
  type ReleaseSortField,
  type SortDirection,
} from "./interactive-search-helpers.ts";
import styles from "./interactive-search.module.css";

const cx = classNames(styles);

function SortHeader({
  label,
  field,
  activeField,
  direction,
  onSort,
}: {
  label: string;
  field: ReleaseSortField;
  activeField: ReleaseSortField;
  direction: SortDirection;
  onSort: (field: ReleaseSortField) => void;
}) {
  const active = activeField === field;
  return (
    <th scope="col" {...(active ? { "aria-sort": direction } : {})}>
      <button
        type="button"
        className={cx("sortButton")}
        aria-description="Sortable"
        onClick={() => {
          onSort(field);
        }}
      >
        <span>{label}</span>
        <span className={cx("sortIndicator")} aria-hidden="true">
          {active ? (direction === "ascending" ? "▲" : "▼") : "⇅"}
        </span>
      </button>
    </th>
  );
}

function VariantMatchBadge({
  variantMatch,
}: {
  variantMatch: InteractiveReleaseCandidate["variantMatch"];
}) {
  if (variantMatch === null || variantMatch === undefined) return null;
  const pct = String(Math.round(variantMatch.confidence * 100));
  return (
    <Badge tone={variantMatch.matched ? "ok" : "warn"}>
      {variantMatch.matched ? `Variant match (${pct}%)` : "Variant mismatch"}
    </Badge>
  );
}

function grabLabel(isThis: boolean, rejected: boolean): string {
  if (isThis) return "Grabbing…";
  return rejected ? "Force Grab" : "Grab";
}

function ReleaseRow({
  candidate,
  grabbingId,
  onGrab,
}: {
  candidate: InteractiveReleaseCandidate;
  grabbingId: string | null;
  onGrab: (candidate: InteractiveReleaseCandidate, force: boolean) => void;
}) {
  const busy = grabbingId !== null;
  const isThis = grabbingId === candidate.candidateId;
  const seedersText =
    candidate.seeders === null ? "—" : String(candidate.seeders);
  const leechersText =
    candidate.leechers === null ? "" : ` / ${String(candidate.leechers)}`;
  return (
    <tr className={candidate.rejected ? cx("rejectedRow") : undefined}>
      <td data-label="Release">
        <div className={cx("releaseTitle")}>{candidate.title}</div>
        {candidate.rejectionReasons.length > 0 && (
          <ul className={cx("reasons")}>
            {candidate.rejectionReasons.map((reason) => (
              <li key={reason}>{humanize(reason)}</li>
            ))}
          </ul>
        )}
      </td>
      <td data-label="Tracker">
        <div className={cx("trackerCell")}>
          <span>{candidate.providerName}</span>
          <Badge
            tone={candidate.providerTier === "preferred" ? "ok" : "neutral"}
          >
            {tierLabel(candidate.providerTier)}
          </Badge>
        </div>
      </td>
      <td data-label="Quality">
        <div className={cx("qualityCell")}>
          <span>{candidate.quality}</span>
          <VariantMatchBadge variantMatch={candidate.variantMatch} />
        </div>
      </td>
      <td data-label="TRaSH score">
        <div className={cx("scoreValue")}>
          {formatScore(candidate.trashScore)}
        </div>
        {candidate.matchedFormats.length > 0 && (
          <div className={cx("formats")}>
            {candidate.matchedFormats.map((fmt) => (
              <span
                key={`${fmt.name}:${String(fmt.score)}`}
                className={
                  fmt.score < 0
                    ? `${cx("formatPill")} ${cx("formatNegative")}`
                    : cx("formatPill")
                }
              >
                {fmt.name} ({formatScore(fmt.score)})
              </span>
            ))}
          </div>
        )}
      </td>
      <td data-label="Size" className={cx("numeric")}>
        {formatBytes(candidate.sizeBytes)}
      </td>
      <td data-label="Seeders" className={cx("numeric")}>
        {seedersText}
        {leechersText}
      </td>
      <td data-label="Action">
        <div className={cx("actionCell")}>
          <Badge tone={candidate.rejected ? "warn" : "ok"}>
            {candidate.rejected ? "Rejected" : "Accepted"}
          </Badge>
          <Button
            variant={candidate.rejected ? "quiet" : "primary"}
            disabled={busy}
            onClick={() => {
              onGrab(candidate, candidate.rejected);
            }}
          >
            {grabLabel(isThis, candidate.rejected)}
          </Button>
        </div>
      </td>
    </tr>
  );
}

export function InteractiveSearchTable({
  title,
  rows,
  sortField,
  sortDirection,
  grabbingId,
  onSort,
  onGrab,
}: {
  title: string;
  rows: readonly InteractiveReleaseCandidate[];
  sortField: ReleaseSortField;
  sortDirection: SortDirection;
  grabbingId: string | null;
  onSort: (field: ReleaseSortField) => void;
  onGrab: (candidate: InteractiveReleaseCandidate, force: boolean) => void;
}) {
  const captionId = useId();
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className={cx("tableWrapper")}
    >
      <table className={cx("table")}>
        <caption id={captionId}>
          Interactive release search results for {title} ({String(rows.length)}{" "}
          shown)
        </caption>
        <thead>
          <tr>
            <SortHeader
              label="Release"
              field="rank"
              activeField={sortField}
              direction={sortDirection}
              onSort={onSort}
            />
            <th scope="col">Tracker</th>
            <th scope="col">Quality</th>
            <SortHeader
              label="TRaSH Score"
              field="score"
              activeField={sortField}
              direction={sortDirection}
              onSort={onSort}
            />
            <SortHeader
              label="Size"
              field="size"
              activeField={sortField}
              direction={sortDirection}
              onSort={onSort}
            />
            <SortHeader
              label="Seeders"
              field="seeders"
              activeField={sortField}
              direction={sortDirection}
              onSort={onSort}
            />
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((candidate) => (
            <ReleaseRow
              key={candidate.candidateId}
              candidate={candidate}
              grabbingId={grabbingId}
              onGrab={onGrab}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
