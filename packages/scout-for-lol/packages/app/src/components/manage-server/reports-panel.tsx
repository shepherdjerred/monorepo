import type { DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Link } from "react-router";
import {
  ManageSection,
  NothingYet,
  SectionPending,
} from "#src/components/manage-server/manage-section.tsx";
import {
  ReportSwitches,
  useReports,
} from "#src/components/manage-server/report-switches.tsx";
import { channelName, scheduleLabel } from "#src/lib/server/manage.ts";

const SHOWN = 3;

export function ReportsPanel(props: {
  guildId: DiscordGuildId;
  channels: readonly { id: string; name: string }[];
}) {
  const query = useReports(props.guildId, true);
  if (query.data === undefined) {
    return query.isError ? (
      <SectionPending
        state="error"
        title="Reports didn’t load"
        onRetry={() => void query.refetch()}
      />
    ) : (
      <SectionPending state="loading" />
    );
  }
  const reports = query.data;
  return (
    <ManageSection
      title="Reports"
      action={
        reports.length === 0 ? undefined : (
          <Link
            to={`/g/${props.guildId}/reports`}
            className={chipVariants({ variant: "ghost" })}
          >
            {reports.length > SHOWN
              ? `See all ${reports.length.toString()}`
              : "See all"}
          </Link>
        )
      }
    >
      {reports.length === 0 ? (
        <NothingYet>No reports yet.</NothingYet>
      ) : (
        <ReportSwitches
          guildId={props.guildId}
          reports={reports.slice(0, SHOWN)}
          detail={(report) =>
            `${scheduleLabel(report.cronExpression)} in ${channelName(props.channels, report.channelId)}`
          }
        />
      )}
    </ManageSection>
  );
}
