import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { SearchIcon } from "lucide-react";
import type { MediaUser } from "#shared/contract.ts";
import {
  InteractiveGrabResponseSchema,
  InteractiveSearchResponseSchema,
  type InteractiveReleaseCandidate,
  type InteractiveSearchResponse,
} from "#shared/interactive-search/contract.ts";
import { markTitleCommandQueued, queryClient, writeApi } from "#client/api.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout } from "#client/ui/feedback.tsx";
import { EmptyNote, SkeletonRows } from "#client/ui/panel.tsx";
import { Sheet, SheetActions, SheetBody } from "#client/ui/sheet.tsx";
import {
  sortReleaseRows,
  type ReleaseSortField,
  type SortDirection,
} from "./interactive-search-helpers.ts";
import { InteractiveSearchTable } from "./interactive-search-table.tsx";
import styles from "./interactive-search.module.css";

const cx = classNames(styles);

export type InteractiveSearchTarget = {
  mediaId: string;
  title: string;
  seasonNumber?: number | undefined;
  episodeNumber?: number | undefined;
};

function parseSortField(value: string): ReleaseSortField {
  if (
    value === "rank" ||
    value === "score" ||
    value === "seeders" ||
    value === "size"
  ) {
    return value;
  }
  return "rank";
}

function useInteractiveSearchActions(input: {
  user: MediaUser;
  target: InteractiveSearchTarget;
  lockUpgrade: boolean;
  onResult: (data: InteractiveSearchResponse) => void;
  setGrabbingId: (id: string | null) => void;
}) {
  const { user, target, lockUpgrade, onResult, setGrabbingId } = input;
  const searchMutation = useMutation({
    mutationFn: () =>
      writeApi({
        actorId: user.id,
        path: `/media/${encodeURIComponent(target.mediaId)}/releases/search`,
        body: {
          ...(target.seasonNumber === undefined
            ? {}
            : { seasonNumber: target.seasonNumber }),
          ...(target.episodeNumber === undefined
            ? {}
            : { episodeNumber: target.episodeNumber }),
          includeRejected: true,
        },
        schema: InteractiveSearchResponseSchema,
      }),
    onSuccess: onResult,
  });

  const grabMutation = useMutation({
    mutationFn: ({
      candidate,
      force,
    }: {
      candidate: InteractiveReleaseCandidate;
      force: boolean;
    }) => {
      setGrabbingId(candidate.candidateId);
      return writeApi({
        actorId: user.id,
        path: `/media/${encodeURIComponent(target.mediaId)}/releases/grab`,
        body: {
          candidateId: candidate.candidateId,
          providerId: candidate.providerId,
          title: candidate.title,
          downloadUrl: candidate.downloadUrl,
          infoHash: candidate.infoHash,
          sizeBytes: candidate.sizeBytes,
          force,
          lockUpgrade,
          ...(target.seasonNumber === undefined
            ? {}
            : { seasonNumber: target.seasonNumber }),
          ...(target.episodeNumber === undefined
            ? {}
            : { episodeNumber: target.episodeNumber }),
        },
        schema: InteractiveGrabResponseSchema,
      });
    },
    onSettled: () => {
      setGrabbingId(null);
    },
    onSuccess: async () => {
      markTitleCommandQueued(target.mediaId);
      await queryClient.invalidateQueries({
        queryKey: ["media", target.mediaId],
      });
      await queryClient.invalidateQueries({ queryKey: ["manage-downloads"] });
    },
  });

  return { searchMutation, grabMutation };
}

function SearchToolbar({
  searching,
  hasResult,
  sortField,
  showRejected,
  lockUpgrade,
  onSearch,
  onSort,
  onToggleRejected,
  onToggleLock,
}: {
  searching: boolean;
  hasResult: boolean;
  sortField: ReleaseSortField;
  showRejected: boolean;
  lockUpgrade: boolean;
  onSearch: () => void;
  onSort: (field: ReleaseSortField) => void;
  onToggleRejected: (checked: boolean) => void;
  onToggleLock: (checked: boolean) => void;
}) {
  const sortSelectId = useId();
  return (
    <div className={cx("controls")}>
      <div className={cx("controlGroup")}>
        <Button variant="primary" disabled={searching} onClick={onSearch}>
          <SearchIcon aria-hidden="true" size={16} />
          {searching
            ? "Searching trackers…"
            : hasResult
              ? "Search again"
              : "Run search"}
        </Button>
        <label className={cx("selectLabel")} htmlFor={sortSelectId}>
          Sort
          <select
            id={sortSelectId}
            className={cx("select")}
            value={sortField}
            onChange={(event) => {
              onSort(parseSortField(event.target.value));
            }}
          >
            <option value="rank">Rank</option>
            <option value="score">TRaSH Score</option>
            <option value="seeders">Seeders</option>
            <option value="size">Size</option>
          </select>
        </label>
      </div>
      <div className={cx("controlGroup")}>
        <label className={cx("checkbox")}>
          <input
            type="checkbox"
            checked={showRejected}
            onChange={(event) => {
              onToggleRejected(event.target.checked);
            }}
          />
          <span>Show rejected releases</span>
        </label>
        <label className={cx("checkbox")}>
          <input
            type="checkbox"
            checked={lockUpgrade}
            onChange={(event) => {
              onToggleLock(event.target.checked);
            }}
          />
          <span>Lock upgrades after grab</span>
        </label>
      </div>
    </div>
  );
}

