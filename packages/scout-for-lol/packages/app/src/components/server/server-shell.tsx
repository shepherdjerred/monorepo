import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { EmptyState } from "@scout-for-lol/design-system/layout";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ServerLinks } from "#src/components/server/server-links.tsx";
import type { ServerLink } from "#src/lib/server/my-servers.ts";
import { DelayedLoadingState } from "#src/components/chrome/section-skeleton.tsx";

/** The column the Server page sits in. */
export function ServerShell(props: { children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1128px] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      {props.children}
    </div>
  );
}

export function ServerLoading() {
  return (
    <ServerShell>
      <DelayedLoadingState />
    </ServerShell>
  );
}

/** The page could not be read: say so, and offer the retry. */
export function ServerUnavailable(props: {
  onRetry: () => void;
  links: readonly ServerLink[];
}) {
  return (
    <ServerShell>
      <EmptyState>
        <h1 className="m-0 font-display text-2xl font-bold">
          This server could not be loaded
        </h1>
        <button
          type="button"
          className={chipVariants({ variant: "default" })}
          onClick={props.onRetry}
        >
          Retry
        </button>
        <ServerLinks links={props.links} />
      </EmptyState>
    </ServerShell>
  );
}

/** A server the viewer is not in, or that does not exist. */
export function ServerGone() {
  return (
    <ServerShell>
      <EmptyState>
        <h1 className="m-0 font-display text-2xl font-bold">
          This server is not available
        </h1>
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/players" className={chipVariants({ variant: "default" })}>
            Friends
          </Link>
        </div>
      </EmptyState>
    </ServerShell>
  );
}
