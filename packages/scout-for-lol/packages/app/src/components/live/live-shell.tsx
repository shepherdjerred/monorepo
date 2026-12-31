import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { FailureState, MissingState } from "#src/components/page-notices.tsx";
import { DelayedLoadingState } from "#src/components/chrome/section-skeleton.tsx";

/** The column the Live pages sit in. */
export function LiveShell(props: { children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1128px] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      {props.children}
    </div>
  );
}

export function LiveLoading() {
  return (
    <LiveShell>
      <DelayedLoadingState />
    </LiveShell>
  );
}

/** The page could not be read: say so, and offer the retry. */
export function LiveUnavailable(props: { title: string; onRetry: () => void }) {
  return (
    <LiveShell>
      <FailureState
        title={props.title}
        onRetry={props.onRetry}
        also={
          <Link to="/players" className={chipVariants({ variant: "ghost" })}>
            Players
          </Link>
        }
      />
    </LiveShell>
  );
}

/** A game that is over, or that this viewer has no friend in. */
export function LiveGameGone() {
  return (
    <LiveShell>
      <MissingState
        title="This game is no longer available"
        actions={
          <>
            <Link to="/live" className={chipVariants({ variant: "default" })}>
              Live games
            </Link>
            <Link to="/players" className={chipVariants({ variant: "ghost" })}>
              Players
            </Link>
          </>
        }
      />
    </LiveShell>
  );
}
