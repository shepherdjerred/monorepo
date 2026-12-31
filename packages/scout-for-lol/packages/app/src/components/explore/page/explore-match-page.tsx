import type { ComponentProps } from "react";
import type { RiotMatchId } from "@scout-for-lol/data";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { MatchReview } from "#src/components/match/match-review.tsx";
import { queueName } from "#src/components/match-story/match-model.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import {
  matchFacts,
  matchLength,
  matchMapLabel,
} from "#src/lib/player/match-review.ts";

/** One game a chat linked to: what it was, then both teams and its timeline. */
export function ExploreMatchPage(props: {
  readonly matchId: RiotMatchId;
  readonly match: ComponentProps<typeof MatchReview>["match"] & {
    queue: string | null;
    gameCreationMs: number | null;
  };
}) {
  const { match } = props;
  const explore = useSpaLink("/explore");
  const facts = matchFacts(match);
  return (
    <div className="neutral-lines">
      <FriendlyPage>
        <PageTitle
          back={{ label: "Explore", ...explore }}
          title={queueName(match.queue)}
          facts={[
            facts.when,
            matchLength(match.gameDurationSeconds),
            facts.patch,
            matchMapLabel(match.mapId),
          ]
            .filter((fact) => fact !== "")
            .join(" · ")}
        />
        <MatchReview
          source={{ kind: "explore" }}
          matchId={props.matchId}
          match={match}
        />
      </FriendlyPage>
    </div>
  );
}
