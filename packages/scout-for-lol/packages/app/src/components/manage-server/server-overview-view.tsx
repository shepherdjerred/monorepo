import type { DiscordGuildId, PermissionSet } from "@scout-for-lol/data";
import { useEveryPlayer } from "#src/components/manage-server/use-every-player.ts";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useState } from "react";
import { useNavigate } from "react-router";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { TWO_COLUMNS } from "#src/components/friendly-classes.ts";
import { AddToChannelsDialog } from "#src/components/manage-server/add-to-channels-dialog.tsx";
import { CompetitionsPanel } from "#src/components/manage-server/competitions-panel.tsx";
import {
  ChangeNotice,
  SectionPending,
} from "#src/components/manage-server/manage-section.tsx";
import { OverviewSide } from "#src/components/manage-server/overview-side.tsx";
import { PostingFailures } from "#src/components/manage-server/posting-failures.tsx";
import { ReportsPanel } from "#src/components/manage-server/reports-panel.tsx";
import { ServerManageHero } from "#src/components/manage-server/server-manage-hero.tsx";
import { ChannelsColumn } from "#src/components/manage-server/channels-column.tsx";
import { useSubscriptionForms } from "#src/components/manage-server/use-subscription-forms.tsx";
import {
  useChangeNotice,
  useGuildSubscriptions,
  useInvalidateSubscriptions,
  useSubscriptionActions,
} from "#src/hooks/servers/use-guild-subscriptions.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useViewerDiscordId } from "#src/hooks/servers/use-viewer-discord-id.ts";
import {
  followedChannels,
  followedPlayers,
  followingLine,
} from "#src/lib/server/manage.ts";

export type ManagedServer = {
  name: string;
  /** The viewer's name when the server is theirs. */
  ownerName: string | undefined;
  /** Other parts of the server that have no panel of their own here. */
  more: readonly { to: string; label: string }[];
};

/** One column when the viewer may see nothing that belongs in the second. */
function columnsFor(perms: PermissionSet): string {
  return perms.can("players", "read") ||
    perms.can("roles", "read") ||
    perms.can("audit", "read")
    ? TWO_COLUMNS
    : "grid gap-7";
}

/** Why the list on show is old, when it is. */
function staleErrors(
  subscriptions: ReturnType<typeof useGuildSubscriptions>["subscriptions"],
) {
  return subscriptions.status === "degraded" ? subscriptions.errors : [];
}

/** Everything one server has set up, each part shown if the viewer may read it. */
export function ServerOverviewView(props: {
  guildId: DiscordGuildId;
  server: ManagedServer;
}) {
  const { guildId, server } = props;
  const navigate = useNavigate();
  const { perms, access } = usePermissions(guildId);
  const viewerId = useViewerDiscordId();
  const everyPlayer = useEveryPlayer(guildId, perms.can("players", "read"));
  const canReadSubs = perms.can("subscriptions", "read");
  const canCreate = perms.can("subscriptions", "create");
  const canUpdate = perms.can("subscriptions", "update");
  const data = useGuildSubscriptions(guildId, canReadSubs);
  const notice = useChangeNotice();
  const actions = useSubscriptionActions(guildId, notice);
  const invalidate = useInvalidateSubscriptions();
  const [addingChannel, setAddingChannel] = useState(false);
  const subscriptions = data.query.data ?? [];
  const channels = followedChannels(subscriptions, data.channels);
  const players = followedPlayers(subscriptions);
  const sourceChannelIds = channels.map((channel) => channel.id);
  const changed = (message: string) => {
    notice.done(message);
    setAddingChannel(false);
    void invalidate();
  };
  const forms = useSubscriptionForms({
    guildId,
    channels: data.channels,
    onDone: changed,
  });
  const everyChannel = canUpdate
    ? {
        pending: actions.excludeAram.pending,
        onExcludeAram: actions.excludeAram.run,
        onSetFilters: () => {
          forms.openFilters({ kind: "bulk" });
        },
        onMove: () => {
          forms.openChannel({ kind: "bulk-move", sourceChannelIds });
        },
      }
    : undefined;

  return (
    <FriendlyPage>
      <ServerManageHero
        guildId={guildId}
        name={server.name}
        line={
          canReadSubs &&
          data.query.data !== undefined &&
          everyPlayer.data !== undefined
            ? followingLine(everyPlayer.data.length, subscriptions)
            : undefined
        }
        onAddPlayer={
          canCreate
            ? () => {
                void navigate(`/g/${guildId}/add-player`);
              }
            : undefined
        }
        canCreateReport={perms.can("reports", "create")}
        canCreateCompetition={perms.can("competitions", "create")}
      />
      <PostingFailures
        failures={data.permissionErrors}
        channels={data.channels}
        onUseAnother={
          canUpdate
            ? (fromChannelId) => {
                forms.openChannel({ kind: "bulk-move", fromChannelId });
              }
            : undefined
        }
      />
      <ChangeNotice message={notice.message} error={notice.error} />
      <StaleState errors={staleErrors(data.subscriptions)} />
      {access.status === "loading" ? <SectionPending state="loading" /> : null}
      <div className={columnsFor(perms)}>
        <div className="grid min-w-0 gap-7">
          {canReadSubs ? (
            <ChannelsColumn
              guildId={guildId}
              data={data}
              viewerId={viewerId}
              onAddChannel={
                canCreate && players.length > 0
                  ? () => {
                      setAddingChannel(true);
                    }
                  : undefined
              }
              everyChannel={everyChannel}
            />
          ) : null}
          {perms.can("competitions", "read") ? (
            <CompetitionsPanel guildId={guildId} />
          ) : null}
          {perms.can("reports", "read") ? (
            <ReportsPanel guildId={guildId} channels={data.channels} />
          ) : null}
        </div>
        <OverviewSide
          guildId={guildId}
          perms={perms}
          viewerId={viewerId}
          ownerName={server.ownerName}
          more={server.more}
        />
      </div>
      {addingChannel ? (
        <AddToChannelsDialog
          guildId={guildId}
          channels={data.channels}
          channelsLoading={data.channelsQuery.isPending}
          usedChannelIds={new Set(sourceChannelIds)}
          players={players.map((player) => player.alias)}
          onClose={() => {
            setAddingChannel(false);
          }}
          onDone={changed}
        />
      ) : null}
      {forms.dialogs}
    </FriendlyPage>
  );
}
