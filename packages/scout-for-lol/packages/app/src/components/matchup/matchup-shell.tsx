import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { EmptyState } from "@scout-for-lol/design-system/layout";
import type { ReactNode } from "react";
import { Link } from "react-router";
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
    <EmptyState>
      <h2 className="m-0 font-display text-2xl font-bold">
        This matchup could not be loaded
      </h2>
      <button
        type="button"
        className={chipVariants({ variant: "default" })}
        onClick={props.onRetry}
      >
        Retry
      </button>
    </EmptyState>
  );
}

/** A champion the game does not have. */
export function MatchupGone() {
  return (
    <MatchupShell>
      <EmptyState>
        <h1 className="m-0 font-display text-2xl font-bold">
          This matchup is not available
        </h1>
        <Link to="/players" className={chipVariants({ variant: "default" })}>
          Players
        </Link>
      </EmptyState>
    </MatchupShell>
  );
}
