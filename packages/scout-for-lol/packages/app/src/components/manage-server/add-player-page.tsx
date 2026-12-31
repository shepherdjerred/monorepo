import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useQuery } from "@tanstack/react-query";
import { useHref, useNavigate } from "react-router";
import { channelAvailabilityForQuery } from "#src/components/channel-select-support.tsx";
import {
  FriendlyPage,
  FriendlyPageLoading,
} from "#src/components/friendly-page.tsx";
import { AddPlayerForm } from "#src/components/manage-server/add-player-form.tsx";
import { useGuildSubscriptions } from "#src/hooks/use-guild-subscriptions.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** The "Add a player" page of one server. */
export function AddPlayerPage(props: {
  guildId: DiscordGuildId;
  /** The channel the form was opened from. */
  initialChannelId: DiscordChannelId | undefined;
}) {
  const { guildId, initialChannelId } = props;
  const navigate = useNavigate();
  const { perms } = usePermissions(guildId);
  const trpc = useTRPC();
  const guildsQuery = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const canReadSubs = perms.can("subscriptions", "read");
  const data = useGuildSubscriptions(guildId, canReadSubs);
  const serverPath = `/g/${guildId}`;
  const from =
    initialChannelId === undefined
      ? serverPath
      : `${serverPath}/channels/${initialChannelId}`;
  const serverHref = useHref(serverPath);
  // Wait for the channels Scout uses, so the form starts on one of them.
  if (guildsQuery.isPending || (canReadSubs && data.query.isPending)) {
    return <FriendlyPageLoading />;
  }
  const subscriptions = data.query.data?.pages.flatMap((p) => p.items) ?? [];
  const name =
    guildsQuery.data?.find((guild) => guild.id === guildId)?.name ?? "Server";

  return (
    <FriendlyPage>
      <div className="mx-auto grid w-full max-w-[720px] min-w-0 gap-7">
        <PageTitle
          title="Add a player"
          back={{
            label: name,
            href: serverHref,
            onClick: (event) => {
              event.preventDefault();
              void navigate(serverPath);
            },
          }}
        />
        <AddPlayerForm
          guildId={guildId}
          channels={data.channelsQuery.data ?? []}
          channelAvailability={channelAvailabilityForQuery(data.channelsQuery)}
          onRetryChannels={() => void data.channelsQuery.refetch()}
          usedChannelIds={
            new Set(subscriptions.map((subscription) => subscription.channelId))
          }
          initialChannelId={initialChannelId}
          cancelTo={from}
          onAdded={(alias) => {
            void navigate(
              perms.can("players", "read")
                ? `${serverPath}/players/${encodeURIComponent(alias)}`
                : from,
            );
          }}
        />
      </div>
    </FriendlyPage>
  );
}
