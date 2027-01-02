import { ReportIdSchema, type DiscordGuildId } from "@scout-for-lol/data";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SwitchRow } from "@scout-for-lol/design-system/domain/rows/switch-row";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChartColumn } from "lucide-react";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";

export type Report = RouterOutputs["report"]["list"][number];

export function useReports(guildId: DiscordGuildId, enabled: boolean) {
  const trpc = useTRPC();
  return useQuery(
    trpc.report.list.queryOptions(
      { guildId },
      { enabled, staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
}

/** Reports as rows with their on/off switch. */
export function ReportSwitches(props: {
  guildId: DiscordGuildId;
  reports: readonly Report[];
  detail: (report: Report) => string;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { perms } = usePermissions(props.guildId);
  const setEnabled = useMutation(
    trpc.report.setEnabled.mutationOptions({
      meta: analyticsMeta("report_enabled_toggled"),
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.queryKey({ guildId: props.guildId }),
        });
      },
    }),
  );
  return (
    <RowList aria-label="Reports">
      {props.reports.map((report) => (
        <SwitchRow
          key={report.id}
          leading={
            <RowIcon>
              <ChartColumn size={20} />
            </RowIcon>
          }
          label={
            <span className="[overflow-wrap:anywhere]">{report.title}</span>
          }
          detail={props.detail(report)}
          checked={report.isEnabled}
          disabled={
            report.isSystemManaged ||
            !perms.can("reports", "update") ||
            setEnabled.isPending
          }
          onCheckedChange={(isEnabled) => {
            setEnabled.mutate({
              guildId: props.guildId,
              reportId: ReportIdSchema.parse(report.id),
              isEnabled,
            });
          }}
          {...(setEnabled.isError && setEnabled.variables.reportId === report.id
            ? { error: setEnabled.error.message }
            : {})}
        />
      ))}
    </RowList>
  );
}
