import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { FailureState, MissingState } from "#src/components/page-notices.tsx";
import { ServerLinks } from "#src/components/server/server-links.tsx";
import { DelayedLoadingState } from "#src/components/chrome/section-skeleton.tsx";
import type { ServerLink } from "#src/lib/server/my-servers.ts";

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
      <FailureState
        title="This server could not be loaded"
        onRetry={props.onRetry}
        also={<ServerLinks links={props.links} inline />}
      />
    </ServerShell>
  );
}

/** A server the viewer is not in, or that does not exist. */
export function ServerGone() {
  return (
    <ServerShell>
      <MissingState
        title="This server is not available"
        actions={
          <Link to="/players" className={chipVariants({ variant: "default" })}>
            Friends
          </Link>
        }
      />
    </ServerShell>
  );
}
