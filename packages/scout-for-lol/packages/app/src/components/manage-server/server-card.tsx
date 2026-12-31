import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { FaceStack } from "@scout-for-lol/design-system/domain/rows/face-stack";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { Link } from "react-router";
import { NOTE, SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { useViewerDiscordId } from "#src/hooks/use-viewer-discord-id.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";
import { followedPlayers, plural } from "#src/lib/server/manage.ts";

export type ManageableGuild = RouterOutputs["guild"]["listManageable"][number];

/**
 * How much Scout follows in a server. Only shown when the whole list fits one
 * page, so the counts are never short.
 */
function ServerCounts(props: { guild: ManageableGuild }) {
  const trpc = useTRPC();
  const viewerId = useViewerDiscordId();
  const query = useQuery(
    trpc.subscription.list.queryOptions(
      { guildId: props.guild.id, limit: 100 },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  if (query.data === undefined || query.data.nextCursor !== null) return null;
  const players = followedPlayers(query.data.items);
  const channels = new Set(query.data.items.map((sub) => sub.channelId)).size;
  return (
    <>
      <p className="m-0 text-lg text-scout-subtle">
        {plural(players.length, "player")}, {plural(channels, "channel")}
      </p>
      <FaceStack
        max={6}
        people={players.map((player) => ({
          name: player.alias,
          you: player.discordId === viewerId,
        }))}
      />
    </>
  );
}

export function ServerCard(props: {
  guild: ManageableGuild;
  hasLadder: boolean;
}) {
  const { guild } = props;
  const id = useId();
  const readsSubscriptions = guild.permissions.some(
    (permission) =>
      permission.resource === "subscriptions" && permission.action === "read",
  );
  return (
    <Panel asChild>
      <article
        aria-labelledby={id}
        className="grid min-w-0 content-start gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2
            id={id}
            className={`${SECTION_HEADING} min-w-0 [overflow-wrap:anywhere]`}
          >
            {guild.name}
          </h2>
          {guild.isOwner ? <span className={NOTE}>Owner</span> : null}
        </div>
        {readsSubscriptions ? <ServerCounts guild={guild} /> : null}
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/g/${guild.id}`}
            className={chipVariants({ variant: "go" })}
          >
            Manage
          </Link>
          {props.hasLadder ? (
            <Link
              to={`/servers/${guild.id}`}
              className={chipVariants({ variant: "default" })}
            >
              See the ladder
            </Link>
          ) : null}
        </div>
      </article>
    </Panel>
  );
}
