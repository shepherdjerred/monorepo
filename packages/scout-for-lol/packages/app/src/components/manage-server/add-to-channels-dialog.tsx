import {
  DiscordChannelIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { MultiSelect } from "@scout-for-lol/design-system/components/forms/multi-select";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Dialog } from "@scout-for-lol/design-system/components/overlays/dialog";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { SemanticDialogForm } from "#src/components/dialog-form.tsx";
import { useInvalidateSubscriptions } from "#src/hooks/servers/use-guild-subscriptions.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  channelAddLines,
  channelGroups,
  pendingPairs,
  type ChannelAddResult,
  type PickerChannel,
} from "#src/lib/server/manage.ts";

export type AddToChannelsProps = {
  guildId: DiscordGuildId;
  channels: readonly (PickerChannel & { id: DiscordChannelId })[];
  channelsLoading: boolean;
  /** Channels Scout already posts in: offered first. */
  usedChannelIds: ReadonlySet<string>;
  /** Followed players who can be picked, by name. */
  players: readonly string[];
  initialPlayers?: readonly string[];
  initialChannels?: readonly string[];
  onClose: () => void;
  /** Every pick took. */
  onDone: (message: string) => void;
  /** A way to the add-player form, for someone Scout does not follow yet. */
  onAddSomeoneNew?: () => void;
};

/**
 * Put followed players into one or more channels. There is one request per
 * player and channel, so a partial failure says which ones took.
 */
export function AddToChannelsDialog(props: AddToChannelsProps) {
  const trpc = useTRPC();
  const formElement = useRef<HTMLFormElement>(null);
  const invalidate = useInvalidateSubscriptions();
  const [players, setPlayers] = useState<string[]>([
    ...(props.initialPlayers ?? []),
  ]);
  const [channelIds, setChannelIds] = useState<string[]>([
    ...(props.initialChannels ?? []),
  ]);
  const [results, setResults] = useState<ChannelAddResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const addChannel = useMutation(
    trpc.subscription.addChannel.mutationOptions({
      meta: analyticsMeta("subscription_channel_added"),
    }),
  );

  const addOne = async (
    alias: string,
    channelId: DiscordChannelId,
  ): Promise<ChannelAddResult> => {
    try {
      const result = await addChannel.mutateAsync({
        guildId: props.guildId,
        alias,
        channelId,
      });
      if (result.kind === "added") {
        return { channelId, alias, outcome: "added" };
      }
      return result.kind === "already-subscribed"
        ? { channelId, alias, outcome: "already" }
        : {
            channelId,
            alias,
            outcome: "failed",
            reason: "player not found",
          };
    } catch (error_) {
      return {
        channelId,
        alias,
        outcome: "failed",
        reason: error_ instanceof Error ? error_.message : String(error_),
      };
    }
  };

  const submit = async () => {
    if (players.length === 0 || channelIds.length === 0) {
      setError("Pick a player and a channel.");
      return;
    }
    setError(null);
    setPending(true);
    const picked = channelIds.map((id) => DiscordChannelIdSchema.parse(id));
    const todo = pendingPairs(picked, players, results);
    // What took on an earlier try stays listed and is not sent again.
    const next = results.filter(
      (result) =>
        result.outcome !== "failed" &&
        picked.includes(result.channelId) &&
        players.includes(result.alias),
    );
    for (const { channelId, alias } of todo) {
      next.push(await addOne(alias, channelId));
    }
    setPending(false);
    void invalidate();
    if (next.every((result) => result.outcome !== "failed")) {
      props.onDone(
        channelAddLines(next, props.channels)
          .map((line) => line.text)
          .join(". "),
      );
      return;
    }
    setResults(next);
  };

  const lines = channelAddLines(results, props.channels);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SemanticDialogForm
        formRef={formElement}
        dialogClassName="scout-friendly"
        title="Add to channels"
        description="Match reports for the players you pick."
        pending={pending}
        pendingStatus="Adding to channels…"
        error={error}
        submitLabel={
          results.some((result) => result.outcome === "failed")
            ? "Try again"
            : "Add"
        }
        pendingLabel="Adding…"
        onSubmit={submit}
        onCancel={props.onClose}
        fieldsetClassName="m-0 grid gap-4 border-0 p-0"
      >
        <MultiSelect
          label="Players"
          placeholder="Pick players"
          groups={[
            {
              options: props.players.map((alias) => ({
                value: alias,
                label: alias,
              })),
            },
          ]}
          value={players}
          onValueChange={setPlayers}
        />
        <MultiSelect
          label="Channels"
          placeholder="Pick channels"
          groups={channelGroups(props.channels, props.usedChannelIds)}
          isLoading={props.channelsLoading}
          value={channelIds}
          onValueChange={setChannelIds}
        />
        {props.onAddSomeoneNew === undefined ? null : (
          <button
            type="button"
            className={`${chipVariants({ variant: "ghost" })} justify-self-start`}
            onClick={props.onAddSomeoneNew}
          >
            Add someone new
          </button>
        )}
        {lines.length === 0 ? null : (
          <ul className="m-0 grid list-none gap-1 p-0" role="status">
            {lines.map((line) => (
              <li
                key={line.channelId}
                className={
                  line.failed ? "text-scout-danger" : "text-scout-subtle"
                }
              >
                {line.text}
              </li>
            ))}
          </ul>
        )}
      </SemanticDialogForm>
    </Dialog>
  );
}
