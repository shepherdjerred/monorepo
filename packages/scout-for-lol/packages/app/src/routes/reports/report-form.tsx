import { useRouteGuildId } from "#src/lib/routes/route-params.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { useSelector } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import {
  type DiscordChannelId,
  type DiscordGuildId,
  ReportIdSchema,
} from "@scout-for-lol/data";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";
import { channelAvailabilityForQuery } from "#src/components/channel-select-support.tsx";
import {
  editRecordNeedsLoad,
  EditRecordQueryState,
  EditRecordRefreshWarning,
  invalidEditRecordRoute,
} from "#src/components/edit-record-query-state.tsx";
import { ReportQueryPreview } from "#src/components/report/report-query-preview.tsx";
import {
  buildReportPayload,
  EMPTY_REPORT_STATE,
  reportFormOptions,
  ReportFormFields,
  type ReportFormState,
} from "#src/components/report/report-form-fields.tsx";
import {
  appendQueryIdentifier,
  initialChannelToSync,
  previewTitle,
  queryEditorDisclosure,
  ReportFormFooter,
  ReportFormHeader,
  reportQueryHelpProps,
  ReportQueryReference,
  ReportStartTabs,
  resolveEntryMethod,
  useReportSaveMutations,
} from "#src/components/report/report-start-tabs.tsx";
import {
  focusFirstInvalid,
  handleFormReset,
  handleFormSubmit,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { ReportFormValueSchema } from "#src/lib/form-schemas.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { useDebugMode } from "#src/hooks/use-debug-mode.ts";
import {
  UnsavedFormDialog,
  useUnsavedForm,
} from "#src/hooks/use-unsaved-form.tsx";

/** Weekly Monday preset matching `CronPresets` so new reports never drop into raw cron entry. */
export const DEFAULT_NEW_REPORT_CRON = "0 0 * * 1";

export function buildInitialReportFormState(options: {
  existing: ExistingReport | undefined;
  firstChannelId: DiscordChannelId | undefined;
  timezone?: string;
}): ReportFormState {
  const { existing, firstChannelId } = options;
  if (existing !== undefined) {
    return {
      title: existing.title,
      description: existing.description ?? "",
      channelId: existing.channelId,
      queryText: existing.queryText,
      cronExpression: existing.cronExpression,
      scheduleTimezone: existing.scheduleTimezone,
    };
  }
  return {
    ...EMPTY_REPORT_STATE,
    channelId: firstChannelId ?? "",
    cronExpression: DEFAULT_NEW_REPORT_CRON,
    scheduleTimezone: options.timezone ?? browserTimezone(),
  };
}

export function ReportForm() {
  const { reportId: idParam } = useParams();
  const guildId = useRouteGuildId();
  const trpc = useTRPC();
  const debugEnabled = useDebugMode();
  const safeGuildId = guildId ?? "";

  const idResult =
    idParam === undefined ? null : ReportIdSchema.safeParse(Number(idParam));
  const isEdit = idResult !== null;
  const reportId =
    idResult?.success === true ? idResult.data : ReportIdSchema.parse(1);

  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId: safeGuildId },
      { enabled: guildId !== undefined },
    ),
  );
  const existingQuery = useQuery(
    trpc.report.get.queryOptions(
      { guildId: safeGuildId, reportId },
      { enabled: guildId !== undefined && idResult?.success === true },
    ),
  );

  const existing = existingQuery.data?.report;

  const invalidRoute = invalidEditRecordRoute(
    guildId,
    isEdit,
    idResult?.success === true,
  );
  const isEditWaitingForData = editRecordNeedsLoad(
    isEdit,
    existing?.id,
    reportId,
    existing?.id ?? null,
  );

  if (invalidRoute || guildId === undefined) {
    return <p className="text-sm text-scout-danger">Invalid report route.</p>;
  }

  if (isEditWaitingForData) {
    return (
      <EditRecordQueryState
        recordName="report"
        listHref={`/g/${safeGuildId}/reports`}
        error={existingQuery.error}
        onRetry={() => {
          void existingQuery.refetch();
        }}
      />
    );
  }

  return (
    <ReportFormContent
      key={isEdit ? `edit-${reportId.toString()}` : "create"}
      guildId={guildId}
      isEdit={isEdit}
      reportId={reportId}
      debugEnabled={debugEnabled}
      existing={isEdit ? existing : undefined}
      existingError={existingQuery.error}
      onRetryExisting={() => {
        void existingQuery.refetch();
      }}
      channels={channelsQuery.data}
      channelAvailability={channelAvailabilityForQuery(channelsQuery)}
      onRetryChannels={() => {
        void channelsQuery.refetch();
      }}
    />
  );
}

type ExistingReport = RouterOutputs["report"]["get"]["report"];

