import type { DiscordGuildId } from "@scout-for-lol/data";
import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { type RouterOutputs, useTRPC } from "#src/lib/query/trpc.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { Dialog } from "@scout-for-lol/design-system/components/overlays/dialog";
import {
  Field,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { SemanticDialogForm } from "#src/components/dialog-form.tsx";
import {
  focusFirstInvalid,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { SubscriptionChannelFormSchema } from "#src/lib/form-schemas.ts";

type Channel = { id: string; name: string };

export type SubscriptionChannelAction =
  | { kind: "add-channel"; alias: string }
  | { kind: "move"; alias: string; fromChannelId: string }
  | {
      kind: "bulk-move";
      fromChannelId?: string;
      sourceChannelIds?: string[];
    };

type Props = {
  guildId: DiscordGuildId;
  channels: Channel[];
  action: SubscriptionChannelAction | null;
  onOpenChange: (open: boolean) => void;
  onDone: (message: string) => void;
};

function channelLabel(channels: Channel[], channelId: string): string {
  const channel = channels.find((candidate) => candidate.id === channelId);
  return channel === undefined ? `channel ${channelId}` : `#${channel.name}`;
}

export function SubscriptionChannelDialog(props: Props) {
  if (props.action === null) return null;
  const actionKey =
    props.action.kind === "move"
      ? `move:${props.action.alias}:${props.action.fromChannelId}`
      : props.action.kind === "bulk-move"
        ? `bulk-move:${props.action.fromChannelId ?? "all"}`
        : `add-channel:${props.action.alias}`;
  return (
    <SubscriptionChannelDialogContent
      key={actionKey}
      {...props}
      action={props.action}
    />
  );
}

type ContentProps = Omit<Props, "action"> & {
  action: SubscriptionChannelAction;
};

function fixedSourceChannelId(
  action: SubscriptionChannelAction,
): string | undefined {
  if (action.kind === "move") return action.fromChannelId;
  return action.kind === "bulk-move" ? action.fromChannelId : undefined;
}

function resolveInitialChannel(
  channels: Channel[],
  fixedFromChannelId: string | undefined,
): string {
  if (fixedFromChannelId === undefined) {
    return channels[0]?.id ?? "";
  }
  return (
    channels.find((channel) => channel.id !== fixedFromChannelId)?.id ?? ""
  );
}

function bulkMoveSuccessMessage(
  dest: string,
  result: { movedCount: number; deduplicatedCount: number },
): string {
  if (result.movedCount === 0 && result.deduplicatedCount === 0) {
    return `No subscriptions needed to move to ${dest}.`;
  }
  const plural = result.movedCount === 1 ? "" : "s";
  const movedPart = `Moved ${result.movedCount.toString()} subscription${plural} to ${dest}`;
  const dedupPart =
    result.deduplicatedCount > 0
      ? ` (${result.deduplicatedCount.toString()} already in ${dest})`
      : "";
  return `${movedPart}${dedupPart}.`;
}

function dialogCopy(
  action: SubscriptionChannelAction,
  channels: Channel[],
): {
  title: string;
  description: string;
  targetLabel: string;
  submitLabel: string;
  pendingLabel: string;
} {
  if (action.kind === "bulk-move") {
    return {
      title: "Move feeds to another channel",
      description:
        action.fromChannelId === undefined
          ? "Move all subscriptions (or every subscription from one channel) to a different channel."
          : `Move every subscription currently posting to ${channelLabel(channels, action.fromChannelId)}.`,
      targetLabel: "Destination channel",
      submitLabel: "Move feeds",
      pendingLabel: "Moving...",
    };
  }
  if (action.kind === "move") {
    return {
      title: "Move subscription",
      description: `Move "${action.alias}" from ${channelLabel(channels, action.fromChannelId)}.`,
      targetLabel: "Destination channel",
      submitLabel: "Save",
      pendingLabel: "Saving...",
    };
  }
  return {
    title: "Add channel",
    description: `Subscribe "${action.alias}" in another channel.`,
    targetLabel: "Channel",
    submitLabel: "Save",
    pendingLabel: "Saving...",
  };
}

function addChannelResultError(
  result: RouterOutputs["subscription"]["addChannel"],
  channels: Channel[],
): string | null {
  switch (result.kind) {
    case "added":
      return null;
    case "player-not-found":
      return "Player not found.";
    case "already-subscribed":
      return `Already subscribed in ${channelLabel(channels, result.channelId)}.`;
    case "internal-error":
      return result.message;
  }
}

function moveResultError(
  result: RouterOutputs["subscription"]["move"],
): string | null {
  switch (result.kind) {
    case "moved":
      return null;
    case "player-not-found":
      return "Player not found.";
    case "not-subscribed-in-from-channel":
      return "Player is not subscribed in the source channel.";
    case "already-subscribed-in-to-channel":
      return "Player is already subscribed in the destination channel.";
    case "same-channel":
      return "Choose a different destination channel.";
    case "internal-error":
      return result.message;
  }
}

function SubscriptionChannelDialogContent(props: ContentProps) {
  const trpc = useTRPC();
  const action = props.action;
  const fixedFromChannelId = fixedSourceChannelId(action);
  const [selectedFromChannelId, setSelectedFromChannelId] = useState(
    fixedFromChannelId ?? "",
  );
  const initialChannel = resolveInitialChannel(
    props.channels,
    fixedFromChannelId,
  );
  const formElement = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);

  const addChannelMutation = useMutation(
    trpc.subscription.addChannel.mutationOptions({
      meta: analyticsMeta("subscription_channel_added"),
      onSuccess: (result) => {
        const message = addChannelResultError(result, props.channels);
        if (message === null) {
          props.onDone("Channel added.");
          return;
        }
        setError(message);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const moveMutation = useMutation(
    trpc.subscription.move.mutationOptions({
      meta: analyticsMeta("subscription_moved"),
      onSuccess: (result) => {
        const message = moveResultError(result);
        if (message === null) {
          props.onDone("Subscription moved.");
          return;
        }
        setError(message);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const bulkMoveMutation = useMutation(
    trpc.subscription.bulkMoveChannel.mutationOptions({
      meta: analyticsMeta("subscription_moved"),
      onSuccess: (result, variables) => {
        const dest = channelLabel(props.channels, variables.toChannelId);
        props.onDone(bulkMoveSuccessMessage(dest, result));
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const form = useScoutForm({
    defaultValues: { channelId: initialChannel },
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: SubscriptionChannelFormSchema },
    onSubmit: ({ value }) => {
      setError(null);
      const parsed = SubscriptionChannelFormSchema.parse(value);
      if (action.kind === "add-channel") {
        addChannelMutation.mutate({
          guildId: props.guildId,
          alias: action.alias,
          channelId: parsed.channelId,
        });
        return;
      }
      if (action.kind === "bulk-move") {
        const fromId =
          action.fromChannelId ??
          (selectedFromChannelId.length > 0
            ? selectedFromChannelId
            : undefined);
        if (fromId === parsed.channelId) {
          setError("Choose a different destination channel.");
          return;
        }
        bulkMoveMutation.mutate({
          guildId: props.guildId,
          ...(fromId === undefined ? {} : { fromChannelId: fromId }),
          toChannelId: parsed.channelId,
        });
        return;
      }
      moveMutation.mutate({
        guildId: props.guildId,
        alias: action.alias,
        fromChannelId: action.fromChannelId,
        toChannelId: parsed.channelId,
      });
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });

  const pending =
    addChannelMutation.isPending ||
    moveMutation.isPending ||
    bulkMoveMutation.isPending;
  const copy = dialogCopy(action, props.channels);
  const showSourcePicker =
    action.kind === "bulk-move" && action.fromChannelId === undefined;
  const sourceChannelChoices = showSourcePicker
    ? [
        ...new Set([
          ...(action.sourceChannelIds ?? []),
          ...props.channels.map((channel) => channel.id),
        ]),
      ]
    : [];

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        props.onOpenChange(open);
      }}
    >
      <form.AppForm>
        <SemanticDialogForm
          formRef={formElement}
          title={copy.title}
          description={copy.description}
          pending={pending}
          pendingStatus="Saving subscription channel…"
          error={error}
          submitLabel={copy.submitLabel}
          pendingLabel={copy.pendingLabel}
          onSubmit={() => form.handleSubmit()}
          onCancel={() => {
            props.onOpenChange(false);
          }}
        >
          {showSourcePicker && (
            <Field>
              <Label htmlFor="subscription-channel-source">From channel</Label>
              <select
                id="subscription-channel-source"
                name="fromChannelId"
                className="scout-control"
                value={selectedFromChannelId}
                onChange={(event) => {
                  setSelectedFromChannelId(event.currentTarget.value);
                }}
              >
                <option value="">All channels</option>
                {sourceChannelChoices.map((channelId) => (
                  <option key={channelId} value={channelId}>
                    {channelLabel(props.channels, channelId)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <form.AppField name="channelId">
            {(field) => (
              <field.NativeSelectField
                id="subscription-channel-target"
                label={copy.targetLabel}
                placeholder="Pick a channel"
                options={props.channels.map((channel) => ({
                  value: channel.id,
                  label: `#${channel.name}`,
                }))}
                required
              />
            )}
          </form.AppField>
        </SemanticDialogForm>
      </form.AppForm>
    </Dialog>
  );
}
