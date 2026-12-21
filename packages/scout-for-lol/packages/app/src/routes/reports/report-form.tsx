import { useRouteGuildId } from "#src/lib/routes/route-params.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@scout-for-lol/design-system/components/tabs";
import { Link, useNavigate, useParams } from "react-router";
import { useSelector } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type DiscordChannelId,
  type DiscordGuildId,
  ReportIdSchema,
} from "@scout-for-lol/data";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import { channelAvailabilityForQuery } from "#src/components/channel-select-support.tsx";
import {
  editRecordNeedsLoad,
  EditRecordQueryState,
  EditRecordRefreshWarning,
  invalidEditRecordRoute,
  recordFormTitle,
  recordSubmitLabel,
} from "#src/components/edit-record-query-state.tsx";
import { ReportQueryPreview } from "#src/components/report/report-query-preview.tsx";
import {
  buildReportPayload,
  EMPTY_REPORT_STATE,
  reportFormOptions,
  ReportFormFields,
  type ReportFormState,
} from "#src/components/report/report-form-fields.tsx";
import { ReportCommonPresets } from "#src/components/report/report-common-presets.tsx";
import { ReportAiEditor } from "#src/components/report/report-ai-editor.tsx";
import { ReportDataExplorer } from "#src/components/report/report-data-explorer.tsx";
import {
  focusFirstInvalid,
  FormPendingStatus,
  handleFormReset,
  handleFormSubmit,
  ServerFormError,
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
import { FormActions } from "@scout-for-lol/design-system/components/forms/field";

/** Weekly Monday preset matching `CronPresets` so new reports never drop into raw cron entry. */
export const DEFAULT_NEW_REPORT_CRON = "0 0 * * 1";

function previewTitle(title: string): string {
  return title === "" ? "Preview" : title;
}

function queryEditorDisclosure(isEdit: boolean, entryMethod: string) {
  return isEdit || entryMethod === "query" ? "expanded" : "collapsed";
}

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
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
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

  const createMutation = useMutation(
    trpc.report.create.mutationOptions({
      meta: analyticsMeta("report_created"),
      onSuccess: (created) => {
        allowNavigation.current = true;
        // The reports list carries a long staleTime, so invalidate it before
        // navigating — otherwise the newly created report is absent from the
        // list for up to STALE_TIME_SLOW_LIST.
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        void navigate(`/g/${guildId}/reports/${created.id.toString()}`);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );
  const updateMutation = useMutation(
    trpc.report.update.mutationOptions({
      meta: analyticsMeta("report_updated"),
      onSuccess: () => {
        allowNavigation.current = true;
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        void navigate(`/g/${guildId}/reports/${reportId.toString()}`);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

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
    if (
      isEdit ||
      firstChannelId === undefined ||
      form.state.values.channelId !== ""
    ) {
      return;
    }
    if (!form.state.isDirty) {
      form.reset({ ...form.state.values, channelId: firstChannelId });
      return;
    }
    form.setFieldValue("channelId", firstChannelId);
  }, [firstChannelId, form, isEdit]);

  const activeEntryMethod =
    !debugEnabled && entryMethod === "query" ? "preset" : entryMethod;
  const pending = createMutation.isPending || updateMutation.isPending;
  const canSubmit =
    props.channels?.some((channel) => channel.id === state.channelId) === true;
  const blocker = useUnsavedForm(isDirty && !allowNavigation.current, pending);

  return (
    <form.AppForm>
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold tracking-tight">
            {recordFormTitle("report", isEdit)}
          </h2>
          <Button asChild variant="outline" size="sm">
            <Link to={`/g/${guildId}/reports`}>Back</Link>
          </Button>
        </div>

        <EditRecordRefreshWarning
          recordName="report"
          error={props.existingError}
          hasSavedRecord={existing !== undefined}
          onRetry={props.onRetryExisting}
        />

        {!isEdit && (
          <Tabs value={activeEntryMethod} onValueChange={setEntryMethod}>
            <TabsList
              aria-label="Start a report"
              className="flex h-auto flex-wrap justify-start"
            >
              <TabsTrigger value="preset">Use a preset</TabsTrigger>
              <TabsTrigger value="describe">Describe a report</TabsTrigger>
              {debugEnabled && (
                <TabsTrigger value="query">Write a query</TabsTrigger>
              )}
            </TabsList>
            <TabsContent
              value="preset"
              className="max-h-80 overflow-y-auto rounded-lg focus-visible:outline-2"
            >
              <ReportCommonPresets
                selectedPresetId={selectedPresetId}
                onUsePreset={(preset) => {
                  form.setFieldValue("title", preset.title);
                  form.setFieldValue("description", preset.description);
                  form.setFieldValue("queryText", preset.query);
                  setSelectedPresetId(preset.id);
                  setAppliedNotice(
                    `Applied "${preset.title}" — check the preview and click Create report when ready.`,
                  );
                }}
              />
            </TabsContent>
            <TabsContent value="describe">
              <ReportAiEditor
                guildId={guildId}
                state={state}
                showQuery={debugEnabled}
                onApplyDraft={(draft) => {
                  form.setFieldValue("title", draft.title);
                  form.setFieldValue("description", draft.description);
                  form.setFieldValue("queryText", draft.queryText);
                  setSelectedPresetId(null);
                  setAppliedNotice(
                    `Applied draft "${draft.title}" — check the preview and click Create report when ready.`,
                  );
                }}
              />
            </TabsContent>
            {debugEnabled && <TabsContent value="query" />}
          </Tabs>
        )}

        {appliedNotice !== null && (
          <p role="status" className="text-sm text-scout-subtle">
            {appliedNotice}
          </p>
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
                {...(debugEnabled
                  ? { queryHelpHref: `/g/${guildId}/reports/help` }
                  : {})}
                queryEditorDisclosure={queryEditorDisclosure(
                  isEdit,
                  activeEntryMethod,
                )}
                queryEditorOpen={
                  queryEditorDisclosure(isEdit, activeEntryMethod) ===
                  "expanded"
                }
                onQueryEditorOpenChange={(open) => {
                  if (open && debugEnabled) setEntryMethod("query");
                }}
              />
            </fieldset>

            <ServerFormError error={error} />
            <FormPendingStatus pending={pending}>
              Saving report…
            </FormPendingStatus>

            <FormActions>
              <Button asChild variant="outline" type="button">
                <Link to={`/g/${guildId}/reports`}>Cancel</Link>
              </Button>
              <Button type="reset" variant="ghost" disabled={pending}>
                Reset
              </Button>
              <Button type="submit" disabled={pending || !canSubmit}>
                {recordSubmitLabel(pending, isEdit)}
              </Button>
            </FormActions>
          </div>

          <ReportQueryPreview
            guildId={guildId}
            queryText={state.queryText}
            title={previewTitle(state.title)}
            sourceCompetitionId={existing?.sourceCompetitionId ?? null}
          />
        </form>
        {debugEnabled && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              Query reference
            </summary>
            <ReportDataExplorer
              guildId={guildId}
              onInsertIdentifier={(identifier) => {
                form.setFieldValue("queryText", (current) =>
                  current.trim().length === 0
                    ? identifier
                    : `${current} ${identifier}`,
                );
              }}
            />
          </details>
        )}
        <UnsavedFormDialog blocker={blocker} />
      </div>
    </form.AppForm>
  );
}
