import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { useState, type ReactNode } from "react";
import { formOptions } from "@tanstack/react-form";
import {
  Field,
  FieldError,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import {
  ChannelAvailabilityMessage,
  channelSelectDisabled,
  type ChannelAvailability,
} from "#src/components/channel-select-support.tsx";
import { RiotIdCombobox } from "#src/components/riot-id-combobox.tsx";
import { DiscordMemberCombobox } from "#src/components/discord-member-combobox.tsx";
import { SubscriptionFilterFields } from "#src/components/subscription/subscription-filter-fields.tsx";
import {
  fieldErrorMessage,
  withScoutForm,
} from "#src/components/semantic-form.tsx";
import { emptySubscriptionFormValue } from "#src/lib/form-schemas.ts";
import { nameFollowingRiotId } from "#src/lib/player/scout-name.ts";
import { findRegion, REGIONS, regionLabel } from "#src/lib/regions.ts";

export const subscriptionFormOptions = formOptions({
  defaultValues: emptySubscriptionFormValue(
    DiscordChannelIdSchema.parse("817001115665086549"),
  ),
});

type SubscriptionFieldsProps = {
  idPrefix: string;
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  channelAvailability?: ChannelAvailability;
  onRetryChannels?: () => void;
  /** Replaces the single-channel select, for a form that takes several. */
  channelField?: ReactNode;
};

const DEFAULT_SUBSCRIPTION_FIELDS_PROPS: SubscriptionFieldsProps = {
  idPrefix: "subscription",
  guildId: DiscordGuildIdSchema.parse("817001115665086549"),
  channels: [],
  channelAvailability: { status: "ready" },
};

export const SubscriptionFields = withScoutForm({
  ...subscriptionFormOptions,
  props: DEFAULT_SUBSCRIPTION_FIELDS_PROPS,
  render: function SubscriptionFieldsContent(props) {
    const { form, idPrefix, guildId } = props;
    const [regionNotice, setRegionNotice] = useState<string | null>(null);
    const followRiotId = (previous: string, next: string) => {
      form.setFieldValue("alias", (name) =>
        nameFollowingRiotId(name, previous, next),
      );
    };

    return (
      <div className="space-y-5">
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <form.AppField name="riotId">
            {(field) => {
              const error = field.state.meta.isTouched
                ? fieldErrorMessage(field.state.meta.errors)
                : undefined;
              const errorId = `${idPrefix}-riot-id-error`;
              return (
                <Field>
                  <Label htmlFor={`${idPrefix}-riot-id`}>Riot ID</Label>
                  <form.Subscribe selector={(state) => state.values.region}>
                    {(region) => (
                      <RiotIdCombobox
                        id={`${idPrefix}-riot-id`}
                        name={field.name}
                        guildId={guildId}
                        region={region}
                        value={field.state.value}
                        onValueChange={(riotId) => {
                          setRegionNotice(null);
                          followRiotId(field.state.value, riotId);
                          field.handleChange(riotId);
                        }}
                        onSelectAccount={({
                          riotId,
                          region: accountRegion,
                        }) => {
                          const match = findRegion(accountRegion);
                          const changed = match !== null && match !== region;
                          setRegionNotice(
                            changed
                              ? `Region set to ${regionLabel(match)}.`
                              : null,
                          );
                          followRiotId(field.state.value, riotId);
                          field.handleChange(riotId);
                          if (match !== null)
                            form.setFieldValue("region", match);
                        }}
                        placeholder="Search a name or type name#TAG"
                        required
                        {...(error === undefined
                          ? {}
                          : {
                              ariaInvalid: true,
                              ariaDescribedBy: errorId,
                            })}
                      />
                    )}
                  </form.Subscribe>
                  {error === undefined ? null : (
                    <FieldError id={errorId}>{error}</FieldError>
                  )}
                </Field>
              );
            }}
          </form.AppField>

          <form.AppField name="alias">
            {(field) => (
              <field.TextField
                id={`${idPrefix}-alias`}
                label="Name in Scout"
                autoComplete="off"
                maxLength={100}
                required
              />
            )}
          </form.AppField>
        </div>
        <form.AppField name="region">
          {(field) => (
            <field.NativeSelectField
              id={`${idPrefix}-region`}
              label="Region"
              options={REGIONS.map((region) => ({
                value: region.value,
                label: region.name,
              }))}
              required
            />
          )}
        </form.AppField>
        {regionNotice === null ? null : (
          <p className="text-xs text-scout-subtle" role="status">
            {regionNotice}
          </p>
        )}

        {props.channelField ?? (
          <div className="space-y-2">
            <form.AppField name="channelId">
              {(field) => (
                <field.NativeSelectField
                  id={`${idPrefix}-channel`}
                  label="Post in"
                  placeholder="Pick a channel"
                  disabled={channelSelectDisabled(
                    props.channelAvailability ?? { status: "ready" },
                    props.channels.length,
                  )}
                  options={props.channels.map((channel) => ({
                    value: channel.id,
                    label: `#${channel.name}`,
                  }))}
                  required
                />
              )}
            </form.AppField>
            {props.channelAvailability !== undefined && (
              <ChannelAvailabilityMessage
                availability={props.channelAvailability}
                onRetry={props.onRetryChannels}
              />
            )}
          </div>
        )}
        <form.AppField name="filters">
          {(field) => (
            <Field>
              <Label htmlFor={`${idPrefix}-queues`}>Games</Label>
              <SubscriptionFilterFields
                id={`${idPrefix}-queues`}
                name={field.name}
                value={field.state.value}
                onChange={field.handleChange}
              />
            </Field>
          )}
        </form.AppField>
        <form.AppField name="discordUserId">
          {(field) => {
            const error = field.state.meta.isTouched
              ? fieldErrorMessage(field.state.meta.errors)
              : undefined;
            const errorId = `${idPrefix}-discord-error`;
            return (
              <Field>
                <Label htmlFor={`${idPrefix}-discord`}>
                  Discord user{" "}
                  <span className="text-scout-subtle">(optional)</span>
                </Label>
                <DiscordMemberCombobox
                  id={`${idPrefix}-discord`}
                  name={field.name}
                  guildId={guildId}
                  value={field.state.value}
                  onChange={field.handleChange}
                  {...(error === undefined
                    ? {}
                    : { ariaInvalid: true, ariaDescribedBy: errorId })}
                />
                {error === undefined ? null : (
                  <FieldError id={errorId}>{error}</FieldError>
                )}
              </Field>
            );
          }}
        </form.AppField>
      </div>
    );
  },
});
