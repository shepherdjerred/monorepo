import { useMutation } from "@tanstack/react-query";
import {
  LibraryScanSummarySchema,
  type LibraryScanSummary,
} from "#shared/system/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout } from "#client/ui/feedback.tsx";
import { Panel } from "#client/ui/panel.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

const SKIP_REASONS: Record<string, string> = {
  missing_tmdb_id:
    "No single TMDB match. Add a {tmdb-<id>} tag to the folder and scan again.",
  unparseable_path: "The file name does not match a movie or episode.",
};

function FileList({
  label,
  files,
}: {
  label: string;
  files: { relativePath: string; detail: string }[];
}) {
  if (files.length === 0) return null;
  return (
    <ul className={cx("errorList")} aria-label={label}>
      {files.map(({ relativePath, detail }) => (
        <li key={relativePath}>
          {relativePath}: {detail}
        </li>
      ))}
    </ul>
  );
}

export function ScanResult({ summary }: { summary: LibraryScanSummary }) {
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
          <dt>Missing files</dt>
          <dd>{String(summary.removedFiles)}</dd>
        </div>
        <div>
          <dt>Skipped files</dt>
          <dd>{String(summary.skippedFiles.length)}</dd>
        </div>
        <div>
          <dt>Errors</dt>
          <dd>{String(summary.errors.length)}</dd>
        </div>
      </dl>
      <FileList
        label="Files with errors"
        files={summary.errors.map(({ relativePath, message }) => ({
          relativePath,
          detail: message,
        }))}
      />
      <FileList
        label="Skipped files"
        files={summary.skippedFiles.map(({ relativePath, reason }) => ({
          relativePath,
          detail: SKIP_REASONS[reason] ?? reason,
        }))}
      />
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
