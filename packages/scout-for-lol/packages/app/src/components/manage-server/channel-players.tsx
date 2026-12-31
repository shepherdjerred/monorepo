import type { DiscordGuildId } from "@scout-for-lol/data";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { useHref, useNavigate } from "react-router";
import {
  ChangeMenu,
  type SubscriptionChange,
} from "#src/components/manage-server/change-menu.tsx";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import {
  gamesLabel,
  type ManagedSubscription,
} from "#src/lib/server/manage.ts";

function PlayerRow(props: {
  guildId: DiscordGuildId;
  subscription: ManagedSubscription;
  viewerId: string | undefined;
  change: SubscriptionChange<ManagedSubscription>;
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
        <ChangeMenu
          subject={alias}
          confirmRemove={`Remove "${alias}" from this channel?`}
          subscription={subscription}
          change={props.change}
        />
      }
    />
  );
}

export function ChannelPlayers(props: {
  guildId: DiscordGuildId;
  subscriptions: readonly ManagedSubscription[];
  viewerId: string | undefined;
  change: SubscriptionChange<ManagedSubscription>;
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
