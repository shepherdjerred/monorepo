import {
  type DiscordGuildId,
  getAllSeasons,
  type DiscordChannelId,
} from "@scout-for-lol/data";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { CompetitionBuilderEntrants } from "#src/components/competition/competition-builder-entrants.tsx";
import { CompetitionBuilderReview } from "#src/components/competition/competition-builder-review.tsx";
import {
  applyCompetitionBasicsChanges,
  buildInitialCompetitionState,
  BuilderSection,
  CompetitionBuilderFooter,
  CompetitionBuilderScenarios,
  CompetitionBuilderSetup,
  extractBasicsErrors,
  extractCriteriaErrors,
  extractDatesErrors,
} from "#src/components/competition/competition-builder-sections.tsx";
import {
  ReportScheduleFields,
  scheduleField,
} from "#src/components/report/report-schedule-fields.tsx";
import {
  focusFirstInvalid,
  handleFormReset,
  handleFormSubmit,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import {
  UnsavedFormDialog,
  useUnsavedForm,
} from "#src/hooks/use-unsaved-form.tsx";
import { analyticsMeta } from "#src/lib/analytics.ts";
import {
  buildCompetitionSubmission,
  editableCompetitionBuilderValue,
} from "#src/lib/competitions/competition-builder-state.ts";
import { buildCompetitionScenarios } from "#src/lib/competitions/competition-scenarios.ts";
import { CompetitionBuilderFormValueSchema } from "#src/lib/form-schemas.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

export function CompetitionBuilder(props: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  initialScenarioId?: string;
  onCreated: (competitionId: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  isNavigationAllowed?: () => boolean;
}) {
  const permissions = usePermissions(props.guildId);
  if (permissions.access.status === "loading") {
    return <p className="text-sm text-scout-subtle">Loading builder…</p>;
  }
  return (
    <CompetitionBuilderReady
      {...props}
      canInvite={permissions.perms.can("competitions", "invite")}
      canSchedule={permissions.perms.can("competitions", "schedule")}
    />
  );
}

function CompetitionBuilderReady(props: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  initialScenarioId?: string;
  onCreated: (competitionId: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  isNavigationAllowed?: () => boolean;
  canInvite: boolean;
  canSchedule: boolean;
}) {
  const trpc = useTRPC();
  const formElement = useRef<HTMLFormElement>(null);
  const allowNavigation = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [initialState] = useState(() =>
    buildInitialCompetitionState({
      channelId: props.channels[0]?.id ?? "",
      canInvite: props.canInvite,
      canSchedule: props.canSchedule,
      ...(props.initialScenarioId === undefined
        ? {}
        : { initialScenarioId: props.initialScenarioId }),
    }),
  );
  const [starter, setStarter] = useState(initialState.starter);
  const [customized, setCustomized] = useState(initialState.customized);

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

  const form = useScoutForm({
    defaultValues: editableCompetitionBuilderValue(initialState),
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: CompetitionBuilderFormValueSchema },
    onSubmit: ({ value }) => {
      setError(null);
      const parsed = CompetitionBuilderFormValueSchema.parse(value);
      const submission = buildCompetitionSubmission(parsed);
      if (!submission.ok) throw new Error(submission.message);
      mutation.mutate({ guildId: props.guildId, ...submission.value });
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });
  const state = useSelector(form.store, (formState) => formState.values);
  const isDirty = useSelector(form.store, (formState) => formState.isDirty);
  const basicsErrors = useSelector(form.store, (formState) =>
    extractBasicsErrors(formState.fieldMeta),
  );
  const datesErrors = useSelector(form.store, (formState) =>
    extractDatesErrors(formState.fieldMeta),
  );
  const criteriaErrors = useSelector(form.store, (formState) =>
    extractCriteriaErrors(formState.fieldMeta),
  );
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

  const [now] = useState(() => new Date());
  const scenarios = useMemo(
    () =>
      buildCompetitionScenarios({
        now,
        timezone: state.analysisTimezone,
        seasons: getAllSeasons(),
      }),
    [now, state.analysisTimezone],
  );

  function markCustomized() {
    allowNavigation.current = false;
    if (starter !== null) setCustomized(true);
  }

  function applyScenario(id: string) {
    const scenario = scenarios.find((candidate) => candidate.id === id) ?? null;
    if (scenario === null) return;
    const value = scenario.value;
    if (value === null) return;
    form.setFieldValue("title", value.title);
    form.setFieldValue("description", value.description);
    form.setFieldValue("gameVariant", value.gameVariant);
    form.setFieldValue("dates", value.dates);
    form.setFieldValue("criteria", value.criteria);
    setStarter({ id: scenario.id, label: scenario.label });
    setCustomized(false);
  }

  const channelName = props.channels.find(
    (channel) => channel.id === state.channelId,
  )?.name;
  const reviewState = { ...state, starter, customized };

  return (
    <form.AppForm>
      <form
        ref={formElement}
        className="space-y-4"
        aria-busy={mutation.isPending}
        onChange={markCustomized}
        onSubmit={(event) => {
          handleFormSubmit(event, () => form.handleSubmit());
        }}
        onReset={(event) => {
          handleFormReset(event, () => {
            form.reset();
          });
          setStarter(initialState.starter);
          setCustomized(initialState.customized);
          setError(null);
        }}
      >
        <fieldset
          disabled={mutation.isPending}
          className="m-0 space-y-4 border-0 p-0"
        >
          <CompetitionBuilderScenarios
            starter={starter}
            customized={customized}
            scenarios={scenarios}
            onSelectScenario={applyScenario}
          />

          <CompetitionBuilderSetup
            reviewState={reviewState}
            channels={props.channels}
            basicsErrors={basicsErrors}
            datesErrors={datesErrors}
            criteriaErrors={criteriaErrors}
            onBasicsChange={(changes) => {
              applyCompetitionBasicsChanges(changes, {
                setString: (field, value) => {
                  form.setFieldValue(field, value);
                },
                setVisibility: (value) => {
                  form.setFieldValue("visibility", value);
                },
              });
            }}
            onDatesChange={(dates) => {
              form.setFieldValue("dates", dates);
            }}
            onTimezoneChange={(timezone) => {
              form.setFieldValue("analysisTimezone", timezone);
            }}
            onCriteriaChange={(criteria) => {
              form.setFieldValue("criteria", criteria);
            }}
            onGameVariantChange={(gameVariant) => {
              form.setFieldValue("gameVariant", gameVariant);
            }}
          />
          <BuilderSection
            title="Entrants"
            description="Choose who starts on the roster."
          >
            <form.AppField name="initialPlayerIds">
              {(field) => (
                <CompetitionBuilderEntrants
                  guildId={props.guildId}
                  visibility={state.visibility}
                  selected={field.state.value}
                  cap={Number(state.maxParticipants)}
                  canInvite={props.canInvite}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                  onIncludeAllChange={(includeAll) => {
                    form.setFieldValue(
                      "visibility",
                      includeAll ? "SERVER_WIDE" : "OPEN",
                    );
                  }}
                />
              )}
            </form.AppField>
          </BuilderSection>
          <BuilderSection
            title="Updates"
            description="Start and final announcements always post. Leaderboard updates are optional."
          >
            {props.canSchedule ? (
              <div className="space-y-4">
                <label className="flex items-center justify-between gap-4">
                  <span className="text-sm font-medium text-scout-ink">
                    Post leaderboard updates
                  </span>
                  <form.AppField name="scheduledUpdates.enabled">
                    {(field) => (
                      <input
                        id="competition-updates"
                        name={field.name}
                        type="checkbox"
                        className="size-6 shrink-0"
                        checked={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(event) => {
                          field.handleChange(event.currentTarget.checked);
                        }}
                      />
                    )}
                  </form.AppField>
                </label>
                {state.scheduledUpdates.enabled ? (
                  <form.AppField name="scheduledUpdates.cronExpression">
                    {(cronField) => (
                      <form.AppField name="scheduledUpdates.timezone">
                        {(timezoneField) => (
                          <ReportScheduleFields
                            cron={scheduleField(cronField)}
                            timezone={scheduleField(timezoneField)}
                          />
                        )}
                      </form.AppField>
                    )}
                  </form.AppField>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-scout-subtle">
                Leaderboard updates are off. The competition schedule permission
                is required to enable or customize them.
              </p>
            )}
          </BuilderSection>
          <BuilderSection
            title="Review"
            description="This is the exact setup Scout will submit."
          >
            <CompetitionBuilderReview
              state={reviewState}
              channelName={channelName}
            />
          </BuilderSection>
        </fieldset>

        <CompetitionBuilderFooter
          error={error}
          pending={mutation.isPending}
          hasChannels={props.channels.length > 0}
        />
      </form>
      <UnsavedFormDialog blocker={blocker} />
    </form.AppForm>
  );
}
