import {
  DiscordChannelIdSchema,
  ReportIdSchema,
  ReportTitleSchema,
  type DiscordGuildId,
  type ReportId,
} from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useSelector } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { z } from "zod";
import { LabelledSelect } from "#src/components/labelled-select.tsx";
import {
  ChannelAvailabilityMessage,
  channelAvailabilityForQuery,
  channelSelectOptions,
  type DiscordChannel,
} from "#src/components/channel-select-support.tsx";
import {
  EditRecordQueryState,
  EditRecordRefreshWarning,
} from "#src/components/edit-record-query-state.tsx";
import {
  FriendlyPage,
  FriendlyPageLoading,
} from "#src/components/friendly-page.tsx";
import {
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  ServerFormError,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import {
  UnsavedFormDialog,
  useUnsavedForm,
} from "#src/hooks/use-unsaved-form.tsx";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { whenOptions } from "#src/lib/reports/report-choices.ts";
import { whenLabel } from "#src/lib/reports/report-words.ts";
import { useRouteGuildId } from "#src/lib/routes/route-params.ts";

type Report = RouterOutputs["report"]["get"]["report"];

const EditSchema = z.object({
  title: ReportTitleSchema,
  channelId: DiscordChannelIdSchema,
  cronExpression: z.string(),
});

export function ReportEdit() {
  const guildId = useRouteGuildId();
  const id = ReportIdSchema.safeParse(Number(useParams()["reportId"]));
  if (guildId === undefined || !id.success) {
    return <p className="text-sm text-scout-danger">Invalid report route.</p>;
  }
  return <LoadedReport key={id.data} guildId={guildId} reportId={id.data} />;
}

function LoadedReport(props: { guildId: DiscordGuildId; reportId: ReportId }) {
  const trpc = useTRPC();
  const report = useQuery(trpc.report.get.queryOptions(props));
  const channels = useQuery(
    trpc.guild.listChannels.queryOptions({ guildId: props.guildId }),
  );
  if (report.data === undefined) {
    return (
      <EditRecordQueryState
        recordName="report"
        listHref={`/g/${props.guildId}/reports`}
        error={report.error}
        onRetry={() => {
          void report.refetch();
        }}
      />
    );
  }
  if (channels.isPending) return <FriendlyPageLoading rows={3} />;
  return (
    <FriendlyPage>
      <div className="mx-auto grid w-full min-w-0 max-w-[720px] gap-6">
        <EditForm
          {...props}
          report={report.data.report}
          channels={channels.data ?? []}
          notices={
            <>
              <EditRecordRefreshWarning
                recordName="report"
                error={report.error}
                hasSavedRecord
                onRetry={() => {
                  void report.refetch();
                }}
              />
              <ChannelAvailabilityMessage
                availability={channelAvailabilityForQuery(channels)}
                onRetry={() => {
                  void channels.refetch();
                }}
              />
            </>
          }
        />
      </div>
    </FriendlyPage>
  );
}

function useUpdateReport(options: {
  guildId: DiscordGuildId;
  reportId: ReportId;
  onSaved: () => void;
}) {
  const { guildId, reportId } = options;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const update = useMutation(
    trpc.report.update.mutationOptions({
      meta: analyticsMeta("report_updated"),
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        void queryClient.invalidateQueries({
          queryKey: trpc.report.get.queryKey({ guildId, reportId }),
        });
        options.onSaved();
      },
      onError: (cause) => {
        setError(cause.message);
      },
    }),
  );
  const clearError = () => {
    setError(null);
  };
  return { update, error, clearError };
}

/**
 * Name, time and channel. It never sends the query, so a report written in
 * Explore or by hand keeps exactly what it asks.
 */
function EditForm(props: {
  guildId: DiscordGuildId;
  reportId: ReportId;
  report: Report;
  channels: DiscordChannel[];
  notices: React.ReactNode;
}) {
  const { guildId, reportId, report } = props;
  const navigate = useNavigate();
  const path = `/g/${guildId}/reports/${reportId.toString()}`;
  const back = useSpaLink(path);
  const saved = useRef(false);
  const { update, error, clearError } = useUpdateReport({
    guildId,
    reportId,
    onSaved: () => {
      saved.current = true;
      void navigate(path);
    },
  });
  const defaultValues: z.input<typeof EditSchema> = {
    title: report.title,
    channelId: report.channelId,
    cronExpression: report.cronExpression,
  };
  const form = useScoutForm({
    defaultValues,
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: EditSchema },
    onSubmit: ({ value }) => {
      clearError();
      update.mutate({ guildId, reportId, ...EditSchema.parse(value) });
    },
  });
  const isDirty = useSelector(form.store, (state) => state.isDirty);
  const blocker = useUnsavedForm(
    isDirty,
    update.isPending,
    () => saved.current,
  );

  return (
    <form.AppForm>
      <PageTitle title="Edit report" back={{ label: report.title, ...back }} />
      {props.notices}
      <Panel asChild>
        <form
          aria-label="Edit report"
          aria-busy={update.isPending}
          className="scout-friendly grid min-w-0 grid-cols-1 gap-5"
          onSubmit={(event) => {
            const element = event.currentTarget;
            handleFormSubmit(event, async () => {
              await form.handleSubmit();
              if (!form.state.isValid) focusFirstInvalid(element);
            });
          }}
        >
          <fieldset
            disabled={update.isPending}
            className="m-0 grid min-w-0 grid-cols-1 gap-4 border-0 p-0 sm:grid-cols-2"
          >
            <form.AppField name="title">
              {(field) => (
                <field.TextField
                  id="report-name"
                  label="Name"
                  fieldClassName="sm:col-span-2"
                  required
                />
              )}
            </form.AppField>
            <form.Field name="cronExpression">
              {(field) => (
                <LabelledSelect
                  id="report-when"
                  name={field.name}
                  label={whenLabel(report.scheduleTimezone, browserTimezone())}
                  value={field.state.value}
                  options={whenOptions(report.cronExpression)}
                  onValueChange={field.handleChange}
                />
              )}
            </form.Field>
            {/* Where results go. Later choices that need no server join here. */}
            <form.Field name="channelId">
              {(field) => (
                <LabelledSelect
                  id="report-send-to"
                  name={field.name}
                  label="Send to"
                  value={field.state.value}
                  options={channelSelectOptions(
                    field.state.value,
                    props.channels,
                  )}
                  onValueChange={(value) => {
                    field.handleChange(DiscordChannelIdSchema.parse(value));
                  }}
                />
              )}
            </form.Field>
          </fieldset>
          <ServerFormError error={error} />
          <FormPendingStatus pending={update.isPending}>
            Saving…
          </FormPendingStatus>
          <Chip
            type="submit"
            variant="go"
            className="justify-self-end"
            disabled={update.isPending}
          >
            Save
          </Chip>
        </form>
      </Panel>
      <UnsavedFormDialog blocker={blocker} />
    </form.AppForm>
  );
}
