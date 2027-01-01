import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { PageLoading } from "@scout-for-lol/design-system/domain/profile/page-states";
import { ExploreMatchPage } from "#src/components/explore/page/explore-match-page.tsx";
import {
  FriendlyPage,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { useExploreMatchParams } from "#src/lib/routes/route-params.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

export function ExploreMatch() {
  const { matchId } = useExploreMatchParams();
  const trpc = useTRPC();
  const detail = useQuery(trpc.exploreMatch.detail.queryOptions({ matchId }));
  const value = Loaded.strict(Loaded.fromQuery(detail, ["explore.match"]));

  if (value.status === "loading") {
    return (
      <FriendlyPage>
        <PageLoading label="Loading the match" />
      </FriendlyPage>
    );
  }
  if (value.status === "error") {
    return (
      <FriendlyPageUnavailable
        id="explore-match-unavailable"
        title="Match unavailable"
        lead="This match could not be loaded."
        onRetry={() => void detail.refetch()}
      />
    );
  }
  return <ExploreMatchPage matchId={matchId} match={value.data.match} />;
}
