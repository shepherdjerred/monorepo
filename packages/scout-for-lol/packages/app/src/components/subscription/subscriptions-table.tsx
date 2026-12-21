import type {
  DiscordChannelId,
  DiscordGuildId,
  SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import { Link } from "react-router";
import { AlertTriangle, MoreHorizontal } from "lucide-react";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scout-for-lol/design-system/components/table";
import { summarizeFilters } from "#src/components/subscription/subscription-filter-fields.tsx";

type Channel = { id: string; name: string };

export type GuildPermissionErrorItem = {
  id: number;
  channelId: DiscordChannelId;
  consecutiveErrorCount: number;
};

export type SubscriptionTableItem = {
  subscriptionId: number;
  channelId: DiscordChannelId;
  filters: SubscriptionFilterSpec | null;
  isMuted: boolean;
  player: {
    alias: string;
    accounts: {
      alias: string;
      region: string;
      riotGameName: string | null;
      riotTagLine: string | null;
    }[];
  };
};

function accountLabel(account: {
  alias: string;
  region: string;
  riotGameName: string | null;
  riotTagLine: string | null;
}): string {
  const name =
    account.riotGameName === null
      ? account.alias
      : `${account.riotGameName}#${account.riotTagLine ?? ""}`;
  return `${name} (${account.region})`;
}

function channelDisplayName(channels: Channel[], channelId: string): string {
  const channel = channels.find((candidate) => candidate.id === channelId);
  return channel === undefined ? `channel ${channelId}` : `#${channel.name}`;
}

export function SubscriptionPermissionErrorsBanner(props: {
  errors: GuildPermissionErrorItem[];
  channels: Channel[];
  canUpdate: boolean;
  onMoveFeeds: (fromChannelId: DiscordChannelId) => void;
}) {
  if (props.errors.length === 0) return null;
  return (
    <div role="alert" className="space-y-2">
      {props.errors.map((permError) => (
        <div
          key={permError.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-scout-warning/50 bg-scout-surface p-3 text-sm"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0 text-scout-warning"
              aria-hidden="true"
            />
            <p className="text-scout-ink">
              Scout cannot post in{" "}
              <span className="font-medium">
                {channelDisplayName(props.channels, permError.channelId)}
              </span>{" "}
              ({permError.consecutiveErrorCount.toString()} failed{" "}
              {permError.consecutiveErrorCount === 1
                ? "delivery"
                : "deliveries"}
              ) — grant Send Messages or move feeds to another channel.
            </p>
          </div>
          {props.canUpdate && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-haspopup="dialog"
              onClick={() => {
                props.onMoveFeeds(permError.channelId);
              }}
            >
              Move feeds
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export function SubscriptionsTable(props: {
  guildId: DiscordGuildId;
  subscriptions: SubscriptionTableItem[];
  channels: Channel[];
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  mutePending: boolean;
  removePending: boolean;
  onEditFilters: (sub: SubscriptionTableItem) => void;
  onMove: (sub: SubscriptionTableItem) => void;
  onToggleMute: (sub: SubscriptionTableItem) => void;
  onAddChannel: (sub: SubscriptionTableItem) => void;
  onRemove: (sub: SubscriptionTableItem) => void;
}) {
  return (
    <>
      <p className="mb-2 text-xs text-scout-subtle md:hidden">
        Swipe or scroll horizontally to see all columns.
      </p>
      <div className="rounded-md border border-border">
        <Table className="min-w-[48rem]">
          <caption className="sr-only">
            Subscriptions: tracked players and the channels their match reports
            post to
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead>Alias</TableHead>
              <TableHead>Accounts</TableHead>
              <TableHead>Channel</TableHead>
              <TableHead>Filters</TableHead>
              <TableHead className="w-1">
                {/* Named for assistive tech rather than left empty: axe flags a
                header cell with no accessible text (empty-table-header). */}
                <span className="scout-sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.subscriptions.map((sub) => {
              const channel = props.channels.find(
                (c) => c.id === sub.channelId,
              );
              const filterText = summarizeFilters(sub.filters);
              return (
                <TableRow key={sub.subscriptionId}>
                  <TableCell className="font-medium">
                    <Link
                      className="underline"
                      to={`/g/${props.guildId}/players/${encodeURIComponent(sub.player.alias)}`}
                    >
                      {sub.player.alias}
                    </Link>
                  </TableCell>
                  <TableCell className="cursor-default text-scout-subtle">
                    {sub.player.accounts
                      .map((account) => accountLabel(account))
                      .join(", ")}
                  </TableCell>
                  <TableCell className="cursor-default text-scout-subtle">
                    {channel === undefined ? sub.channelId : `#${channel.name}`}
                  </TableCell>
                  <TableCell className="cursor-default text-scout-subtle">
                    <span>
                      {filterText}
                      {sub.isMuted ? " · Muted" : ""}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      {props.canUpdate && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-haspopup="dialog"
                          onClick={() => {
                            props.onEditFilters(sub);
                          }}
                        >
                          Edit filters
                        </Button>
                      )}
                      {(props.canUpdate ||
                        props.canCreate ||
                        props.canDelete) && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Actions for ${sub.player.alias}`}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {props.canUpdate && (
                              <>
                                <DropdownMenuItem
                                  onSelect={() => {
                                    props.onMove(sub);
                                  }}
                                >
                                  Move to another channel
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={props.mutePending}
                                  onSelect={() => {
                                    props.onToggleMute(sub);
                                  }}
                                >
                                  {sub.isMuted ? "Unmute" : "Mute"}
                                </DropdownMenuItem>
                              </>
                            )}
                            {props.canCreate && (
                              <DropdownMenuItem
                                onSelect={() => {
                                  props.onAddChannel(sub);
                                }}
                              >
                                Add channel
                              </DropdownMenuItem>
                            )}
                            {props.canDelete && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled={props.removePending}
                                  className="text-scout-danger focus:text-scout-danger"
                                  onSelect={() => {
                                    if (
                                      !globalThis.confirm(
                                        `Remove "${sub.player.alias}" from this channel?`,
                                      )
                                    ) {
                                      return;
                                    }
                                    props.onRemove(sub);
                                  }}
                                >
                                  Remove
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
