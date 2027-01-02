import type {
  CompetitionAnalysisPreset,
  CompetitionId,
  DiscordGuildId,
  VisualizationSnapshot,
} from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  Field,
  FormActions,
  Input,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { StandingsTable } from "#src/components/competition/standings-table.tsx";
import { ChartImage } from "#src/components/scoutql/chart-image.tsx";
import { InteractiveVisualization } from "#src/components/scoutql/interactive-visualization.tsx";
import {
  focusFirstInvalid,
  FormPendingStatus,
  handleFormSubmit,
  ServerFormError,
  submitThenChangeValidation,
  useScoutForm,
} from "#src/components/semantic-form.tsx";
import { competitionAnalysisDateInput } from "#src/lib/competitions/competition-analysis-date.ts";
import type { Standing } from "#src/lib/competitions/standings.ts";
import { CompetitionAnalysisTimezoneFormSchema } from "#src/lib/form-schemas.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * The standings over other dates or by another measure, and the official
 * chart. Official standings are on the page itself.
 */
export function CompetitionPeriod(props: {
  guildId: DiscordGuildId;
  competitionId: CompetitionId;
  startDate: Date | string | null;
  endDate: Date | string | null;
  analysisTimezone: string;
  canSaveTimezone: boolean;
  /** When the official standings were last worked out; renews the chart. */
  chartVersion: string | undefined;
}) {
  const { guildId, competitionId } = props;
  const trpc = useTRPC();
  const [mode, setMode] = useState<"official" | "selected_period">("official");
  const [preset, setPreset] =
    useState<CompetitionAnalysisPreset>("criterion_score");
  const [startDate, setStartDate] = useState(
    competitionAnalysisDateInput(props.startDate, props.analysisTimezone),
  );
  const [endDate, setEndDate] = useState(
    competitionAnalysisDateInput(props.endDate, props.analysisTimezone),
  );
  const analysisQuery = useQuery(
    trpc.competition.analysis.queryOptions({
      guildId,
      competitionId,
      mode,
      preset,
      ...(startDate === "" ? {} : { startDate }),
      ...(endDate === "" ? {} : { endDate }),
    }),
  );
  const timezoneMutation = useMutation(
    trpc.competition.setAnalysisTimezone.mutationOptions({
      onSuccess: () => {
        void analysisQuery.refetch();
      },
    }),
  );
  const official = mode === "official" && preset === "criterion_score";

  return (
    <div className="scout-friendly grid min-w-0 gap-4">
      <AnalysisControls
        key={props.analysisTimezone}
        mode={mode}
        preset={preset}
        startDate={startDate}
        endDate={endDate}
        timezone={props.analysisTimezone}
        canSaveTimezone={props.canSaveTimezone}
        isSavingTimezone={timezoneMutation.isPending}
        timezoneError={timezoneMutation.error?.message ?? null}
        onModeChange={setMode}
        onPresetChange={setPreset}
        onStartDateChange={setStartDate}
        onEndDateChange={setEndDate}
        onSaveTimezone={(timezone) => {
          timezoneMutation.mutate({ guildId, competitionId, timezone });
        }}
      />
      {analysisQuery.error === null ? null : (
        <p role="alert" className="m-0 text-scout-danger">
          {analysisQuery.error.message}
        </p>
      )}
      {official ? (
        props.chartVersion === undefined ? null : (
          <ChartImage
            src={`/api/competition/${competitionId.toString()}/leaderboard.png?t=${encodeURIComponent(props.chartVersion)}`}
            alt="Leaderboard chart"
          />
        )
      ) : (
        <PeriodAnalysis analysis={analysisQuery.data} />
      )}
    </div>
  );
}

