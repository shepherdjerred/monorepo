import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import {
  Card,
  CardHeader,
  CardTitle,
} from "@scout-for-lol/design-system/components/card";
import { MatchReview } from "#src/components/match/match-review.tsx";
import {
  matchFacts,
  matchMapLabel,
  matchQueueLabel,
} from "#src/lib/player/match-review.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import { useExploreMatchParams } from "#src/lib/routes/route-params.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

function duration(seconds: number): string {
  return `${Math.floor(seconds / 60).toString()}m ${(seconds % 60).toString()}s`;
}

export function ExploreMatch() {
  const { matchId } = useExploreMatchParams();
  const trpc = useTRPC();
  const detail = useQuery(trpc.exploreMatch.detail.queryOptions({ matchId }));
  const value = Loaded.strict(Loaded.fromQuery(detail, ["explore.match"]));

  if (value.status === "loading") {
    return <PageShell>Loading match details…</PageShell>;
  }
  if (value.status === "error") {
    return (
      <PageShell>
        <Card>
          <CardHeader>
            <CardTitle>Match unavailable</CardTitle>
            <Button onClick={() => void detail.refetch()}>Retry</Button>
          </CardHeader>
        </Card>
      </PageShell>
    );
  }

  const match = value.data.match;
  const facts = matchFacts(match);
  return (
    <PageShell>
      <header>
        <p className="text-sm font-medium text-primary">Explore match</p>
        <h1 className="text-3xl font-semibold tracking-tight">
          {matchQueueLabel(match.queue)}
        </h1>
        <p className="mt-2 text-sm text-scout-subtle">
          {facts.when} · {duration(match.gameDurationSeconds)} · {facts.patch} ·{" "}
          {matchMapLabel(match.mapId)}
        </p>
      </header>
      <MatchReview
        source={{ kind: "explore" }}
        matchId={matchId}
        match={match}
      />
    </PageShell>
  );
}

function PageShell(props: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-7xl space-y-7 px-6 py-8 sm:px-8 sm:py-12">
      {props.children}
    </div>
  );
}
