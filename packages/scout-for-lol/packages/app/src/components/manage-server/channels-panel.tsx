import type { DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Fold } from "@scout-for-lol/design-system/components/surfaces/fold";
import { FaceStack } from "@scout-for-lol/design-system/domain/rows/face-stack";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { Hash } from "lucide-react";
import { useHref, useNavigate } from "react-router";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import {
  channelFilters,
  gamesLabel,
  plural,
  type ManagedChannel,
  type ManagedSubscription,
} from "#src/lib/server/manage.ts";

function channelDetail(subscriptions: readonly ManagedSubscription[]): string {
  const count = plural(subscriptions.length, "player");
  const filters = channelFilters(subscriptions);
  return filters === "mixed"
    ? count
    : `${count}, ${gamesLabel(filters).toLowerCase()}`;
}

function ChannelRow(props: {
  to: string;
  channel: ManagedChannel<ManagedSubscription>;
  viewerId: string | undefined;
}) {
  const href = useHref(props.to);
  const navigate = useNavigate();
  const { subscriptions, label } = props.channel;
  const faces = (
    <FaceStack
      max={3}
      people={subscriptions.map((subscription) => ({
        name: subscription.player.alias,
        you: subscription.player.discordId === props.viewerId,
      }))}
    />
  );
  return (
    <SentenceRow
      leading={
        <RowIcon>
          <Hash size={20} />
        </RowIcon>
      }
      sentence={<b className="[overflow-wrap:anywhere]">{label}</b>}
      detail={
        <>
          <span className="block">{channelDetail(subscriptions)}</span>
          {/* On a phone the name gets the width; the faces go under it. */}
          <span className="mt-1 block sm:hidden">{faces}</span>
        </>
      }
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        void navigate(props.to);
      }}
      trailing={<span className="max-sm:hidden">{faces}</span>}
    />
  );
}

export function ChannelsPanel(props: {
  guildId: DiscordGuildId;
  channels: ManagedChannel<ManagedSubscription>[];
  viewerId: string | undefined;
  onAddChannel: (() => void) | undefined;
  /** Changes across every channel at once; omit without update access. */
  everyChannel?: {
    pending: boolean;
    onExcludeAram: () => void;
    onSetFilters: () => void;
    onMove: () => void;
  };
}) {
  const every = props.everyChannel;
  return (
    <ManageSection
      title="Channels"
      action={
        props.onAddChannel === undefined ? undefined : (
          <button
            type="button"
            aria-haspopup="dialog"
            className={chipVariants({ variant: "ghost" })}
            onClick={props.onAddChannel}
          >
            Add a channel
          </button>
        )
      }
    >
      {props.channels.length === 0 ? (
        <NothingYet>No channels yet.</NothingYet>
      ) : (
        <RowList aria-label="Channels">
          {props.channels.map((channel) => (
            <ChannelRow
              key={channel.id}
              to={`/g/${props.guildId}/channels/${channel.id}`}
              channel={channel}
              viewerId={props.viewerId}
            />
          ))}
        </RowList>
      )}
      {every === undefined || props.channels.length === 0 ? null : (
        <Fold summary="Every channel at once">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={chipVariants({ variant: "default" })}
              disabled={every.pending}
              onClick={every.onExcludeAram}
            >
              {every.pending ? "Updating…" : "Exclude ARAM for all"}
            </button>
            <button
              type="button"
              aria-haspopup="dialog"
              className={chipVariants({ variant: "default" })}
              onClick={every.onSetFilters}
            >
              Set games for a channel
            </button>
            <button
              type="button"
              aria-haspopup="dialog"
              className={chipVariants({ variant: "default" })}
              onClick={every.onMove}
            >
              Move channel
            </button>
          </div>
        </Fold>
      )}
    </ManageSection>
  );
}