function SearchFeedbackCallouts({
  searchError,
  grabError,
  grabData,
  providerErrors,
}: {
  searchError: Error | null;
  grabError: Error | null;
  grabData: { operationId: string; upgradeLocked: boolean } | undefined;
  providerErrors: readonly { providerName: string; message: string }[];
}) {
  return (
    <>
      {searchError !== null && (
        <Callout tone="danger">{searchError.message}</Callout>
      )}
      {grabError !== null && (
        <Callout tone="danger">{grabError.message}</Callout>
      )}
      {grabData !== undefined && (
        <Callout tone="ok">
          Release queued (operation {grabData.operationId}).
          {grabData.upgradeLocked ? " Automatic upgrades are now locked." : ""}
        </Callout>
      )}
      {providerErrors.length > 0 && (
        <Callout tone="warn">
          Some trackers did not respond:{" "}
          {providerErrors
            .map((err) => `${err.providerName}: ${err.message}`)
            .join("; ")}
        </Callout>
      )}
    </>
  );
}

export function InteractiveSearchPanel({
  user,
  target,
  initialResult,
}: {
  user: MediaUser;
  target: InteractiveSearchTarget;
  initialResult?: InteractiveSearchResponse | undefined;
}) {
  const [result, setResult] = useState<InteractiveSearchResponse | null>(
    initialResult ?? null,
  );
  const [sortField, setSortField] = useState<ReleaseSortField>("rank");
  const [sortDirection, setSortDirection] =
    useState<SortDirection>("ascending");
  const [showRejected, setShowRejected] = useState(true);
  const [lockUpgrade, setLockUpgrade] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [grabbingId, setGrabbingId] = useState<string | null>(null);

  const { searchMutation, grabMutation } = useInteractiveSearchActions({
    user,
    target,
    lockUpgrade,
    onResult: setResult,
    setGrabbingId,
  });

  function handleSort(field: ReleaseSortField) {
    const nextDirection: SortDirection =
      sortField === field
        ? sortDirection === "ascending"
          ? "descending"
          : "ascending"
        : field === "rank"
          ? "ascending"
          : "descending";
    setSortField(field);
    setSortDirection(nextDirection);
    setStatusMessage(`Sorted releases by ${field}, ${nextDirection}`);
  }

  const visibleRows = sortReleaseRows(
    (result?.results ?? []).filter((row) => showRejected || !row.rejected),
    sortField,
    sortDirection,
  );

  return (
    <>
      <SearchToolbar
        searching={searchMutation.isPending}
        hasResult={result !== null}
        sortField={sortField}
        showRejected={showRejected}
        lockUpgrade={lockUpgrade}
        onSearch={() => {
          searchMutation.mutate();
        }}
        onSort={handleSort}
        onToggleRejected={setShowRejected}
        onToggleLock={setLockUpgrade}
      />
      <SearchFeedbackCallouts
        searchError={searchMutation.error}
        grabError={grabMutation.error}
        grabData={grabMutation.data}
        providerErrors={result?.providerErrors ?? []}
      />
      {searchMutation.isPending && (
        <SkeletonRows label="Searching enabled trackers" rows={4} />
      )}
      {!searchMutation.isPending &&
        result !== null &&
        visibleRows.length === 0 && (
          <EmptyNote>
            No releases matched the current filters across{" "}
            {String(result.providersQueried.length)} tracker
            {result.providersQueried.length === 1 ? "" : "s"}.
          </EmptyNote>
        )}
      {!searchMutation.isPending && visibleRows.length > 0 && (
        <InteractiveSearchTable
          title={target.title}
          rows={visibleRows}
          sortField={sortField}
          sortDirection={sortDirection}
          grabbingId={grabbingId}
          onSort={handleSort}
          onGrab={(candidate, force) => {
            grabMutation.mutate({ candidate, force });
          }}
        />
      )}
      <div className={cx("srStatus")} role="status">
        {statusMessage}
      </div>
    </>
  );
}

/** Owner-only trigger button that opens the Interactive Search sheet. */
export function InteractiveSearchButton({
  user,
  target,
  label = "Interactive Search",
  disabled = false,
}: {
  user: MediaUser;
  target: InteractiveSearchTarget;
  label?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (user.role !== "owner") return null;
  return (
    <>
      <Button
        variant="quiet"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
        }}
      >
        <SearchIcon aria-hidden="true" size={16} />
        {label}
      </Button>
      {open && (
        <Sheet
          title={`Interactive Search — ${target.title}`}
          size="wide"
          onClose={() => {
            setOpen(false);
          }}
        >
          <SheetBody>
            <InteractiveSearchPanel user={user} target={target} />
          </SheetBody>
          <SheetActions>
            <Button
              variant="quiet"
              onClick={() => {
                setOpen(false);
              }}
            >
              Close
            </Button>
          </SheetActions>
        </Sheet>
      )}
    </>
  );
}
