import type { DiscordGuildId, DiscordChannelId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { ChartColumn } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { useRouteLink } from "#src/hooks/use-route-link.ts";
import { channelLabel } from "#src/lib/format/format.ts";
import { nextReportLine } from "#src/lib/reports/report-words.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { scheduleIn } from "#src/lib/competitions/when.ts";
import { plural } from "#src/lib/server/manage.ts";

export type ListedReport = {
  id: number;
  title: string;
  channelId: DiscordChannelId;
  cronExpression: string;
  scheduleTimezone: string;
  isEnabled: boolean;
  isSystemManaged: boolean;
  lastRunStatus: string | null;
};

type Channels = { id: DiscordChannelId; name: string }[] | undefined;

/** A server's reports: the ones that post, then the ones switched off. */
export function ReportListView(props: {
  guildId: DiscordGuildId;
  serverName: string | undefined;
  reports: ListedReport[];
  channels: Channels;
  canCreate: boolean;
}) {
  const [nowMs] = useState(() => Date.now());
  const on = props.reports.filter((report) => report.isEnabled);
  const off = props.reports.filter((report) => !report.isEnabled);
  return (
    <FriendlyPage>
      <PageTitle
        title={
          props.reports.length === 0
            ? "Reports"
            : plural(props.reports.length, "report")
        }
        facts={
          props.reports.length === 0
            ? "No reports yet."
            : nextReportLine(
                props.reports,
                nowMs,
                Intl.DateTimeFormat().resolvedOptions().timeZone,
              )
        }
        actions={
          props.canCreate ? <NewReport guildId={props.guildId} /> : undefined
        }
      />
      <ReportRows
        {...props}
        title={props.serverName ?? "This server"}
        reports={on}
      />
      <ReportRows {...props} title="Off" reports={off} />
    </FriendlyPage>
  );
}

function NewReport(props: { guildId: DiscordGuildId }) {
  return (
    <Link
      to={`/g/${props.guildId}/reports/new`}
      className={chipVariants({ variant: "go" })}
    >
      New report
    </Link>
  );
}

function ReportRows(props: {
  guildId: DiscordGuildId;
  title: string;
  reports: ListedReport[];
  channels: Channels;
}) {
  const headingId = useId();
  const link = useRouteLink();
  if (props.reports.length === 0) return null;
  return (
    <Panel asChild>
      <section aria-labelledby={headingId} className="grid min-w-0 gap-4">
        <h2 id={headingId} className={SECTION_HEADING}>
          {props.title}
        </h2>
        <RowList aria-labelledby={headingId}>
          {props.reports.map((report) => {
            const path = `/g/${props.guildId}/reports/${report.id.toString()}`;
            return (
              <SentenceRow
                key={report.id}
                leading={
                  <RowIcon>
                    <ChartColumn size={20} />
                  </RowIcon>
                }
                sentence={
                  <b className="[overflow-wrap:anywhere]">{report.title}</b>
                }
                detail={detail(report, props.channels)}
                {...link(path)}
                trailing={
                  <Link
                    to={path}
                    aria-label={`Open ${report.title}`}
                    data-focus-ring-container=""
                    className={chipVariants({ variant: "ghost" })}
                  >
                    Open
                  </Link>
                }
              />
            );
          })}
        </RowList>
      </section>
    </Panel>
  );
}

function detail(report: ListedReport, channels: Channels): string {
  return [
    `${scheduleIn(report.cronExpression, report.scheduleTimezone, browserTimezone())}, ${channelLabel(channels, report.channelId)}`,
    ...(report.isSystemManaged ? ["Made by Scout"] : []),
    ...(report.lastRunStatus === "FAILED" ? ["Last run failed"] : []),
  ].join(" · ");
}
