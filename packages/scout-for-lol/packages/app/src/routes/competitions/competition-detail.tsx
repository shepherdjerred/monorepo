import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useQuery } from "@tanstack/react-query";
import { CompetitionView } from "#src/components/competition/competition-view.tsx";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { useCompetitionParams } from "#src/lib/routes/route-params.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

export function CompetitionDetail() {
  const { guildId, competitionId } = useCompetitionParams();
  const trpc = useTRPC();
  const query = useQuery(
    trpc.competition.get.queryOptions({ guildId, competitionId }),
  );
  const competitionValue = Loaded.fromQuery(query, ["competition.get"]);

  return (
    <LoadingBlock
      values={{ competition: competitionValue }}
      fallback={<FriendlyPageLoading />}
      renderError={(errors) => (
        <FriendlyPageUnavailable
          id="competition-h"
          title="Competition"
          lead={Loaded.messageOf(errors[0].error)}
          onRetry={() => void query.refetch()}
        />
      )}
    >
      {({ competition }, meta) => (
        <>
          <StaleState errors={meta.errors} />
          <CompetitionView guildId={guildId} competition={competition} />
        </>
      )}
    </LoadingBlock>
  );
}