function AnalysisControls(props: {
  mode: "official" | "selected_period";
  preset: CompetitionAnalysisPreset;
  startDate: string;
  endDate: string;
  timezone: string;
  canSaveTimezone: boolean;
  isSavingTimezone: boolean;
  timezoneError: string | null;
  onModeChange: (mode: "official" | "selected_period") => void;
  onPresetChange: (preset: CompetitionAnalysisPreset) => void;
  onStartDateChange: (value: string) => void;
  onEndDateChange: (value: string) => void;
  onSaveTimezone: (timezone: string) => void;
}) {
  const formElement = useRef<HTMLFormElement>(null);
  const form = useScoutForm({
    defaultValues: { timezone: props.timezone },
    validationLogic: submitThenChangeValidation,
    validators: { onDynamic: CompetitionAnalysisTimezoneFormSchema },
    onSubmit: ({ value }) => {
      const parsed = CompetitionAnalysisTimezoneFormSchema.safeParse(value);
      if (!parsed.success) return;
      props.onSaveTimezone(parsed.data.timezone);
    },
    onSubmitInvalid: () => {
      focusFirstInvalid(formElement.current);
    },
  });

  return (
    <form.AppForm>
      <form
        ref={formElement}
        className="grid gap-3"
        aria-busy={props.isSavingTimezone}
        onSubmit={(event) => {
          handleFormSubmit(event, () => form.handleSubmit());
        }}
      >
        <fieldset className="flex flex-wrap gap-3 border-0 p-0">
          <legend className="scout-sr-only">Period</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              className="size-6"
              name="analysis-mode"
              value="official"
              checked={props.mode === "official"}
              onChange={() => {
                props.onModeChange("official");
              }}
            />
            Official dates
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              className="size-6"
              name="analysis-mode"
              value="selected_period"
              checked={props.mode === "selected_period"}
              onChange={() => {
                props.onModeChange("selected_period");
              }}
            />
            Other dates
          </label>
        </fieldset>
        <Field>
          <Label htmlFor="competition-analysis-preset">Show</Label>
          <select
            id="competition-analysis-preset"
            name="analysis-preset"
            className="scout-control"
            value={props.preset}
            onChange={(event) => {
              props.onPresetChange(parsePreset(event.target.value));
            }}
          >
            <option value="criterion_score">Score</option>
            <option value="rank_position">Rank position</option>
            <option value="games_wins">Games and wins</option>
            <option value="performance">Win rate and KDA</option>
            <option value="champion_queue_composition">Queues played</option>
          </select>
        </Field>
        {props.mode === "selected_period" && (
          <div className="grid gap-2 sm:grid-cols-2">
            <Field>
              <Label htmlFor="competition-analysis-start">Start date</Label>
              <Input
                id="competition-analysis-start"
                name="analysis-start-date"
                type="date"
                value={props.startDate}
                onChange={(event) => {
                  props.onStartDateChange(event.target.value);
                }}
              />
            </Field>
            <Field>
              <Label htmlFor="competition-analysis-end">End date</Label>
              <Input
                id="competition-analysis-end"
                name="analysis-end-date"
                type="date"
                value={props.endDate}
                onChange={(event) => {
                  props.onEndDateChange(event.target.value);
                }}
              />
            </Field>
          </div>
        )}
        <FormActions>
          <form.AppField name="timezone">
            {(field) => (
              <field.TextField
                id="competition-analysis-timezone"
                label="Timezone"
                autoComplete="off"
                readOnly={!props.canSaveTimezone}
                required
              />
            )}
          </form.AppField>
          {props.canSaveTimezone && (
            <Chip
              type="submit"
              variant="ghost"
              disabled={props.isSavingTimezone}
            >
              {props.isSavingTimezone ? "Saving…" : "Save timezone"}
            </Chip>
          )}
        </FormActions>
        <FormPendingStatus pending={props.isSavingTimezone}>
          Saving analysis timezone…
        </FormPendingStatus>
        <ServerFormError error={props.timezoneError} />
      </form>
    </form.AppForm>
  );
}

function PeriodAnalysis(props: {
  analysis:
    | {
        standings: Standing[];
        visualization: VisualizationSnapshot | null;
      }
    | undefined;
}) {
  if (props.analysis === undefined) return null;
  return (
    <>
      {props.analysis.standings.length > 0 && (
        <StandingsTable
          label="Standings for these dates"
          entries={props.analysis.standings}
        />
      )}
      {props.analysis.visualization !== null && (
        <InteractiveVisualization snapshot={props.analysis.visualization} />
      )}
    </>
  );
}

function parsePreset(value: string): CompetitionAnalysisPreset {
  if (
    value === "criterion_score" ||
    value === "rank_position" ||
    value === "games_wins" ||
    value === "performance" ||
    value === "champion_queue_composition"
  ) {
    return value;
  }
  throw new Error(`Unknown competition analysis preset ${value}.`);
}
