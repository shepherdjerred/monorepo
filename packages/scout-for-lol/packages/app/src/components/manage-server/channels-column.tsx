import type { DiscordGuildId } from "@scout-for-lol/data";
import { LoadMore } from "#src/components/chrome/load-more.tsx";
import { ChannelsPanel } from "#src/components/manage-server/channels-panel.tsx";
import { SectionPending } from "#src/components/manage-server/manage-section.tsx";
import type { useGuildSubscriptions } from "#src/hooks/use-guild-subscriptions.ts";
import { followedChannels } from "#src/lib/server/manage.ts";

/** The channels panel in whichever state the subscription list is in. */
export function ChannelsColumn(props: {
  guildId: DiscordGuildId;
  data: ReturnType<typeof useGuildSubscriptions>;
  viewerId: string | undefined;
  onAddChannel: (() => void) | undefined;
  everyChannel: Parameters<typeof ChannelsPanel>[0]["everyChannel"] | undefined;
}) {
  const { query, channels } = props.data;
  if (query.data === undefined) {
    return query.isError ? (
      <SectionPending
        state="error"
        title="Unable to load subscriptions"
        onRetry={() => void query.refetch()}
      />
    ) : (
      <SectionPending state="loading" />
    );
  }
  return (
    <>
      <ChannelsPanel
        guildId={props.guildId}
        channels={followedChannels(
          query.data.pages.flatMap((page) => page.items),
          channels,
        )}
        viewerId={props.viewerId}
        onAddChannel={props.onAddChannel}
        {...(props.everyChannel === undefined
          ? {}
          : { everyChannel: props.everyChannel })}
      />
      <LoadMore
        hasNextPage={query.isFetchNextPageError}
        isFetchingNextPage={query.isFetchingNextPage}
        onLoadMore={() => {
          void query.fetchNextPage();
        }}
      />
    </>
  );
}
