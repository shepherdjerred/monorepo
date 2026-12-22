import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  ActiveDownloadsResponseSchema,
  type ActiveDownloadItem,
} from "#shared/interactive-search/contract.ts";
import { readApi } from "#client/api.ts";
import { dateLabel, humanize, PageTitle } from "#client/components.tsx";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  tierLabel,
} from "#client/title/interactive-search-helpers.ts";
import { mediaPath } from "#client/title/seasons.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Badge, LoadError } from "#client/ui/feedback.tsx";
import { EmptyNote, Panel, SkeletonRows } from "#client/ui/panel.tsx";
import styles from "./downloads.module.css";

const cx = classNames(styles);

function stateTone(state: string): "ok" | "warn" | "danger" | "neutral" {
  if (state === "completed" || state === "imported" || state === "seeding") {
    return "ok";
  }
  if (state === "failed" || state === "rejected" || state === "error") {
    return "danger";
  }
  if (
    state === "downloading" ||
    state === "forcedDL" ||
    state === "validating"
  ) {
    return "warn";
  }
  return "neutral";
}

function DownloadRow({ item }: { item: ActiveDownloadItem }) {
  const percent = Math.round(item.progress * 100);
  return (
    <tr>
      <td data-label="Title">
        <Link className={cx("titleLink")} to={mediaPath(item.mediaId)}>
          {item.title}
        </Link>
        <div className={cx("releaseTitle")}>{item.releaseTitle}</div>
        {item.error !== null && <p className={cx("errorText")}>{item.error}</p>}
      </td>
      <td data-label="Tracker">
        <div>{item.providerName}</div>
        <Badge tone={item.providerTier === "preferred" ? "ok" : "neutral"}>
          {tierLabel(item.providerTier)}
        </Badge>
      </td>
      <td data-label="State">
        <Badge tone={stateTone(item.state)}>{humanize(item.state)}</Badge>
      </td>
      <td data-label="Progress">
        <div className={cx("progressWrap")}>
          <progress
            max={1}
            value={item.progress}
            aria-label={`${item.title} download progress`}
          />
          <span className={cx("numeric")}>{String(percent)}%</span>
        </div>
      </td>
      <td data-label="Speed / ETA" className={cx("numeric")}>
        <div>{formatSpeed(item.downloadSpeedBytesPerSec)}</div>
        <div className={cx("meta")}>ETA {formatEta(item.etaSeconds)}</div>
      </td>
      <td data-label="Size" className={cx("numeric")}>
        {formatBytes(item.sizeBytes)}
      </td>
      <td data-label="Updated" className={cx("numeric")}>
        {dateLabel(item.updatedAt)}
      </td>
    </tr>
  );
}

export function DownloadsPage() {
  const captionId = useId();
  const downloads = useQuery({
    queryKey: ["manage-downloads"],
    queryFn: () => readApi("/manage/downloads", ActiveDownloadsResponseSchema),
    refetchInterval: 10_000,
  });

  return (
    <>
      <PageTitle title="Active downloads">
        <p>
          Live torrent transfers and recent acquisition attempts across all
          titles.
        </p>
      </PageTitle>
      <Panel
        title="Transfers and acquisitions"
        description="Shows downloading, importing, seeding, and failed torrent attempts with direct links to each title."
      >
        <div className={cx("toolbar")}>
          <p className={cx("meta")}>
            {downloads.data === undefined
              ? "Loading transfer status…"
              : `Updated ${dateLabel(downloads.data.asOf)} · ${String(downloads.data.items.length)} transfer${downloads.data.items.length === 1 ? "" : "s"}`}
          </p>
          <Button
            variant="quiet"
            disabled={downloads.isFetching}
            onClick={() => {
              void downloads.refetch();
            }}
          >
            {downloads.isFetching ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
        {downloads.isPending && (
          <SkeletonRows label="Loading active downloads" rows={4} />
        )}
        {downloads.error !== null && (
          <LoadError
            what="Active downloads"
            error={downloads.error}
            retry={() => {
              void downloads.refetch();
            }}
          />
        )}
        {downloads.data !== undefined && downloads.data.items.length === 0 && (
          <EmptyNote>
            No active or recent torrent downloads are recorded right now.
          </EmptyNote>
        )}
        {downloads.data !== undefined && downloads.data.items.length > 0 && (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={captionId}
            className={cx("tableWrapper")}
          >
            <table className={cx("table")}>
              <caption id={captionId}>
                Active and recent torrent transfers
              </caption>
              <thead>
                <tr>
                  <th scope="col">Title &amp; release</th>
                  <th scope="col">Tracker</th>
                  <th scope="col">State</th>
                  <th scope="col">Progress</th>
                  <th scope="col">Speed / ETA</th>
                  <th scope="col">Size</th>
                  <th scope="col">Updated</th>
                </tr>
              </thead>
              <tbody>
                {downloads.data.items.map((item) => (
                  <DownloadRow key={item.id} item={item} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
