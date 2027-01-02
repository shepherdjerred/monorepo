import type {
  DiscordChannelId,
  DiscordGuildId,
  ReportId,
  VisualizationSnapshot,
} from "@scout-for-lol/data";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { Switch } from "@scout-for-lol/design-system/components/forms/switch";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Hash } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  SECTION_HEADING,
  TWO_COLUMNS,
} from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { ReportQueryPreview } from "#src/components/report/report-query-preview.tsx";
import { ReportQueryViewer } from "#src/components/report/report-query-viewer.tsx";
import { ReportRunHistory } from "#src/components/report/report-run-history.tsx";
import { ReportTimeControls } from "#src/components/report/report-time-controls.tsx";
import { useDebugMode } from "#src/hooks/use-debug-mode.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useRouteLink } from "#src/hooks/use-route-link.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { channelLabel } from "#src/lib/format/format.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { repeatsTitle } from "#src/lib/reports/report-words.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { scheduleIn } from "#src/lib/competitions/when.ts";

type Report = {
  title: string;
  description: string | null;
  channelId: DiscordChannelId;
  cronExpression: string;
  scheduleTimezone: string;
  isEnabled: boolean;
  isSystemManaged: boolean;
  queryText: string;
  sourceCompetitionId: number | null;
};

type Run = Parameters<typeof ReportRunHistory>[0]["runs"][number] & {
  visualization: VisualizationSnapshot | null;
};

type ViewProps = {
  guildId: DiscordGuildId;
  reportId: ReportId;
  report: Report;
  runs: Run[];
  channels: { id: DiscordChannelId; name: string }[] | undefined;
};

/** The line under the title: a description that adds something, and whose. */
function titleFacts(report: Report): string {
  const { description, title } = report;
  return [
    ...(description === null || repeatsTitle(description, title)
      ? []
      : [description]),
    ...(report.isSystemManaged ? ["Made by Scout"] : []),
  ].join(" · ");
}

/** One report: what it last said, where it posts and what can be done. */
export function ReportView(props: ViewProps) {
  const { guildId, reportId, report } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const link = useRouteLink();
  const debug = useDebugMode();
  const channel = channelLabel(props.channels, report.channelId);
  const { perms } = usePermissions(guildId);
  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: trpc.report.get.queryKey({ guildId, reportId }),
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.report.list.pathKey(),
    });
  };
  const run = useMutation(
    trpc.report.run.mutationOptions({
      meta: analyticsMeta("report_run"),
      onSuccess: invalidate,
    }),
  );
  const setEnabled = useMutation(
    trpc.report.setEnabled.mutationOptions({
      meta: analyticsMeta("report_enabled_toggled"),
      onSuccess: invalidate,
    }),
  );
  const editable = !report.isSystemManaged && perms.can("reports", "update");
  const failure = run.error ?? setEnabled.error;
  const facts = titleFacts(report);

  return (
    <FriendlyPage>
      <PageTitle
        title={report.title}
        facts={facts === "" ? undefined : facts}
        back={{ label: "Reports", ...link(`/g/${guildId}/reports`) }}
        actions={
          <>
            {editable ? (
              <Link
                to={`/g/${guildId}/reports/${reportId.toString()}/edit`}
                className={chipVariants({ variant: "ghost" })}
              >
                Edit
              </Link>
            ) : null}
            {perms.can("reports", "run") ? (
              <Chip
                variant="go"
                disabled={run.isPending}
                onClick={() => {
                  run.mutate({ guildId, reportId });
                }}
              >
                {run.isPending ? "Posting…" : "Post it now"}
              </Chip>
            ) : null}
          </>
        }
      />
      {failure === null ? null : (
        <p role="alert" className="m-0 text-scout-danger">
          {failure.message}
        </p>
      )}
      <div className={TWO_COLUMNS}>
        <ReportRunHistory
          reportId={reportId}
          runs={props.runs}
          channel={channel}
          debug={debug}
        />
        <div className="grid min-w-0 content-start gap-6">
          <section aria-labelledby="posts-h" className="grid gap-3">
            <h2 id="posts-h" className={SECTION_HEADING}>
              Posts
            </h2>
            <SentenceRow
              leading={
                <RowIcon>
                  <Hash size={20} />
                </RowIcon>
              }
              sentence={<b className="[overflow-wrap:anywhere]">{channel}</b>}
              detail={`${report.isEnabled ? "" : "Off · "}${scheduleIn(report.cronExpression, report.scheduleTimezone, browserTimezone())}`}
              trailing={
                <Switch
                  aria-label="Post on schedule"
                  // The switch is a hair under the smallest target otherwise.
                  className="min-h-6"
                  checked={report.isEnabled}
                  disabled={!editable || setEnabled.isPending}
                  onCheckedChange={(isEnabled) => {
                    setEnabled.mutate({ guildId, reportId, isEnabled });
                  }}
                />
              }
            />
          </section>
          <div className="grid gap-3">
            {perms.can("reports", "run") ? (
              <AnotherPeriod {...props} editable={editable} />
            ) : null}
            <HowWorkedOut guildId={guildId} report={report} debug={debug} />
            {!report.isSystemManaged && perms.can("reports", "delete") ? (
              <DeleteReport {...props} />
            ) : null}
          </div>
        </div>
      </div>
    </FriendlyPage>
  );
}

