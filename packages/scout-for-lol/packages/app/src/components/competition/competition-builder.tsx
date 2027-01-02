import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  Field,
  FieldError,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { RadioCards } from "@scout-for-lol/design-system/components/forms/radio-cards";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageLoading } from "@scout-for-lol/design-system/domain/profile/page-states";
import { useSelector } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { BarChart3, Sparkle, TrendingUp, Trophy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LabelledSelect } from "#src/components/labelled-select.tsx";
import { CompetitionWhoIsIn } from "#src/components/competition/competition-who-is-in.tsx";
import { ChampionCombobox } from "#src/components/match/champion-combobox.tsx";
import {
  fieldErrorMessage,
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  ServerFormError,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { useGuildSubscriptions } from "#src/hooks/servers/use-guild-subscriptions.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import {
  UnsavedFormDialog,
  useUnsavedForm,
} from "#src/hooks/use-unsaved-form.tsx";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { competitionResetNotice } from "#src/lib/competitions/competition-form-state.ts";
import {
  buildNewCompetition,
  competitionChannelGroups,
  COMPETITION_KIND_LABELS,
  COMPETITION_KINDS,
  endDateLimits,
  newCompetitionFormSchema,
  startingChannelId,
  type CompetitionKind,
  type NewCompetitionValue,
} from "#src/lib/competitions/new-competition.ts";
import {
  browserTimezone,
  calendarDateInTimezone,
} from "#src/lib/competitions/competition-time.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import type { PickerChannel } from "#src/lib/server/manage.ts";

const KIND_ICONS = {
  climb: TrendingUp,
  wins: Trophy,
  "win-rate": BarChart3,
  "one-champion": Sparkle,
} as const;

const KIND_OPTIONS = COMPETITION_KINDS.map((value) => {
  const Icon = KIND_ICONS[value];
  return {
    value,
    ...COMPETITION_KIND_LABELS[value],
    icon: <Icon size={20} />,
  };
});

