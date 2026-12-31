import type {
  DiscordChannelId,
  DiscordGuildId,
  PermissionSet,
} from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useState } from "react";
import { useHref, useNavigate } from "react-router";
import { TWO_COLUMNS } from "#src/components/friendly-classes.ts";
import {
  FriendlyPage,
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { AddToChannelsDialog } from "#src/components/manage-server/add-to-channels-dialog.tsx";
import { ChannelPlayers } from "#src/components/manage-server/channel-players.tsx";
import {
  AlsoPostsHere,
  ChannelFolds,
  ChannelGames,
  useChannelExtras,
} from "#src/components/manage-server/channel-side.tsx";
import { ChangeNotice } from "#src/components/manage-server/manage-section.tsx";
import { PostingFailures } from "#src/components/manage-server/posting-failures.tsx";
import { MissingState } from "#src/components/page-notices.tsx";
import { AddSubscriptionDialogFromQuery } from "#src/components/subscription/add-subscription-dialog.tsx";
import { playerChange } from "#src/components/manage-server/player-change.ts";
import { useSubscriptionForms } from "#src/components/manage-server/use-subscription-forms.tsx";
import {
  useChangeNotice,
  useGuildSubscriptions,
  useInvalidateSubscriptions,
  useSubscriptionActions,
} from "#src/hooks/use-guild-subscriptions.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useStopChannel } from "#src/hooks/use-stop-channel.ts";
import { useViewerDiscordId } from "#src/hooks/use-viewer-discord-id.ts";
import {
  channelFacts,
  channelFilters,
  channelName,
  followedChannels,
  followedPlayers,
  gamesLabel,
  type ManagedSubscription,
} from "#src/lib/server/manage.ts";

function NoSuchChannel(props: { serverName: string; serverPath: string }) {
  const href = useHref(props.serverPath);
  const navigate = useNavigate();
  return (
    <FriendlyPage>
      <MissingState
        title="No such channel"
        actions={
          <a
            href={href}
            className={chipVariants({ variant: "default" })}
            onClick={(event) => {
              event.preventDefault();
              void navigate(props.serverPath);
            }}
          >
            {props.serverName}
          </a>
        }
      />
    </FriendlyPage>
  );
}

type AddDialog = "add-players" | "add-new" | undefined;

/** Which games post here, what else lands here, and the two larger changes. */
function ChannelSideColumn(props: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  here: readonly ManagedSubscription[];
  perms: PermissionSet;
  forms: ReturnType<typeof useSubscriptionForms>;
  stop: ReturnType<typeof useStopChannel>;
}) {
  const { guildId, channelId, here, perms, forms, stop } = props;
  const canUpdate = perms.can("subscriptions", "update");
  const filters = channelFilters(here);
  const extras = useChannelExtras({
    guildId,
    channelId,
    readReports: perms.can("reports", "read"),
    readCompetitions: perms.can("competitions", "read"),
  });
  return (
    <div className="grid min-w-0 gap-4">
      {here.length === 0 ? null : (
        <ChannelGames
          label={filters === "mixed" ? "Mixed" : gamesLabel(filters)}
          onChange={
            canUpdate
              ? () => {
                  forms.openFilters({
                    kind: "bulk",
                    channelId,
                    initial: filters === "mixed" ? null : filters,
                  });
                }
              : undefined
          }
        />
      )}
      <AlsoPostsHere guildId={guildId} extras={extras} />
      <ChannelFolds
        count={here.length}
        onMove={
          canUpdate
            ? () => {
                forms.openChannel({
                  kind: "bulk-move",
                  fromChannelId: channelId,
                });
              }
            : undefined
        }
        stop={
          perms.can("subscriptions", "delete")
            ? {
                pending: stop.pending,
                failures: stop.failures,
                onStop: () =>
                  void stop.stop(
                    here.map((sub) => sub.player.alias),
                    extras.reports.length + extras.competitions.length > 0,
                  ),
              }
            : undefined
        }
      />
    </div>
  );
}

