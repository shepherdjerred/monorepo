import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import type { ScoutQlPreset } from "@scout-for-lol/data/model/scoutql/editor/presets.ts";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { RadioCards } from "@scout-for-lol/design-system/components/forms/radio-cards";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-form";
import {
  ChartColumn,
  Link as LinkIcon,
  TrendingUp,
  Trophy,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  channelSelectOptions,
  type DiscordChannel,
} from "#src/components/channel-select-support.tsx";
import {
  FormPendingStatus,
  handleFormSubmit,
  ServerFormError,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { LabelledSelect } from "#src/components/labelled-select.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { analyticsMeta, track } from "#src/lib/analytics.ts";
import { browserTimezone } from "#src/lib/competitions/competition-time.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  DEFAULT_WHEN,
  readerRiotId,
  reportChoices,
  whenOptions,
} from "#src/lib/reports/report-choices.ts";

const ICONS: Readonly<Record<string, ReactNode>> = {
  "my-week": <ChartColumn size={20} />,
  "who-climbed": <TrendingUp size={20} />,
  "best-duos": <LinkIcon size={20} />,
  highlights: <Trophy size={20} />,
};

/**
 * The reports this reader can turn on here, once it is known whether they
 * have a linked account.
 */
export function useReportChoices(guildId: DiscordGuildId) {
  const trpc = useTRPC();
  const { perms } = usePermissions(guildId);
  const canReadPlayers = perms.can("players", "read");
  const linked = useQuery(
    trpc.player.getCurrentLinkedPlayer.queryOptions(
      { guildId },
      { enabled: canReadPlayers },
    ),
  );
  return {
    loading: canReadPlayers && linked.isPending,
    error: linked.error,
    retry: () => {
      void linked.refetch();
    },
    choices: reportChoices(readerRiotId(linked.data ?? null)),
  };
}

type NewReportOptions = {
  guildId: DiscordGuildId;
  choices: readonly ScoutQlPreset[];
  channels: readonly DiscordChannel[];
  onCreated: (reportId: number) => void;
  /** The report picked before the form opened, from setup's examples. */
  initialPreset?: string | null;
};

/** The three answers a new report needs, and saving them. */
export function useNewReport(options: NewReportOptions) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation(
    trpc.report.create.mutationOptions({
      meta: analyticsMeta("report_created"),
      onSuccess: (created) => {
        // The reports list is cached for long; without this the new report is
        // missing from it.
        void queryClient.invalidateQueries({
          queryKey: trpc.report.list.pathKey(),
        });
        options.onCreated(created.id);
      },
      onError: (cause) => {
        setError(cause.message);
      },
    }),
  );
  const form = useScoutForm({
    defaultValues: {
      preset: options.initialPreset ?? "",
      cronExpression: DEFAULT_WHEN,
      channelId: "",
    },
    onSubmit: ({ value }) => {
      setError(null);
      const preset =
        options.choices.find((choice) => choice.id === value.preset) ??
        options.choices[0];
      const channel =
        options.channels.find((entry) => entry.id === value.channelId) ??
        options.channels[0];
      if (preset === undefined || channel === undefined) return;
      mutation.mutate({
        guildId: options.guildId,
        title: preset.title,
        description: preset.description,
        queryText: preset.query,
        channelId: channel.id,
        cronExpression: value.cronExpression,
        scheduleTimezone: browserTimezone(),
        isEnabled: true,
      });
    },
  });
  const isDirty = useSelector(form.store, (state) => state.isDirty);
  return { form, error, isDirty, pending: mutation.isPending };
}

/** Says so when "My week" may be missing because the account didn't load. */
export function RiotIdError(props: { error: unknown; onRetry: () => void }) {
  if (props.error === null) return null;
  return (
    <p role="alert" className="m-0 text-scout-danger">
      Couldn’t load your Riot ID.{" "}
      <button type="button" className="underline" onClick={props.onRetry}>
        Retry
      </button>
    </p>
  );
}

/** Which report, when, and where it goes. */
export function NewReportForm(props: {
  report: ReturnType<typeof useNewReport>;
  choices: readonly ScoutQlPreset[];
  channels: readonly { id: DiscordChannelId; name: string }[];
  /** A way back, beside the button, inside setup. */
  back?: ReactNode;
}) {
  const { form, error, pending } = props.report;
  const firstChannelId = props.channels[0]?.id ?? "";
  return (
    <Panel asChild>
      <form
        aria-label="New report"
        aria-busy={pending}
        className="scout-friendly grid min-w-0 grid-cols-1 gap-5"
        onSubmit={(event) => {
          handleFormSubmit(event, () => form.handleSubmit());
        }}
      >
        <form.Field name="preset">
          {(field) => (
            <RadioCards
              legend="Report"
              name={field.name}
              disabled={pending}
              options={props.choices.map((choice) => ({
                value: choice.id,
                label: choice.title,
                detail: choice.description,
                icon: ICONS[choice.id] ?? <ChartColumn size={20} />,
              }))}
              value={
                props.choices.some((choice) => choice.id === field.state.value)
                  ? field.state.value
                  : props.choices[0]?.id
              }
              onValueChange={(value) => {
                field.handleChange(value);
                const picked = props.choices.find(
                  (choice) => choice.id === value,
                );
                if (picked !== undefined) {
                  track("report_preset_used", { category: picked.category });
                }
              }}
            />
          )}
        </form.Field>
        <fieldset
          disabled={pending}
          className="m-0 grid min-w-0 grid-cols-1 gap-4 border-0 p-0 sm:grid-cols-2"
        >
          <form.Field name="cronExpression">
            {(field) => (
              <LabelledSelect
                id="report-when"
                name={field.name}
                label="When"
                value={field.state.value}
                options={whenOptions()}
                disabled={pending}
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
                value={field.state.value || firstChannelId}
                options={channelSelectOptions(
                  field.state.value || firstChannelId,
                  props.channels,
                )}
                disabled={pending}
                onValueChange={field.handleChange}
              />
            )}
          </form.Field>
        </fieldset>
        <ServerFormError error={error} />
        <FormPendingStatus pending={pending}>Turning it on…</FormPendingStatus>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{props.back}</span>
          <Chip type="submit" variant="go" disabled={pending}>
            Turn it on
          </Chip>
        </div>
      </form>
    </Panel>
  );
}