function ReportFormContent(props: {
  guildId: DiscordGuildId;
  isEdit: boolean;
  reportId: ReturnType<typeof ReportIdSchema.parse>;
  debugEnabled: boolean;
  existing: ExistingReport | undefined;
  existingError: { message: string } | null;
  onRetryExisting: () => void;
  channels: { id: DiscordChannelId; name: string }[] | undefined;
  channelAvailability: ReturnType<typeof channelAvailabilityForQuery>;
  onRetryChannels: () => void;
}) {
  const { guildId, isEdit, reportId, debugEnabled, existing } = props;
  const [entryMethod, setEntryMethod] = useState("preset");
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const formElement = useRef<HTMLFormElement>(null);
  const allowNavigation = useRef(false);
  const firstChannelId = props.channels?.[0]?.id;

  const formDefaults = useMemo(
    () =>
      buildInitialReportFormState({
        existing,
        firstChannelId,
      }),
    [existing, firstChannelId],
  );

  const { createMutation, updateMutation } = useReportSaveMutations({
    guildId,
    reportId,
    onBeforeNavigate: () => {
      allowNavigation.current = true;
    },
    onError: setError,
  });

  const form = useScoutForm({
    ...reportFormOptions,
    defaultValues: formDefaults,
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: ReportFormValueSchema },
    onSubmit: ({ value }) => {
      setError(null);
      allowNavigation.current = false;
      const built = buildReportPayload(value);
      if (!built.ok) {
        throw new Error(built.message);
      }
      if (isEdit) {
        updateMutation.mutate({
          guildId,
          reportId,
          ...built.payload,
        });
        return;
      }
      createMutation.mutate({
        guildId,
        isEnabled: true,
        ...built.payload,
      });
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });
  const state = useSelector(form.store, (store) => store.values);
  const isDirty = useSelector(form.store, (store) => store.isDirty);

  useEffect(() => {
    const channelId = initialChannelToSync(
      isEdit,
      firstChannelId,
      form.state.values.channelId,
    );
    if (channelId === undefined) {
      return;
    }
    if (!form.state.isDirty) {
      form.reset({ ...form.state.values, channelId });
      return;
    }
    form.setFieldValue("channelId", channelId);
  }, [firstChannelId, form, isEdit]);

  const activeEntryMethod = resolveEntryMethod(debugEnabled, entryMethod);
  const queryDisclosure = queryEditorDisclosure(isEdit, activeEntryMethod);
  const pending = createMutation.isPending || updateMutation.isPending;
  const canSubmit =
    props.channels?.some((channel) => channel.id === state.channelId) === true;
  const blocker = useUnsavedForm(isDirty && !allowNavigation.current, pending);

  function applyReportValues(values: {
    title: string;
    description: string;
    queryText: string;
  }) {
    form.setFieldValue("title", values.title);
    form.setFieldValue("description", values.description);
    form.setFieldValue("queryText", values.queryText);
  }

  return (
    <form.AppForm>
      <div className="space-y-4">
        <ReportFormHeader guildId={guildId} isEdit={isEdit} />

        <EditRecordRefreshWarning
          recordName="report"
          error={props.existingError}
          hasSavedRecord={existing !== undefined}
          onRetry={props.onRetryExisting}
        />

        {!isEdit && (
          <ReportStartTabs
            guildId={guildId}
            activeEntryMethod={activeEntryMethod}
            debugEnabled={debugEnabled}
            selectedPresetId={selectedPresetId}
            appliedNotice={appliedNotice}
            state={state}
            onEntryMethodChange={setEntryMethod}
            onUsePreset={(preset) => {
              applyReportValues({
                title: preset.title,
                description: preset.description,
                queryText: preset.query,
              });
              setSelectedPresetId(preset.id);
              setAppliedNotice(
                `Applied "${preset.title}" — check the preview and click Create report when ready.`,
              );
            }}
            onApplyDraft={(draft) => {
              applyReportValues(draft);
              setSelectedPresetId(null);
              setAppliedNotice(
                `Applied draft "${draft.title}" — check the preview and click Create report when ready.`,
              );
            }}
          />
        )}

        <form
          ref={formElement}
          onSubmit={(event) => {
            handleFormSubmit(event, () => form.handleSubmit());
          }}
          onReset={(event) => {
            handleFormReset(event, () => {
              form.reset();
              setSelectedPresetId(null);
              setAppliedNotice(null);
            });
          }}
          aria-busy={pending}
          className="grid gap-6 lg:grid-cols-2"
        >
          <div className="space-y-4">
            <fieldset disabled={pending} className="m-0 border-0 p-0">
              <ReportFormFields
                form={form}
                channels={props.channels}
                channelAvailability={props.channelAvailability}
                onRetryChannels={props.onRetryChannels}
                showQueryEditor={debugEnabled}
                {...reportQueryHelpProps(debugEnabled, guildId)}
                queryEditorDisclosure={queryDisclosure}
                queryEditorOpen={queryDisclosure === "expanded"}
                onQueryEditorOpenChange={(open) => {
                  if (open && debugEnabled) setEntryMethod("query");
                }}
              />
            </fieldset>

            <ReportFormFooter
              guildId={guildId}
              isEdit={isEdit}
              pending={pending}
              canSubmit={canSubmit}
              error={error}
            />
          </div>

          <ReportQueryPreview
            guildId={guildId}
            queryText={state.queryText}
            title={previewTitle(state.title)}
            sourceCompetitionId={existing?.sourceCompetitionId ?? null}
          />
        </form>
        {debugEnabled && (
          <ReportQueryReference
            guildId={guildId}
            onInsertIdentifier={(identifier) => {
              form.setFieldValue("queryText", (current) =>
                appendQueryIdentifier(current, identifier),
              );
            }}
          />
        )}
        <UnsavedFormDialog blocker={blocker} />
      </div>
    </form.AppForm>
  );
}
