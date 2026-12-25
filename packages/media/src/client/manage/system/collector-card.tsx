import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  CollectorActivationResultSchema,
  type PlaybackCollectorStatus,
} from "#shared/system/contract.ts";
import { queryClient, writeApi } from "#client/api.ts";
import { dateLabel } from "#client/components.tsx";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Badge, Callout } from "#client/ui/feedback.tsx";
import { Panel } from "#client/ui/panel.tsx";
import styles from "./system.module.css";

const cx = classNames(styles);

function gapReason(collector: PlaybackCollectorStatus): string {
  switch (collector.gap) {
    case "stale":
      return "No playback check has finished recently.";
    case "rejected":
      return `Plex is reporting sessions that cannot be matched to one viewer, last on ${dateLabel(collector.rejectedAt)} (${String(collector.rejectedSessions)} in total).`;
    case "resumed":
      return "Playback checks were interrupted, and anything watched then was not recorded.";
    case null:
      return "";
  }
}

/** Why removals for lost interest wait, and until when. */
function WaitingRemovals({
  collector,
}: {
  collector: PlaybackCollectorStatus;
}) {
  if (!collector.active || collector.gap === null) return null;
  return (
    <Callout tone="warn">
      {gapReason(collector)}{" "}
      {collector.heldUntil === null
        ? "Removals for lost interest wait until seven days after checks resume."
        : `Removals for lost interest wait until ${dateLabel(collector.heldUntil)}, or longer if this happens again.`}
    </Callout>
  );
}

/** Watch History collector status, activation control, and operator quick links. */
export function CollectorCard({
  collector,
  activeDownloadCount,
  openIssueCount,
}: {
  collector: PlaybackCollectorStatus;
  activeDownloadCount: number;
  openIssueCount: number;
}) {
  const user = useUser();
  const activate = useMutation({
    mutationFn: () =>
      writeApi({
        actorId: user.id,
        path: "/manage/watch-history/activate-collector",
        body: {},
        schema: CollectorActivationResultSchema,
      }),
    onSuccess: async () =>
      queryClient.invalidateQueries({ queryKey: ["manage-system"] }),
  });

  const isActive = collector.active || activate.data !== undefined;
  const startedAt =
    activate.data?.collectionStartedAt ?? collector.collectionStartedAt;

  return (
    <Panel
      title="Watch history collector"
      description="Tracks live Plex playback completions and keeps watch summaries up to date."
    >
      <div className={cx("statusRow")}>
        <Badge tone={isActive ? "ok" : "warn"}>
          {isActive ? "Active" : "Not activated"}
        </Badge>
        <p className={cx("meta")}>
          {startedAt === null
            ? "Playback collection has not been activated yet."
            : `Active since ${dateLabel(startedAt)}.`}
          {collector.observedAt !== null &&
            ` Last observed ${dateLabel(collector.observedAt)}.`}
        </p>
      </div>
      <div className={cx("actionRow")}>
        <Button
          variant={isActive ? "quiet" : "primary"}
          busy={activate.isPending}
          onClick={() => {
            activate.mutate();
          }}
        >
          {activate.isPending ? "Activating…" : "Activate playback collector"}
        </Button>
      </div>
      <WaitingRemovals collector={collector} />
      {activate.data !== undefined && (
        <Callout tone="ok">
          Playback collector is active (version {String(activate.data.version)}
          ).
        </Callout>
      )}
      {activate.error !== null && (
        <Callout tone="danger">
          Could not activate playback collector. {activate.error.message}
        </Callout>
      )}
      <div className={cx("quickLinks")} aria-label="Operations shortcuts">
        <Link className={cx("quickLink")} to="/manage/downloads">
          Active downloads
          <Badge tone={activeDownloadCount > 0 ? "warn" : "neutral"}>
            {String(activeDownloadCount)}
          </Badge>
        </Link>
        <Link className={cx("quickLink")} to="/manage/issues">
          Open issues
          <Badge tone={openIssueCount > 0 ? "warn" : "neutral"}>
            {String(openIssueCount)}
          </Badge>
        </Link>
      </div>
    </Panel>
  );
}
