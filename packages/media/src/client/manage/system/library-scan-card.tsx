import { useMutation } from "@tanstack/react-query";
import {
  LibraryScanSummarySchema,
  type LibraryScanSummaryView,
} from "#shared/system/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout } from "#client/ui/feedback.tsx";
import { Panel } from "#client/ui/panel.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

function ScanResult({ summary }: { summary: LibraryScanSummaryView }) {
  return (
    <>
      <Callout tone={summary.errors.length === 0 ? "ok" : "warn"}>
        Library scan finished: {String(summary.scannedFiles)} file
        {summary.scannedFiles === 1 ? "" : "s"} scanned.
      </Callout>
      <dl className={cx("stats")}>
        <div>
          <dt>Scanned files</dt>
          <dd>{String(summary.scannedFiles)}</dd>
        </div>
        <div>
          <dt>Adopted movies</dt>
          <dd>{String(summary.adoptedMovies)}</dd>
        </div>
        <div>
          <dt>Adopted episodes</dt>
          <dd>{String(summary.adoptedEpisodes)}</dd>
        </div>
        <div>
          <dt>Updated assets</dt>
          <dd>{String(summary.updatedAssets)}</dd>
        </div>
        <div>
          <dt>Skipped files</dt>
          <dd>{String(summary.skippedFiles)}</dd>
        </div>
        <div>
          <dt>Errors</dt>
          <dd>{String(summary.errors.length)}</dd>
        </div>
      </dl>
      {summary.errors.length > 0 && (
        <ul className={cx("errorList")}>
          {summary.errors.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Triggers a filesystem scan and adoption run via `POST /api/v1/manage/library/scan`. */
export function LibraryScanCard() {
  const user = useUser();
  const scan = useMutation({
    mutationFn: () =>
      writeApi({
        actorId: user.id,
        path: "/manage/library/scan",
        body: {},
        schema: LibraryScanSummarySchema,
      }),
    onSuccess: async () =>
      queryClient.invalidateQueries({ queryKey: ["manage-system"] }),
  });

  return (
    <Panel
      title="Library scan"
      description="Walk /data/movies and /data/tv to adopt existing video files into Media and refresh file metadata."
    >
      <div className={cx("actionRow")}>
        <Button
          variant="primary"
          busy={scan.isPending}
          onClick={() => {
            scan.mutate();
          }}
        >
          {scan.isPending ? "Scanning library files…" : "Scan library files"}
        </Button>
      </div>
      {scan.error !== null && (
        <Callout tone="danger">
          Library scan failed. {scan.error.message}
        </Callout>
      )}
      {scan.data !== undefined && <ScanResult summary={scan.data} />}
    </Panel>
  );
}
