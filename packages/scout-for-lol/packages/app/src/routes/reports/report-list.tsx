import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { ReportListView } from "#src/components/report/report-list-view.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useGuildParams } from "#src/lib/routes/route-params.ts";

export function ReportList() {
  const { guildId } = useGuildParams();
  const trpc = useTRPC();
  const { perms } = usePermissions(guildId);
  const query = useQuery(
    trpc.report.list.queryOptions(
      { guildId },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const channels = useQuery(trpc.guild.listChannels.queryOptions({ guildId }));
  const guilds = useQuery(trpc.guild.listManageable.queryOptions());
  const reportsValue = Loaded.fromQuery(query, ["report.list"]);

  return (
    <LoadingBlock
      values={{ reports: reportsValue }}
      fallback={<FriendlyPageLoading />}
      renderError={(errors) => (
        <FriendlyPageUnavailable
          id="reports-h"
          title="Reports"
          lead={Loaded.messageOf(errors[0].error)}
          onRetry={() => void query.refetch()}
        />
      )}
    >
      {({ reports }, meta) => (
        <>
          <StaleState errors={meta.errors} />
          <ReportListView
            guildId={guildId}
            serverName={
              guilds.data?.find((guild) => guild.id === guildId)?.name
            }
            reports={reports}
            channels={channels.data}
            canCreate={perms.can("reports", "create")}
          />
        </>
      )}
    </LoadingBlock>
  );
}
