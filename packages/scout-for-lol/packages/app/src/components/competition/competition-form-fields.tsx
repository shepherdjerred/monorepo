import { competitionFormOptions } from "#src/lib/competitions/competition-form-defaults.ts";
import {
  CompetitionRankingFields,
  CompetitionScheduleFields,
} from "#src/components/competition/competition-scoring-fields.tsx";
import {
  CompetitionVisibilitySchema,
  visibilityToString,
  type DiscordChannelId,
} from "@scout-for-lol/data";
import {
  ChannelSelectControl,
  type ChannelAvailability,
} from "#src/components/channel-select-support.tsx";
import { FormSection } from "@scout-for-lol/design-system/components/forms/field";
import { withScoutForm } from "#src/components/semantic-form.tsx";

type CompetitionFormFieldsProps = {
  locked: boolean;
  /** Said in place of the fields a started competition can no longer change. */
  lockedSummary?: string;
  channels: { id: DiscordChannelId; name: string }[] | undefined;
  channelAvailability?: ChannelAvailability;
  onRetryChannels?: () => void;
};

const DEFAULT_PROPS: CompetitionFormFieldsProps = {
  locked: false,
  channels: undefined,
  channelAvailability: { status: "ready" },
};

export const CompetitionFormFields = withScoutForm({
  ...competitionFormOptions,
  props: DEFAULT_PROPS,
  render: function CompetitionFormFieldsContent(props) {
    const { form, locked } = props;
    return (
      <div className="space-y-5">
        {locked ? (
          <div className="grid gap-1 pb-3">
            <p className="m-0 font-semibold">
              Started. Scoring, dates and visibility are locked.
            </p>
            <p className="m-0 text-scout-subtle [overflow-wrap:anywhere]">
              {props.lockedSummary}
            </p>
          </div>
        ) : null}

        <FormSection legend="Competition basics">
          <form.AppField name="title">
            {(field) => (
              <field.TextField
                id="competition-title"
                label="Title"
                autoComplete="off"
                maxLength={100}
                required
              />
            )}
          </form.AppField>
          <form.AppField name="description">
            {(field) => (
              <field.TextareaField
                id="competition-description"
                label="Description"
                autoComplete="off"
                maxLength={500}
                required
              />
            )}
          </form.AppField>
          <form.AppField name="channelId">
            {(field) => (
              <ChannelSelectControl
                id="competition-channel"
                label="Posts in"
                value={field.state.value}
                channels={props.channels ?? []}
                availability={props.channelAvailability}
                onRetry={props.onRetryChannels}
                renderSelect={(selectProps) => (
                  <field.NativeSelectField {...selectProps} />
                )}
              />
            )}
          </form.AppField>
          <div className="grid gap-3 sm:grid-cols-2">
            {locked ? null : (
              <form.AppField name="visibility">
                {(field) => (
                  <field.NativeSelectField
                    id="competition-visibility"
                    label="Visibility"
                    options={CompetitionVisibilitySchema.options.map(
                      (value) => ({
                        value,
                        label: visibilityToString(value),
                      }),
                    )}
                    required
                  />
                )}
              </form.AppField>
            )}
            <form.AppField name="maxParticipants">
              {(field) => (
                <field.TextField
                  id="competition-max"
                  label="Most people"
                  type="number"
                  inputMode="numeric"
                  min={2}
                  max={100}
                  step={1}
                  required
                />
              )}
            </form.AppField>
          </div>
        </FormSection>

        {locked ? null : (
          <>
            <CompetitionScheduleFields form={form} />
            <CompetitionRankingFields form={form} />
          </>
        )}
      </div>
    );
  },
});
