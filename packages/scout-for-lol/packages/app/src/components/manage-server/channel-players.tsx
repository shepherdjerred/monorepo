import type { DiscordGuildId } from "@scout-for-lol/data";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { useHref, useNavigate } from "react-router";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import {
  gamesLabel,
  type ManagedSubscription,
} from "#src/lib/server/manage.ts";

export type PlayerChange = {
  onEditFilters?: (subscription: ManagedSubscription) => void;
  onMove?: (subscription: ManagedSubscription) => void;
  onToggleMute?: (subscription: ManagedSubscription) => void;
  onAddChannel?: (subscription: ManagedSubscription) => void;
  onRemove?: (subscription: ManagedSubscription) => void;
  mutePending: boolean;
  removePending: boolean;
};

function ChangeMenu(props: {
  subscription: ManagedSubscription;
  change: PlayerChange;
}) {
  const { subscription, change } = props;
  const { alias } = subscription.player;
  const { onEditFilters, onMove, onToggleMute, onAddChannel, onRemove } =
    change;
  if (
    onEditFilters === undefined &&
    onAddChannel === undefined &&
    onRemove === undefined
  ) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Change ${alias}`}
          className={chipVariants({ variant: "ghost" })}
        >
          Change
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onEditFilters === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onEditFilters(subscription);
            }}
          >
            Edit filters
          </DropdownMenuItem>
        )}
        {onMove === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onMove(subscription);
            }}
          >
            Move to another channel
          </DropdownMenuItem>
        )}
        {onToggleMute === undefined ? null : (
          <DropdownMenuItem
            disabled={change.mutePending}
            onSelect={() => {
              onToggleMute(subscription);
            }}
          >
            {subscription.isMuted ? "Unmute" : "Mute"}
          </DropdownMenuItem>
        )}
        {onAddChannel === undefined ? null : (
          <DropdownMenuItem
            onSelect={() => {
              onAddChannel(subscription);
            }}
          >
            Add channel
          </DropdownMenuItem>
        )}
        {onRemove === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={change.removePending}
              className="text-scout-danger focus:text-scout-danger"
              onSelect={() => {
                if (
                  globalThis.confirm(`Remove "${alias}" from this channel?`)
                ) {
                  onRemove(subscription);
                }
              }}
            >
              Remove
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PlayerRow(props: {
  guildId: DiscordGuildId;
  subscription: ManagedSubscription;
  viewerId: string | undefined;
  change: PlayerChange;
}) {
  const { subscription } = props;
  const { alias, discordId } = subscription.player;
  const to = `/g/${props.guildId}/players/${encodeURIComponent(alias)}`;
  const href = useHref(to);
  const navigate = useNavigate();
  return (
    <SentenceRow
      // A phone has no room to spare beside the name.
      className="max-sm:gap-3 max-sm:px-0"
      leading={
        <PersonInitial name={alias} you={discordId === props.viewerId} />
      }
      sentence={<b className="[overflow-wrap:anywhere]">{alias}</b>}
      detail={subscription.isMuted ? "Muted" : gamesLabel(subscription.filters)}
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        void navigate(to);
      }}
      trailing={
        <ChangeMenu subscription={subscription} change={props.change} />
      }
    />
  );
}

export function ChannelPlayers(props: {
  guildId: DiscordGuildId;
  subscriptions: readonly ManagedSubscription[];
  viewerId: string | undefined;
  change: PlayerChange;
}) {
  return (
    <ManageSection title="Players">
      {props.subscriptions.length === 0 ? (
        <NothingYet>Nobody posts here.</NothingYet>
      ) : (
        <RowList aria-label="Players">
          {props.subscriptions.map((subscription) => (
            <PlayerRow
              key={subscription.subscriptionId}
              guildId={props.guildId}
              subscription={subscription}
              viewerId={props.viewerId}
              change={props.change}
            />
          ))}
        </RowList>
      )}
    </ManageSection>
  );
}
