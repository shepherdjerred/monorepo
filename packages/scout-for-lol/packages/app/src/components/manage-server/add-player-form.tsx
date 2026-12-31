import {
  DiscordChannelIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { MultiSelect } from "@scout-for-lol/design-system/components/forms/multi-select";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { useSelector } from "@tanstack/react-form";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { ChannelAvailabilityMessage } from "#src/components/channel-select-support.tsx";
import {
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  ServerFormError,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import {
  SubscriptionFields,
  subscriptionFormOptions,
} from "#src/components/subscription/subscription-fields.tsx";
import { useAddPlayer } from "#src/components/manage-server/use-add-player.ts";
import {
  emptySubscriptionFormValue,
  SubscriptionFormSchema,
} from "#src/lib/form-schemas.ts";
import {
  channelAddLines,
  channelGroups,
  type PickerChannel,
} from "#src/lib/server/manage.ts";

export type AddPlayerFormProps = {
  guildId: DiscordGuildId;
  channels: (PickerChannel & { id: DiscordChannelId })[];
  channelAvailability: {
    status: "loading" | "error" | "empty" | "ready";
    message?: string;
  };
  onRetryChannels: () => void;
  /** Channels Scout already posts in: offered first. */
  usedChannelIds: ReadonlySet<string>;
  /** The channel picked to start with. */
  initialChannelId: DiscordChannelId | undefined;
  cancelTo: string;
  onAdded: (alias: string) => void;
};

/** A new player: their Riot account, their name, and where their games go. */
export function AddPlayerForm(props: AddPlayerFormProps) {
  const formElement = useRef<HTMLFormElement>(null);
  const [picked, setPicked] = useState<string[]>();
  const [missingChannel, setMissingChannel] = useState(false);
  const fallback =
    props.initialChannelId ??
    props.channels.find((channel) => props.usedChannelIds.has(channel.id))
      ?.id ??
    props.channels[0]?.id;
  const selected = picked ?? (fallback === undefined ? [] : [fallback]);
  const adding = useAddPlayer({
    guildId: props.guildId,
    onAdded: props.onAdded,
  });
  const form = useScoutForm({
    ...subscriptionFormOptions,
    defaultValues: emptySubscriptionFormValue(""),
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: SubscriptionFormSchema },
    onSubmit: ({ value }) => {
      adding.submit(
        value,
        selected.slice(1).map((id) => DiscordChannelIdSchema.parse(id)),
      );
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });
  const alias = useSelector(form.store, (state) => state.values.alias.trim());
  const { partial } = adding;

  return (
    <Panel>
      <form.AppForm>
        <form
          ref={formElement}
          aria-label="Add a player"
          aria-busy={adding.pending}
          className="scout-friendly grid gap-5"
          onSubmit={(event) => {
            setMissingChannel(selected.length === 0);
            form.setFieldValue("channelId", selected[0] ?? "");
            handleFormSubmit(event, () => form.handleSubmit());
          }}
        >
          <fieldset
            disabled={adding.pending || partial !== undefined}
            className="m-0 min-w-0 border-0 p-0"
          >
            <SubscriptionFields
              form={form}
              idPrefix="add-player"
              guildId={props.guildId}
              channels={props.channels}
              channelField={
                <div className="space-y-2">
                  <MultiSelect
                    label="Post in"
                    placeholder="Pick channels"
                    groups={channelGroups(props.channels, props.usedChannelIds)}
                    value={selected}
                    onValueChange={(next) => {
                      setMissingChannel(false);
                      setPicked(next);
                    }}
                    isLoading={props.channelAvailability.status === "loading"}
                    {...(missingChannel ? { error: "Pick a channel." } : {})}
                  />
                  <ChannelAvailabilityMessage
                    availability={props.channelAvailability}
                    onRetry={props.onRetryChannels}
                  />
                </div>
              }
            />
          </fieldset>
          <ServerFormError error={adding.error} />
          {partial === undefined ? null : (
            <ul className="m-0 grid list-none gap-1 p-0" role="status">
              {channelAddLines(partial.results, props.channels).map((line) => (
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
          <div className="flex flex-wrap justify-end gap-2">
            {partial === undefined ? (
              <>
                <Link
                  to={props.cancelTo}
                  className={chipVariants({ variant: "ghost" })}
                >
                  Cancel
                </Link>
                <button
                  type="submit"
                  className={chipVariants({ variant: "go" })}
                  disabled={adding.pending || props.channels.length === 0}
                >
                  {adding.pending
                    ? "Adding…"
                    : `Add ${alias === "" ? "player" : alias}`}
                </button>
              </>
            ) : (
              <button
                type="button"
                className={chipVariants({ variant: "go" })}
                onClick={() => {
                  props.onAdded(partial.alias);
                }}
              >
                Done
              </button>
            )}
          </div>
          <FormPendingStatus pending={adding.pending}>
            Adding player…
          </FormPendingStatus>
        </form>
      </form.AppForm>
    </Panel>
  );
}
