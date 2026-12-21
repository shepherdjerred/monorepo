import type {
  DiscordGuildId,
  DiscordChannelId,
  ReportId,
} from "@scout-for-lol/data";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { channelLabel } from "#src/lib/format/format.ts";
import { useDebugMode } from "#src/hooks/use-debug-mode.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useReportParams } from "#src/lib/routes/route-params.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import { Badge } from "@scout-for-lol/design-system/components/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@scout-for-lol/design-system/components/card";
import { ReportRunHistory } from "#src/components/report/report-run-history.tsx";
import { ReportQueryViewer } from "#src/components/report/report-query-viewer.tsx";
import { ReportTimeControls } from "#src/components/report/report-time-controls.tsx";
import { ReportQueryPreview } from "#src/components/report/report-query-preview.tsx";

type ReportRow = {
  description: string | null;
  channelId: DiscordChannelId;
  cronExpression: string;
  scheduleTimezone: string;
  isEnabled: boolean;
  queryText: string;
  sourceCompetitionId: number | null;
};

function ReportHeaderActions(props: {
  guildId: DiscordGuildId;
  reportId: ReportId;
  title: string;
  systemManaged: boolean;
  canEdit: boolean;
  canRun: boolean;
  canDelete: boolean;
  onRun: () => void;
  runPending: boolean;
  onDelete: () => void;
  deletePending: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline" size="sm">
        <Link to={`/g/${props.guildId}/reports`}>Back</Link>
      </Button>
      <Button asChild variant="outline" size="sm">
        <Link to="/explore">Edit in Explore</Link>
      </Button>
      {!props.systemManaged && props.canEdit && (
        <Button asChild variant="outline" size="sm">
          <Link
            to={`/g/${props.guildId}/reports/${props.reportId.toString()}/edit`}
          >
            Edit
          </Link>
        </Button>
      )}
      {props.canRun && (
        <Button
          type="button"
          size="sm"
          disabled={props.runPending}
          onClick={props.onRun}
        >
          {props.runPending ? "Running…" : "Run now"}
        </Button>
      )}
      {!props.systemManaged && props.canDelete && (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={props.deletePending}
          onClick={props.onDelete}
        >
          Delete
        </Button>
      )}
    </div>
  );
}

function ReportDefinitionCards(props: {
  guildId: DiscordGuildId;
  report: ReportRow;
  channels: { id: DiscordChannelId; name: string }[] | undefined;
  showQuery: boolean;
}) {
  const { guildId, report, channels, showQuery } = props;
  const definitionCard = (
    <Card>
      <CardHeader>
        <CardTitle>Definition</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {report.description !== null && (
          <p className="text-scout-subtle">{report.description}</p>
        )}
        <p>
          <span className="text-scout-subtle">Channel:</span>{" "}
          {channelLabel(channels, report.channelId)}
        </p>
        <p>
          <span className="text-scout-subtle">Schedule:</span>{" "}
          <span className="font-mono text-xs">{report.cronExpression}</span> ·{" "}
          {report.scheduleTimezone} ·{" "}
          {report.isEnabled ? "enabled" : "disabled"}
        </p>
        {report.sourceCompetitionId !== null && (
          <Link
            className="text-sm underline"
            to={`/g/${guildId}/competitions/${report.sourceCompetitionId.toString()}`}
          >
            View source competition
          </Link>
        )}
      </CardContent>
    </Card>
  );

  if (!showQuery) {
    return definitionCard;
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {definitionCard}

      <Card>
        <CardHeader>
          <CardTitle>Query</CardTitle>
        </CardHeader>
        <CardContent>
          <ReportQueryViewer queryText={report.queryText} />
        </CardContent>
      </Card>
    </div>
  );
}

function ReportExploration(props: {
  guildId: DiscordGuildId;
  reportId: ReportId;
  title: string;
  report: Pick<ReportRow, "queryText" | "sourceCompetitionId">;
  canEdit: boolean;
}) {
  const [queryText, setQueryText] = useState(props.report.queryText);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Explore over time</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-scout-subtle">
          These controls run an ephemeral preview. The saved report is
          unchanged.
        </p>
        <ReportTimeControls queryText={queryText} onChange={setQueryText} />
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setQueryText(props.report.queryText);
            }}
          >
            Reset
          </Button>
          {props.canEdit && (
            <Button asChild type="button" variant="outline">
              <Link
                to={`/g/${props.guildId}/reports/${props.reportId.toString()}/edit`}
              >
                Apply through editor
              </Link>
            </Button>
          )}
        </div>
        <ReportQueryPreview
          guildId={props.guildId}
          queryText={queryText}
          title={`${props.title} exploration`}
          sourceCompetitionId={props.report.sourceCompetitionId}
        />
      </CardContent>
    </Card>
  );
}

export function ReportDetail() {
  const { guildId, reportId } = useReportParams();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { perms } = usePermissions(guildId);
  const debugEnabled = useDebugMode();

  const getKey = trpc.report.get.queryKey({ guildId, reportId });
  const reportValue = Loaded.fromQuery(
    useQuery(trpc.report.get.queryOptions({ guildId, reportId })),
    ["report.get"],
  );
  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions({ guildId }),
  );
  const runMutation = useMutation(
    trpc.report.run.mutationOptions({
      meta: analyticsMeta("report_run"),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: getKey });
      },
    }),
  );
  const deleteMutation = useMutation(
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
    <LoadingBlock values={{ detail: reportValue }}>
      {({ detail }, meta) => {
        const report = detail.report;
        const runs = detail.runs;
        const systemManaged = report.isSystemManaged;
        return (
          <>
            <StaleState errors={meta.errors} />
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <h2 className="text-xl font-semibold tracking-tight">
                    {report.title}
                  </h2>
                  {systemManaged && <Badge variant="outline">System</Badge>}
                </div>
                <ReportHeaderActions
                  guildId={guildId}
                  reportId={reportId}
                  title={report.title}
                  systemManaged={systemManaged}
                  canEdit={perms.can("reports", "update")}
                  canRun={perms.can("reports", "run")}
                  canDelete={perms.can("reports", "delete")}
                  onRun={() => {
                    runMutation.mutate({ guildId, reportId });
                  }}
                  runPending={runMutation.isPending}
                  onDelete={() => {
                    if (!globalThis.confirm(`Delete "${report.title}"?`)) {
                      return;
                    }
                    deleteMutation.mutate({ guildId, reportId });
                  }}
                  deletePending={deleteMutation.isPending}
                />
              </div>

              {runMutation.error && (
                <p className="text-sm text-scout-danger">
                  {runMutation.error.message}
                </p>
              )}
              {deleteMutation.error && (
                <p className="text-sm text-scout-danger">
                  {deleteMutation.error.message}
                </p>
              )}

              <ReportDefinitionCards
                guildId={guildId}
                report={report}
                channels={channelsQuery.data}
                showQuery={debugEnabled}
              />
              {perms.can("reports", "run") && (
                <ReportExploration
                  guildId={guildId}
                  reportId={reportId}
                  title={report.title}
                  report={report}
                  canEdit={!systemManaged && perms.can("reports", "update")}
                />
              )}
              <ReportRunHistory
                guildId={guildId}
                reportId={reportId}
                runs={runs}
              />
            </div>
          </>
        );
      }}
    </LoadingBlock>
  );
}
