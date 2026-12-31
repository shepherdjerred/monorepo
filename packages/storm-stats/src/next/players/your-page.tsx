import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useForumViewer } from "@shepherdjerred/storm-stats/web/forum.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";

/**
 * A way to your own page: straight there when your forum account is linked to
 * your Minecraft account, and how to link them when it isn't.
 */
export function YourPage(): ReactNode {
  const viewer = useForumViewer();
  if (viewer.isPending) return null;
  // A reply that is being checked again must not keep naming the last account.
  const player =
    viewer.isError || viewer.isFetching || !viewer.data.viewer
      ? null
      : (viewer.data.linkedPlayer ?? null);
  if (player !== null) {
    const path = `/player/${player.uuid}`;
    return (
      <Panel flush variant="minor" title="Your page">
        <ul className="playersList">
          <li>
            <SiteLink href={path}>
              My stats · {displayPlayerName(player.name, player.uuid)}
            </SiteLink>
          </li>
          <li>
            <SiteLink href={`${path}?tab=friends`}>My friends</SiteLink>
          </li>
          <li>
            <SiteLink href={`${path}?tab=connection`}>My connection</SiteLink>
          </li>
        </ul>
      </Panel>
    );
  }
  return (
    <Panel flush variant="minor" title="Your page">
      <details className="playersFind">
        <summary>Find me</summary>
        {viewer.isError ? (
          <p>
            We couldn’t check your forum account.{" "}
            <button
              type="button"
              className="statsButton"
              onClick={() => {
                void viewer.refetch();
              }}
            >
              Try again
            </button>
          </p>
        ) : null}
        <p>
          Search the list for your Minecraft name. To see your friends and
          connection history, sign in on the{" "}
          <a href="https://ts-mc.net/">forums</a>, choose <b>Link Minecraft</b>{" "}
          in your account menu, then type <code>/forum link &lt;code&gt;</code>{" "}
          in game.
        </p>
      </details>
    </Panel>
  );
}