/** A preview over other dates. It never changes the saved report. */
function AnotherPeriod(props: ViewProps & { editable: boolean }) {
  const { report } = props;
  const [opened, setOpened] = useState(false);
  const [queryText, setQueryText] = useState(report.queryText);
  return (
    <Fold
      summary="Try another period"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      {opened ? (
        <div className="scout-friendly grid min-w-0 gap-4">
          <ReportTimeControls queryText={queryText} onChange={setQueryText} />
          <div className="flex flex-wrap gap-2">
            <Chip
              variant="ghost"
              onClick={() => {
                setQueryText(report.queryText);
              }}
            >
              Reset
            </Chip>
            {props.editable ? (
              <Link
                to={`/g/${props.guildId}/reports/${props.reportId.toString()}/edit`}
                className={chipVariants({ variant: "ghost" })}
              >
                Apply through editor
              </Link>
            ) : null}
          </div>
          <ReportQueryPreview
            guildId={props.guildId}
            queryText={queryText}
            title={`${report.title} exploration`}
            sourceCompetitionId={report.sourceCompetitionId}
          />
        </div>
      ) : null}
    </Fold>
  );
}

function HowWorkedOut(props: {
  guildId: DiscordGuildId;
  report: Report;
  debug: boolean;
}) {
  const { sourceCompetitionId, queryText } = props.report;
  return (
    <Fold summary="How it’s worked out">
      <div className="flex flex-wrap gap-2">
        <Link to="/explore" className={chipVariants({ variant: "ghost" })}>
          Edit in Explore
        </Link>
        {sourceCompetitionId === null ? null : (
          <Link
            to={`/g/${props.guildId}/competitions/${sourceCompetitionId.toString()}`}
            className={chipVariants({ variant: "ghost" })}
          >
            View source competition
          </Link>
        )}
      </div>
      {props.debug ? <ReportQueryViewer queryText={queryText} /> : null}
    </Fold>
  );
}

/** Deleting takes two presses: open it, then confirm. */
function DeleteReport(props: ViewProps) {
  const { guildId, reportId, report } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation(
    trpc.report.delete.mutationOptions({
      meta: analyticsMeta("report_deleted"),
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        void navigate(`/g/${guildId}/reports`);
      },
    }),
  );
  return (
    <Fold summary={<span className="text-scout-danger">Delete report</span>}>
      <p className="m-0 font-semibold [overflow-wrap:anywhere]">
        {report.title} and its history will be gone.
      </p>
      {remove.error === null ? null : (
        <p role="alert" className="m-0 text-scout-danger">
          {remove.error.message}
        </p>
      )}
      <Chip
        className="justify-self-start text-scout-danger"
        disabled={remove.isPending}
        onClick={() => {
          remove.mutate({ guildId, reportId });
        }}
      >
        {remove.isPending ? "Deleting…" : "Yes, delete it"}
      </Chip>
    </Fold>
  );
}
