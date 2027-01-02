import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { ReportView } from "#src/components/report/report-view.tsx";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useReportParams } from "#src/lib/routes/route-params.ts";

export function ReportDetail() {
  const { guildId, reportId } = useReportParams();
  const trpc = useTRPC();
  const query = useQuery(trpc.report.get.queryOptions({ guildId, reportId }));
  const channels = useQuery(trpc.guild.listChannels.queryOptions({ guildId }));
  const reportValue = Loaded.fromQuery(query, ["report.get"]);

  return (
    <LoadingBlock
      values={{ detail: reportValue }}
      fallback={<FriendlyPageLoading />}
      renderError={(errors) => (
        <FriendlyPageUnavailable
          id="report-h"
          title="Report"
          lead={Loaded.messageOf(errors[0].error)}
          onRetry={() => void query.refetch()}
        />
      )}
    >
      {({ detail }, meta) => (
        <>
          <StaleState errors={meta.errors} />
          <ReportView
            key={reportId}
            guildId={guildId}
            reportId={reportId}
            report={detail.report}
            runs={detail.runs}
            channels={channels.data}
          />
        </>
      )}
    </LoadingBlock>
  );
}