type BuilderProps = {
  guildId: DiscordGuildId;
  channels: (PickerChannel & { id: DiscordChannelId })[];
  /** A channel already picked for this server, as in setup. */
  preferredChannelId?: DiscordChannelId | undefined;
  initialKind?: CompetitionKind;
  onCreated: (competitionId: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  isNavigationAllowed?: () => boolean;
};

export function CompetitionBuilder(props: BuilderProps) {
  const permissions = usePermissions(props.guildId);
  const canReadSubs = permissions.perms.can("subscriptions", "read");
  const subscriptions = useGuildSubscriptions(props.guildId, canReadSubs);
  // Wait for every channel Scout uses, so the form starts on one of them.
  const readingChannels =
    canReadSubs &&
    subscriptions.query.error === null &&
    subscriptions.query.data === undefined;
  if (readingChannels || permissions.access.status === "loading") {
    return <PageLoading shape="list" rows={3} label="Loading…" />;
  }
  return (
    <CompetitionBuilderReady
      {...props}
      usedChannelIds={
        new Set(subscriptions.query.data?.map((item) => item.channelId))
      }
      canInvite={permissions.perms.can("competitions", "invite")}
      canSchedule={permissions.perms.can("competitions", "schedule")}
    />
  );
}

function StartButton(props: { pending: boolean; disabled: boolean }) {
  return (
    <button
      type="submit"
      className={`${chipVariants({ variant: "go" })} justify-self-end`}
      disabled={props.pending || props.disabled}
    >
      {props.pending ? "Starting…" : "Start it"}
    </button>
  );
}

/** Of the four kinds, only the climb is scored on rank. */
function ResetNotice(props: {
  kind: CompetitionKind;
  today: string;
  endDate: string;
  timezone: string;
}) {
  const notice =
    props.kind === "climb"
      ? competitionResetNotice({
          criteriaType: "MOST_RANK_CLIMB",
          dates: {
            mode: "FIXED_DATES",
            startDate: props.today,
            endDate: props.endDate,
            seasonId: "",
          },
          timezone: props.timezone,
        })
      : null;
  return notice === null ? null : (
    <p role="status" className="m-0 text-sm text-scout-ink">
      {notice}
    </p>
  );
}

function CompetitionBuilderReady(
  props: BuilderProps & {
    usedChannelIds: ReadonlySet<string>;
    canInvite: boolean;
    canSchedule: boolean;
  },
) {
  const trpc = useTRPC();
  const formElement = useRef<HTMLFormElement>(null);
  const allowNavigation = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [timezone] = useState(browserTimezone);
  const [today] = useState(() => calendarDateInTimezone(new Date(), timezone));
  const limits = endDateLimits(today);

  const mutation = useMutation(
    trpc.competition.create.mutationOptions({
      meta: analyticsMeta("competition_created"),
      onSuccess: (created) => {
        allowNavigation.current = true;
        props.onCreated(created.id);
      },
      onError: (mutationError) => {
        setError(mutationError.message);
      },
    }),
  );

  const defaults: NewCompetitionValue = {
    kind: props.initialKind ?? "climb",
    championId: "",
    playerIds: [],
    endDate: limits.initial,
    channelId: startingChannelId(
      props.channels,
      props.usedChannelIds,
      props.preferredChannelId,
    ),
  };
  const form = useScoutForm({
    defaultValues: defaults,
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: newCompetitionFormSchema(today) },
    onSubmit: ({ value }) => {
      setError(null);
      mutation.mutate({
        guildId: props.guildId,
        ...buildNewCompetition(value, {
          today,
          timezone,
          canInvite: props.canInvite,
          canSchedule: props.canSchedule,
        }),
      });
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });
  const kind = useSelector(form.store, (state) => state.values.kind);
  const isDirty = useSelector(form.store, (state) => state.isDirty);
  const endDate = useSelector(form.store, (state) => state.values.endDate);
  const { onDirtyChange, onPendingChange } = props;
  const blocker = useUnsavedForm(isDirty, mutation.isPending, () => {
    return allowNavigation.current || props.isNavigationAllowed?.() === true;
  });
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);
  useEffect(() => {
    onPendingChange?.(mutation.isPending);
  }, [mutation.isPending, onPendingChange]);

  return (
    <form.AppForm>
      <Panel asChild>
        <form
          ref={formElement}
          aria-label="New competition"
          aria-busy={mutation.isPending}
          className="scout-friendly"
          onSubmit={(event) => {
            handleFormSubmit(event, () => form.handleSubmit());
          }}
        >
          <fieldset
            disabled={mutation.isPending}
            className="m-0 grid min-w-0 gap-6 border-0 p-0"
          >
            <form.AppField name="kind">
              {(field) => (
                <RadioCards
                  legend="Kind of competition"
                  name={field.name}
                  options={KIND_OPTIONS}
                  value={field.state.value}
                  onValueChange={field.handleChange}
                />
              )}
            </form.AppField>
            {kind === "one-champion" ? (
              <form.AppField name="championId">
                {(field) => {
                  const fieldError = fieldErrorMessage(field.state.meta.errors);
                  return (
                    <Field>
                      <Label htmlFor="competition-champion">Champion</Label>
                      <ChampionCombobox
                        id="competition-champion"
                        name={field.name}
                        value={field.state.value}
                        gameVariant="MODERN"
                        onChange={field.handleChange}
                        required
                        {...(fieldError === undefined
                          ? {}
                          : {
                              ariaInvalid: true,
                              ariaDescribedBy: "competition-champion-error",
                            })}
                      />
                      {fieldError === undefined ? null : (
                        <FieldError id="competition-champion-error">
                          {fieldError}
                        </FieldError>
                      )}
                    </Field>
                  );
                }}
              </form.AppField>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              {props.canInvite ? (
                <form.AppField name="playerIds">
                  {(field) => (
                    <CompetitionWhoIsIn
                      guildId={props.guildId}
                      value={field.state.value}
                      onChange={field.handleChange}
                    />
                  )}
                </form.AppField>
              ) : null}
              <div className="grid content-start gap-1">
                <form.AppField name="endDate">
                  {(field) => (
                    <field.TextField
                      id="competition-end"
                      label="Ends"
                      type="date"
                      min={limits.min}
                      max={limits.max}
                      required
                    />
                  )}
                </form.AppField>
                <ResetNotice
                  kind={kind}
                  today={today}
                  endDate={endDate}
                  timezone={timezone}
                />
              </div>
              {props.channels.length > 1 ? (
                <form.AppField name="channelId">
                  {(field) => (
                    <LabelledSelect
                      id="competition-channel"
                      name={field.name}
                      label="Posts in"
                      value={field.state.value}
                      groups={competitionChannelGroups(
                        props.channels,
                        props.usedChannelIds,
                        props.preferredChannelId,
                      )}
                      placeholder="Pick a channel"
                      error={
                        field.state.meta.isTouched
                          ? fieldErrorMessage(field.state.meta.errors)
                          : undefined
                      }
                      onValueChange={field.handleChange}
                    />
                  )}
                </form.AppField>
              ) : null}
            </div>
            <ServerFormError error={error} />
            <StartButton
              pending={mutation.isPending}
              disabled={props.channels.length === 0}
            />
          </fieldset>
          <FormPendingStatus pending={mutation.isPending}>
            Creating competition…
          </FormPendingStatus>
        </form>
      </Panel>
      <UnsavedFormDialog blocker={blocker} />
    </form.AppForm>
  );
}