/** Adding players the server already follows, or someone new. */
function ChannelAddDialogs(props: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  data: ReturnType<typeof useGuildSubscriptions>;
  all: readonly ManagedSubscription[];
  elsewhere: string[];
  open: AddDialog;
  onOpen: (open: AddDialog) => void;
  onDone: (message: string) => void;
  onAdded: () => void;
}) {
  const { guildId, channelId, data } = props;
  return (
    <>
      {props.open === "add-players" ? (
        <AddToChannelsDialog
          guildId={guildId}
          channels={data.channels}
          channelsLoading={data.channelsQuery.isPending}
          usedChannelIds={
            new Set(followedChannels(props.all, data.channels).map((c) => c.id))
          }
          players={props.elsewhere}
          initialChannels={[channelId]}
          onClose={() => {
            props.onOpen(undefined);
          }}
          onDone={props.onDone}
          onAddSomeoneNew={() => {
            props.onOpen("add-new");
          }}
        />
      ) : null}
      <AddSubscriptionDialogFromQuery
        guildId={guildId}
        channelsQuery={data.channelsQuery}
        initialChannelId={channelId}
        open={props.open === "add-new"}
        onOpenChange={(open) => {
          if (!open) props.onOpen(undefined);
        }}
        onAdded={props.onAdded}
      />
    </>
  );
}

/** One channel: who posts into it, which games, and what else lands there. */
export function ChannelView(props: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  serverName: string;
}) {
  const { guildId, channelId } = props;
  const serverPath = `/g/${guildId}`;
  const serverHref = useHref(serverPath);
  const navigate = useNavigate();
  const { perms } = usePermissions(guildId);
  const viewerId = useViewerDiscordId();
  const canCreate = perms.can("subscriptions", "create");
  const canUpdate = perms.can("subscriptions", "update");
  const canDelete = perms.can("subscriptions", "delete");
  const data = useGuildSubscriptions(guildId);
  const notice = useChangeNotice();
  const actions = useSubscriptionActions(guildId, notice);
  const invalidate = useInvalidateSubscriptions();
  const [dialog, setDialog] = useState<AddDialog>();
  const label = channelName(data.channels, channelId);
  const changed = (message: string) => {
    notice.done(message);
    setDialog(undefined);
    invalidate();
  };
  const forms = useSubscriptionForms({
    guildId,
    channels: data.channels,
    onDone: changed,
  });
  const stop = useStopChannel({
    guildId,
    channelId,
    channelLabel: label,
    onDone: notice.done,
  });

  if (data.query.data === undefined && data.query.isError) {
    return (
      <FriendlyPageUnavailable
        id="channel-unavailable"
        title="Unable to load subscriptions"
        lead="This channel could not be read."
        onRetry={() => void data.query.refetch()}
      />
    );
  }
  if (
    data.query.data === undefined ||
    !data.complete ||
    data.channelsQuery.isPending
  ) {
    return <FriendlyPageLoading />;
  }

  const all = data.query.data.pages.flatMap((page) => page.items);
  const here = all.filter((sub) => sub.channelId === channelId);
  const known =
    here.length > 0 ||
    data.channels.some((channel) => channel.id === channelId);
  if (!known) {
    return (
      <NoSuchChannel serverName={props.serverName} serverPath={serverPath} />
    );
  }

  const elsewhere = followedPlayers(all)
    .map((player) => player.alias)
    .filter((alias) => !here.some((sub) => sub.player.alias === alias));

  return (
    <FriendlyPage>
      <PageTitle
        title={<span className="[overflow-wrap:anywhere]">{label}</span>}
        facts={channelFacts(here)}
        back={{
          label: props.serverName,
          href: serverHref,
          onClick: (event) => {
            event.preventDefault();
            void navigate(serverPath);
          },
        }}
        {...(canCreate
          ? {
              actions: (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className={chipVariants({ variant: "go" })}
                  onClick={() => {
                    setDialog(
                      elsewhere.length === 0 ? "add-new" : "add-players",
                    );
                  }}
                >
                  Add players
                </button>
              ),
            }
          : {})}
      />
      <PostingFailures
        failures={data.permissionErrors.filter(
          (failure) => failure.channelId === channelId,
        )}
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
      <div className={TWO_COLUMNS}>
        <ChannelPlayers
          guildId={guildId}
          subscriptions={here}
          viewerId={viewerId}
          change={playerChange({
            guildId,
            channelId,
            permissions: { canCreate, canUpdate, canDelete },
            actions,
            forms,
          })}
        />
        <ChannelSideColumn
          guildId={guildId}
          channelId={channelId}
          here={here}
          perms={perms}
          forms={forms}
          stop={stop}
        />
      </div>
      <ChannelAddDialogs
        guildId={guildId}
        channelId={channelId}
        data={data}
        all={all}
        elsewhere={elsewhere}
        open={dialog}
        onOpen={setDialog}
        onDone={changed}
        onAdded={() => {
          invalidate();
          setDialog(undefined);
        }}
      />
      {forms.dialogs}
    </FriendlyPage>
  );
}
