import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { FailureState, MissingState } from "#src/components/page-notices.tsx";
import { DelayedLoadingState } from "#src/components/chrome/section-skeleton.tsx";

/** The column the Matchup page sits in. */
export function MatchupShell(props: { children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1128px] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      {props.children}
    </div>
  );
}

export function MatchupLoading() {
  return <DelayedLoadingState />;
}

/** The matchup could not be read: say so, and offer the retry. */
export function MatchupUnavailable(props: { onRetry: () => void }) {
  return (
    <FailureState
      level={2}
      title="This matchup could not be loaded"
      onRetry={props.onRetry}
    />
  );
}

/** A champion the game does not have. */
export function MatchupGone() {
  return (
    <MatchupShell>
      <MissingState
        title="This matchup is not available"
        actions={
          <Link to="/players" className={chipVariants({ variant: "default" })}>
            Players
          </Link>
        }
      />
    </MatchupShell>
  );
}
